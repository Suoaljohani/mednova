// Audio feedback at the scan station: short synthesized tones and spoken text.
// Sound is only ever additional: everything said is also on screen, and nothing waits for it.

// Each tone is a list of [frequency Hz (0 = pause), seconds, waveform].
export const TONES = {
  // Pack identified, nothing special.
  ok: [[880, 0.09, 'sine']],
  // High-alert / look-alike: a two-note call, twice.
  attention: [
    [988, 0.13, 'triangle'],
    [740, 0.13, 'triangle'],
    [0, 0.05],
    [988, 0.13, 'triangle'],
    [740, 0.16, 'triangle'],
  ],
  // Do not dispense: three low pulses.
  stop: [
    [311, 0.16, 'square'],
    [0, 0.07],
    [311, 0.16, 'square'],
    [0, 0.07],
    [262, 0.26, 'square'],
  ],
  // Dispense recorded: rising pair.
  success: [
    [660, 0.09, 'sine'],
    [990, 0.15, 'sine'],
  ],
};
export const toneSeconds = name => TONES[name].reduce((t, [, s]) => t + s, 0);

export const SOUND_MODES = ['all', 'tones', 'off'];
export const SOUND_LABELS = { all: 'صوت وكلام', tones: 'نغمات فقط', off: 'صامت' };

/** "3 عبوات", "11 عبوة": Arabic plural for a pack count. */
export function packs(n) {
  if (n === 0) return 'لا توجد عبوات';
  if (n === 1) return 'عبوة واحدة';
  if (n === 2) return 'عبوتان';
  return `${n} ${n >= 3 && n <= 10 ? 'عبوات' : 'عبوة'}`;
}

function riskWords(b, lang) {
  const words =
    lang === 'ar'
      ? [b.highAlert && 'دواء عالي الخطورة', b.lasa && 'دواء متشابه الاسم أو الشكل']
      : [b.highAlert && 'high-alert medication', b.lasa && 'look-alike sound-alike medication'];
  return words.filter(Boolean).join(lang === 'ar' ? ' و' : ' and ');
}

/** What to play and say for a station event: { tone, ar, en }. */
export function cueFor(event, data = {}) {
  const b = data.batch || {};
  switch (event) {
    case 'identified':
      if (data.earlier)
        return {
          tone: 'stop',
          ar: `${b.nameAr}. موقوف. توجد تشغيلة أقرب انتهاءً، امسحها أولاً.`,
          en: `${b.name}. Stop. Use the batch that expires first.`,
        };
      if (data.required)
        return {
          tone: 'attention',
          ar: `${b.nameAr}. تنبيه: ${riskWords(b, 'ar')}. مطلوب تحقق مزدوج.`,
          en: `${b.name}. Caution: ${riskWords(b, 'en')}. Double check required.`,
        };
      return { tone: 'ok', ar: b.nameAr, en: b.name };
    case 'verify-needed':
      return {
        tone: 'attention',
        ar: 'مطلوب تحقق مستقل من موظف آخر.',
        en: 'Independent check by a second person required.',
      };
    case 'verified':
      return { tone: 'ok', ar: 'اكتمل التحقق المستقل.', en: 'Independent check complete.' };
    case 'dispensed': {
      const low = data.low;
      return {
        tone: 'success',
        ar:
          (data.department ? `تم تسجيل الإخراج إلى ${data.department}.` : 'تم تسجيل الإخراج.') +
          (low ? ` تنبيه: الرصيد منخفض، المتبقي ${packs(low.available)}.` : ''),
        en: 'Dispense recorded.' + (low ? ` Low stock: ${low.available} left.` : ''),
      };
    }
    case 'stopped':
      return {
        tone: 'stop',
        ar: `توقف. ${data.message || ''}`.trim(),
        en: 'Stop. Do not dispense.',
      };
    case 'refused':
      return { tone: 'stop', ar: data.message || 'لم يُقبل.', en: 'Not accepted.' };
    case 'signed-in':
      return { tone: 'ok', ar: `مرحباً ${data.name || ''}.`.trim(), en: 'Signed in.' };
    default:
      return null;
  }
}

/**
 * Browser player. `env` is injectable for tests: { storage, AudioContext, speechSynthesis,
 * SpeechSynthesisUtterance, setTimeout }.
 */
export function createSound(env = globalThis) {
  const storage = env.localStorage;
  const synth = env.speechSynthesis;
  const later = env.setTimeout?.bind(env) || setTimeout;
  const forget = env.clearTimeout?.bind(env) || clearTimeout;
  let pending = null;
  let mode = 'all';
  try {
    const saved = storage?.getItem('mednova.sound');
    if (SOUND_MODES.includes(saved)) mode = saved;
  } catch {}
  let audio = null;

  // Browsers only allow audio after a user gesture; a scanner keystroke counts.
  function unlock() {
    if (!env.AudioContext) return;
    try {
      audio ||= new env.AudioContext();
      if (audio.state === 'suspended') audio.resume();
    } catch {}
  }

  function play(name) {
    if (!audio || !TONES[name]) return;
    let at = audio.currentTime + 0.02;
    const loud = name === 'stop' ? 0.22 : 0.16;
    for (const [freq, seconds, wave] of TONES[name]) {
      if (freq) {
        const osc = audio.createOscillator(),
          gain = audio.createGain();
        osc.type = wave;
        osc.frequency.value = freq;
        // Short ramps avoid clicks.
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(loud, at + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
        osc.connect(gain).connect(audio.destination);
        osc.start(at);
        osc.stop(at + seconds + 0.02);
      }
      at += seconds;
    }
  }

  function voices() {
    try {
      return synth?.getVoices?.() || [];
    } catch {
      return [];
    }
  }
  /** Speak in Arabic when the device has an Arabic voice, otherwise in English. */
  function speak(cue) {
    if (!synth || !env.SpeechSynthesisUtterance) return;
    const list = voices();
    const arabic = list.find(v => v.lang?.toLowerCase().startsWith('ar'));
    const english = list.find(v => v.lang?.toLowerCase().startsWith('en'));
    const text = arabic ? cue.ar : cue.en;
    if (!text) return;
    const u = new env.SpeechSynthesisUtterance(text);
    u.lang = arabic ? arabic.lang : 'en-US';
    u.voice = arabic || english || null;
    u.rate = 0.95;
    synth.speak(u);
  }

  // Stop speech that is running or still waiting for its tone to finish.
  function hush() {
    forget(pending);
    pending = null;
    try {
      synth?.cancel?.();
    } catch {}
  }

  /** Play the cue for a station event. A new event interrupts the previous one. */
  function cue(event, data) {
    if (mode === 'off') return null;
    const c = cueFor(event, data);
    if (!c) return null;
    unlock();
    hush();
    play(c.tone);
    if (mode === 'all')
      pending = later(
        () => {
          pending = null;
          speak(c);
        },
        Math.round(toneSeconds(c.tone) * 1000) + 60,
      );
    return c;
  }

  function setMode(next) {
    if (!SOUND_MODES.includes(next)) return mode;
    mode = next;
    try {
      storage?.setItem('mednova.sound', mode);
    } catch {}
    if (mode !== 'all') hush();
    return mode;
  }
  const cycle = () => setMode(SOUND_MODES[(SOUND_MODES.indexOf(mode) + 1) % SOUND_MODES.length]);

  // Some browsers load voices asynchronously; asking early warms the list.
  voices();
  return { cue, unlock, cycle, setMode, mode: () => mode };
}
