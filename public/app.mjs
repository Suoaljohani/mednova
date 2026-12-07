import { SafetyError, today } from './core.mjs';
import { inventoryAnalytics } from './analytics.mjs';
import { mountAssetLibrary } from './asset-library.mjs';
import { mountOperations } from './operations.mjs';
import { ROLES } from './staff.mjs';
import { createSound, packs, SOUND_LABELS } from './sound.mjs';
const app = document.querySelector('#app'),
  banner = document.querySelector('#banner'),
  modeEl = document.querySelector('#mode'),
  adminMode = new URLSearchParams(location.search).get('admin') === '1';
const view = new URLSearchParams(location.search).get('view'),
  aboutMode = view === 'about' && !adminMode,
  analyticsMode = view === 'analytics' && adminMode,
  assetsMode = view === 'assets' && adminMode,
  operationsMode = view === 'operations' && adminMode;
const assetSrc = path => path;
// Hide reference images that fail to load. Inline onerror= handlers are blocked by the CSP.
document.addEventListener(
  'error',
  e => {
    if (e.target instanceof HTMLImageElement && 'hideOnError' in e.target.dataset)
      e.target.hidden = true;
  },
  true,
);
const icon = n => `<svg aria-hidden="true"><use href="#ico-${n}"/></svg>`;
const esc = s =>
  String(s ?? '').replace(
    /[&<>"']/g,
    x => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[x],
  );
const fmt = s => esc(s);
let info = null,
  current = null,
  busy = false,
  screen = 'loading',
  wakeLock = null,
  toastTimer = 0,
  buffer = '',
  lastKey = 0,
  editing = null,
  editingStaff = null,
  editingDepartment = null;
// The staff member signed in at this station (per browser tab).
const operatorKey = 'mednova.operator.v1';
// The receiving department last chosen on this device, preselected next time.
const departmentKey = 'mednova.department.v1';
const lastDepartment = () => {
  try {
    return operator?.lastDepartment || localStorage.getItem(departmentKey);
  } catch {
    return operator?.lastDepartment || null;
  }
};
// Open stations (the default) are always ready to scan; others need a staff sign-in first.
const needsSignIn = () => !!info?.station?.signIn;
const OPERATOR_ACTIONS = new Set(['scan', 'cancel', 'check', 'take', 'staff-logout']);
let operator = null,
  lastActivity = Date.now();
try {
  operator = JSON.parse(sessionStorage.getItem(operatorKey));
} catch {}
const sound = createSound();
const soundButton = document.querySelector('#sound-toggle');
function syncSoundButton() {
  const mode = sound.mode();
  soundButton.dataset.mode = mode;
  soundButton.setAttribute('aria-label', `الصوت: ${SOUND_LABELS[mode]} — اضغط للتبديل`);
  soundButton.querySelector('span').textContent = SOUND_LABELS[mode];
}
soundButton.onclick = () => {
  sound.cycle();
  syncSoundButton();
  sound.cue('identified', { batch: { nameAr: 'اختبار الصوت', name: 'Sound test' } });
};
syncSoundButton();
function setOperator(value) {
  operator = value;
  try {
    if (value) sessionStorage.setItem(operatorKey, JSON.stringify(value));
    else sessionStorage.removeItem(operatorKey);
  } catch {}
}
const uid = () =>
  crypto.randomUUID?.() ||
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    let v = crypto.getRandomValues(new Uint8Array(1))[0] & 15;
    return (c === 'x' ? v : (v & 3) | 8).toString(16);
  });
let intakeDraft = null,
  intakeBusy = false,
  intakeRetry = null;
async function api(action, p = {}) {
  if (OPERATOR_ACTIONS.has(action) && operator) p = { ...p, operator: operator.token };
  try {
    const res = await fetch('/api/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(p),
      cache: 'no-store',
      credentials: 'same-origin',
    });
    let data = await res.json();
    if (!res.ok || data.error)
      throw new SafetyError(data.code || 'NETWORK', data.error || 'تعذر تنفيذ العملية.');
    return data;
  } catch (e) {
    if (e instanceof SafetyError) throw e;
    throw new SafetyError(
      'NETWORK',
      'تعذر الاتصال بالنظام. لم يتم تأكيد العملية؛ تحقق من الاتصال وأعد المحاولة.',
    );
  }
}
function toast(msg, red = false) {
  clearTimeout(toastTimer);
  document.querySelector('.toast')?.remove();
  let el = document.createElement('div');
  el.className = 'toast' + (red ? ' red' : '');
  el.role = 'status';
  el.textContent = msg;
  document.body.append(el);
  toastTimer = setTimeout(() => el.remove(), 5000);
}
function setMode() {
  modeEl.textContent = info?.station
    ? 'محطة: ' + info.station.name
    : info?.admin
      ? 'الإدارة'
      : info?.authorized
        ? 'محطة صرف'
        : !info || info.offline
          ? 'غير متصل'
          : adminMode
            ? 'لم يُسجَّل الدخول'
            : 'جهاز غير مسجل';
  banner.classList.toggle('live', !!info?.authorized);
  banner.textContent = info?.authorized
    ? 'محطة مساندة للتحقق • اتبع الوصفة وسياسة سلامة الدواء المعتمدة'
    : info?.offline
      ? 'تعذر الاتصال بالنظام؛ لا يُسجَّل أي إخراج حتى يعود الاتصال'
      : adminMode
        ? 'سجّل الدخول ببطاقتك قبل أي تعديل'
        : 'هذا الجهاز غير مسجل كمحطة صرف بعد';
  document.querySelector('#admin-link').href = '?admin=1';
  document.querySelector('.brand').href = './';
}
const rail = () =>
  `<aside class="rail"><div class="shelf-panel"><div class="shelf-content"><span class="eyebrow">MEDICATION SAFETY</span><h2>كل عبوة.<br>خطوة أكثر أماناً.</h2><p>تحقق من الدواء والتشغيلة قبل تسجيل إخراجها من المخزون.</p><div class="shelf-meta">${icon('box')} <span>الموقع: ${esc(info?.location || 'MAIN')}</span></div></div></div><div class="protocol"><h3>طبقات الحماية</h3><div class="protocol-row"><span class="picon">${icon('scan')}</span><span><b>التحقق من التشغيلة</b><small>هوية الدواء والصلاحية</small></span></div><div class="protocol-row"><span class="picon red">${icon('shield')}</span><span><b>تأكيد مزدوج</b><small>LASA / High Alert</small></span></div><div class="protocol-row"><span class="picon amber">${icon('clock')}</span><span><b>الأقرب انتهاءً أولاً</b><small>FEFO · الحد من الهدر</small></span></div></div></aside>`;
function operatorBar() {
  if (!operator || adminMode || screen === 'signin') return '';
  const s = operator.staff;
  return `<div class="operator-bar" role="status"><span class="operator-who">${icon('shield')} <span>المشغّل</span> <b>${esc(s.name)}</b> <small>${esc(ROLES[s.role] || '')}</small></span><button class="secondary" id="sign-out">تسجيل الخروج</button></div>`;
}
// A large, colour-coded line that can be read from a distance: allowed, caution, stop, done.
const STRIP_ICONS = { ok: 'check', attention: 'alert', stop: 'alert', success: 'check' };
const statusStrip = (state, text) =>
  `<div class="status-strip status-${state}" role="status">${icon(STRIP_ICONS[state])}<span>${esc(text)}</span></div>`;
function render(body, cls = 'result', extra = '', state = '') {
  // A message about the previous screen must not linger over the next one.
  clearTimeout(toastTimer);
  document.querySelector('.toast')?.remove();
  app.setAttribute('aria-busy', 'false');
  // Outside the idle screen the decorative side panel gives way to the task.
  const focus = !cls.includes('idle');
  app.innerHTML = `<div class="pagewrap">${operatorBar()}<div class="workspace${focus ? ' focus' : ''}"><section class="stage ${cls}"${state ? ` data-state="${state}"` : ''} aria-live="polite"><div class="stage-inner">${body}</div></section>${focus ? '' : rail()}</div>${extra}</div>`;
  document.querySelector('#sign-out')?.addEventListener('click', () => signOut());
}
// Sign-in screen for the staff member who will use the station.
function signIn(note = '') {
  current = null;
  screen = 'signin';
  busy = false;
  render(
    `<div class="scan-heading"><span class="eyebrow">تسجيل دخول الموظف</span><h1>سجّل دخولك<span class="accent-period">.</span></h1><p class="lead">امسح بطاقة الموظف، ثم أدخل رمزك السري.<br>يُسجَّل اسمك مع كل عملية صرف.</p></div><form id="signin" class="signin-form" autocomplete="off"><div class="field"><label for="badge">بطاقة الموظف</label><input id="badge" name="badge" dir="ltr" autocomplete="off" autocapitalize="characters" spellcheck="false" required></div><div class="field"><label for="pin">الرمز السري</label><input id="pin" name="pin" type="password" inputmode="numeric" maxlength="8" autocomplete="off" dir="ltr"></div><div class="form-error" id="signin-error" role="alert">${esc(note)}</div><button class="primary">${icon('check')} دخول</button></form><p class="fine">تنتهي الجلسة تلقائياً بعد 10 دقائق دون استخدام. لا تشارك رمزك السري.</p>`,
    'idle signin-stage',
  );
  const form = document.querySelector('#signin');
  form.onsubmit = async e => {
    e.preventDefault();
    if (busy) return;
    const badge = form.badge.value.trim(),
      pin = form.pin.value;
    if (!badge) return form.badge.focus();
    if (!pin) return form.pin.focus();
    busy = true;
    try {
      const r = await api('staff-login', { badge, pin });
      setOperator({
        token: r.operator,
        staff: r.staff,
        departments: r.departments,
        idleMinutes: r.idleMinutes,
        lastDepartment: null,
      });
      lastActivity = Date.now();
      busy = false;
      ready();
      sound.cue('signed-in', r.staff);
    } catch (err) {
      busy = false;
      sound.cue('refused', { message: err.message });
      form.pin.value = '';
      document.querySelector('#signin-error').textContent = err.message;
      form.pin.focus();
    }
  };
}
async function signOut(note = 'تم تسجيل الخروج.') {
  if (busy) return;
  busy = true;
  try {
    if (current?.session) await api('cancel', { session: current.session }).catch(() => {});
    await api('staff-logout').catch(() => {});
  } finally {
    setOperator(null);
    busy = false;
    signIn(note);
  }
}
// The server ends idle operator sessions; this also clears the screen so no name lingers.
function operatorLost(e) {
  if (e?.code !== 'OPERATOR') return false;
  setOperator(null);
  signIn(e.message);
  return true;
}
for (const type of ['keydown', 'pointerdown'])
  addEventListener(
    type,
    () => {
      lastActivity = Date.now();
      sound.unlock();
    },
    true,
  );
setInterval(() => {
  if (!operator || adminMode || busy) return;
  if (Date.now() - lastActivity > (operator.idleMinutes || 10) * 60000)
    signOut('انتهت الجلسة لعدم الاستخدام. سجّل دخولك مجدداً.');
}, 15000);
function landingStory() {
  return `<section class="landing-story" aria-label="عن منصة MedNova"><div class="story-heading" data-reveal><div><span class="eyebrow">DESIGNED FOR SAFETY · 01</span><h2>ثلاث طبقات.<br><span>قرار واحد أوضح.</span></h2></div><p>من لحظة دخول العبوة إلى المخزون حتى تسجيل إخراجها. نظام مساند يجعل التحقق خطوة واضحة في سير العمل.</p></div><div class="story-grid"><article class="story-feature" data-reveal><div class="story-content"><span class="story-index">01 / IDENTIFY</span><span class="story-symbol">${icon('scan')}</span><h3>اعرف العبوة،<br>قبل إخراجها.</h3><p>مطابقة الرمز والتشغيلة والصلاحية مع السجل المعتمد. المسح المباشر دون قوائم أو خطوات إضافية.</p></div><div class="package-stage" aria-hidden="true"><div class="package-orbit"></div><img class="package-a" src="${assetSrc('assets/ringer.webp')}" alt="" loading="lazy" width="240" height="260"><img class="package-b" src="${assetSrc('assets/saline.webp')}" alt="" loading="lazy" width="240" height="260"><span class="package-label"><svg><use href="#ico-check"/></svg> BATCH MATCH</span></div></article><article class="story-card risk-story" data-reveal><span class="story-index">02 / DOUBLE CHECK</span><div class="story-symbol">${icon('shield')}</div><h3>تحقق مرتين.</h3><p>تنبيه واضح للأدوية المتشابهة وعالية الخطورة، وخطوتان منفصلتان قبل تسجيل الإخراج.</p><div class="story-steps"><span><b>01</b> التحقق الأول</span><span><b>02</b> التحقق الثاني</span></div></article><article class="story-card fefo-story" data-reveal><span class="story-index">03 / FEFO</span><div class="story-symbol">${icon('clock')}</div><h3>الأقرب انتهاءً أولاً.</h3><p>تنبيه عند وجود تشغيلة متاحة أسبق انتهاءً من الصنف نفسه، للمساعدة على تقليل الهدر.</p><div class="story-batches"><span><b>أقرب انتهاءً</b><i>أولوية الاستخدام</i></span><span>تشغيلة لاحقة</span></div></article></div><div class="story-bottom" data-reveal><div><span class="eyebrow">CONNECTED INVENTORY</span><h2>من الرف إلى السجل.</h2><p>الاستلام الذكي بالباركود، والرصيد المشترك، وسجل الحركات — في واجهة واحدة.</p><a class="story-link" href="?admin=1">إدارة المخزون <span>${icon('arrow')}</span></a></div><div class="story-photo" role="img" aria-label="صورة مرجعية لرف الأدوية"><span class="story-photo-caption">MEDNOVA · INVENTORY</span></div></div><a href="./" class="back-to-scan">${icon('scan')} العودة لمحطة المسح</a><p class="story-disclaimer">MedNova نظام مساند للتحقق، ولا يستبدل إجراءات سلامة الدواء أو التحقق المستقل المعتمد.</p></section>`;
}
function ready() {
  if (!operator && !adminMode && needsSignIn()) return signIn();
  current = null;
  screen = 'idle';
  busy = false;
  const bars = Array.from({ length: 18 }, () => '<i></i>').join('');
  render(
    `<div class="scan-heading"><span class="eyebrow">محطة المسح</span><h1>امسح الدواء<span class="accent-period">.</span></h1><p class="lead">تحقق من العبوة قبل تسجيل إخراجها.<br>وجّه قارئ الباركود نحو العبوة للبدء فوراً.</p></div><div class="scanner-visual" aria-hidden="true"><div class="ring"></div><div class="barcode">${bars}</div><div class="laser"></div><span class="scanner-code">GS1 · READY</span></div><span class="ready-label"><span class="dot"></span> جاهز لاستقبال المسح</span><form class="manual" id="manual">${icon('keyboard')}<input id="barcode" name="barcode" autocomplete="off" autocapitalize="off" spellcheck="false" inputmode="none" aria-label="إدخال باركود الدواء يدوياً" placeholder="Barcode / DataMatrix"><button type="submit">تحقق</button></form><p class="manual-note">لا تحتاج للضغط على أي زر عند استخدام قارئ الباركود</p><a href="?view=about" class="learn-link">عن MedNova <span aria-hidden="true">↗</span></a>`,
    'idle',
  );
  document.querySelector('#manual').addEventListener('submit', e => {
    e.preventDefault();
    scan(e.target.barcode.value);
  });
  document
    .querySelector('#barcode')
    .addEventListener('pointerdown', e => (e.target.inputMode = 'text'));
}
function showResult() {
  screen = 'result';
  const { batch: b, earlier: e, required: r, step = 0 } = current;
  const productImage = current.assetImage || '';
  const red = r > 0;
  const risk = [b.lasa ? 'LASA' : null, b.highAlert ? 'HIGH ALERT' : null]
    .filter(Boolean)
    .join(' / ');
  const tags = [
    e && `<span class="tag red">${icon('clock')} FEFO</span>`,
    red && `<span class="tag red">${icon('alert')} ${esc(risk)}</span>`,
    !e && !red && `<span class="tag">${icon('check')} تم التعرف</span>`,
  ]
    .filter(Boolean)
    .join('');
  const riskAr = [b.highAlert && 'دواء عالي الخطورة', b.lasa && 'متشابه الاسم أو الشكل']
    .filter(Boolean)
    .join(' · ');
  const [state, stateText] = e
    ? ['stop', 'موقوف · لا تصرف هذه التشغيلة']
    : red && step < 2
      ? ['attention', 'تنبيه · ' + riskAr]
      : red
        ? ['ok', 'تم التحقق المستقل · اختر القسم وأكّد الإخراج']
        : ['ok', 'مسموح · طابق العبوة مع الطلب ثم أكّد'];
  let alert = '';
  if (e) {
    alert = `<div class="alert stop" role="alert"><h2>${icon('clock')} توجد تشغيلة أقرب انتهاءً</h2><p>لا يمكن تسجيل صرف هذه التشغيلة حالياً. امسح التشغيلة التالية أولاً وفق مبدأ FEFO.</p><div class="earlier-detail">التشغيلة: <b dir="ltr">${esc(e.lot)}</b> · الانتهاء: <b dir="ltr">${esc(e.expiry)}</b><br>المتاح: ${esc(e.quantity)} · ${esc(e.shelf)}</div></div>`;
  } else if (red && step === 0) {
    alert = `<div class="alert" role="alert"><h2>${icon('alert')} التحقق الأول من الدواء</h2><p>راجع الاسم والتركيز والشكل الدوائي على العبوة وقارنها بالطلب المعتمد.</p><div class="steps" aria-label="خطوة 1 من 2"><span class="step done"></span><span class="step"></span></div><b>التأكيد 1 من 2 · ${esc(operator?.staff.name || '')}</b></div>`;
  } else if (red && step === 1) {
    alert = `<div class="alert" role="alert"><h2>${icon('shield')} التحقق المستقل: موظف آخر</h2><p>يقارن موظف آخر مخوّل العبوة الفعلية بالطلب المعتمد، ثم يمسح بطاقته ويدخل رمزه السري. لا يستطيع المشغّل إكمال هذه الخطوة بنفسه.</p><div class="steps" aria-label="خطوة 2 من 2"><span class="step done"></span><span class="step done"></span></div><div class="verifier-fields"><div class="field"><label for="verifier-badge">بطاقة المراجع</label><input id="verifier-badge" dir="ltr" autocomplete="off" autocapitalize="characters" spellcheck="false"></div><div class="field"><label for="verifier-pin">رمز المراجع</label><input id="verifier-pin" type="password" inputmode="numeric" maxlength="8" autocomplete="off" dir="ltr"></div></div><b>التأكيد 2 من 2</b></div>`;
  } else if (red) {
    alert = `<div class="alert verified" role="status"><h2>${icon('check')} اكتمل التحقق المستقل</h2><p>تحقق <b>${esc(current.verifier?.name || 'موظف آخر')}</b> من العبوة ببطاقته ورمزه السري.</p></div>`;
  }
  const canTake = !e && (!red || step === 2);
  const departments = current.departments || operator?.departments || [];
  const departmentField = canTake
    ? `<div class="field department-field"><label for="department">القسم المستلم</label><select id="department" required><option value="">اختر القسم</option>${departments.map(d => `<option value="${esc(d.id)}" ${d.id === lastDepartment() ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></div>`
    : '';
  let primary = e
    ? `<button class="primary" id="next">${icon('scan')} العودة للمسح</button>`
    : red && step === 0
      ? `<button class="primary red" id="check">${icon('check')} تأكيد التحقق الأول</button>`
      : red && step === 1
        ? `<button class="primary red" id="check">${icon('shield')} تأكيد التحقق المستقل</button>`
        : `<button class="primary" id="take">${icon('box')} تأكيد إخراج عبوة واحدة</button>`;
  render(
    `${statusStrip(state, stateText)}<div class="result-top">${tags}</div><div class="product cinematic-product"><div><h1>${esc(b.nameAr)}</h1><div class="english" dir="ltr">${esc(b.name)}</div><div class="strength" dir="ltr">${esc(b.strength)} · ${esc(b.form)}</div></div>${productImage ? `<img src="${esc(assetSrc(productImage))}" alt="صورة مرجعية للمنتج، وليست دليلاً للتحقق" data-hide-on-error>` : `<div class="image-placeholder">${icon('box')}</div>`}</div><div class="metadata"><div class="datum"><small>رقم التشغيلة</small><b dir="ltr">${esc(b.lot)}</b></div><div class="datum"><small>تاريخ الانتهاء</small><b dir="ltr">${fmt(b.expiry)}</b></div><div class="datum"><small>المخزون المتاح</small><b>${esc(b.quantity)} عبوة</b></div></div>${alert}${departmentField}<div class="actions">${primary}<button class="secondary" id="cancel">إلغاء</button></div><p class="fine">${esc(b.shelf)} · تأكيد الإخراج يخصم عبوة واحدة فقط. الصورة مرجعية؛ اعتمد على ملصق العبوة والطلب.</p>`,
    'result',
    '',
    state,
  );
  const photo = app.querySelector('.cinematic-product img');
  if (photo)
    photo.addEventListener(
      'error',
      () => {
        photo.hidden = true;
      },
      { once: true },
    );
  document.querySelector('#next')?.addEventListener('click', ready);
  document.querySelector('#cancel').onclick = cancel;
  document.querySelector('#check')?.addEventListener('click', check);
  document.querySelector('#take')?.addEventListener('click', take);
}
function message(title, msg, kind = 'error', receipt = null) {
  screen = kind;
  render(
    `<div class="message-icon ${kind === 'error' ? 'red' : ''}">${icon(kind === 'error' ? 'alert' : 'check')}</div>${statusStrip(kind === 'error' ? 'stop' : 'success', kind === 'error' ? 'موقوف · لم يُسجَّل أي إخراج' : 'تم تسجيل الإخراج')}<h1>${esc(title)}</h1><p>${esc(msg)}</p>${receipt ? `<p class="fine">المتبقي: ${esc(receipt.remaining)} عبوة · ${esc(receipt.lot)}</p>${receipt.department ? `<p class="receipt-who">القسم: <b>${esc(receipt.department)}</b> · ${receipt.operator ? 'المشغّل' : 'المحطة'}: <b>${esc(receipt.operator || receipt.station || '—')}</b>${receipt.verifier ? ` · المراجع: <b>${esc(receipt.verifier)}</b>` : ''}</p>` : ''}${receipt.low ? `<p class="low-note" role="status">${icon('alert')} الرصيد منخفض: المتاح ${esc(packs(receipt.low.available))} · حد إعادة الطلب ${esc(receipt.low.min)}. أبلغ الصيدلية.</p>` : ''}` : ''}<div class="actions"><button id="next" class="primary">${icon('scan')} المسح التالي</button></div>`,
    'message-stage',
    '',
    kind === 'error' ? 'stop' : 'success',
  );
  document.querySelector('#next').onclick = ready;
}
async function scan(raw) {
  if (busy) return;
  if (!['idle', 'error', 'success'].includes(screen)) {
    toast('أكمل العملية الحالية أو ألغها قبل مسح دواء آخر.', true);
    return;
  }
  if (!String(raw || '').trim()) return;
  busy = true;
  screen = 'scanning';
  window.scrollTo({ top: 0, behavior: 'instant' });
  app.setAttribute('aria-busy', 'true');
  try {
    current = await api('scan', { raw });
    showResult();
    sound.cue('identified', current);
  } catch (e) {
    current = null;
    busy = false;
    if (!operatorLost(e)) {
      message('تعذّر التحقق', e.message);
      sound.cue('stopped', { message: e.message });
    }
  } finally {
    busy = false;
    app.setAttribute('aria-busy', 'false');
  }
}
function setBusy(v) {
  busy = v;
  app.querySelectorAll('button').forEach(b => (b.disabled = v));
}
async function cancel() {
  if (busy) return;
  if (!current?.session) {
    ready();
    return;
  }
  setBusy(true);
  try {
    await api('cancel', { session: current.session });
    ready();
  } catch (e) {
    setBusy(false);
    if (!operatorLost(e)) toast(e.message, true);
  }
}
async function check() {
  if (busy || !current) return;
  const next = current.step + 1,
    p = { session: current.session, step: next };
  if (next === 2) {
    const badge = document.querySelector('#verifier-badge'),
      pin = document.querySelector('#verifier-pin');
    if (!badge.value.trim()) {
      toast('يمسح المراجع بطاقته أولاً.', true);
      return badge.focus();
    }
    if (!pin.value) {
      toast('يدخل المراجع رمزه السري.', true);
      return pin.focus();
    }
    p.verifier = { badge: badge.value.trim(), pin: pin.value };
  }
  setBusy(true);
  try {
    const v = await api('check', p);
    if (v.completed) {
      message('تم تسجيل الإخراج', `تم خصم عبوة من ${v.completed.name}.`, 'success', v.completed);
      current = null;
    } else {
      current.step = v.step;
      if (v.verifier) current.verifier = v.verifier;
      showResult();
      sound.cue(v.step === 1 ? 'verify-needed' : 'verified');
    }
  } catch (e) {
    if (operatorLost(e)) return;
    // A wrong verifier keeps the screen so another person can try.
    if (['NETWORK', 'PIN', 'LOCKED', 'AUTH', 'VERIFIER'].includes(e.code)) {
      toast(e.message, true);
      sound.cue('refused', { message: e.message });
      const pin = document.querySelector('#verifier-pin');
      if (pin) pin.value = '';
    } else {
      current = null;
      message('تعذّر التحقق', e.message);
      sound.cue('stopped', { message: e.message });
    }
  } finally {
    setBusy(false);
  }
}
async function take() {
  if (busy || !current) return;
  const select = document.querySelector('#department');
  if (!select?.value) {
    toast('اختر القسم المستلم قبل تأكيد الإخراج.', true);
    sound.cue('refused', { message: 'اختر القسم المستلم.' });
    return select?.focus();
  }
  setBusy(true);
  try {
    const r = await api('take', { session: current.session, department: select.value });
    if (operator) setOperator({ ...operator, lastDepartment: select.value });
    try {
      localStorage.setItem(departmentKey, select.value);
    } catch {}
    current = null;
    message(
      'تم تسجيل الإخراج',
      `تم خصم عبوة واحدة من ${r.name}. يمكنك مسح الدواء التالي.`,
      'success',
      r,
    );
    sound.cue('dispensed', r);
  } catch (e) {
    if (operatorLost(e)) return;
    if (['NETWORK', 'DEPARTMENT'].includes(e.code)) {
      toast(e.message, true);
      sound.cue('refused', { message: e.message });
    } else {
      current = null;
      message('لم يسجل الإخراج', e.message);
      sound.cue('stopped', { message: e.message });
    }
  } finally {
    setBusy(false);
  }
}
// A scanned code is a staff badge on the sign-in screen and during independent
// verification; everywhere else it is a medication.
function routeScan(value) {
  const verifier = document.querySelector('#verifier-badge');
  if (screen === 'signin') {
    document.querySelector('#badge').value = value.trim();
    document.querySelector('#pin').focus();
  } else if (screen === 'result' && verifier) {
    verifier.value = value.trim();
    document.querySelector('#verifier-pin').focus();
  } else scan(value);
}
// Keyboard-wedge scanners (USB/Bluetooth HID): capture scans globally without focusing a field.
// Configure suffix Enter and GS1 FNC1 as ASCII 29 or literal <GS>. No auto-submit of a partial code.
document.addEventListener('keydown', e => {
  if (adminMode || !info?.authorized || e.metaKey || e.altKey || e.isComposing) return;
  let manual = document.querySelector('#barcode');
  let focused = e.target === manual;
  if (e.target instanceof HTMLInputElement && !focused) return;
  if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
  if (e.key === 'Enter') {
    if (buffer) {
      e.preventDefault();
      let value = buffer;
      buffer = '';
      routeScan(value);
    } else if (focused) {
      e.preventDefault();
      scan(manual.value);
    }
    return;
  }
  if (e.key === 'Escape') {
    buffer = '';
    return;
  }
  if (e.ctrlKey && e.key === ']') {
    e.preventDefault();
    if (focused) manual.value += '\x1d';
    else buffer += '\x1d';
    lastKey = performance.now();
    return;
  }
  if (e.ctrlKey || e.key.length !== 1) return;
  if (focused) return;
  if (!['idle', 'error', 'success', 'result', 'signin'].includes(screen)) return;
  let now = performance.now();
  if (now - lastKey > 750) buffer = '';
  lastKey = now;
  buffer += e.key;
  if (buffer.length > 500) buffer = '';
});
async function awake() {
  if (!('wakeLock' in navigator) || !window.isSecureContext) {
    document.querySelector('#wake-text').textContent = 'تفعيل النظام مطلوب';
    document.querySelector('#wake').title =
      'المتصفح لا يدعم منع السكون هنا. فعّل إعدادات الشاشة في الجهاز.';
    return;
  }
  if (document.hidden) return;
  try {
    if (wakeLock && !wakeLock.released) return;
    wakeLock = await navigator.wakeLock.request('screen');
    document.querySelector('#wake-text').textContent = 'الشاشة نشطة';
    document.querySelector('#wake').title = 'منع السكون نشط';
    wakeLock.addEventListener('release', () => {
      document.querySelector('#wake-text').textContent = 'إعادة تنشيط';
      wakeLock = null;
    });
  } catch {
    document.querySelector('#wake-text').textContent = 'تنشيط الشاشة';
    document.querySelector('#wake').title = 'اضغط لتفعيل منع السكون';
  }
}
document.querySelector('#wake').onclick = awake;
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) awake();
});
// Administrator sign-in: own badge and PIN; the shared key only for setup or emergencies.
function adminSignIn(note = '') {
  screen = 'auth';
  adminBar();
  app.innerHTML = `<section class="stage admin-signin" style="width:min(100%,600px)"><div class="stage-inner"><span class="eyebrow">دخول الإدارة</span><h1>إدارة المخزون</h1><p class="notice">ادخل ببطاقتك ورمزك السري. يُسجَّل اسمك مع كل تعديل في المخزون والموظفين والأقسام.</p><form id="admin-signin" class="signin-form" autocomplete="off"><div class="field"><label for="admin-badge">بطاقة المسؤول</label><input id="admin-badge" name="badge" dir="ltr" autocapitalize="characters" spellcheck="false" required></div><div class="field"><label for="admin-pin">الرمز السري</label><input id="admin-pin" name="pin" type="password" inputmode="numeric" maxlength="8" dir="ltr" required></div><div id="auth-error" class="form-error" role="alert">${esc(note)}</div><button class="primary" style="width:100%">${icon('check')} دخول الإدارة</button></form><p class="fine">تنتهي الجلسة بعد 30 دقيقة دون استخدام، وبعد 8 ساعات في كل الأحوال.</p>${`<details class="shared-key"><summary>الدخول بالرمز المشترك (إعداد أولي أو طوارئ)</summary><form id="key-signin" autocomplete="off"><p class="fine">قبل تعيين أي مسؤول ببطاقة، يُستخدم الرمز المشترك مرة واحدة لإضافة المسؤولين. بعدها يُقبل للطوارئ فقط: يلزم السبب، وتنتهي الجلسة خلال ساعة، ويُعلَّم كل سجل بأنه دخول طارئ.</p><div class="field"><label for="secret">رمز الإدارة المشترك</label><input id="secret" name="secret" type="password" autocomplete="current-password" required></div><div class="field"><label for="key-name">اسمك الكامل</label><input id="key-name" name="name" required maxlength="80"></div><div class="field"><label for="key-reason">سبب الدخول الطارئ</label><input id="key-reason" name="reason" maxlength="200"></div><div id="key-error" class="form-error" role="alert"></div><button class="secondary" style="width:100%">دخول بالرمز المشترك</button></form></details>`}</div></section>`;
  const go = async (p, errorEl) => {
    try {
      await api('admin-login', p);
      location.reload();
    } catch (err) {
      document.querySelector(errorEl).textContent = err.message;
    }
  };
  const form = document.querySelector('#admin-signin');
  form.onsubmit = e => {
    e.preventDefault();
    go({ badge: form.badge.value.trim(), pin: form.pin.value }, '#auth-error');
  };
  const key = document.querySelector('#key-signin');
  if (key)
    key.onsubmit = e => {
      e.preventDefault();
      go(
        { secret: key.secret.value, name: key.name.value, reason: key.reason.value },
        '#key-error',
      );
    };
  form.badge.focus();
}
// Who is administering, on every admin page; shared-key sessions are marked in red.
function adminBar() {
  let bar = document.querySelector('#admin-bar');
  const who = info?.admin;
  if (!adminMode || !who || screen === 'auth') return bar?.remove();
  if (!bar) {
    bar = Object.assign(document.createElement('div'), { id: 'admin-bar' });
    app.before(bar);
  }
  bar.className = 'operator-bar admin-bar' + (who.shared ? ' shared' : '');
  bar.setAttribute('role', 'status');
  bar.innerHTML = `<span class="operator-who">${icon('shield')} <span>المسؤول</span> <b>${esc(who.name)}</b>${who.shared ? `<small class="shared-tag">${who.emergency ? 'دخول طارئ بالرمز المشترك · ينتهي خلال ساعة' : 'إعداد أولي بالرمز المشترك · أضف المسؤولين ببطاقاتهم'}</small>` : ''}</span><button class="secondary" id="admin-sign-out">تسجيل الخروج</button>`;
  bar.querySelector('#admin-sign-out').onclick = async () => {
    await api('logout').catch(() => {});
    location.reload();
  };
}
function authForm(role) {
  if (role === 'admin') return adminSignIn();
  // An unregistered device: only an administrator, signed in on this device, can register it.
  screen = 'auth';
  app.innerHTML = `<section class="stage" style="width:min(100%,600px)"><div class="stage-inner"><span class="eyebrow">تسجيل المحطة</span><h1>هذا الجهاز ليس محطة صرف بعد</h1><p class="notice">لا يُسمح بالمسح أو الصرف إلا من أجهزة سجّلتها الإدارة. ليسجّله مسؤول: يفتح «دخول الإدارة» على هذا الجهاز نفسه، ثم «المحطات» ← «سجّل هذا الجهاز». يبقى التسجيل 180 يوماً ما لم تلغه الإدارة.</p><a class="primary" style="width:100%" href="?admin=1#stations">${icon('shield')} دخول الإدارة لتسجيل الجهاز</a></div></section>`;
}
const adminFields = [
  ['productId', 'معرف الصنف', 'text'],
  ['nameAr', 'اسم الدواء بالعربية', 'text'],
  ['name', 'اسم الدواء بالإنجليزية', 'text'],
  ['strength', 'التركيز / الحجم', 'text'],
  ['form', 'الشكل الدوائي', 'text'],
  ['gtin', 'GTIN (اختياري مع ملصق داخلي)', 'text'],
  ['lot', 'رقم التشغيلة', 'text'],
  ['expiry', 'تاريخ الصلاحية', 'date'],
  ['code', 'ملصق التشغيلة (MN-...)', 'text'],
  ['location', 'معرف موقع المخزون', 'text'],
  ['shelf', 'الرف / الموقع التفصيلي', 'text'],
  ['quantity', 'الكمية بالعبوات', 'number'],
];
const imgOptions = [
  ['', 'بدون صورة'],
  ['assets/dextrose5.webp', 'Dextrose 5%'],
  ['assets/dextrose10.webp', 'Dextrose 10%'],
  ['assets/saline.webp', 'Sodium Chloride'],
  ['assets/ringer.webp', 'Ringer Lactate'],
  ['assets/dextrose-saline.webp', 'Dextrose + Saline'],
  ['assets/paracetamol.webp', 'Paracetamol'],
];

function intakeStatus(msg, error = false) {
  const el = document.querySelector('#intake-status');
  if (el) {
    el.textContent = msg;
    el.classList.toggle('red', error);
  }
}
function resetIntake() {
  intakeDraft = null;
  intakeRetry = null;
  const el = document.querySelector('#intake-result');
  if (el) el.innerHTML = '';
  intakeStatus('جاهز لاستقبال العبوة التالية');
  const f = document.querySelector('#intake-raw');
  if (f) {
    f.value = '';
    f.focus({ preventScroll: true });
  }
}
async function lookupIntake(raw) {
  if (intakeBusy) return;
  raw = String(raw || '').trim();
  if (!raw) return;
  if (intakeDraft) {
    intakeStatus('أكمل الاستلام الحالي أو ألغِه أولاً.', true);
    return;
  }
  intakeBusy = true;
  intakeStatus('جارٍ التعرف على العبوة…');
  try {
    const v = await api('intake-lookup', { raw });
    if (v.alreadyReceived) {
      intakeStatus('هذه العبوة المتسلسلة مستلمة مسبقاً. لم يتم تعديل المخزون.', true);
      document.querySelector('#intake-raw').value = '';
      return;
    }
    intakeDraft = { raw, v, requestId: uid() };
    drawIntake();
    document.querySelector('#intake-raw').value = '';
  } catch (e) {
    intakeStatus(e.message, true);
  } finally {
    intakeBusy = false;
  }
}
function drawIntake() {
  const d = intakeDraft,
    v = d.v,
    b = v.batch,
    f = v.fields,
    scan = v.scan,
    target = document.querySelector('#intake-result');
  if (!target) return;
  const field = (k, label, type = 'text', val = '', required = true) =>
    '<div class="field"><label for="in-' +
    k +
    '">' +
    label +
    '</label><input id="in-' +
    k +
    '" name="' +
    k +
    '" type="' +
    type +
    '" ' +
    (required ? 'required ' : '') +
    'value="' +
    esc(val) +
    '" ' +
    (type === 'number' ? 'min="1" max="1000000" step="1"' : '') +
    '></div>';
  const title = b
    ? 'تشغيلة موجودة'
    : v.kind === 'product'
      ? 'صنف معروف · تشغيلة جديدة'
      : 'صنف جديد · تعريف لمرة واحدة';
  let html =
    '<div class="intake-card"><span class="tag">' +
    esc(title) +
    '</span><h3>' +
    esc(b?.nameAr || f.nameAr || 'تم قراءة الباركود') +
    '</h3><p class="notice" dir="ltr">' +
    esc(scan.gtin || b?.code || '') +
    '</p>';
  if (b)
    html +=
      '<div class="metadata"><div class="datum"><small>التشغيلة</small><b dir="ltr">' +
      esc(b.lot) +
      '</b></div><div class="datum"><small>الصلاحية</small><b dir="ltr">' +
      esc(b.expiry) +
      '</b></div><div class="datum"><small>الرصيد الحالي</small><b>' +
      esc(b.quantity) +
      '</b></div></div>';
  else
    html +=
      '<p class="notice">' +
      (v.kind === 'new'
        ? 'أدخل اسم وتركيز وشكل الدواء من العبوة لأول مرة. لا يحمل GTIN اسم الدواء.'
        : 'استرجعت بيانات الصنف من المخزون. راجعها قبل الحفظ: ' +
          esc(f.name + ' · ' + f.strength + ' · ' + f.form) +
          (f.lasa ? ' · LASA' : '') +
          (f.highAlert ? ' · HIGH ALERT' : '')) +
      '</p>';
  html += '<form id="receive-form"><div class="fields">';
  if (!b) {
    if (v.kind === 'new')
      html +=
        field('nameAr', 'الاسم العربي') +
        field('name', 'الاسم الإنجليزي') +
        field('strength', 'التركيز / الحجم') +
        field('form', 'الشكل الدوائي');
    html += scan.lot
      ? '<div class="datum"><small>التشغيلة · من الباركود</small><b dir="ltr">' +
        esc(scan.lot) +
        '</b></div>'
      : field('lot', 'رقم التشغيلة');
    html += scan.expiry
      ? '<div class="datum"><small>الصلاحية · من الباركود</small><b dir="ltr">' +
        esc(scan.expiry) +
        '</b></div>'
      : field('expiry', 'تاريخ الصلاحية', 'date');
    html += field('shelf', 'الرف / الموقع التفصيلي', 'text', v.shelf || '');
  }
  html += field('quantity', 'الكمية المراد إضافتها', 'number', 1) + '</div>';
  if (!b) {
    if (v.kind === 'new')
      html +=
        '<div class="checks"><label><input type="checkbox" name="lasa"> LASA</label><label><input type="checkbox" name="highAlert"> High Alert</label></div>';
    html +=
      '<div class="checks"><label><input type="checkbox" name="reviewed"> راجعت الهوية والتصنيف والتشغيلة من العبوة والسجل المعتمد</label><label><input type="checkbox" name="approved"> اعتماد الصيدلية للتشغيلة</label></div><p class="fine">بدون الاعتماد تبقى التشغيلة غير صالحة للصرف. التصنيف لا يُستنتج تلقائياً من الباركود.</p>';
  }
  html +=
    '<p class="fine">' +
    (scan.serial
      ? 'رمز متسلسل · عبوة واحدة فقط · لن يتم تكرار تسجيلها.'
      : 'أدخل عدد العبوات من نفس التشغيلة. الرصيد سيزداد وليس استبدالاً للكمية السابقة.') +
    '</p><div class="form-error" id="receive-error" role="alert"></div><div class="admin-actions"><button class="primary" id="receive-submit">تأكيد الاستلام</button><button type="button" class="secondary" id="receive-cancel">إلغاء</button></div></form></div>';
  target.innerHTML = html;
  intakeStatus('تم قراءة الباركود — راجع البيانات وأكد الاستلام');
  const form = document.querySelector('#receive-form'),
    qty = form.elements.quantity;
  if (scan.serial) {
    qty.readOnly = true;
    qty.max = '1';
  }
  document.querySelector('#receive-cancel').onclick = () => {
    if (!intakeBusy) {
      if (
        intakeRetry &&
        !confirm(
          'قد تكون العملية قد سُجلت. تحقق من سجل الحركات قبل بدء عملية جديدة. هل تريد الإلغاء؟',
        )
      )
        return;
      resetIntake();
    }
  };
  form.onsubmit = async e => {
    e.preventDefault();
    if (intakeBusy) return;
    let details = Object.fromEntries(new FormData(form));
    for (const k of ['lasa', 'highAlert', 'reviewed', 'approved'])
      details[k] = !!form.elements[k]?.checked;
    const quantity = Number(details.quantity);
    delete details.quantity;
    let payload = intakeRetry || { raw: d.raw, requestId: d.requestId, quantity, details };
    intakeBusy = true;
    form.querySelectorAll('button').forEach(x => (x.disabled = true));
    try {
      const receipt = await api('receive', payload);
      intakeDraft = null;
      intakeRetry = null;
      await adminPage();
      toast(
        'تم استلام ' +
          receipt.added +
          ' عبوة · المتبقي ' +
          receipt.remaining +
          (receipt.approved ? '' : ' · غير معتمدة'),
      );
      resetIntake();
    } catch (err) {
      if (err.code === 'NETWORK') {
        intakeRetry = payload;
        form.querySelectorAll('input').forEach(x => (x.readOnly = true));
        form.querySelectorAll('input[type=checkbox]').forEach(x => (x.disabled = true));
        document.querySelector('#receive-submit').textContent = 'إعادة محاولة نفس العملية';
      } else {
        intakeRetry = null;
        form.querySelectorAll('input').forEach(x => {
          x.readOnly = false;
          x.disabled = false;
        });
        if (scan.serial) qty.readOnly = true;
      }
      document.querySelector('#receive-error').textContent = err.message;
    } finally {
      intakeBusy = false;
      form.querySelectorAll('button').forEach(x => (x.disabled = false));
    }
  };
  if (b) qty.focus({ preventScroll: true });
}
function bindIntake() {
  const form = document.querySelector('#intake-scan'),
    input = document.querySelector('#intake-raw');
  form.onsubmit = e => {
    e.preventDefault();
    lookupIntake(input.value);
  };
  input.addEventListener('keydown', e => {
    if (e.ctrlKey && e.key === ']') {
      e.preventDefault();
      input.value += '\x1d';
    }
  });
  if (intakeDraft) drawIntake();
  else if (!editing) input.focus({ preventScroll: true });
}
// Global HID capture on admin only when focus is not in an editable field.
let inBuffer = '',
  inLast = 0;
document.addEventListener('keydown', e => {
  if (
    !adminMode ||
    screen !== 'admin' ||
    !info?.authorized ||
    e.metaKey ||
    e.altKey ||
    e.isComposing ||
    e.target.closest('input,textarea,select,[contenteditable]')
  )
    return;
  if (e.key === 'Escape') {
    inBuffer = '';
    return;
  }
  if (e.key === 'Enter') {
    if (inBuffer) {
      e.preventDefault();
      let raw = inBuffer;
      inBuffer = '';
      lookupIntake(raw);
    }
    return;
  }
  const now = performance.now();
  if (now - inLast > 750) inBuffer = '';
  inLast = now;
  if (e.ctrlKey && e.key === ']') {
    e.preventDefault();
    inBuffer += '\x1d';
    return;
  }
  if (!e.ctrlKey && e.key.length === 1) {
    inBuffer += e.key;
    if (inBuffer.length > 500) inBuffer = '';
  }
});

async function adminPage() {
  screen = 'admin';
  let d;
  try {
    d = await api('list');
  } catch (e) {
    if (e.code === 'AUTH') {
      authForm('admin');
      return;
    }
    app.textContent = e.message;
    return;
  }
  const x = editing || { location: 'MAIN', quantity: 0, status: 'active' };
  let fields = adminFields
    .map(
      ([k, l, t]) =>
        `<div class="field"><label for="${k}">${l}</label><input id="${k}" name="${k}" type="${t}" ${k === 'gtin' ? '' : 'required'} ${t === 'number' ? 'min="0" max="1000000" step="1"' : ''} value="${esc(x[k] ?? '')}"></div>`,
    )
    .join('');
  app.innerHTML = `<div class="admin"><div class="admin-head"><div><span class="eyebrow">INVENTORY CONTROL</span><h1>إدارة المخزون</h1></div><div class="admin-actions"><a class="secondary" href="?admin=1&view=assets">${icon('box')} مكتبة الصور</a><a class="secondary" href="${operationsHref()}">${icon('check')} الجرد والسحب والتقارير</a><a class="secondary analytics-link" href="${analyticsHref()}">${icon('box')} التحليلات</a><a class="secondary" href="./">${icon('arrow')} محطة المسح</a></div></div>${d.lowStock?.length ? `<div class="ops-alert" role="status">${icon('alert')} عند حد إعادة الطلب أو أقل: ${d.lowStock.map(x => `${esc(x.nameAr)} (${esc(x.available)}/${esc(x.min)})`).join('، ')} · <a href="${operationsHref('par')}">عرض</a></div>` : ''}<section class="stage intake-stage"><div class="stage-inner"><div class="intake-top"><div><span class="eyebrow">SMART INTAKE / GS1</span><h2>استلام الأدوية بالباركود</h2><p class="notice">امسح العبوة أولاً. سيسترجع النظام بيانات الصنف والتشغيلة ويطلب الناقص فقط.</p></div><span class="picon">${icon('scan')}</span></div><form class="manual intake-scan" id="intake-scan"><span class="picon">${icon('scan')}</span><input id="intake-raw" name="raw" aria-label="باركود الاستلام" placeholder="GTIN / GS1 DataMatrix / MN-" autocomplete="off" autocapitalize="off" spellcheck="false" dir="ltr" inputmode="text"><button type="submit">قراءة</button></form><div class="intake-status" id="intake-status" role="status"><span class="dot"></span> جاهز للمسح • قارئ USB / Bluetooth</div><div id="intake-result"></div></div></section><details class="stage manual-admin" ${editing ? 'open' : ''}><summary>الإدخال اليدوي / تعديل تشغيلة</summary><div class="stage-inner"><h2 style="margin:0 0 12px">${editing ? 'تحديث تشغيلة' : 'إضافة تشغيلة'}</h2><p class="notice">تسجيل الاسم والتركيز والشكل والتشغيلة والصلاحية بدقة. لا يعتمد تصنيف الخطورة أو الصور إلا المسؤول الصيدلي.</p><form id="batch-form"><div class="fields">${fields}<div class="field"><label for="status">حالة التشغيلة</label><select id="status" name="status">${(x.status ===
  'recalled'
    ? [['recalled', 'مسحوبة · يُلغى السحب من شاشة العمليات']]
    : [
        ['active', 'متاحة'],
        ['held', 'محجوزة'],
      ]
  )
    .map(([v, l]) => `<option value="${v}" ${x.status === v ? 'selected' : ''}>${l}</option>`)
    .join(
      '',
    )}</select></div><div class="field"><label for="image">صورة مرجعية</label><select id="image" name="image">${imgOptions.map(([v, l]) => `<option value="${v}" ${x.image === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div><div class="checks"><label><input name="lasa" type="checkbox" ${x.lasa ? 'checked' : ''}> LASA (متشابهة)</label><label><input name="highAlert" type="checkbox" ${x.highAlert ? 'checked' : ''}> High Alert</label><label><input name="approved" type="checkbox" ${x.approved ? 'checked' : ''}> اعتمدتها الصيدلية</label></div><div class="form-error" id="form-error" role="alert"></div><div class="admin-actions"><button class="primary" style="flex:none">${icon('check')} حفظ التشغيلة</button>${editing ? '<button type="button" class="secondary" id="clear-edit">إلغاء التعديل</button>' : ''}</div></form></div></details><section class="stage"><div class="stage-inner"><h2 style="margin:0 0 12px">التشغيلات المسجلة <span class="tag">${d.stock.length}</span></h2><div class="table-wrap"><table><thead><tr><th>الدواء</th><th>التشغيلة</th><th>الصلاحية</th><th>الكمية</th><th>الملصق</th><th>الحالة</th><th></th></tr></thead><tbody>${d.stock.map(b => `<tr><td>${esc(b.nameAr)} <small dir="ltr">${esc(b.strength)}</small></td><td dir="ltr">${esc(b.lot)}</td><td dir="ltr">${esc(b.expiry)}</td><td>${esc(b.quantity)}</td><td dir="ltr">${esc(b.code)}</td><td>${b.status === 'active' ? 'متاحة' : b.status === 'held' ? 'محجوزة' : 'مسحوبة'} ${b.approved ? '' : '· غير معتمدة'}</td><td><button data-edit="${esc(b.id)}">تعديل</button></td></tr>`).join('') || '<tr><td colspan="7">لا توجد تشغيلات</td></tr>'}</tbody></table></div></div></section><section class="stage"><div class="stage-inner"><h2 style="margin:0 0 12px">آخر العمليات</h2><div class="table-wrap"><table><thead><tr><th>الوقت</th><th>العملية</th><th>التشغيلة / المرجع</th><th>المتبقي</th><th>الموظف / القسم</th></tr></thead><tbody>${d.audit.map(a => `<tr><td dir="ltr">${esc(new Date(a.at).toLocaleString('en-GB', { timeZone: 'Asia/Riyadh' }))}</td><td>${esc({ DISPENSE: 'إخراج عبوة', FEFO_BLOCK: 'منع FEFO', CHECK_1: 'التحقق الأول', CHECK_2: 'التحقق الثاني', BATCH_ADD: 'إضافة', BATCH_UPDATE: 'تعديل', RECEIVE: 'استلام مخزون', STAFF_LOGIN: 'دخول موظف', STAFF_LOGOUT: 'خروج موظف', STAFF_LOCKED: 'إيقاف بطاقة مؤقتاً', STAFF_ADD: 'إضافة موظف', STAFF_UPDATE: 'تعديل موظف', DEPARTMENT_ADD: 'إضافة قسم', DEPARTMENT_UPDATE: 'تعديل قسم', RECALL: 'سحب تشغيلة', RECALL_LIFT: 'إلغاء سحب', RECALL_BLOCK: 'منع صرف تشغيلة مسحوبة', STOCK_COUNT: 'تعديل بالجرد', STOCKTAKE: 'جرد', PAR_SET: 'حد إعادة الطلب', ADMIN_LOGIN: 'دخول الإدارة', ADMIN_LOGOUT: 'خروج الإدارة', ADMIN_BOOTSTRAP: 'إعداد أولي بالرمز المشترك', ADMIN_EMERGENCY: 'دخول طارئ بالرمز المشترك', STATION_ENROLL: 'تسجيل محطة', STATION_REVOKE: 'إلغاء تسجيل محطة' }[a.event] || a.event)}</td><td dir="ltr">${esc(a.lot || a.batchId || '')}</td><td>${esc(a.remaining ?? '—')}</td><td>${esc(auditWho(a, d)) || '—'}</td></tr>`).join('') || '<tr><td colspan="5">لا توجد عمليات</td></tr>'}</tbody></table></div></div></section>${stationSection(d)}${staffSection(d)}${departmentSection(d)}</div>`;
  bindIntake();
  bindStaffAdmin(d);
  bindStations();
  if (location.hash === '#stations')
    document.querySelector('#stations')?.scrollIntoView({ block: 'start' });
  document.querySelector('#batch-form').onsubmit = async e => {
    e.preventDefault();
    let f = e.target,
      p = Object.fromEntries(new FormData(f));
    for (let k of ['lasa', 'highAlert', 'approved']) p[k] = f.elements[k].checked;
    if (editing) p.id = editing.id;
    try {
      await api('save', p);
      editing = null;
      toast('تم حفظ التشغيلة');
      await adminPage();
    } catch (err) {
      document.querySelector('#form-error').textContent = err.message;
    }
  };
  document.querySelectorAll('[data-edit]').forEach(
    b =>
      (b.onclick = () => {
        if (intakeDraft) {
          toast('أكمل الاستلام أو ألغِه أولاً.', true);
          return;
        }
        editing = d.stock.find(x => x.id === b.dataset.edit);
        adminPage();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }),
  );
  document.querySelector('#clear-edit')?.addEventListener('click', () => {
    editing = null;
    adminPage();
  });
}

// Who did it and where, for the audit table. Names are stored on dispensing records.
function auditWho(a, d) {
  const name = id => d.staff?.find(x => x.id === id)?.name;
  return [
    a.adminName
      ? `المسؤول: ${a.adminName}${a.emergency ? ' (طارئ)' : a.sharedKey ? ' (رمز مشترك)' : ''}`
      : '',
    a.staffName || name(a.staffId),
    a.stationName ? 'المحطة: ' + a.stationName : '',
    a.verifierName ? 'المراجع: ' + a.verifierName : '',
    a.departmentName,
  ]
    .filter(Boolean)
    .join(' · ');
}
function stationSection(d) {
  const day = t => new Date(t).toLocaleDateString('en-GB', { timeZone: 'Asia/Riyadh' });
  const rows = (d.stations || [])
    .map(
      x =>
        `<tr><td>${esc(x.name)}</td><td>${x.signIn ? 'بدخول الموظف' : 'جاهزة دائماً'}</td><td dir="ltr">${esc(x.location)}</td><td dir="ltr">${esc(day(x.enrolledAt))}</td><td dir="ltr">${esc(day(x.until))}</td><td><button data-revoke-station="${esc(x.id)}" data-name="${esc(x.name)}">إلغاء التسجيل</button></td></tr>`,
    )
    .join('');
  return `<section class="stage" id="stations"><div class="stage-inner"><span class="eyebrow">STATIONS / DEVICES</span><h2>محطات الصرف</h2><p class="notice">يُسمح بالمسح والصرف من الأجهزة المسجلة هنا فقط. لتسجيل جهاز: افتح هذه الصفحة على الجهاز نفسه وسجّل دخولك، ثم سمِّه واضغط «سجّل هذا الجهاز». المحطة جاهزة دائماً للمسح دون دخول الموظف، ويُسجَّل اسمها مع كل صرف؛ لذا ضعها في مكان آمن. ألغِ تسجيل أي جهاز مفقود أو مستبدل فوراً.</p><div class="table-wrap"><table><thead><tr><th>المحطة</th><th>طريقة العمل</th><th>الموقع</th><th>سُجّلت</th><th>ينتهي التسجيل</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="6">لا توجد محطات مسجلة.</td></tr>'}</tbody></table></div><form id="station-form" class="admin-form inline-form" autocomplete="off"><div class="field"><label for="station-name">اسم هذا الجهاز</label><input id="station-name" name="name" required maxlength="40" placeholder="مثال: الطوارئ ١"></div><label class="inline-check"><input name="signIn" type="checkbox"> اطلب دخول الموظف ببطاقته (لمكان مشترك أو غير مؤمَّن)</label><button class="primary" style="flex:none">${icon('scan')} سجّل هذا الجهاز كمحطة</button><div class="form-error" id="station-error" role="alert"></div></form></div></section>`;
}
function bindStations() {
  document.querySelector('#station-form').onsubmit = async e => {
    e.preventDefault();
    try {
      const f = e.target.elements;
      const r = await api('station-enroll', { name: f.name.value, signIn: f.signIn.checked });
      toast(`سُجّل هذا الجهاز: «${r.station.name}». افتح «محطة المسح» للبدء.`);
      await adminPage();
      document.querySelector('#stations')?.scrollIntoView({ block: 'start' });
    } catch (err) {
      document.querySelector('#station-error').textContent = err.message;
    }
  };
  document.querySelectorAll('[data-revoke-station]').forEach(
    b =>
      (b.onclick = async () => {
        if (!confirm(`إلغاء تسجيل «${b.dataset.name}»؟ يتوقف الجهاز عن الصرف فوراً.`)) return;
        try {
          await api('station-revoke', { id: b.dataset.revokeStation });
          toast('أُلغي تسجيل المحطة.');
          await adminPage();
          document.querySelector('#stations')?.scrollIntoView({ block: 'start' });
        } catch (err) {
          toast(err.message, true);
        }
      }),
  );
}
function staffSection(d) {
  const x = editingStaff || { role: 'nurse', canVerify: false, active: true };
  const rows = (d.staff || [])
    .map(
      m =>
        `<tr><td>${esc(m.name)}</td><td>${esc(ROLES[m.role] || m.role)}</td><td dir="ltr">${esc(m.badge)}</td><td>${m.canVerify ? 'نعم' : 'لا'}</td><td>${m.canAdmin ? 'نعم' : 'لا'}</td><td>${!m.active ? 'موقوف' : m.locked ? 'بطاقة موقوفة مؤقتاً' : 'نشط'}</td><td><button data-edit-staff="${esc(m.id)}">تعديل</button></td></tr>`,
    )
    .join('');
  return `<section class="stage staff-admin" id="staff-admin"><div class="stage-inner"><span class="eyebrow">STAFF / IDENTITY</span><h2>الموظفون</h2><p class="notice">كل موظف يدخل محطة المسح ببطاقته ورمزه السري، ويُسجَّل اسمه مع كل عملية. التحقق المستقل للأدوية عالية الخطورة يتطلب موظفاً ثانياً مخوّلاً.</p><div class="table-wrap"><table><thead><tr><th>الاسم</th><th>الدور</th><th>البطاقة</th><th>يتحقق</th><th>إدارة</th><th>الحالة</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="7">لا يوجد موظفون. أضف أول موظف أدناه.</td></tr>'}</tbody></table></div><form id="staff-form" class="admin-form" autocomplete="off"><h3>${editingStaff ? 'تعديل بيانات الموظف' : 'إضافة موظف'}</h3><div class="form-grid"><div class="field"><label for="staff-name">الاسم</label><input id="staff-name" name="name" required maxlength="80" value="${esc(x.name || '')}"></div><div class="field"><label for="staff-role">الدور</label><select id="staff-role" name="role">${Object.entries(
    ROLES,
  )
    .map(([v, l]) => `<option value="${v}" ${x.role === v ? 'selected' : ''}>${l}</option>`)
    .join(
      '',
    )}</select></div><div class="field"><label for="staff-badge">رمز البطاقة (اختياري؛ يُنشأ تلقائياً)</label><input id="staff-badge" name="badge" dir="ltr" maxlength="40" value="${esc(x.badge || '')}"></div><div class="field"><label for="staff-pin">${editingStaff ? 'رمز سري جديد (اتركه فارغاً للإبقاء)' : 'الرمز السري (4–8 أرقام)'}</label><input id="staff-pin" name="pin" type="password" inputmode="numeric" maxlength="8" autocomplete="new-password" dir="ltr" ${editingStaff ? '' : 'required'}></div></div><div class="checks"><label><input name="canVerify" type="checkbox" ${x.canVerify ? 'checked' : ''}> مخوّل بالتحقق المستقل</label><label><input name="canAdmin" type="checkbox" ${x.canAdmin ? 'checked' : ''}> صلاحية الإدارة</label><label><input name="active" type="checkbox" ${x.active ? 'checked' : ''}> نشط</label></div><div class="form-error" id="staff-error" role="alert"></div><div class="admin-actions"><button class="primary" style="flex:none">${icon('check')} حفظ الموظف</button>${editingStaff ? '<button type="button" class="secondary" id="clear-staff">إلغاء التعديل</button>' : ''}</div></form></div></section>`;
}
function departmentSection(d) {
  const x = editingDepartment || { active: true };
  const rows = (d.departments || [])
    .map(
      dep =>
        `<tr><td>${esc(dep.name)}</td><td>${dep.active ? 'نشط' : 'موقوف'}</td><td><button data-edit-department="${esc(dep.id)}">تعديل</button></td></tr>`,
    )
    .join('');
  return `<section class="stage" id="department-admin"><div class="stage-inner"><span class="eyebrow">WARDS / DESTINATION</span><h2>الأقسام المستلمة</h2><p class="notice">يختار المشغّل القسم المستلم قبل تأكيد كل إخراج.</p><div class="table-wrap"><table><thead><tr><th>القسم</th><th>الحالة</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="3">لا توجد أقسام. لن يمكن تسجيل الإخراج قبل إضافة قسم.</td></tr>'}</tbody></table></div><form id="department-form" class="admin-form inline-form" autocomplete="off"><div class="field"><label for="department-name">${editingDepartment ? 'تعديل اسم القسم' : 'قسم جديد'}</label><input id="department-name" name="name" required maxlength="60" value="${esc(x.name || '')}"></div><label class="inline-check"><input name="active" type="checkbox" ${x.active ? 'checked' : ''}> نشط</label><button class="primary" style="flex:none">${icon('check')} حفظ</button>${editingDepartment ? '<button type="button" class="secondary" id="clear-department">إلغاء</button>' : ''}<div class="form-error" id="department-error" role="alert"></div></form></div></section>`;
}
function bindStaffAdmin(d) {
  const reload = async (msg, anchor) => {
    toast(msg);
    await adminPage();
    document.querySelector(anchor)?.scrollIntoView({ block: 'start' });
  };
  document.querySelector('#staff-form').onsubmit = async e => {
    e.preventDefault();
    const f = e.target,
      p = Object.fromEntries(new FormData(f));
    p.canVerify = f.elements.canVerify.checked;
    p.canAdmin = f.elements.canAdmin.checked;
    p.active = f.elements.active.checked;
    if (editingStaff) p.id = editingStaff.id;
    try {
      const r = await api('staff-save', p);
      editingStaff = null;
      await reload(`تم حفظ الموظف · البطاقة ${r.staff.badge}`, '#staff-admin');
    } catch (err) {
      document.querySelector('#staff-error').textContent = err.message;
    }
  };
  document.querySelector('#department-form').onsubmit = async e => {
    e.preventDefault();
    const f = e.target,
      p = { name: f.elements.name.value, active: f.elements.active.checked };
    if (editingDepartment) p.id = editingDepartment.id;
    try {
      await api('department-save', p);
      editingDepartment = null;
      await reload('تم حفظ القسم', '#department-admin');
    } catch (err) {
      document.querySelector('#department-error').textContent = err.message;
    }
  };
  document.querySelectorAll('[data-edit-staff]').forEach(
    b =>
      (b.onclick = async () => {
        editingStaff = d.staff.find(x => x.id === b.dataset.editStaff);
        await adminPage();
        document.querySelector('#staff-form')?.scrollIntoView({ block: 'center' });
      }),
  );
  document.querySelectorAll('[data-edit-department]').forEach(
    b =>
      (b.onclick = async () => {
        editingDepartment = d.departments.find(x => x.id === b.dataset.editDepartment);
        await adminPage();
        document.querySelector('#department-form')?.scrollIntoView({ block: 'center' });
      }),
  );
  document.querySelector('#clear-staff')?.addEventListener('click', () => {
    editingStaff = null;
    adminPage();
  });
  document.querySelector('#clear-department')?.addEventListener('click', () => {
    editingDepartment = null;
    adminPage();
  });
}

function showAbout() {
  screen = 'about';
  document.body.classList.add('about-mode');
  app.setAttribute('aria-busy', 'false');
  app.innerHTML = `<div class="pagewrap about-wrap"><section class="experience-hero"><div class="hero-copy"><span class="hero-kicker"><i></i> ALHADITHAH GENERAL HOSPITAL · MEDNOVA</span><h1>سلامة الدواء.<br><em>في كل عبوة.</em></h1><p>رحلة أكثر وضوحاً من استلام الدواء إلى التحقق قبل إخراجه. منصة مساندة تجمع قراءة الباركود، والتحقق من الخطورة، وأولوية الصلاحية في تجربة واحدة.</p><div class="hero-actions"><a class="hero-cta" href="./">${icon('scan')} افتح محطة المسح</a><a class="hero-secondary" href="#journey">اكتشف الرحلة ↓</a></div><div class="hero-note">نظام مساند · لا يغني عن التحقق السريري المعتمد</div></div><div class="hero-visual" aria-hidden="true"><div class="hero-grid"></div><div class="hero-ring r1"></div><div class="hero-ring r2"></div><div class="hero-ring r3"></div><div class="hero-glass"><img src="${assetSrc('assets/ringer.webp')}" alt="" width="220" height="280"><span class="hero-glass-code">GS1 / VERIFY</span></div><div class="hero-chip chip-a">${icon('scan')} <span>01 · IDENTIFY</span></div><div class="hero-chip chip-b">${icon('shield')} <span>02 · VERIFY</span></div><div class="hero-chip chip-c">${icon('clock')} <span>03 · FEFO</span></div><div class="hero-sweep"></div><span class="hero-visual-label">MEDICATION SAFETY SYSTEM / 01</span></div></section><div id="journey" class="journey"><div class="journey-heading"><span class="eyebrow">THE MEDICATION JOURNEY</span><h2>من الاستلام<br>إلى قرار التحقق.</h2><p>أربع مراحل مترابطة، من سجل الدواء إلى تحديث رصيد المخزون.</p></div><div class="journey-scenes">${[
    [
      '01',
      'scan',
      'الاستلام الذكي',
      'قراءة GTIN والتشغيلة والصلاحية عند توفرها في الباركود، واسترجاع معلومات الصنف المسجل.',
    ],
    [
      '02',
      'shield',
      'التحقق من الدواء',
      'مطابقة العبوة مع سجل التشغيلة، والتنبيه للأدوية ذات التصنيف المعتمد.',
    ],
    [
      '03',
      'clock',
      'أولوية الصلاحية',
      'التنبيه للتشغيلة المتاحة الأقرب انتهاءً من نفس الصنف والموقع.',
    ],
    ['04', 'box', 'تحديث الرصيد', 'تسجيل الإخراج المؤكد في قاعدة البيانات المشتركة.'],
  ]
    .map(
      ([n, ic, h, p]) =>
        `<article class="journey-scene" data-reveal><span class="journey-number">${n}</span><div class="journey-icon">${icon(ic)}</div><h3>${h}</h3><p>${p}</p></article>`,
    )
    .join(
      '',
    )}</div></div>${landingStory()}<section class="experience-end" data-reveal><img src="${assetSrc('assets/had-brand.webp')}" alt="مستشفى الحديثة العام"><span class="eyebrow">MEDNOVA / EXPERIENCE</span><h2>الخطوة التالية<br>تبدأ بالمسح.</h2><a class="hero-cta" href="./">${icon('scan')} محطة المسح</a></section></div>`;
}
function kioskState(on) {
  document.body.classList.toggle('kiosk-mode', on);
  const button = document.querySelector('#kiosk-toggle');
  if (button) {
    button.setAttribute('aria-pressed', String(on));
    button.querySelector('span').textContent = on ? 'خروج من ملء الشاشة' : 'ملء الشاشة';
    button.title = on ? 'إنهاء وضع المحطة' : 'تفعيل وضع المحطة';
  }
}
document.querySelector('#kiosk-toggle').onclick = async () => {
  if (adminMode || aboutMode) {
    location.href = './?kiosk=1';
    return;
  }
  const on = !document.body.classList.contains('kiosk-mode');
  kioskState(on);
  if (on) {
    try {
      await document.documentElement.requestFullscreen?.();
    } catch {}
    awake();
  } else if (document.fullscreenElement) {
    try {
      await document.exitFullscreen();
    } catch {}
  }
};
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement) kioskState(false);
});
if (!adminMode && !aboutMode && new URLSearchParams(location.search).get('kiosk') === '1')
  kioskState(true);
function operationsHref(tab = '') {
  return '?admin=1&view=operations' + (tab ? '&tab=' + tab : '');
}
function analyticsHref() {
  return '?admin=1&view=analytics';
}
async function analyticsPage() {
  screen = 'analytics';
  app.setAttribute('aria-busy', 'true');
  app.innerHTML =
    '<div class="stage"><div class="stage-inner"><h1>جارٍ قراءة المخزون…</h1></div></div>';
  try {
    const d = await api('list'),
      m = inventoryAnalytics(d, today());
    const fmtN = n => Number(n).toLocaleString('en-US');
    const max = Math.max(1, ...m.days.map(x => Math.max(x.received, x.dispensed)));
    const stat = (label, value, desc, ic, cl = '') =>
      `<article class="metric-card ${cl}"><span class="metric-icon">${icon(ic)}</span><span class="metric-label">${label}</span><strong dir="ltr">${fmtN(value)}</strong><small>${desc}</small></article>`;
    const bucketColors = ['expired', 'urgent', 'near', 'watch', 'safe'];
    app.innerHTML = `<div class="analytics-wrap"><header class="analytics-header"><div><span class="eyebrow">MEDNOVA / INTELLIGENCE</span><h1>المخزون، بوضوح.</h1><p>قراءة مباشرة من المخزون وسجل آخر الحركات.</p></div><div class="admin-actions"><a class="secondary" href="?admin=1">إدارة المخزون</a><button class="secondary" id="analytics-refresh">تحديث البيانات</button></div></header><div class="analytics-meta"><span><i class="dot"></i> Neon PostgreSQL</span><span>تاريخ القياس: <b dir="ltr">${esc(today())}</b></span><span>الحركات المتاحة: ${fmtN(d.audit.length)} من آخر 100</span></div><section class="metrics-grid">${stat('العبوات المسجلة', m.total, 'جميع الحالات المسجلة', 'box')}${stat('العبوات المتاحة للصرف', m.available, 'معتمدة وغير منتهية ومتاحة', 'check', 'metric-accent')}${stat('قريبة الانتهاء ≤ 30 يومًا', m.expiring, 'من المخزون المتاح للصرف', 'clock', 'metric-amber')}${stat('الأصناف عالية الخطورة أو LASA', m.riskProducts, 'أصناف مميزة في السجل', 'shield', 'metric-risk')}</section><div class="analytics-bento"><section class="analytic-panel flow-panel"><div class="analytic-title"><div><span class="eyebrow">MOVEMENT / 7 DAYS</span><h2>حركة الاستلام والإخراج</h2></div><span class="chart-legend"><i></i> استلام <i></i> إخراج</span></div><div class="activity-chart" aria-label="حركة آخر سبعة أيام، من سجل آخر مئة حركة">${m.days.map(x => `<div class="activity-column"><div class="bar-pair"><div class="chart-bar receive-bar" style="--bar:${(x.received / max) * 100}%" title="استلام: ${x.received}"><span>${x.received}</span></div><div class="chart-bar dispense-bar" style="--bar:${(x.dispensed / max) * 100}%" title="إخراج: ${x.dispensed}"><span>${x.dispensed}</span></div></div><b dir="ltr">${esc(x.date.slice(5))}</b></div>`).join('')}</div><div class="chart-totals"><span>استلام: <b>${fmtN(m.days.reduce((n, x) => n + x.received, 0))}</b></span><span>إخراج: <b>${fmtN(m.days.reduce((n, x) => n + x.dispensed, 0))}</b></span></div><p class="fine">الأرقام من آخر 100 حركة محفوظة في استجابة الإدارة فقط؛ قد لا تمثل كامل الفترة.</p></section><section class="analytic-panel expiry-panel"><span class="eyebrow">EXPIRY / STOCK</span><h2>توزيع الصلاحية</h2><p class="fine">العبوات المسجلة حسب المدة المتبقية، بجميع حالات المخزون.</p><div class="expiry-stack" role="img" aria-label="توزيع العبوات حسب تاريخ الصلاحية">${m.buckets.map((x, i) => `<span class="${bucketColors[i]}" style="flex-grow:${x.count};${x.count === 0 ? 'display:none' : ''}"></span>`).join('')}</div><div class="expiry-rows">${m.buckets.map((x, i) => `<div><span><i class="${bucketColors[i]}"></i>${x.label}</span><b dir="ltr">${fmtN(x.count)}</b></div>`).join('')}</div></section><section class="analytic-panel attention-panel"><span class="eyebrow">ACTION / EXPIRY</span><h2>تشغيلات تستحق المراجعة</h2><p class="fine">تشغيلات مسجلة بكمية موجبة وتنتهي خلال 30 يومًا أو انتهت بالفعل.</p><div class="attention-list">${m.attention.length ? m.attention.map(x => `<article><div><b>${esc(x.nameAr)}</b><small dir="ltr">${esc(x.lot)} · ${esc(x.expiry)}</small></div><span>${fmtN(x.quantity)} عبوة</span><span class="attention-date ${x.days < 0 ? 'expired' : 'urgent'}">${x.days < 0 ? 'منتهية' : x.days === 0 ? 'اليوم' : x.days + ' يوم'}</span></article>`).join('') : '<p class="fine">لا توجد تشغيلات مسجلة ضمن هذا النطاق.</p>'}</div></section><section class="analytic-panel event-panel"><span class="eyebrow">RECENT / SAFETY</span><h2>إشارات السلامة</h2><div class="signal-row"><span>تنبيهات أولوية الصلاحية</span><b>${fmtN(m.fefo)}</b></div><div class="signal-row"><span>التأكيد الأول</span><b>${fmtN(m.check1)}</b></div><div class="signal-row"><span>التأكيد الثاني</span><b>${fmtN(m.check2)}</b></div><p class="fine">عدد أحداث مسجلة، وليس عدد أخطاء دوائية تم منعها. من آخر 100 حركة فقط.</p></section></div></div>`;
    document.querySelector('#analytics-refresh').onclick = analyticsPage;
  } catch (e) {
    app.innerHTML = `<section class="stage"><div class="stage-inner"><h1>تعذرت قراءة التحليلات</h1><p>${esc(e.message)}</p><a href="?admin=1" class="secondary">العودة للإدارة</a></div></section>`;
  } finally {
    app.setAttribute('aria-busy', 'false');
  }
}

function operationsPage() {
  screen = 'operations';
  return mountOperations({
    app,
    api,
    esc,
    icon,
    toast,
    place: info?.location || 'MAIN',
    onAuth: () => authForm('admin'),
  });
}
function assetPage() {
  screen = 'assets';
  return mountAssetLibrary({ app, api, esc, icon });
}
async function init() {
  if (aboutMode) {
    showAbout();
    document.querySelector('#mode').textContent = 'عن المنصة';
    banner.textContent = 'MedNova · منصة مساندة لسلامة صرف الأدوية';
    return;
  }
  try {
    info = await api('status', { admin: adminMode });
    // A station that no longer asks for sign-in forgets any earlier one.
    if (!adminMode && info.station && !needsSignIn()) setOperator(null);
    setMode();
    if (!info.authorized) authForm(adminMode ? 'admin' : 'device');
    else if (adminMode) {
      adminBar();
      if (assetsMode) assetPage();
      else if (analyticsMode) analyticsPage();
      else if (operationsMode) operationsPage();
      else adminPage();
    } else ready();
    awake();
  } catch (e) {
    info = { authorized: false, offline: true };
    setMode();
    screen = 'offline';
    app.innerHTML = `<section class="stage"><div class="stage-inner"><h1>النظام غير متصل</h1><p>${esc(e.message)}</p><button class="primary" id="retry">إعادة الاتصال</button></div></section>`;
    document.querySelector('#retry').onclick = () => location.reload();
  }
}
init();
