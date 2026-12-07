import test from 'node:test';
import assert from 'node:assert/strict';
import { cueFor, createSound, packs, TONES, toneSeconds } from '../public/sound.mjs';

const d10 = { nameAr: 'ديكستروز 10%', name: 'Dextrose 10%', lasa: true, highAlert: true };
const ns = { nameAr: 'كلوريد الصوديوم 0.9%', name: 'Sodium Chloride 0.9%' };

test('cues: name for a normal pack, caution for high-alert, stop for FEFO and errors', () => {
  assert.deepEqual(cueFor('identified', { batch: ns, required: 0 }), {
    tone: 'ok',
    ar: 'كلوريد الصوديوم 0.9%',
    en: 'Sodium Chloride 0.9%',
  });
  const caution = cueFor('identified', { batch: d10, required: 2 });
  assert.equal(caution.tone, 'attention');
  assert.equal(
    caution.ar,
    'ديكستروز 10%. تنبيه: دواء عالي الخطورة ودواء متشابه الاسم أو الشكل. مطلوب تحقق مزدوج.',
  );
  assert.match(caution.en, /^Dextrose 10%\. Caution: high-alert medication and look-alike/);
  const fefo = cueFor('identified', { batch: ns, earlier: { id: 'x' }, required: 0 });
  assert.equal(fefo.tone, 'stop');
  assert.match(fefo.ar, /موقوف/);
  assert.equal(cueFor('stopped', { message: 'التشغيلة منتهية.' }).ar, 'توقف. التشغيلة منتهية.');
  assert.equal(cueFor('dispensed', { department: 'الطوارئ' }).ar, 'تم تسجيل الإخراج إلى الطوارئ.');
  assert.equal(cueFor('dispensed', {}).tone, 'success');
  assert.equal(
    cueFor('dispensed', { department: 'الطوارئ', low: { available: 3, min: 5 } }).ar,
    'تم تسجيل الإخراج إلى الطوارئ. تنبيه: الرصيد منخفض، المتبقي 3 عبوات.',
  );
  assert.deepEqual([0, 1, 2, 7, 11].map(packs), [
    'لا توجد عبوات',
    'عبوة واحدة',
    'عبوتان',
    '7 عبوات',
    '11 عبوة',
  ]);
  assert.equal(cueFor('verify-needed').tone, 'attention');
  assert.equal(cueFor('nonsense'), null);
});

test('tones are distinct and short', () => {
  const shapes = Object.values(TONES).map(t => JSON.stringify(t));
  assert.equal(new Set(shapes).size, shapes.length);
  for (const name of Object.keys(TONES)) assert.ok(toneSeconds(name) < 1, name);
});

function fakeBrowser({ voices = [], saved = null } = {}) {
  const spoken = [],
    oscillators = [],
    store = new Map(saved ? [['mednova.sound', saved]] : []);
  let cancelled = 0;
  const param = () => ({ setValueAtTime() {}, exponentialRampToValueAtTime() {}, value: 0 });
  class AudioContext {
    state = 'suspended';
    currentTime = 0;
    destination = {};
    resume() {
      this.state = 'running';
    }
    createGain() {
      return { gain: param(), connect: x => x };
    }
    createOscillator() {
      const o = {
        frequency: param(),
        connect: g => g,
        start() {},
        stop() {},
      };
      oscillators.push(o);
      return o;
    }
  }
  const env = {
    AudioContext,
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    speechSynthesis: {
      getVoices: () => voices,
      speak: u => spoken.push(u),
      cancel: () => cancelled++,
    },
    SpeechSynthesisUtterance: class {
      constructor(text) {
        this.text = text;
      }
    },
    setTimeout: fn => fn(),
  };
  return { env, spoken, oscillators, store, cancelled: () => cancelled };
}

test('speaks Arabic with an Arabic voice and plays the tone first', () => {
  const ar = { lang: 'ar-SA', name: 'Arabic' };
  const f = fakeBrowser({ voices: [{ lang: 'en-US' }, ar] });
  const sound = createSound(f.env);
  sound.cue('identified', { batch: d10, required: 2 });
  assert.equal(f.oscillators.length, 4, 'attention has four notes');
  assert.equal(f.spoken.length, 1);
  assert.equal(f.spoken[0].voice, ar);
  assert.equal(f.spoken[0].lang, 'ar-SA');
  assert.match(f.spoken[0].text, /^ديكستروز 10%\. تنبيه/);
  assert.ok(f.cancelled() >= 1, 'a new cue interrupts older speech');
});

test('falls back to English when the device has no Arabic voice', () => {
  const f = fakeBrowser({ voices: [{ lang: 'en-GB' }] });
  createSound(f.env).cue('identified', { batch: ns, required: 0 });
  assert.equal(f.spoken[0].text, 'Sodium Chloride 0.9%');
  assert.equal(f.spoken[0].lang, 'en-US');
});

test('modes: all -> tones only -> silent, remembered across reloads', () => {
  const f = fakeBrowser({ voices: [{ lang: 'ar' }] });
  const sound = createSound(f.env);
  assert.equal(sound.mode(), 'all');
  assert.equal(sound.cycle(), 'tones');
  sound.cue('dispensed', { department: 'الطوارئ' });
  assert.equal(f.oscillators.length, 2);
  assert.equal(f.spoken.length, 0, 'no speech in tones-only mode');
  assert.equal(sound.cycle(), 'off');
  assert.equal(sound.cue('stopped', { message: 'x' }), null);
  assert.equal(f.oscillators.length, 2, 'silent');
  assert.equal(createSound(f.env).mode(), 'off', 'remembered');
  assert.equal(sound.cycle(), 'all');
});

test('a new event drops speech that has not started yet', () => {
  const f = fakeBrowser({ voices: [{ lang: 'ar' }] });
  const timers = new Map();
  let next = 0;
  f.env.setTimeout = fn => (timers.set(++next, fn), next);
  f.env.clearTimeout = id => timers.delete(id);
  const sound = createSound(f.env);
  sound.cue('identified', { batch: d10, required: 2 });
  sound.cue('verify-needed');
  for (const fn of timers.values()) fn();
  assert.deepEqual(
    f.spoken.map(u => u.text),
    ['مطلوب تحقق مستقل من موظف آخر.'],
  );
});

test('works without audio APIs (old browsers, tests)', () => {
  const sound = createSound({});
  assert.equal(sound.cue('identified', { batch: ns }).tone, 'ok');
  assert.equal(sound.cycle(), 'tones');
});
