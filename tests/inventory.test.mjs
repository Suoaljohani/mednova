import test from 'node:test';
import assert from 'node:assert/strict';
import { processRequest } from '../public/engine.mjs';
import { fixtureState } from './fixtures.mjs';
import { today } from '../public/core.mjs';
import { dayOf, lowStock } from '../public/inventory.mjs';
import { PHARMACIST, adminSession, callAs, pins } from './helpers.mjs';

const kiosk = { role: 'kiosk', id: 'station-1', location: 'MAIN' };
const admin = { role: 'admin', id: 'admin', location: 'MAIN' };
const run = (s, action, p = {}) => processRequest(s, action, p, adminSession(s, admin), pins);
const station = (s, action, p = {}) => callAs(s, action, p, kiosk);
const refused = code => e => e.code === code;
const qty = (s, id) => s.stock.find(b => b.id === id).quantity;

function dispense(s, raw) {
  const r = station(s, 'scan', { raw });
  for (let step = 1; step <= r.required; step++) station(s, 'check', { session: r.session, step });
  return station(s, 'take', { session: r.session });
}

test('inventory actions are for administrators only', () => {
  const s = fixtureState(pins);
  for (const action of ['par-save', 'recall', 'recall-lift', 'stocktake', 'report'])
    assert.throws(() => station(s, action, {}), refused('AUTH'), action);
});

test('recall blocks every batch of the lot, logs attempted use, and lifts to held', () => {
  const s = fixtureState(pins);
  assert.throws(() => run(s, 'recall', { productId: 'NS', lot: 'LOT-A' }), refused('INVALID'));
  assert.throws(
    () => run(s, 'recall', { productId: 'NS', lot: 'NOPE', reason: 'Supplier notice' }),
    refused('UNKNOWN'),
  );
  // A dispense started before the recall cannot be completed after it.
  const open = station(s, 'scan', { raw: 'MN-NS-A' });
  const r = run(s, 'recall', {
    productId: 'NS',
    lot: 'LOT-A',
    reason: 'تلوث محتمل',
    reference: 'SFDA-123',
  });
  assert.deepEqual(r, { recalled: 1, quantity: 8 });
  const b = s.stock.find(x => x.id === 'NS-A');
  assert.equal(b.status, 'recalled');
  assert.equal(b.recall.previousStatus, 'active');
  assert.throws(() => station(s, 'take', { session: open.session }), refused('RECALLED'));
  assert.throws(
    () => station(s, 'scan', { raw: 'MN-NS-A' }),
    e => e.code === 'RECALLED' && /تلوث محتمل/.test(e.message) && e.persist === true,
  );
  const block = s.audit.findLast(a => a.event === 'RECALL_BLOCK');
  assert.equal(block.lot, 'LOT-A');
  assert.equal(block.staffName, 'ممرضة تجريبية');
  assert.throws(
    () => run(s, 'recall', { productId: 'NS', lot: 'LOT-A', reason: 'again' }),
    refused('INVALID'),
    'already recalled',
  );
  // The batch form cannot quietly undo or start a recall.
  assert.throws(() => run(s, 'save', { ...b, status: 'active' }), refused('RECALLED'));
  const d5 = s.stock.find(x => x.id === 'D5-A');
  assert.throws(() => run(s, 'save', { ...d5, status: 'recalled' }), refused('RECALLED'));
  // Editing a recalled batch keeps the recall details.
  run(s, 'save', { ...b, shelf: 'رف الحجر' });
  assert.equal(s.stock.find(x => x.id === 'NS-A').recall.reason, 'تلوث محتمل');

  assert.throws(() => run(s, 'recall-lift', { productId: 'NS', lot: 'LOT-A' }), refused('INVALID'));
  assert.deepEqual(
    run(s, 'recall-lift', { productId: 'NS', lot: 'LOT-A', reason: 'إشعار المورد بالإلغاء' }),
    { lifted: 1 },
  );
  const lifted = s.stock.find(x => x.id === 'NS-A');
  assert.equal(lifted.status, 'held', 'held for pharmacy review, not straight back to active');
  assert.equal(lifted.recall, undefined);
  assert.equal(lifted.recallLifted.reason, 'تلوث محتمل');
  assert.throws(() => station(s, 'scan', { raw: 'MN-NS-A' }), refused('BLOCKED'));
});

test('stocktake adjusts counted batches, needs a reason for differences, refuses moved stock', () => {
  const s = fixtureState(pins);
  const line = (batchId, counted) => ({ batchId, expected: qty(s, batchId), counted });
  assert.throws(
    () => run(s, 'stocktake', { items: [line('NS-A', 8)] }),
    refused('INVALID'),
    'who counted',
  );
  assert.throws(
    () => run(s, 'stocktake', { countedBy: 'سارة', items: [line('NS-A', 6)] }),
    refused('INVALID'),
    'difference without reason',
  );
  assert.throws(
    () => run(s, 'stocktake', { countedBy: 'سارة', items: [line('NS-A', 8), line('NS-A', 8)] }),
    refused('INVALID'),
    'duplicate line',
  );
  assert.throws(
    () => run(s, 'stocktake', { countedBy: 'سارة', items: [line('NS-A', -1)] }),
    refused('INVALID'),
  );
  // Stock moved between reading the screen and saving: that line must be counted again.
  const stale = line('NS-A', 8);
  dispense(s, 'MN-NS-A');
  assert.throws(
    () => run(s, 'stocktake', { countedBy: 'سارة', reason: 'x', items: [stale] }),
    refused('CHANGED'),
  );
  assert.equal(qty(s, 'NS-A'), 7, 'nothing applied');

  const r = run(s, 'stocktake', {
    countedBy: 'سارة',
    reason: 'عبوة تالفة',
    items: [line('NS-A', 6), line('D5-B', 12), line('D10-A', 9)],
  });
  assert.equal(r.lines, 3);
  assert.equal(r.adjusted, 2);
  assert.equal(r.net, 0);
  assert.equal(qty(s, 'NS-A'), 6);
  assert.equal(qty(s, 'D10-A'), 9);
  const counts = s.audit.filter(a => a.event === 'STOCK_COUNT');
  assert.deepEqual(
    counts.map(a => [a.lot, a.expected, a.counted, a.variance, a.countedBy]),
    [
      ['LOT-A', 7, 6, -1, 'سارة'],
      ['LOT-A', 8, 9, 1, 'سارة'],
    ],
  );
  assert.equal(s.audit.at(-1).event, 'STOCKTAKE');
  // A count with no differences needs no reason.
  assert.equal(run(s, 'stocktake', { countedBy: 'سارة', items: [line('NS-A', 6)] }).adjusted, 0);
});

test('reorder levels: low stock list and a note on the dispense receipt', () => {
  const s = fixtureState(pins);
  // Demo: dextrose 10% has 8 packs against a level of 10.
  assert.deepEqual(
    lowStock(s).map(x => [x.productId, x.available, x.min]),
    [['D10', 8, 10]],
  );
  assert.throws(() => run(s, 'par-save', { productId: 'NOPE', min: 3 }), refused('UNKNOWN'));
  assert.throws(() => run(s, 'par-save', { productId: 'NS', min: 2.5 }), refused('INVALID'));
  assert.deepEqual(run(s, 'par-save', { productId: 'NS', min: 7 }).par, {
    productId: 'NS',
    location: 'MAIN',
    min: 7,
  });
  const first = dispense(s, 'MN-NS-A');
  assert.deepEqual(first.low, { available: 7, min: 7 }, 'at the level counts as low');
  assert.equal(dispense(s, 'MN-D5-A').low, null, 'above its level');
  // Held, recalled and expired packs are not available.
  s.stock.find(b => b.id === 'D5-B').status = 'held';
  assert.equal(
    lowStock(s).some(x => x.productId === 'D5'),
    false,
    '7 available, level 6',
  );
  assert.deepEqual(dispense(s, 'MN-D5-A').low, { available: 6, min: 6 }, 'held not counted');
  run(s, 'par-save', { productId: 'NS', min: 0 });
  assert.equal(
    s.par.some(x => x.productId === 'NS'),
    false,
    'zero removes the level',
  );
  assert.equal(s.audit.at(-1).event, 'PAR_SET');
  const list = run(s, 'list');
  assert.ok(Array.isArray(list.par) && Array.isArray(list.lowStock));
});

test('period report: dispensing by department, staff and medicine; counts; recalls', () => {
  const s = fixtureState(pins);
  dispense(s, 'MN-NS-A');
  dispense(s, 'MN-D10-A');
  dispense(s, 'MN-D10-A');
  run(s, 'stocktake', {
    countedBy: 'سارة',
    reason: 'تالف',
    items: [{ batchId: 'PARA-A', expected: 8, counted: 7 }],
  });
  run(s, 'recall', { productId: 'NS', lot: 'LOT-A', reason: 'إشعار المورد' });
  assert.throws(() => station(s, 'scan', { raw: 'MN-NS-A' }), refused('RECALLED'));
  station(s, 'scan', { raw: 'MN-D5-B' });
  // An event outside the period is left out.
  s.audit.push({ id: 'old', at: '2020-01-01T08:00:00Z', event: 'DISPENSE', lot: 'OLD' });

  const day = today();
  const r = run(s, 'report', { from: day, to: day });
  assert.equal(r.dispensed, 3);
  assert.deepEqual(r.byDepartment, [{ name: 'الطوارئ', count: 3 }]);
  assert.deepEqual(r.byProduct, [
    { name: 'ديكستروز 10%', count: 2 },
    { name: 'كلوريد الصوديوم 0.9%', count: 1 },
  ]);
  assert.deepEqual(
    r.byStaff.map(x => [x.name, x.dispensed, x.verified]),
    [
      ['ممرضة تجريبية', 3, 0],
      ['صيدلي تجريبي', 0, 2],
    ],
  );
  assert.equal(r.dispenseRows.length, 3);
  assert.equal(r.dispenseRows[1].verifier, 'صيدلي تجريبي');
  assert.equal(r.counts, 1);
  assert.deepEqual(
    r.adjustments.map(a => [a.name, a.variance, a.reason]),
    [['باراسيتامول', -1, 'تالف']],
  );
  assert.equal(r.recalls.length, 1);
  assert.equal(r.recalls[0].quantity, 7);
  assert.equal(r.recallBlocks.length, 1);
  assert.equal(r.fefoBlocks, 1);
  assert.deepEqual(
    r.quarantined.map(x => [x.lot, x.quantity]),
    [['LOT-A', 7]],
  );
  assert.ok(r.lowStock.some(x => x.productId === 'D10'));
  assert.ok(r.expiring.every(x => x.quantity > 0));

  assert.equal(run(s, 'report', { from: '2020-01-01', to: '2020-01-01' }).dispensed, 1);
  for (const bad of [{}, { from: day, to: '2000-01-01' }, { from: '2020-01-01', to: day }])
    assert.throws(() => run(s, 'report', bad), refused('INVALID'));
});

test('an open station dispenses with no sign-in; reports name the station', () => {
  const s = fixtureState(pins);
  const { station: st } = run(s, 'station-enroll', { name: 'الطوارئ ١' });
  assert.equal(st.signIn, false);
  const open = { role: 'kiosk', id: st.id, station: st.id, location: 'MAIN' };
  const call = (action, p = {}) => processRequest(s, action, p, open, pins);
  const r = call('scan', { raw: 'MN-NS-A' });
  for (let step = 1; step <= r.required; step++) call('check', { session: r.session, step });
  const receipt = call('take', { session: r.session, department: 'ER' });
  assert.deepEqual([receipt.operator, receipt.station], [null, 'الطوارئ ١']);
  // High Alert still needs an independent second person, with their own badge and PIN.
  const ha = call('scan', { raw: 'MN-D10-A' });
  assert.equal(ha.required, 2);
  call('check', { session: ha.session, step: 1 });
  assert.throws(() => call('check', { session: ha.session, step: 2 }), refused('AUTH'));
  assert.throws(() => call('take', { session: ha.session, department: 'ER' }), refused('CHECK'));
  call('check', { session: ha.session, step: 2, verifier: PHARMACIST });
  assert.equal(call('take', { session: ha.session, department: 'ER' }).verifier, 'صيدلي تجريبي');
  assert.ok(s.audit.filter(a => a.actor === st.id).every(a => a.stationName === 'الطوارئ ١'));

  const day = today();
  const report = run(s, 'report', { from: day, to: day });
  assert.deepEqual(
    report.byStaff.map(x => [x.name, x.dispensed]),
    [
      ['محطة الطوارئ ١', 2],
      ['صيدلي تجريبي', 0],
    ],
  );
  assert.equal(report.dispenseRows[0].operator, 'محطة الطوارئ ١');
});

test('report days follow Riyadh time', () => {
  assert.equal(dayOf('2026-03-01T21:30:00Z'), '2026-03-02');
  assert.equal(dayOf('2026-03-01T20:59:00Z'), '2026-03-01');
  assert.equal(dayOf('not a date'), '');
});
