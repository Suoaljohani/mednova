import { evaluate, validateBatch, fail, today, clean, parseScan, newId as id } from './core.mjs';
import {
  activeDepartments,
  authenticate,
  endAdmin,
  endOperator,
  requireAdmin,
  enrollStation,
  listStations,
  requireStation,
  revokeStation,
  sharedKeyAdmin,
  startAdmin,
  publicStaff,
  requireOperator,
  saveDepartment,
  saveStaff,
  startOperator,
} from './staff.mjs';
import {
  buildReport,
  liftRecall,
  lowStock,
  recall,
  savePar,
  stockNote,
  stocktake,
} from './inventory.mjs';
/** An empty state: no stock, staff, departments or stations until an administrator adds them. */
export function newState() {
  return {
    stock: [],
    staff: [],
    departments: [],
    par: [],
    sessions: {},
    audit: [],
    serials: {},
  };
}
const log = (s, event, extra = {}) => {
  s.audit.push({ id: id(), at: new Date().toISOString(), event, ...extra });
};
const fingerprint = b =>
  JSON.stringify([
    b.id,
    b.productId,
    b.name,
    b.nameAr,
    b.strength,
    b.form,
    b.gtin,
    b.lot,
    b.expiry,
    b.code,
    b.location,
    b.shelf,
    b.lasa,
    b.highAlert,
    b.approved,
    b.status,
  ]);
function view(v) {
  return { batch: v.batch, earlier: v.earlier, required: v.required };
}
// A dispensing session belongs to the station and the operator that scanned the pack.
function safeSession(s, p, actor, operator) {
  const x = s.sessions[clean(p.session)];
  if (
    !x ||
    x.kind ||
    x.actor !== actor.id ||
    x.location !== actor.location ||
    x.staffId !== operator.id
  )
    fail('SESSION', 'انتهت جلسة التحقق. امسح الدواء مجدداً.');
  if (!x.completed && Date.now() > x.until)
    fail('SESSION', 'انتهت جلسة التحقق. امسح الدواء مجدداً.');
  return x;
}
function recheck(s, x) {
  let v = evaluate(s.stock, x.raw, x.location);
  if (fingerprint(v.batch) !== x.fingerprint) fail('CHANGED', 'تغيرت بيانات الدواء. امسحه مجدداً.');
  if (v.earlier) fail('FEFO', 'توجد تشغيلة أقرب انتهاءً. امسحها أولاً.');
  if (v.serial && s.serials[v.batch.gtin + '|' + v.serial])
    fail('DUPLICATE', 'سبق تسجيل صرف هذه العبوة المتسلسلة.');
  return v;
}

function intakeLookup(s, raw, actor) {
  const scan = parseScan(raw),
    loc = actor.location;
  const candidates = s.stock.filter(b =>
    scan.kind === 'internal' ? b.code === scan.code : b.gtin === scan.gtin,
  );
  if (scan.kind === 'internal' && !candidates.length)
    fail('UNKNOWN', 'رمز داخلي غير مسجل. استخدم DataMatrix المصنع أو الإدخال اليدوي.');
  const exact = candidates.filter(
    b =>
      b.location === loc &&
      (scan.kind === 'internal' ||
        (scan.lot && scan.expiry && b.lot === scan.lot && b.expiry === scan.expiry)),
  );
  if (exact.length > 1) fail('AMBIGUOUS', 'يوجد أكثر من تطابق؛ راجع الصيدلية.');
  const batch = exact[0] || null;
  if (scan.kind === 'internal' && !batch)
    fail('UNKNOWN', 'هذه التشغيلة ليست في موقع المخزون الحالي.');
  const product = batch || candidates.find(b => b.location === loc) || candidates[0] || null;
  const fields = product
    ? Object.fromEntries(
        [
          'productId',
          'name',
          'nameAr',
          'strength',
          'form',
          'gtin',
          'image',
          'lasa',
          'highAlert',
        ].map(k => [k, product[k]]),
      )
    : {};
  const serialKey =
    scan.kind === 'gs1' && scan.serial ? 'IN|' + scan.gtin + '|' + scan.serial : null;
  return {
    kind: batch ? 'batch' : product ? 'product' : 'new',
    scan,
    batch,
    fields,
    shelf: product?.location === loc ? product.shelf : '',
    location: loc,
    alreadyReceived: !!(serialKey && Object.hasOwn(s.serials, serialKey)),
  };
}
function receiveStock(s, p, actor) {
  if (!actor || actor.role !== 'admin') fail('AUTH', 'الإدخال مخصص للإدارة.');
  if (!/^[0-9a-f-]{36}$/i.test(clean(p.requestId))) fail('INVALID', 'معرف طلب غير صالح.');
  const k = 'receive-' + p.requestId,
    signature = JSON.stringify([clean(p.raw), Number(p.quantity), p.details || {}]);
  const previous = s.sessions[k];
  if (previous) {
    if (previous.actor !== actor.id || previous.signature !== signature)
      fail('INVALID', 'لا يمكن إعادة استخدام معرف الطلب.');
    return previous.completed;
  }
  const v = intakeLookup(s, p.raw, actor),
    scan = v.scan,
    q = Number(p.quantity);
  if (!Number.isSafeInteger(q) || q < 1 || q > 1000000)
    fail('INVALID', 'أدخل كمية صحيحة أكبر من صفر.');
  if (scan.serial && q !== 1)
    fail('INVALID', 'الباركود المتسلسل يخص عبوة واحدة. امسح كل عبوة على حدة.');
  const inKey = scan.serial ? 'IN|' + scan.gtin + '|' + scan.serial : null;
  if (inKey && Object.hasOwn(s.serials, inKey))
    fail('DUPLICATE', 'سبق استلام هذه العبوة المتسلسلة؛ لم تتغير الكمية.');
  if (scan.serial && Object.hasOwn(s.serials, scan.gtin + '|' + scan.serial))
    fail('DUPLICATE', 'هذه العبوة مسجلة كمصروفة. راجع الصيدلية لإجراء الإرجاع.');
  let b = v.batch;
  // A GTIN-only barcode cannot identify the batch. Match manually verified lot/date under the same lock.
  const d = p.details || {};
  if (!b && scan.kind === 'gtin') {
    const match = s.stock.filter(
      x =>
        x.gtin === scan.gtin &&
        x.location === actor.location &&
        x.lot === clean(d.lot) &&
        x.expiry === clean(d.expiry),
    );
    if (match.length > 1) fail('AMBIGUOUS', 'توجد تشغيلات متطابقة؛ راجع الصيدلية.');
    b = match[0] || null;
  }
  const old = b ? { ...b } : null;
  if (b) {
    if (b.status !== 'active' || b.expiry < today())
      fail('BLOCKED', 'التشغيلة محجوزة أو مسحوبة أو منتهية؛ راجع الصيدلية.');
    if (b.quantity + q > 1000000) fail('INVALID', 'تجاوزت الكمية الحد المسموح.');
    b.quantity += q;
  } else {
    if (scan.kind === 'internal') fail('UNKNOWN', 'لا يمكن إنشاء تشغيلة من رمز داخلي مجهول.');
    const productId = v.fields.productId || 'GTIN-' + scan.gtin;
    const details = {
      ...d,
      ...v.fields,
      productId,
      gtin: scan.gtin,
      lot: scan.lot || d.lot,
      expiry: scan.expiry || d.expiry,
      location: actor.location,
      code: 'MN-' + id(),
      quantity: q,
      status: 'active',
      approved: d.approved === true,
    };
    if (details.approved && d.reviewed !== true)
      fail('INVALID', 'يلزم تأكيد مراجعة البيانات وتصنيف الخطورة من الصيدلية.');
    b = validateBatch(details);
    if (b.expiry < today()) fail('EXPIRED', 'لا يمكن إدخال تشغيلة منتهية إلى المخزون المتاح.');
    if (s.stock.some(x => x.productId === productId && x.gtin !== b.gtin))
      fail('INVALID', 'معرف الصنف مرتبط بمنتج آخر.');
    b.id = id();
    s.stock.push(b);
  }
  const receipt = {
    receipt: id(),
    batchId: b.id,
    name: b.nameAr,
    lot: b.lot,
    added: q,
    remaining: b.quantity,
    approved: b.approved,
    at: new Date().toISOString(),
  };
  if (inKey) s.serials[inKey] = receipt.receipt;
  s.sessions[k] = {
    actor: actor.id,
    location: actor.location,
    signature,
    until: Date.now() + 86400000,
    completed: receipt,
  };
  log(s, 'RECEIVE', {
    actor: actor.id,
    batchId: b.id,
    lot: b.lot,
    quantity: q,
    remaining: b.quantity,
    receipt: receipt.receipt,
    serial: scan.serial || null,
    before: old,
    after: { ...b },
  });
  return receipt;
}

/**
 * Apply one request to the state `s` (mutated in place) and return its result.
 * `pins` provides hashPin/verifyPin for staff PINs.
 *
 * Actors: `kiosk` (an enrolled scan station), `signin` (someone signing in as administrator)
 * and `admin`, which carries an administrator session (`session`, `client`) that is checked
 * here on every request. Every record an administrator's request writes names them.
 */
export function processRequest(s, action, p, actor, pins = null) {
  s.staff ||= [];
  s.departments ||= [];
  s.par ||= [];
  const record = (event, extra) => log(s, event, extra);
  if (action === 'admin-signin' || action === 'admin-key-signin') {
    if (actor.role !== 'signin') fail('AUTH', 'غير مصرح.');
    return action === 'admin-signin'
      ? startAdmin(s, p, actor, pins, record)
      : sharedKeyAdmin(s, p, actor, record);
  }
  // A scan station is checked on every request: an administrator can revoke it at any time.
  if (actor.role === 'kiosk' && actor.station !== undefined) {
    const station = requireStation(s, actor);
    if (action === 'status') return { authorized: true, location: actor.location, station };
    // Every record a station writes names it.
    const start = s.audit.length;
    try {
      return run(
        s,
        action,
        p,
        { ...actor, stationName: station.name, open: !station.signIn },
        pins,
      );
    } finally {
      for (const a of s.audit.slice(start)) a.stationName = station.name;
    }
  }
  if (actor.role !== 'admin') return run(s, action, p, actor, pins);
  const who = requireAdmin(s, actor);
  if (action === 'admin-whoami') return { admin: who };
  if (action === 'admin-signout') return endAdmin(s, actor, record);
  const start = s.audit.length;
  try {
    return run(s, action, p, { ...actor, id: who.id }, pins);
  } finally {
    for (const a of s.audit.slice(start)) {
      a.adminId = who.staffId;
      a.adminName = who.name;
      if (who.shared) a.sharedKey = true;
      if (who.emergency) a.emergency = true;
    }
  }
}

function run(s, action, p, actor, pins) {
  const admin = actor.role === 'admin';
  const record = (event, extra) => log(s, event, extra);
  if (action === 'status') return { authorized: true, location: actor.location };
  if (action === 'list') {
    if (!admin) fail('AUTH', 'هذه الصفحة مخصصة للإدارة.');
    return {
      stock: s.stock,
      audit: s.audit.slice(-100).reverse(),
      staff: s.staff.map(publicStaff),
      departments: s.departments,
      par: s.par,
      lowStock: lowStock(s),
      stations: listStations(s),
    };
  }
  if (action === 'station-enroll' || action === 'station-revoke') {
    if (!admin) fail('AUTH', 'تسجيل المحطات مخصص للإدارة.');
    return action === 'station-enroll'
      ? enrollStation(s, p, actor, record)
      : revokeStation(s, p, actor, record);
  }
  if (['par-save', 'recall', 'recall-lift', 'stocktake', 'report'].includes(action)) {
    if (!admin) fail('AUTH', 'هذه العملية مخصصة للإدارة.');
    if (action === 'par-save') return savePar(s, p, actor, record);
    if (action === 'recall') return recall(s, p, actor, record);
    if (action === 'recall-lift') return liftRecall(s, p, actor, record);
    if (action === 'stocktake') return stocktake(s, p, actor, record);
    return buildReport(s, p);
  }
  if (action === 'intake-lookup') {
    if (!admin) fail('AUTH', 'الإدخال مخصص للإدارة.');
    return intakeLookup(s, p.raw, actor);
  }
  if (action === 'receive') return receiveStock(s, p, actor);
  if (action === 'staff-save' || action === 'department-save') {
    if (!admin) fail('AUTH', 'غير مصرح.');
    return action === 'staff-save'
      ? saveStaff(s, p, actor, pins, record)
      : saveDepartment(s, p, actor, record);
  }
  if (['staff-login', 'staff-logout', 'scan', 'cancel', 'check', 'take'].includes(action)) {
    if (actor.role !== 'kiosk') fail('AUTH', 'هذه العملية مخصصة لمحطة المسح.');
    if (action === 'staff-login') return startOperator(s, p, actor, pins, record);
    if (action === 'staff-logout') return endOperator(s, p, actor, record);
  }
  if (action === 'save') {
    if (!admin) fail('AUTH', 'غير مصرح.');
    let x = validateBatch(p);
    let old = p.id ? s.stock.find(b => b.id === p.id) : null;
    if (p.id && !old) fail('UNKNOWN', 'التشغيلة غير موجودة.');
    // A recall is started and ended only through the recall actions, which keep its reason.
    if ((old?.status === 'recalled') !== (x.status === 'recalled'))
      fail(
        'RECALLED',
        old?.status === 'recalled'
          ? 'التشغيلة مسحوبة. ألغِ السحب من شاشة العمليات أولاً.'
          : 'لسحب تشغيلة استخدم شاشة العمليات واكتب السبب.',
      );
    if (old?.recall) x.recall = old.recall;
    if (old?.recallLifted) x.recallLifted = old.recallLifted;
    if (old && old.productId !== x.productId)
      fail('INVALID', 'لا يمكن تغيير معرف الصنف لتشغيلة موجودة.');
    if (
      s.stock.some(
        b =>
          b.id !== old?.id &&
          (b.code === x.code ||
            (x.gtin &&
              b.gtin === x.gtin &&
              b.lot === x.lot &&
              b.expiry === x.expiry &&
              b.location === x.location)),
      )
    )
      fail('DUPLICATE', 'يوجد ملصق أو تشغيلة مطابقة مسجلة مسبقاً.');
    if (
      x.gtin &&
      s.stock.some(b => b.id !== old?.id && b.gtin === x.gtin && b.productId !== x.productId)
    )
      fail('INVALID', 'رقم GTIN مرتبط بصنف مختلف.');
    const related = s.stock.filter(b => b.id !== old?.id && b.productId === x.productId);
    if (related.some(b => b.gtin !== x.gtin || b.strength !== x.strength || b.form !== x.form))
      fail('INVALID', 'معرف الصنف مرتبط بتركيز أو شكل أو GTIN مختلف. استخدم معرف صنف مستقل.');
    if (
      related.some(
        b =>
          b.name !== x.name ||
          b.nameAr !== x.nameAr ||
          b.lasa !== x.lasa ||
          b.highAlert !== x.highAlert,
      )
    )
      fail('INVALID', 'الاسم وتصنيف الخطورة يجب أن يتطابقا في جميع تشغيلات الصنف.');
    x.id = old?.id || id();
    if (old) s.stock[s.stock.indexOf(old)] = x;
    else s.stock.push(x);
    log(s, old ? 'BATCH_UPDATE' : 'BATCH_ADD', {
      actor: actor.id,
      batchId: x.id,
      lot: x.lot,
      before: old || null,
      after: x,
    });
    return { batch: x };
  }
  // Dispensing steps need a signed-in operator, except at an open station, where the
  // station itself is accountable (and named in every record).
  const operator = !['scan', 'cancel', 'check', 'take'].includes(action)
    ? null
    : actor.open
      ? { id: null, name: null }
      : requireOperator(s, p, actor);
  if (action === 'scan') {
    let v;
    try {
      v = evaluate(s.stock, p.raw, actor.location);
    } catch (e) {
      if (e.code === 'RECALLED') {
        log(s, 'RECALL_BLOCK', {
          actor: actor.id,
          staffId: operator.id,
          staffName: operator.name,
          batchId: e.batch.id,
          name: e.batch.nameAr,
          lot: e.batch.lot,
        });
        delete e.batch;
        e.persist = true;
      }
      throw e;
    }
    if (v.serial && s.serials[v.batch.gtin + '|' + v.serial])
      fail('DUPLICATE', 'سبق تسجيل صرف هذه العبوة المتسلسلة.');
    if (v.earlier) {
      log(s, 'FEFO_BLOCK', {
        actor: actor.id,
        staffId: operator.id,
        batchId: v.batch.id,
        earlierId: v.earlier.id,
      });
      return { ...view(v), session: null, step: 0 };
    }
    for (let [k, x] of Object.entries(s.sessions))
      if (
        (!x.completed && x.until < Date.now()) ||
        (x.completed && x.until < Date.now() - 86400000)
      )
        delete s.sessions[k];
    const token = id();
    s.sessions[token] = {
      actor: actor.id,
      location: actor.location,
      staffId: operator.id,
      verifierId: null,
      raw: clean(p.raw),
      fingerprint: fingerprint(v.batch),
      batchId: v.batch.id,
      required: v.required,
      step: 0,
      until: Date.now() + 5 * 60000,
      completed: null,
    };
    return { ...view(v), session: token, step: 0, departments: activeDepartments(s) };
  }
  if (action === 'cancel') {
    let x = safeSession(s, p, actor, operator);
    if (!x.completed) delete s.sessions[p.session];
    return { ok: true };
  }
  if (action === 'check') {
    let x = safeSession(s, p, actor, operator);
    if (x.completed) return { completed: x.completed, step: x.step };
    const v = recheck(s, x);
    if (x.required !== 2) fail('CHECK', 'لا توجد خطوات إضافية لهذا الدواء.');
    let n = Number(p.step);
    if (n === x.step && n > 0) return { step: x.step };
    if (n !== x.step + 1 || n > 2) fail('CHECK', 'يجب إكمال خطوات التحقق بالترتيب.');
    let verifier = null;
    if (n === 2) {
      // Independent double check: a second, authorised person signs with their own badge and PIN.
      verifier = authenticate(s, p.verifier?.badge, p.verifier?.pin, pins, record);
      if (verifier.id === operator.id)
        fail('VERIFIER', 'التحقق الثاني يجب أن يتم بواسطة موظف آخر غير المشغّل.');
      if (!verifier.canVerify) fail('VERIFIER', 'هذا الموظف غير مخوّل بالتحقق المستقل.');
      x.verifierId = verifier.id;
    }
    x.step = n;
    log(s, 'CHECK_' + n, {
      actor: actor.id,
      staffId: (verifier || operator).id,
      batchId: v.batch.id,
      session: p.session,
    });
    return { step: n, verifier: verifier && { id: verifier.id, name: verifier.name } };
  }
  if (action === 'take') {
    let x = safeSession(s, p, actor, operator);
    if (x.completed) return x.completed;
    const v = recheck(s, x);
    if (x.step !== x.required) fail('CHECK', 'أكمل خطوات التحقق قبل تسجيل الصرف.');
    const department = s.departments.find(d => d.id === clean(p.department) && d.active);
    if (!department) fail('DEPARTMENT', 'اختر القسم المستلم قبل تسجيل الإخراج.');
    const verifier = x.verifierId ? s.staff.find(m => m.id === x.verifierId) : null;
    const b = v.batch;
    b.quantity -= 1;
    const receipt = {
      receipt: id(),
      batchId: b.id,
      name: b.nameAr,
      lot: b.lot,
      remaining: b.quantity,
      department: department.name,
      operator: operator.name,
      station: actor.stationName || null,
      verifier: verifier?.name || null,
      // Present when this product is now at or below its reorder level here.
      low: stockNote(s, b.productId, b.location),
      at: new Date().toISOString(),
    };
    if (v.serial) s.serials[b.gtin + '|' + v.serial] = receipt.receipt;
    x.completed = receipt;
    log(s, 'DISPENSE', {
      actor: actor.id,
      batchId: b.id,
      productId: b.productId,
      name: b.nameAr,
      lot: b.lot,
      quantity: 1,
      remaining: b.quantity,
      receipt: receipt.receipt,
      checks: x.step,
      serial: v.serial || null,
      // Names are copied so the record stays readable if a person or department is renamed.
      staffId: operator.id,
      staffName: operator.name,
      verifierId: verifier?.id || null,
      verifierName: verifier?.name || null,
      departmentId: department.id,
      departmentName: department.name,
    });
    return receipt;
  }
  fail('INVALID', 'طلب غير معروف.');
}
