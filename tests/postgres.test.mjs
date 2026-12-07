import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { makeStore } from '../postgres-store.mjs';
import { processRequest } from '../public/engine.mjs';
const url = process.env.TEST_DATABASE_URL;
test(
  'PostgreSQL schema, durable receipt, independent clients and concurrent final unit',
  { skip: !url },
  async () => {
    const scope = 'test-' + randomUUID(),
      a = makeStore({ connectionString: url, scope, demo: true }),
      b = makeStore({ connectionString: url, scope, demo: true });
    const actor = id => ({ role: 'kiosk', id, location: 'MAIN', demo: true }),
      call = (db, x, action, p) => db.transact(s => processRequest(s, action, p, x));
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
