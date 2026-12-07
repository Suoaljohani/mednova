// Shared test helpers. `pins` is a fast stand-in for scrypt; tests/staff.test.mjs
// covers the real server hashing.
import { processRequest } from '../public/engine.mjs';
import { seedDepartments, seedStaff } from '../public/staff.mjs';

export const pins = {
  hashPin: pin => 'test$' + pin,
  verifyPin: (pin, hash) => hash === 'test$' + pin,
};
export const NURSE = { badge: 'MNS-DEMO-NURSE', pin: '2468' };
export const PHARMACIST = { badge: 'MNS-DEMO-PHARM', pin: '1357' };
export const TECHNICIAN = { badge: 'MNS-DEMO-TECH', pin: '9024' };

const DISPENSING = new Set(['scan', 'cancel', 'check', 'take']);
const admins = new WeakMap();

/**
 * An administrator actor with a live session in state `s`: the demo pharmacist signs in, or,
 * when the state has no administrator yet, the shared-key setup sign-in is used.
 */
export function adminSession(s, actor) {
  if (actor?.role !== 'admin' || actor.session) return actor;
  const client = 'test-admin';
  let token = admins.get(s);
  if (!token || !s.sessions?.[token]) {
    const signin = { role: 'signin', id: client, location: actor.location, demo: actor.demo };
    const hasAdmin = s.staff?.some(x => x.active && x.canAdmin);
    token = (
      hasAdmin
        ? processRequest(s, 'admin-signin', PHARMACIST, signin, pins)
        : processRequest(s, 'admin-key-signin', { name: 'مسؤول الاختبار' }, signin, pins)
    ).session;
    admins.set(s, token);
  }
  return { ...actor, session: token, client };
}
const operators = new WeakMap();

/**
 * Call the engine as a scan station whose nurse is signed in, filling in what the
 * dispensing tests are not about: the operator token, the pharmacist as independent
 * verifier for step 2, and the emergency department for `take`.
 */
export function callAs(s, action, p, actor) {
  if (actor.role === 'kiosk' && DISPENSING.has(action) && !('operator' in p)) {
    if (!s.staff?.length) {
      s.staff = seedStaff(pins);
      s.departments = seedDepartments();
    }
    let byActor = operators.get(s);
    if (!byActor) operators.set(s, (byActor = new Map()));
    const live = byActor.get(actor.id);
    if (!live || !s.sessions[live])
      byActor.set(actor.id, processRequest(s, 'staff-login', NURSE, actor, pins).operator);
    p = { ...p, operator: byActor.get(actor.id) };
    if (action === 'check' && Number(p.step) === 2 && !p.verifier) p.verifier = PHARMACIST;
    if (action === 'take' && !p.department) p.department = 'ER';
  }
  return processRequest(s, action, p, adminSession(s, actor), pins);
}
