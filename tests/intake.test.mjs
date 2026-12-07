import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { newState, processRequest } from '../public/engine.mjs';
import { adminSession, pins } from './helpers.mjs';
const admin = { id: 'admin', role: 'admin', location: 'MAIN', demo: true },
  kiosk = { ...admin, role: 'kiosk' };
function checkdigit(s) {
  let sum = 0;
  for (let i = 0; i < s.length; i++) sum += Number(s[i]) * (i % 2 ? 1 : 3);
  return s + ((10 - (sum % 10)) % 10);
}
const g = checkdigit('0001234567890'),
  raw = (lot = 'LOT1', serial = 'S1') =>
    '(01)' + g + '(17)301231(10)' + lot + (serial ? '(21)' + serial : '');
const details = {
  nameAr: 'دواء اختبار',
  name: 'Test medicine',
  strength: '10 mg',
  form: 'tablet',
  shelf: 'A1',
  lasa: true,
  highAlert: false,
  approved: true,
  reviewed: true,
};
const call = (s, a, p, x = admin) => processRequest(s, a, p, adminSession(s, x)),
  receive = (s, r = raw(), d = details, q = 1, id = randomUUID()) =>
    call(s, 'receive', { raw: r, details: d, quantity: q, requestId: id });
test('unknown GS1 extracts expiry lot and GTIN, then creates approved record', () => {
  let s = newState(false),
    v = call(s, 'intake-lookup', { raw: raw() });
  assert.equal(v.kind, 'new');
  assert.equal(v.scan.expiry, '2030-12-31');
  assert.equal(v.scan.lot, 'LOT1');
  let r = receive(s);
  assert.equal(r.remaining, 1);
  assert.equal(s.stock[0].gtin, g);
  assert.equal(s.stock[0].lasa, true);
});
test('known GTIN new lot reuses product metadata and defaults to unapproved', () => {
  let s = newState(false);
  receive(s);
  let v = call(s, 'intake-lookup', { raw: raw('LOT2', 'S2') });
  assert.equal(v.kind, 'product');
  assert.equal(v.fields.name, details.name);
  let r = receive(s, raw('LOT2', 'S2'), { shelf: 'A2', name: 'wrong', lasa: false });
  assert.equal(r.approved, false);
  assert.equal(s.stock[1].name, details.name);
  assert.equal(s.stock[1].lasa, true);
});
test('existing batch increments, repeated request returns same receipt, serial duplicate blocked', () => {
  let s = newState(false);
  receive(s);
  let id = randomUUID(),
    a = receive(s, raw('LOT1', 'S2'), {}, 1, id),
    b = receive(s, raw('LOT1', 'S2'), {}, 1, id);
  assert.deepEqual(a, b);
  assert.equal(s.stock[0].quantity, 2);
  assert.throws(
    () => receive(s, raw('LOT1', 'S2'), {}),
    e => e.code === 'DUPLICATE',
  );
});
test('GTIN alone needs manually verified lot and expiry, then increments rather than overwrites', () => {
  let s = newState(false);
  receive(s);
  let r = receive(s, g, { lot: 'LOT1', expiry: '2030-12-31' }, 3);
  assert.equal(r.remaining, 4);
  assert.equal(s.stock.length, 1);
});
test('serialized pack is exactly one and unauthorized actors cannot receive', () => {
  let s = newState(false);
  assert.throws(
    () => receive(s, raw(), details, 2),
    e => e.code === 'INVALID',
  );
  assert.throws(
    () => call(s, 'intake-lookup', { raw: raw() }, kiosk),
    e => e.code === 'AUTH',
  );
  assert.throws(
    () => call(s, 'receive', { raw: raw() }, kiosk),
    e => e.code === 'AUTH',
  );
});
test('internal known batch adds quantity; expired or held refuses receipt', () => {
  let s = newState(true, pins),
    r = receive(s, 'DEMO-NS-A', {}, 3);
  assert.equal(r.remaining, 11);
  s.stock.find(x => x.id === 'NS-A').status = 'held';
  assert.throws(
    () => receive(s, 'DEMO-NS-A', {}, 1),
    e => e.code === 'BLOCKED',
  );
});
test('approval needs explicit review; unknown or partial metadata is never guessed', () => {
  let s = newState(false);
  assert.throws(
    () => receive(s, raw(), { ...details, reviewed: false }),
    e => e.code === 'INVALID',
  );
  assert.throws(
    () => receive(s, g, details),
    e => e.code === 'INVALID',
  );
});
