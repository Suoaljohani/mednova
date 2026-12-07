export class SafetyError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
export const fail = (code, msg) => {
  throw new SafetyError(code, msg);
};
export const today = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Riyadh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
export const newId = () =>
  globalThis.crypto.randomUUID?.() ||
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const v = globalThis.crypto.getRandomValues(new Uint8Array(1))[0] & 15;
    return (c === 'x' ? v : (v & 3) | 8).toString(16);
  });
export const clean = s => String(s ?? '').trim();
export const normalizeGTIN = s => {
  s = clean(s);
  if (!/^(\d{8}|\d{12,14})$/.test(s)) return null;
  let n = s.padStart(14, '0');
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += Number(n[i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(n[13]) ? n : null;
};
export function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(+d) && d.toISOString().slice(0, 10) === s;
}
function gsDate(s) {
  if (!/^\d{6}$/.test(s)) fail('BAD_CODE', 'تاريخ الصلاحية في الرمز غير صالح.');
  let y = 2000 + Number(s.slice(0, 2)),
    m = Number(s.slice(2, 4)),
    d = Number(s.slice(4));
  if (m < 1 || m > 12) fail('BAD_CODE', 'شهر الصلاحية غير صالح.');
  if (d === 0) d = new Date(Date.UTC(y, m, 0)).getUTCDate();
  let x = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  if (!validDate(x)) fail('BAD_CODE', 'تاريخ الصلاحية غير صالح.');
  return x;
}
export function parseScan(raw) {
  let s = clean(raw)
    .replace(/^\](?:d2|C1|Q3|E0)/, '')
    .replace(/<GS>|\[GS\]/g, '\x1d');
  if (!s || s.length > 500) fail('BAD_CODE', 'الرمز فارغ أو غير صالح.');
  const direct = normalizeGTIN(s);
  if (direct) return { kind: 'gtin', gtin: direct };
  let fields = {};
  let set = (ai, v) => {
    if (fields[ai] !== undefined || !v) fail('BAD_CODE', 'رمز GS1 غير صالح.');
    fields[ai] = v;
  };
  if (s.startsWith('(01)')) {
    let matches = [...s.matchAll(/\((01|17|10|21|11)\)([^()]+)/g)];
    if (matches.map(m => m[0]).join('') !== s) fail('BAD_CODE', 'رمز GS1 غير مدعوم.');
    matches.forEach(m => set(m[1], m[2]));
  } else if (/^01\d{14}/.test(s) && s.length > 16) {
    let x = s;
    while (x) {
      if (x[0] === '\x1d') {
        x = x.slice(1);
        continue;
      }
      let ai = x.slice(0, 2);
      x = x.slice(2);
      if (['01', '17', '11'].includes(ai)) {
        let n = ai === '01' ? 14 : 6;
        let v = x.slice(0, n);
        if (v.length !== n || !/^\d+$/.test(v)) fail('BAD_CODE', 'رمز GS1 غير مكتمل.');
        set(ai, v);
        x = x.slice(n);
      } else if (['10', '21'].includes(ai)) {
        let i = x.indexOf('\x1d');
        let v = i < 0 ? x : x.slice(0, i);
        set(ai, v);
        x = i < 0 ? '' : x.slice(i + 1);
      } else fail('BAD_CODE', 'رمز GS1 يحتوي حقلاً غير مدعوم.');
    }
  } else return { kind: 'internal', code: s };
  if (!normalizeGTIN(fields['01'])) fail('BAD_CODE', 'رقم GTIN غير صالح.');
  for (let ai of ['10', '21'])
    if (fields[ai] && !/^[\x21-\x7e]{1,20}$/.test(fields[ai]))
      fail('BAD_CODE', 'رقم التشغيلة أو التسلسل غير صالح.');
  return {
    kind: 'gs1',
    gtin: normalizeGTIN(fields['01']),
    expiry: fields['17'] ? gsDate(fields['17']) : null,
    lot: fields['10'] || null,
    serial: fields['21'] || null,
  };
}
export const active = (b, date = today()) =>
  b.status === 'active' && b.quantity > 0 && b.expiry >= date;
export function evaluate(stock, raw, location = 'MAIN', date = today()) {
  const scan = parseScan(raw);
  let candidates = stock.filter(
    b =>
      b.location === location &&
      (scan.kind === 'internal' ? b.code === scan.code : b.gtin === scan.gtin),
  );
  if (!candidates.length) fail('UNKNOWN', 'الدواء أو الرمز غير مسجل في مخزون هذا الموقع.');
  if (scan.kind !== 'internal') {
    if (!scan.lot || !scan.expiry)
      fail(
        'BATCH_REQUIRED',
        'الباركود يحدد المنتج فقط. امسح DataMatrix المتضمن التشغيلة والصلاحية أو ملصق التشغيلة الداخلي.',
      );
    candidates = candidates.filter(b => b.lot === scan.lot && b.expiry === scan.expiry);
  }
  if (candidates.length !== 1) fail('AMBIGUOUS', 'تعذر مطابقة تشغيلة واحدة بدقة. راجع الصيدلية.');
  const b = candidates[0];
  if (!b.approved) fail('UNAPPROVED', 'هذا الصنف لم يعتمد بعد من الصيدلية.');
  if (b.status === 'recalled') {
    // Carries the batch so the station can log the attempted use of recalled stock.
    const e = new SafetyError(
      'RECALLED',
      'هذه التشغيلة مسحوبة (Recall). لا تستخدمها وأعدها إلى الصيدلية.' +
        (b.recall?.reason ? ' السبب: ' + b.recall.reason : ''),
    );
    e.batch = b;
    throw e;
  }
  if (b.status !== 'active') fail('BLOCKED', 'التشغيلة محجوزة؛ لا تستخدمها وراجع الصيدلية.');
  if (b.expiry < date) fail('EXPIRED', 'التشغيلة منتهية الصلاحية؛ لا تستخدمها.');
  if (b.quantity <= 0) fail('EMPTY', 'لا يوجد رصيد متاح لهذه التشغيلة.');
  const earlier =
    stock
      .filter(
        x =>
          x.id !== b.id &&
          x.productId === b.productId &&
          x.location === b.location &&
          x.approved &&
          active(x, date) &&
          x.expiry < b.expiry,
      )
      .sort((a, b) => a.expiry.localeCompare(b.expiry) || a.lot.localeCompare(b.lot))[0] || null;
  return {
    batch: b,
    earlier,
    required: b.lasa || b.highAlert ? 2 : 0,
    serial: scan.serial || null,
  };
}
export function validateBatch(p, demo = false) {
  let x = {
    productId: clean(p.productId),
    name: clean(p.name),
    nameAr: clean(p.nameAr),
    strength: clean(p.strength),
    form: clean(p.form),
    gtin: clean(p.gtin),
    lot: clean(p.lot),
    expiry: clean(p.expiry),
    code: clean(p.code),
    location: clean(p.location) || 'MAIN',
    shelf: clean(p.shelf),
    quantity: Number(p.quantity),
    lasa: p.lasa === true,
    highAlert: p.highAlert === true,
    approved: p.approved === true,
    status: clean(p.status) || 'active',
    image: clean(p.image),
  };
  for (let k of [
    'productId',
    'name',
    'nameAr',
    'strength',
    'form',
    'lot',
    'code',
    'location',
    'shelf',
  ])
    if (!x[k] || x[k].length > 120) fail('INVALID', 'أكمل البيانات الإلزامية بشكل صحيح.');
  if (
    !/^[A-Za-z0-9_-]{1,80}$/.test(x.productId) ||
    !/^[A-Za-z0-9_-]{1,80}$/.test(x.location) ||
    !(
      /^MN-[A-Za-z0-9_-]{2,100}$/.test(x.code) ||
      (demo && /^DEMO-[A-Za-z0-9_-]{2,100}$/.test(x.code))
    )
  )
    fail('INVALID', 'رمز الصنف أو الموقع أو ملصق التشغيلة غير صالح (MN-).');
  if (x.gtin && !normalizeGTIN(x.gtin)) fail('INVALID', 'رقم GTIN غير صالح.');
  x.gtin = x.gtin ? normalizeGTIN(x.gtin) : null;
  if (
    !validDate(x.expiry) ||
    !Number.isSafeInteger(x.quantity) ||
    x.quantity < 0 ||
    x.quantity > 1000000 ||
    !['active', 'held', 'recalled'].includes(x.status)
  )
    fail('INVALID', 'تأكد من التاريخ والكمية وحالة التشغيلة.');
  if (x.image && !/^assets\/[a-z0-9-]+\.webp$/.test(x.image)) fail('INVALID', 'الصورة غير صالحة.');
  return x;
}
export function seedDemo() {
  const future = n => {
    let d = new Date(today() + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const items = [
    ['D5', 'Dextrose 5%', 'ديكستروز 5%', '5% · 500 mL', 'IV infusion', 'dextrose5', false, false],
    [
      'D10',
      'Dextrose 10%',
      'ديكستروز 10%',
      '10% · 500 mL',
      'IV infusion',
      'dextrose10',
      true,
      true,
    ],
    [
      'NS',
      'Sodium Chloride 0.9%',
      'كلوريد الصوديوم 0.9%',
      '0.9% · 500 mL',
      'IV infusion',
      'saline',
      false,
      false,
    ],
    ['RL', 'Ringer Lactate', 'رينجر لاكتات', '500 mL', 'IV infusion', 'ringer', false, false],
    [
      'DNS',
      'Dextrose in Normal Saline',
      'ديكستروز في المحلول الملحي',
      '5% + 0.9% · 500 mL',
      'IV infusion',
      'dextrose-saline',
      true,
      false,
    ],
    [
      'PARA',
      'Paracetamol',
      'باراسيتامول',
      '1 g · 100 mL',
      'IV infusion',
      'paracetamol',
      false,
      false,
    ],
  ];
  let out = [];
  for (let [id, name, nameAr, strength, form, img, lasa, highAlert] of items) {
    let add = (suffix, days, quantity) =>
      out.push({
        id: id + '-' + suffix,
        productId: id,
        name,
        nameAr,
        strength,
        form,
        gtin: null,
        lot: 'DEMO-' + suffix,
        code: 'DEMO-' + id + '-' + suffix,
        expiry: future(days),
        quantity,
        location: 'MAIN',
        shelf: 'رف المحاليل · ' + (id === 'PARA' ? 'B2' : 'A1'),
        lasa,
        highAlert,
        approved: true,
        status: 'active',
        image: 'assets/' + img + '.webp',
      });
    add('A', 65, 8);
    if (id === 'D5') add('B', 240, 12);
  }
  return out;
}
