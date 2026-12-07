import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { makeStore } from '../postgres-store.mjs';
import { processRequest } from '../public/engine.mjs';
import { NURSE, PHARMACIST } from './helpers.mjs';
const url = process.env.TEST_DATABASE_URL;
/** Sign the demo pharmacist in as administrator; the session lives in the database. */
async function signIn(db) {
  const signin = { role: 'signin', id: 'web', location: 'MAIN', demo: true };
  const r = await db.transact(s => processRequest(s, 'admin-signin', PHARMACIST, signin, db.pins));
  return { role: 'admin', session: r.session, client: 'web', location: 'MAIN', demo: true };
}
test(
  'PostgreSQL schema, durable receipt, independent clients and concurrent final unit',
  { skip: !url },
  async () => {
    const scope = 'test-' + randomUUID(),
      a = makeStore({ connectionString: url, scope, demo: true }),
      b = makeStore({ connectionString: url, scope, demo: true });
    const actor = id => ({ role: 'kiosk', id, location: 'MAIN', demo: true }),
      operators = {},
      call = async (db, x, action, p) => {
        operators[x.id] ||= (
          await db.transact(s => processRequest(s, 'staff-login', NURSE, x, db.pins))
        ).operator;
        return db.transact(s =>
          processRequest(
            s,
            action,
            { department: 'ER', ...p, operator: operators[x.id] },
            x,
            db.pins,
          ),
        );
      };
    try {
      await Promise.all([a.initialize(), b.initialize()]);
      assert.equal((await a.health()).ok, true);
      await a.transact(s => {
        s.stock.find(x => x.id === 'NS-A').quantity = 1;
      });
      const [one, two] = await Promise.all([
        call(a, actor('one'), 'scan', { raw: 'DEMO-NS-A' }),
        call(b, actor('two'), 'scan', { raw: 'DEMO-NS-A' }),
      ]);
      const results = await Promise.allSettled([
        call(a, actor('one'), 'take', { session: one.session }),
        call(b, actor('two'), 'take', { session: two.session }),
      ]);
      assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
      assert.equal(results.find(r => r.status === 'rejected').reason.code, 'EMPTY');
      const i = results.findIndex(r => r.status === 'fulfilled'),
        winner = i === 0 ? one : two,
        who = actor(i === 0 ? 'one' : 'two');
      const again = await call(b, who, 'take', { session: winner.session });
      assert.deepEqual(again, results[i].value);
      const state = await b.transact(s => ({
        balance: s.stock.find(x => x.id === 'NS-A').quantity,
        count: s.audit.filter(x => x.event === 'DISPENSE').length,
      }));
      assert.deepEqual(state, { balance: 0, count: 1 });
    } finally {
      await Promise.all([a.close(), b.close()]);
    }
  },
);

test(
  'PostgreSQL keeps staff, departments and failed-PIN counts across refused requests',
  { skip: !url },
  async () => {
    const scope = 'test-' + randomUUID(),
      db = makeStore({ connectionString: url, scope, demo: true });
    const kiosk = { role: 'kiosk', id: 'station', location: 'MAIN', demo: true },
      call = (action, p, who = kiosk) =>
        db.transact(s => processRequest(s, action, p, who, db.pins));
    try {
      const admin = await signIn(db);
      assert.equal((await db.health()).schemaVersion, 3);
      const list = await call('list', {}, admin);
      assert.deepEqual(
        list.staff.map(x => x.id),
        ['DEMO-NURSE', 'DEMO-PHARM', 'DEMO-TECH'],
      );
      assert.equal(list.departments.length, 4);
      await assert.rejects(call('staff-login', { ...NURSE, pin: '0000' }), { code: 'PIN' });
      await assert.rejects(call('staff-login', { ...NURSE, pin: '0000' }), { code: 'PIN' });
      const failed = await db.transact(s => s.staff.find(x => x.id === 'DEMO-NURSE').failed);
      assert.equal(failed, 2, 'the refusal did not roll back the count');
      const stored = await db.transact(s => s.staff.find(x => x.id === 'DEMO-PHARM').pinHash);
      assert.match(stored, /^scrypt\$/);

      // Full independent double check on a high-alert item, persisted.
      const { operator } = await call('staff-login', NURSE);
      const r = await call('scan', { raw: 'DEMO-D10-A', operator });
      await call('check', { session: r.session, operator, step: 1 });
      await call('check', { session: r.session, operator, step: 2, verifier: PHARMACIST });
      const receipt = await call('take', { session: r.session, operator, department: 'ICU' });
      assert.equal(receipt.verifier, 'صيدلي تجريبي');
      const audit = await call('list', {}, admin);
      const d = audit.audit.find(a => a.event === 'DISPENSE');
      assert.equal(d.verifierId, 'DEMO-PHARM');
      assert.equal(d.departmentId, 'ICU');

      await call('department-save', { name: 'الأطفال' }, admin);
      const added = await call('staff-save', { name: 'سارة', role: 'nurse', pin: '2580' }, admin);
      const after = await call('list', {}, admin);
      assert.ok(after.departments.some(x => x.name === 'الأطفال'));
      assert.ok(after.staff.some(x => x.id === added.staff.id));
      assert.ok((await call('staff-login', { badge: added.staff.badge, pin: '2580' })).operator);
    } finally {
      await db.close();
    }
  },
);

test(
  'PostgreSQL: recalls, stocktake and reorder levels persist; reports read the whole period',
  { skip: !url },
  async () => {
    const scope = 'test-' + randomUUID(),
      db = makeStore({ connectionString: url, scope, demo: true });
    const kiosk = { role: 'kiosk', id: 'k', location: 'MAIN', demo: true };
    let admin;
    const run = (action, p, options) =>
      db.transact(s => processRequest(s, action, p, admin, db.pins), options);
    try {
      admin = await signIn(db);
      // Demo reorder levels are seeded.
      assert.deepEqual(
        (await run('list', {})).lowStock.map(x => x.productId),
        ['D10'],
      );
      await run('par-save', { productId: 'NS', min: 0 });
      await run('par-save', { productId: 'PARA', min: 3 });
      const par = await db.transact(s => s.par.map(x => x.productId + ':' + x.min).sort());
      assert.deepEqual(par, ['D10:10', 'D5:6', 'PARA:3']);

      await run('recall', { productId: 'NS', lot: 'DEMO-A', reason: 'إشعار المورد' });
      const op = (await db.transact(s => processRequest(s, 'staff-login', NURSE, kiosk, db.pins)))
        .operator;
      await assert.rejects(
        db.transact(s =>
          processRequest(s, 'scan', { raw: 'DEMO-NS-A', operator: op }, kiosk, db.pins),
        ),
        e => e.code === 'RECALLED',
      );
      await run('stocktake', {
        countedBy: 'سارة',
        reason: 'تالف',
        items: [{ batchId: 'D5-B', expected: 12, counted: 11 }],
      });
      // More than the latest 100 events: the report still sees the first ones.
      await db.transact(s => {
        for (let i = 0; i < 150; i++)
          s.audit.push({ id: randomUUID(), at: new Date().toISOString(), event: 'STAFF_LOGIN' });
      });
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
      const period = { from: day, to: day };
      const r = await run('report', period, { auditPeriod: period });
      assert.equal(r.recalls.length, 1);
      assert.equal(r.recallBlocks.length, 1, 'the refused scan was kept');
      assert.deepEqual(
        r.adjustments.map(a => [a.lot, a.variance]),
        [['DEMO-B', -1]],
      );
      assert.equal(r.truncated, false);
      const after = await db.transact(s => ({
        ns: s.stock.find(x => x.id === 'NS-A'),
        d5: s.stock.find(x => x.id === 'D5-B').quantity,
      }));
      assert.equal(after.ns.status, 'recalled');
      assert.equal(after.ns.recall.reason, 'إشعار المورد');
      assert.equal(after.d5, 11);
    } finally {
      await db.close();
    }
  },
);
