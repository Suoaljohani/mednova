import test from 'node:test';
import assert from 'node:assert/strict';
import { newState, processRequest } from '../public/engine.mjs';
import { validPin, MAX_PIN_FAILURES, OPERATOR_IDLE_MS } from '../public/staff.mjs';
import { serverPins } from '../src/pin.mjs';
import { pins, NURSE, PHARMACIST, TECHNICIAN } from './helpers.mjs';

const kiosk = { role: 'kiosk', id: 'station-1', location: 'MAIN', demo: true };
const admin = { role: 'admin', id: 'admin', location: 'MAIN', demo: true };
const call = (s, action, p = {}, who = kiosk) => processRequest(s, action, p, who, pins);
const refused = code => e => e.code === code;
const login = (s, who = NURSE, station = kiosk) => call(s, 'staff-login', who, station).operator;

test('server PINs use salted scrypt and reject foreign formats', () => {
  const a = serverPins.hashPin('2468'),
    b = serverPins.hashPin('2468');
  assert.match(a, /^scrypt\$16384\$/);
  assert.notEqual(a, b, 'salted');
  assert.equal(serverPins.verifyPin('2468', a), true);
  assert.equal(serverPins.verifyPin('2469', a), false);
  assert.equal(serverPins.verifyPin('2468', 'test$2468'), false);
  assert.equal(serverPins.verifyPin('2468', ''), false);
});

test('PIN rules: 4-8 digits, no repeated digit, no straight run', () => {
  for (const ok of ['2468', '1357', '90241', '12345670']) assert.equal(validPin(ok), true, ok);
  for (const bad of ['123', '123456789', '12a4', '1111', '1234', '4321', '7890', '0987', ''])
    assert.equal(validPin(bad), false, bad);
});

test('sign-in returns an operator session and public staff data only', () => {
  const s = newState(true, pins);
  const r = call(s, 'staff-login', NURSE);
  assert.equal(r.staff.name, 'ممرضة تجريبية');
  assert.equal(r.staff.pinHash, undefined);
  assert.equal(r.idleMinutes, OPERATOR_IDLE_MS / 60000);
  assert.deepEqual(
    r.departments.map(d => d.id),
    ['ER', 'ICU', 'MED', 'SURG'],
  );
  assert.equal(s.audit.at(-1).event, 'STAFF_LOGIN');
  assert.throws(() => call(s, 'staff-login', { ...NURSE, pin: '1111' }), refused('PIN'));
  assert.throws(
    () => call(s, 'staff-login', { badge: 'MNS-NOBODY', pin: '2468' }),
    refused('AUTH'),
  );
  assert.throws(() => call(s, 'staff-login', NURSE, admin), refused('AUTH'));
  // Badge text from a scanner may arrive in lower case.
  assert.ok(call(s, 'staff-login', { ...NURSE, badge: 'mns-demo-nurse' }).operator);
});

test('wrong PINs are kept even though the request is refused, then the badge locks', () => {
  const s = newState(true, pins);
  for (let i = 1; i < MAX_PIN_FAILURES; i++) {
    assert.throws(
      () => call(s, 'staff-login', { ...NURSE, pin: '0000' }),
      e => e.code === 'PIN' && e.persist === true,
    );
    assert.equal(s.staff.find(x => x.id === 'DEMO-NURSE').failed, i);
  }
  assert.throws(() => call(s, 'staff-login', { ...NURSE, pin: '0000' }), refused('LOCKED'));
  assert.throws(() => call(s, 'staff-login', NURSE), refused('LOCKED'), 'even the right PIN');
  assert.ok(s.audit.some(a => a.event === 'STAFF_LOCKED'));
  // An administrator resetting the PIN clears the lock.
  const nurse = s.staff.find(x => x.id === 'DEMO-NURSE');
  call(s, 'staff-save', { ...nurse, pin: '8642' }, admin);
  assert.ok(call(s, 'staff-login', { ...NURSE, pin: '8642' }).operator);
});

test('a correct PIN resets the failure count', () => {
  const s = newState(true, pins);
  assert.throws(() => call(s, 'staff-login', { ...NURSE, pin: '0000' }));
  login(s);
  assert.equal(s.staff.find(x => x.id === 'DEMO-NURSE').failed, 0);
});

test('dispensing needs a live operator session for this station', () => {
  const s = newState(true, pins);
  assert.throws(() => call(s, 'scan', { raw: 'DEMO-NS-A' }), refused('OPERATOR'));
  const op = login(s);
  assert.throws(
    () => call(s, 'scan', { raw: 'DEMO-NS-A', operator: op }, { ...kiosk, id: 'station-2' }),
    refused('OPERATOR'),
    'token from another station',
  );
  const r = call(s, 'scan', { raw: 'DEMO-NS-A', operator: op });
  assert.equal(r.batch.id, 'NS-A');
  assert.equal(r.departments.length, 4);
  s.sessions[op].until = Date.now() - 1;
  assert.throws(() => call(s, 'take', { session: r.session, operator: op }), refused('OPERATOR'));
  // Signing in again replaces the previous operator at the station.
  const first = login(s),
    second = login(s, PHARMACIST);
  assert.equal(s.sessions[first], undefined);
  assert.ok(call(s, 'scan', { raw: 'DEMO-NS-A', operator: second }).session);
  call(s, 'staff-logout', { operator: second });
  assert.throws(() => call(s, 'scan', { raw: 'DEMO-NS-A', operator: second }), refused('OPERATOR'));
});

test('a dispensing session cannot be continued by a different operator', () => {
  const s = newState(true, pins);
  const nurse = login(s);
  const r = call(s, 'scan', { raw: 'DEMO-NS-A', operator: nurse });
  const pharmacist = login(s, PHARMACIST);
  assert.throws(
    () => call(s, 'take', { session: r.session, operator: pharmacist, department: 'ER' }),
    refused('SESSION'),
  );
  // An operator token is not a dispensing session.
  assert.throws(
    () => call(s, 'take', { session: pharmacist, operator: pharmacist, department: 'ER' }),
    refused('SESSION'),
  );
});

test('the second check needs a different, authorised verifier with a valid PIN', () => {
  const s = newState(true, pins);
  const op = login(s);
  const r = call(s, 'scan', { raw: 'DEMO-D10-A', operator: op });
  const step = (n, verifier) =>
    call(s, 'check', { session: r.session, operator: op, step: n, verifier });
  step(1);
  assert.throws(() => step(2), refused('AUTH'), 'no verifier');
  assert.throws(() => step(2, NURSE), refused('VERIFIER'), 'operator cannot verify themself');
  assert.throws(() => step(2, TECHNICIAN), refused('VERIFIER'), 'not authorised to verify');
  assert.throws(() => step(2, { ...PHARMACIST, pin: '0000' }), refused('PIN'));
  assert.equal(s.staff.find(x => x.id === 'DEMO-PHARM').failed, 1);
  const ok = step(2, PHARMACIST);
  assert.deepEqual(ok, { step: 2, verifier: { id: 'DEMO-PHARM', name: 'صيدلي تجريبي' } });
  assert.equal(s.audit.at(-1).event, 'CHECK_2');
  assert.equal(s.audit.at(-1).staffId, 'DEMO-PHARM');
  const receipt = call(s, 'take', { session: r.session, operator: op, department: 'ICU' });
  assert.equal(receipt.verifier, 'صيدلي تجريبي');
  assert.equal(receipt.operator, 'ممرضة تجريبية');
  assert.equal(receipt.department, 'العناية المركزة');
});

test('take requires an active receiving department and records who and where', () => {
  const s = newState(true, pins);
  const op = login(s);
  const r = call(s, 'scan', { raw: 'DEMO-NS-A', operator: op });
  const take = department => call(s, 'take', { session: r.session, operator: op, department });
  assert.throws(() => take(), refused('DEPARTMENT'));
  assert.throws(() => take('NOPE'), refused('DEPARTMENT'));
  call(s, 'department-save', { id: 'MED', name: 'الباطنة', active: false }, admin);
  assert.throws(() => take('MED'), refused('DEPARTMENT'), 'inactive department');
  assert.equal(s.stock.find(b => b.id === 'NS-A').quantity, 8, 'nothing taken yet');
  const receipt = take('ER');
  assert.equal(receipt.remaining, 7);
  assert.deepEqual(take('SURG'), receipt, 'a retry returns the same receipt');
  const d = s.audit.find(a => a.event === 'DISPENSE');
  assert.equal(d.staffId, 'DEMO-NURSE');
  assert.equal(d.staffName, 'ممرضة تجريبية');
  assert.equal(d.verifierId, null);
  assert.equal(d.departmentId, 'ER');
  assert.equal(d.departmentName, 'الطوارئ');
});

test('admin manages staff and departments; kiosks cannot', () => {
  const s = newState(false, pins);
  const p = { name: 'سارة', role: 'nurse', canVerify: true, pin: '2580' };
  assert.throws(() => call(s, 'staff-save', p), refused('AUTH'));
  const added = call(s, 'staff-save', p, admin).staff;
  assert.match(added.badge, /^MNS-[0-9A-F]{8}$/);
  assert.equal(added.pinHash, undefined);
  assert.equal(s.staff[0].pinHash, 'test$2580');
  assert.throws(() => call(s, 'staff-save', { ...p, pin: '1234' }, admin), refused('INVALID'));
  assert.throws(() => call(s, 'staff-save', { ...p, pin: '' }, admin), refused('INVALID'));
  assert.throws(() => call(s, 'staff-save', { ...p, role: 'boss' }, admin), refused('INVALID'));
  assert.throws(
    () => call(s, 'staff-save', { ...p, badge: added.badge }, admin),
    refused('DUPLICATE'),
  );
  // Editing without a PIN keeps the existing one.
  call(s, 'staff-save', { ...added, name: 'سارة أحمد', pin: '' }, admin);
  assert.equal(s.staff[0].pinHash, 'test$2580');
  assert.equal(s.staff[0].name, 'سارة أحمد');
  const log = s.audit.at(-1);
  assert.equal(log.event, 'STAFF_UPDATE');
  assert.equal(JSON.stringify(log).includes('test$'), false, 'no PIN hash in the audit');

  call(s, 'department-save', { name: 'الأطفال' }, admin);
  assert.throws(() => call(s, 'department-save', { name: 'الأطفال' }, admin), refused('DUPLICATE'));
  const list = call(s, 'list', {}, admin);
  assert.equal(list.staff[0].name, 'سارة أحمد');
  assert.equal(JSON.stringify(list).includes('test$'), false, 'no PIN hash in list');
  assert.equal(list.departments[0].name, 'الأطفال');
});

test('deactivating staff ends their station session at once', () => {
  const s = newState(true, pins);
  const op = login(s);
  const nurse = s.staff.find(x => x.id === 'DEMO-NURSE');
  call(s, 'staff-save', { ...nurse, active: false }, admin);
  assert.throws(() => call(s, 'scan', { raw: 'DEMO-NS-A', operator: op }), refused('OPERATOR'));
  assert.throws(() => call(s, 'staff-login', NURSE), refused('AUTH'));
});
