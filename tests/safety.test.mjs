import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, parseScan, normalizeGTIN, seedDemo } from '../public/core.mjs';
import { newState } from '../public/engine.mjs';
import { callAs, pins } from './helpers.mjs';
const actor = { role: 'kiosk', id: 'device', location: 'MAIN', demo: true };
const admin = { role: 'admin', id: 'admin', location: 'MAIN', demo: true };
const call = (s, a, p, who = actor) => callAs(s, a, p, who);
const code = 'DEMO-D10-A';
function getGTIN(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) n += Number(s[i]) * (i % 2 ? 1 : 3);
  return s + ((10 - (n % 10)) % 10);
}
const gtin = getGTIN('0001234567890');
test('normal medication only decrements after confirmation; repeat request is idempotent', () => {
  let s = newState(true, pins);
  let r = call(s, 'scan', { raw: 'DEMO-NS-A' });
  assert.equal(r.batch.quantity, 8);
  let a = call(s, 'take', { session: r.session });
  let b = call(s, 'take', { session: r.session });
  assert.deepEqual(a, b);
  assert.equal(a.remaining, 7);
  assert.equal(s.audit.filter(x => x.event === 'DISPENSE').length, 1);
});
test('both red steps are mandatory and ordered; retry is idempotent', () => {
  let s = newState(true, pins),
    r = call(s, 'scan', { raw: code });
  assert.equal(r.required, 2);
  assert.throws(() => call(s, 'take', { session: r.session }), /أكمل/);
  assert.throws(() => call(s, 'check', { session: r.session, step: 2 }), /بالترتيب/);
  call(s, 'check', { session: r.session, step: 1 });
  call(s, 'check', { session: r.session, step: 1 });
  assert.throws(() => call(s, 'take', { session: r.session }));
  call(s, 'check', { session: r.session, step: 2 });
  assert.equal(call(s, 'take', { session: r.session }).remaining, 7);
});
test('FEFO blocks newer batch and points to earlier one', () => {
  let s = newState(true, pins);
  let r = call(s, 'scan', { raw: 'DEMO-D5-B' });
  assert.equal(r.earlier.id, 'D5-A');
  assert.equal(r.session, null);
  assert.equal(s.stock.find(x => x.id === 'D5-B').quantity, 12);
});
test('reject expired, recalled, unapproved, empty, unknown', () => {
  for (let [k, v, code] of [
    ['expiry', '2000-01-01', 'EXPIRED'],
    ['status', 'recalled', 'RECALLED'],
    ['status', 'held', 'BLOCKED'],
    ['approved', false, 'UNAPPROVED'],
    ['quantity', 0, 'EMPTY'],
  ]) {
    let s = newState(true, pins);
    s.stock.find(x => x.id === 'NS-A')[k] = v;
    assert.throws(
      () => call(s, 'scan', { raw: 'DEMO-NS-A' }),
      e => e.code === code,
    );
  }
  assert.throws(
    () => call(newState(true, pins), 'scan', { raw: 'not found' }),
    e => e.code === 'UNKNOWN',
  );
});
test('GS1 FNC1 and parenthesized forms, reject GTIN-only for batch', () => {
  assert.equal(normalizeGTIN(gtin), gtin);
  let raw = `]d201${gtin}1730120010LOT1\x1d21SER1`;
  let a = parseScan(raw);
  assert.deepEqual(a, { kind: 'gs1', gtin, expiry: '2030-12-31', lot: 'LOT1', serial: 'SER1' });
  assert.deepEqual(parseScan(`(01)${gtin}(17)301200(10)LOT1(21)SER1`), a);
  let s = newState(false);
  s.stock.push({ ...seedDemo()[0], gtin, lot: 'LOT1', expiry: '2030-12-31' });
  assert.throws(
    () => evaluate(s.stock, gtin),
    e => e.code === 'BATCH_REQUIRED',
  );
  let r = call(s, 'scan', { raw });
  call(s, 'take', { session: r.session });
  assert.throws(
    () => call(s, 'scan', { raw }),
    e => e.code === 'DUPLICATE',
  );
});
test('recheck stale scan after an earlier batch appears or metadata changes', () => {
  let s = newState(true, pins),
    old = s.stock.find(b => b.id === 'D5-A');
  old.quantity = 0;
  let r = call(s, 'scan', { raw: 'DEMO-D5-B' });
  old.quantity = 1;
  assert.throws(
    () => call(s, 'take', { session: r.session }),
    e => e.code === 'FEFO',
  );
  let s2 = newState(true, pins),
    r2 = call(s2, 'scan', { raw: 'DEMO-NS-A' });
  s2.stock.find(b => b.id === 'NS-A').highAlert = true;
  assert.throws(
    () => call(s2, 'take', { session: r2.session }),
    e => e.code === 'CHANGED',
  );
});
test('one remaining unit cannot be dispensed twice', () => {
  let s = newState(true, pins);
  s.stock.find(b => b.id === 'NS-A').quantity = 1;
  let a = call(s, 'scan', { raw: 'DEMO-NS-A' }),
    b = call(s, 'scan', { raw: 'DEMO-NS-A' });
  assert.equal(call(s, 'take', { session: a.session }).remaining, 0);
  assert.throws(
    () => call(s, 'take', { session: b.session }),
    e => e.code === 'EMPTY',
  );
});
test('admin inventory approval and restricted operations', () => {
  let s = newState(false),
    p = {
      productId: 'DEMO1',
      name: 'Example',
      nameAr: 'مثال',
      strength: '1 mg',
      form: 'test',
      lot: 'L1',
      expiry: '2030-12-31',
      code: 'MN-DEMO1',
      shelf: 'A1',
      quantity: 4,
      approved: false,
    };
  assert.throws(
    () => call(s, 'save', p),
    e => e.code === 'AUTH',
  );
  let b = call(s, 'save', p, admin).batch;
  assert.throws(
    () => call(s, 'scan', { raw: b.code }),
    e => e.code === 'UNAPPROVED',
  );
  call(s, 'save', { ...p, id: b.id, approved: true }, admin);
  assert.equal(call(s, 'scan', { raw: b.code }).batch.quantity, 4);
});
test('cancellation and device session binding', () => {
  let s = newState(true, pins),
    r = call(s, 'scan', { raw: code });
  assert.throws(
    () => call(s, 'take', { session: r.session }, { ...actor, id: 'other' }),
    e => e.code === 'SESSION',
  );
  call(s, 'cancel', { session: r.session });
  assert.throws(
    () => call(s, 'check', { session: r.session, step: 1 }),
    e => e.code === 'SESSION',
  );
});
