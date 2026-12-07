import test from 'node:test';
import assert from 'node:assert/strict';
import { inventoryAnalytics } from '../public/analytics.mjs';
test('expiry buckets include all stock, available excludes held, unapproved and expired', () => {
  const d = {
    stock: [
      { expiry: '2026-12-06', quantity: 3, approved: true, status: 'active', productId: 'A' },
      {
        expiry: '2026-12-07',
        quantity: 4,
        approved: true,
        status: 'active',
        productId: 'A',
        lasa: true,
      },
      { expiry: '2026-12-20', quantity: 6, approved: true, status: 'held', productId: 'B' },
      { expiry: '2027-05-01', quantity: 5, approved: false, status: 'active', productId: 'C' },
    ],
    audit: [],
  };
  const r = inventoryAnalytics(d, '2026-12-07');
  assert.equal(r.total, 18);
  assert.equal(r.available, 4);
  assert.equal(r.expiring, 4);
  assert.equal(r.riskProducts, 1);
  assert.deepEqual(
    r.buckets.map(x => x.count),
    [3, 10, 0, 0, 5],
  );
  assert.equal(r.attention.length, 3);
});
test('recent events are counted only from supplied window and grouped by Riyadh date', () => {
  const r = inventoryAnalytics(
    {
      stock: [],
      audit: [
        { event: 'RECEIVE', quantity: 4, at: '2026-12-06T22:00:00Z' },
        { event: 'DISPENSE', quantity: 1, at: '2026-12-07T00:00:00Z' },
        { event: 'DISPENSE', quantity: 2, at: '2026-11-01T00:00:00Z' },
        { event: 'FEFO_BLOCK' },
        { event: 'CHECK_2' },
      ],
    },
    '2026-12-07',
  );
  assert.deepEqual(r.days[6], { date: '2026-12-07', received: 4, dispensed: 1 });
  assert.equal(r.fefo, 1);
  assert.equal(r.check2, 1);
});
