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
  active: x.active,
  locked: x.lockedUntil > Date.now(),
});
export const activeDepartments = s =>
  s.departments.filter(d => d.active).map(({ id, name }) => ({ id, name }));

export function seedStaff(pins) {
  if (!pins?.hashPin) throw new Error('PIN hashing is required to seed demo staff.');
  return [
    ['DEMO-NURSE', 'ممرضة تجريبية', 'nurse', true, '2468'],
    ['DEMO-PHARM', 'صيدلي تجريبي', 'pharmacist', true, '1357'],
    ['DEMO-TECH', 'فني صيدلية تجريبي', 'technician', false, '9024'],
  ].map(([id, name, role, canVerify, pin]) => ({
    id,
    name,
    role,
    canVerify,
    badge: 'MNS-' + id,
    pinHash: pins.hashPin(pin),
    active: true,
    failed: 0,
    lockedUntil: 0,
  }));
}
export const seedDepartments = () =>
  [
    ['ER', 'الطوارئ'],
    ['ICU', 'العناية المركزة'],
    ['MED', 'الباطنة'],
    ['SURG', 'الجراحة'],
  ].map(([id, name]) => ({ id, name, active: true }));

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
    active: p.active !== false,
    pinHash: pin ? pins.hashPin(pin) : old.pinHash,
    // A new PIN also clears any lockout.
    failed: pin ? 0 : old.failed,
    lockedUntil: pin ? 0 : old.lockedUntil,
  };
  if (old) s.staff[s.staff.indexOf(old)] = x;
  else s.staff.push(x);
  if (!x.active)
    for (const [k, v] of Object.entries(s.sessions))
      if (v.kind === 'operator' && v.staffId === x.id) delete s.sessions[k];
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
