// Staff identity at the scan station: badge + PIN sign-in, operator sessions,
// independent verifiers and receiving departments. Shared by the server and the
// browser-only preview; PIN hashing is injected (`pins`) so this module stays portable.
import { SafetyError, fail, clean, newId } from './core.mjs';

export const ROLES = {
  pharmacist: 'صيدلي',
  nurse: 'تمريض',
  technician: 'فني صيدلية',
  physician: 'طبيب',
};
export const OPERATOR_IDLE_MS = 10 * 60000;
export const MAX_PIN_FAILURES = 5;
export const LOCK_MS = 15 * 60000;
// Administrator sessions: idle timeout, absolute limit, and a shorter limit for the shared key.
export const ADMIN_IDLE_MS = 30 * 60000;
export const ADMIN_MAX_MS = 8 * 3600000;
export const SHARED_KEY_MAX_MS = 3600000;
const isAdmin = x => !!(x && x.active && x.canAdmin);
const BADGE = /^[A-Z0-9][A-Z0-9-]{3,39}$/;

/** An error whose state changes (e.g. a failed-PIN count) must still be saved. */
function failAndKeep(code, message) {
  const e = new SafetyError(code, message);
  e.persist = true;
  throw e;
}

export const normalizeBadge = raw => clean(raw).toUpperCase();

/** 4–8 digits, not one repeated digit and not a straight run such as 1234 or 8765. */
export function validPin(pin) {
  const p = String(pin ?? '');
  if (!/^\d{4,8}$/.test(p)) return false;
  if (/^(\d)\1+$/.test(p)) return false;
  const steps = new Set([...p].slice(1).map((d, i) => (Number(d) - Number(p[i]) + 10) % 10));
  return !(steps.size === 1 && (steps.has(1) || steps.has(9)));
}

/** Staff as shown to any client: never the PIN hash or lockout counters. */
export const publicStaff = x => ({
  id: x.id,
  name: x.name,
  role: x.role,
  roleLabel: ROLES[x.role],
  badge: x.badge,
  canVerify: x.canVerify,
  canAdmin: !!x.canAdmin,
  active: x.active,
  locked: x.lockedUntil > Date.now(),
});
export const activeDepartments = s =>
  s.departments.filter(d => d.active).map(({ id, name }) => ({ id, name }));

/** Check a badge and PIN. Wrong PINs are counted and lock the badge; that count is kept. */
export function authenticate(s, badge, pin, pins, log) {
  const staff = s.staff.find(x => x.badge === normalizeBadge(badge));
  if (!staff || !staff.active) fail('AUTH', 'بطاقة الموظف غير معروفة أو غير مفعّلة.');
  const now = Date.now();
  if (staff.lockedUntil > now)
    fail('LOCKED', 'تم إيقاف البطاقة مؤقتاً بعد محاولات خاطئة. حاول لاحقاً أو راجع الإدارة.');
  if (!pins?.verifyPin || !pins.verifyPin(String(pin ?? ''), staff.pinHash)) {
    staff.failed = (staff.failed || 0) + 1;
    if (staff.failed >= MAX_PIN_FAILURES) {
      staff.failed = 0;
      staff.lockedUntil = now + LOCK_MS;
      log('STAFF_LOCKED', { staffId: staff.id });
      failAndKeep(
        'LOCKED',
        'تم إيقاف البطاقة مؤقتاً بعد محاولات خاطئة. حاول لاحقاً أو راجع الإدارة.',
      );
    }
    failAndKeep('PIN', 'الرمز السري غير صحيح.');
  }
  staff.failed = 0;
  staff.lockedUntil = 0;
  return staff;
}

export function startOperator(s, p, actor, pins, log) {
  const staff = authenticate(s, p.badge, p.pin, pins, log);
  // One operator per station: signing in replaces whoever was signed in before.
  for (const [k, x] of Object.entries(s.sessions))
    if (x.kind === 'operator' && x.actor === actor.id) delete s.sessions[k];
  const token = newId();
  s.sessions[token] = {
    kind: 'operator',
    actor: actor.id,
    location: actor.location,
    staffId: staff.id,
    started: new Date().toISOString(),
    until: Date.now() + OPERATOR_IDLE_MS,
    completed: null,
  };
  log('STAFF_LOGIN', { actor: actor.id, staffId: staff.id });
  return {
    operator: token,
    staff: publicStaff(staff),
    idleMinutes: OPERATOR_IDLE_MS / 60000,
    departments: activeDepartments(s),
  };
}

/** The signed-in operator at this station; each use extends the idle timeout. */
export function requireOperator(s, p, actor) {
  const x = s.sessions[clean(p.operator)];
  const staff =
    x?.kind === 'operator' &&
    x.actor === actor.id &&
    x.location === actor.location &&
    x.until > Date.now()
      ? s.staff.find(m => m.id === x.staffId && m.active)
      : null;
  if (!staff) fail('OPERATOR', 'سجّل دخولك ببطاقة الموظف والرمز السري للمتابعة.');
  x.until = Date.now() + OPERATOR_IDLE_MS;
  return staff;
}

export function endOperator(s, p, actor, log) {
  const k = clean(p.operator),
    x = s.sessions[k];
  if (x?.kind === 'operator' && x.actor === actor.id) {
    delete s.sessions[k];
    log('STAFF_LOGOUT', { actor: actor.id, staffId: x.staffId });
  }
  return { ok: true };
}

export function saveStaff(s, p, actor, pins, log) {
  const old = p.id ? s.staff.find(x => x.id === clean(p.id)) : null;
  if (p.id && !old) fail('UNKNOWN', 'الموظف غير موجود.');
  const name = clean(p.name);
  if (name.length < 2 || name.length > 80) fail('INVALID', 'أدخل اسم الموظف.');
  if (!Object.hasOwn(ROLES, p.role)) fail('INVALID', 'اختر الدور الوظيفي.');
  const badge = normalizeBadge(p.badge) || old?.badge || 'MNS-' + newId().slice(0, 8).toUpperCase();
  if (!BADGE.test(badge))
    fail('INVALID', 'رمز البطاقة: 4 إلى 40 حرفاً إنجليزياً كبيراً أو رقماً أو شرطة.');
  if (s.staff.some(x => x.id !== old?.id && x.badge === badge))
    fail('DUPLICATE', 'رمز البطاقة مستخدم لموظف آخر.');
  const pin = String(p.pin ?? '');
  if (!old && !pin) fail('INVALID', 'حدد رمزاً سرياً للموظف الجديد.');
  if (pin && !validPin(pin))
    fail('INVALID', 'الرمز السري من 4 إلى 8 أرقام، وليس رقماً مكرراً أو متسلسلاً.');
  if (pin && !pins?.hashPin) fail('INVALID', 'تعذر حفظ الرمز السري.');
  const x = {
    id: old?.id || newId(),
    name,
    role: p.role,
    badge,
    canVerify: p.canVerify === true,
    canAdmin: p.canAdmin === true,
    active: p.active !== false,
    pinHash: pin ? pins.hashPin(pin) : old.pinHash,
    // A new PIN also clears any lockout.
    failed: pin ? 0 : old.failed,
    lockedUntil: pin ? 0 : old.lockedUntil,
  };
  // Never leave the system without a personal administrator once it has one.
  if (isAdmin(old) && !isAdmin(x) && !s.staff.some(m => m.id !== old.id && isAdmin(m)))
    fail('INVALID', 'لا يمكن إيقاف آخر مسؤول نشط أو سحب صلاحيته. عيّن مسؤولاً آخر أولاً.');
  if (old) s.staff[s.staff.indexOf(old)] = x;
  else s.staff.push(x);
  // Losing access ends the person's sessions at once.
  for (const [k, v] of Object.entries(s.sessions))
    if (
      v.staffId === x.id &&
      ((v.kind === 'operator' && !x.active) || (v.kind === 'admin' && !isAdmin(x)))
    )
      delete s.sessions[k];
  log(old ? 'STAFF_UPDATE' : 'STAFF_ADD', {
    actor: actor.id,
    staffId: x.id,
    pinChanged: !!pin,
    before: old ? publicStaff(old) : null,
    after: publicStaff(x),
  });
  return { staff: publicStaff(x) };
}

export function saveDepartment(s, p, actor, log) {
  const old = p.id ? s.departments.find(d => d.id === clean(p.id)) : null;
  if (p.id && !old) fail('UNKNOWN', 'القسم غير موجود.');
  const name = clean(p.name);
  if (name.length < 2 || name.length > 60) fail('INVALID', 'أدخل اسم القسم.');
  if (s.departments.some(d => d.id !== old?.id && d.name === name))
    fail('DUPLICATE', 'يوجد قسم بالاسم نفسه.');
  const d = { id: old?.id || newId(), name, active: p.active !== false };
  if (old) s.departments[s.departments.indexOf(old)] = d;
  else s.departments.push(d);
  log(old ? 'DEPARTMENT_UPDATE' : 'DEPARTMENT_ADD', {
    actor: actor.id,
    departmentId: d.id,
    before: old,
    after: d,
  });
  return { department: d };
}

function openAdmin(s, actor, who, maxMs, log, event, extra = {}) {
  const now = Date.now();
  for (const [k, x] of Object.entries(s.sessions))
    if (x.kind === 'admin' && (x.until < now || x.expires < now)) delete s.sessions[k];
  const token = newId();
  s.sessions[token] = {
    kind: 'admin',
    client: actor.id,
    location: actor.location,
    staffId: who.staffId || null,
    name: who.name,
    shared: !who.staffId,
    emergency: !!who.emergency,
    started: new Date(now).toISOString(),
    until: now + ADMIN_IDLE_MS,
    expires: now + maxMs,
    completed: null,
  };
  log(event, { actor: actor.id, staffId: who.staffId || null, staffName: who.name, ...extra });
  return { session: token, admin: adminView(s.sessions[token]) };
}
const adminView = x => ({
  name: x.name,
  staffId: x.staffId,
  shared: x.shared,
  emergency: x.emergency,
  expires: x.expires,
});

/** Administrator sign-in with the person's own badge and PIN. */
export function startAdmin(s, p, actor, pins, log) {
  const staff = authenticate(s, p.badge, p.pin, pins, log);
  if (!staff.canAdmin) fail('AUTH', 'هذا الموظف غير مخوّل بالإدارة.');
  return openAdmin(
    s,
    actor,
    { staffId: staff.id, name: staff.name },
    ADMIN_MAX_MS,
    log,
    'ADMIN_LOGIN',
  );
}

/**
 * Sign-in with the shared administrator key (the server checks the key first). Before any
 * personal administrator exists it sets one up; afterwards it is emergency access only, with
 * a stated reason, a one-hour limit and a mark on every record it writes.
 */
export function sharedKeyAdmin(s, p, actor, log) {
  const name = clean(p.name);
  if (name.length < 2 || name.length > 80) fail('INVALID', 'اكتب اسمك الكامل.');
  const bootstrap = !s.staff.some(isAdmin);
  const reason = clean(p.reason);
  if (reason.length > 200) fail('INVALID', 'السبب طويل جداً.');
  if (!bootstrap && reason.length < 5)
    fail(
      'INVALID',
      'يوجد مسؤولون ببطاقات شخصية؛ الرمز المشترك للطوارئ فقط. ادخل ببطاقتك أو اكتب سبب الدخول الطارئ.',
    );
  return openAdmin(
    s,
    actor,
    { name, emergency: !bootstrap },
    bootstrap ? ADMIN_MAX_MS : SHARED_KEY_MAX_MS,
    log,
    bootstrap ? 'ADMIN_BOOTSTRAP' : 'ADMIN_EMERGENCY',
    { reason: reason || null },
  );
}

/** The administrator behind this request; each use extends the idle timeout. */
export function requireAdmin(s, actor) {
  const x = s.sessions[clean(actor.session)];
  const now = Date.now();
  const live =
    x?.kind === 'admin' &&
    x.client === actor.client &&
    x.location === actor.location &&
    x.until > now &&
    x.expires > now;
  const staff = live && x.staffId ? s.staff.find(m => m.id === x.staffId) : null;
  if (!live || (x.staffId && !isAdmin(staff)))
    fail('AUTH', 'انتهت جلسة الإدارة. سجّل الدخول ببطاقتك ورمزك.');
  x.until = Math.min(now + ADMIN_IDLE_MS, x.expires);
  if (staff) x.name = staff.name;
  return { id: 'admin:' + (x.staffId || 'shared'), ...adminView(x) };
}

export function endAdmin(s, actor, log) {
  const k = clean(actor.session),
    x = s.sessions[k];
  if (x?.kind === 'admin' && x.client === actor.client) {
    delete s.sessions[k];
    log('ADMIN_LOGOUT', { actor: actor.client, staffId: x.staffId, staffName: x.name });
  }
  return { ok: true };
}

// Scan stations. An administrator enrolls a device from that device; it then holds a signed
// cookie naming its record here. The record is checked on every request, so revoking it (a
// lost tablet, a retired PC) stops the device at once, whatever its cookie says.
export const STATION_DAYS = 180;
const STATION_NAME = /^[\p{L}\p{N} ._()-]{2,40}$/u;

export function enrollStation(s, p, actor, log) {
  const name = clean(p.name);
  if (!STATION_NAME.test(name)) fail('INVALID', 'أدخل اسماً واضحاً للمحطة (مثل: الطوارئ ١).');
  const now = Date.now();
  if (
    Object.values(s.sessions).some(
      x => x.kind === 'station' && x.name === name && x.location === actor.location,
    )
  )
    fail('DUPLICATE', 'توجد محطة بالاسم نفسه. اختر اسماً آخر أو ألغِ المحطة القديمة.');
  const id = newId();
  s.sessions[id] = {
    kind: 'station',
    name,
    // Open (the default): always ready to scan, for a device in a secured place; its records
    // name the station. With sign-in: each person signs in with badge and PIN first.
    signIn: p.signIn === true,
    location: actor.location,
    enrolledAt: new Date(now).toISOString(),
    until: now + STATION_DAYS * 86400000,
  };
  log('STATION_ENROLL', {
    actor: actor.id,
    stationId: id,
    stationName: name,
    signIn: s.sessions[id].signIn,
  });
  return { station: { id, name, signIn: s.sessions[id].signIn }, days: STATION_DAYS };
}

export function revokeStation(s, p, actor, log) {
  const id = clean(p.id),
    x = s.sessions[id];
  if (x?.kind !== 'station') fail('UNKNOWN', 'المحطة غير موجودة.');
  delete s.sessions[id];
  // Anyone signed in at that station, and any dispense in progress there, ends with it.
  for (const [k, v] of Object.entries(s.sessions)) if (v.actor === id) delete s.sessions[k];
  log('STATION_REVOKE', { actor: actor.id, stationId: id, stationName: x.name });
  return { ok: true };
}

export const listStations = s =>
  Object.entries(s.sessions)
    .filter(([, x]) => x.kind === 'station')
    .map(([id, x]) => ({
      id,
      name: x.name,
      signIn: !!x.signIn,
      location: x.location,
      enrolledAt: x.enrolledAt,
      until: x.until,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'));

/** The station a kiosk request comes from, if it is still enrolled here. */
export function requireStation(s, actor) {
  const x = s.sessions[clean(actor.station)];
  if (x?.kind !== 'station' || x.location !== actor.location || !(x.until > Date.now()))
    fail('AUTH', 'هذا الجهاز غير مسجل كمحطة صرف، أو ألغت الإدارة تسجيله.');
  return { name: x.name, signIn: !!x.signIn };
}
