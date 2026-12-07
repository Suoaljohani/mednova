// HTTP-layer tests: routing, authorization, origin checks and headers.
// Uses in-memory fakes for the stores, so no database is needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.mjs';
import { createHandler } from '../src/handler.mjs';
import { makeTokens } from '../src/auth.mjs';
import { newState } from '../public/engine.mjs';
import { pins, NURSE, PHARMACIST } from './helpers.mjs';

const root = fileURLToPath(new URL('../public/', import.meta.url));
const LIVE_ENV = {
  MEDNOVA_MODE: 'live',
  MEDNOVA_ORIGIN: 'https://mednova.example.internal',
  MEDNOVA_SESSION_SECRET: 's'.repeat(32),
  MEDNOVA_ADMIN_KEY: 'a'.repeat(24),
  MEDNOVA_DEVICE_KEY: 'd'.repeat(24),
};

function fakeStore({ healthy = true } = {}) {
  const state = newState(true, pins);
  return {
    state,
    health: async () => {
      if (!healthy) throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' });
      return { ok: true, database: 'postgresql', schemaVersion: 2 };
    },
    transact: async fn => fn(state),
  };
}
const fakeAssets = {
  health: async () => true,
  match: async () => null,
  image: async () => null,
  list: async () => ({ items: [] }),
  lookup: async () => ({}),
  save: async () => ({ ok: true }),
  review: async () => ({ ok: true }),
  preview: async () => ({}),
};

async function start(t, env = {}, opts = {}) {
  const config = loadConfig(env);
  const store = opts.store || fakeStore();
  const server = createServer(createHandler({ config, store, assetStore: fakeAssets, root, pins }));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (action, body = {}, headers = {}) =>
    fetch(`${base}/api/${action}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  return { base, post, store, config };
}

test('config: live mode demands strong distinct secrets, HTTPS origin and no Vercel', () => {
  assert.equal(loadConfig({}).mode, 'demo');
  assert.equal(loadConfig({}).scope, 'demo-local');
  assert.equal(loadConfig(LIVE_ENV).scope, 'live-local');
  assert.throws(() => loadConfig({ ...LIVE_ENV, MEDNOVA_ADMIN_KEY: 'short' }), /strong secrets/);
  assert.throws(
    () => loadConfig({ ...LIVE_ENV, MEDNOVA_DEVICE_KEY: LIVE_ENV.MEDNOVA_ADMIN_KEY }),
    /strong secrets/,
  );
  assert.throws(
    () => loadConfig({ ...LIVE_ENV, MEDNOVA_ORIGIN: 'http://insecure.example' }),
    /HTTPS/,
  );
  assert.throws(() => loadConfig({ ...LIVE_ENV, VERCEL: '1' }), /Vercel/);
  assert.equal(loadConfig({ MEDNOVA_ASSET_KEY: 'k'.repeat(31) }).assetConfigured, false);
  assert.equal(loadConfig({ MEDNOVA_ASSET_KEY: 'k'.repeat(32) }).assetConfigured, true);
});

test('tokens: tampered, expired, wrong role or wrong location are rejected', () => {
  let clock = 1000;
  const t = makeTokens({ secret: 'x'.repeat(32), location: 'MAIN', now: () => clock });
  const tok = t.issue('admin', 'id-1', 60);
  assert.equal(t.verify(tok, 'admin').id, 'id-1');
  assert.equal(t.verify(tok, 'kiosk'), null);
  assert.equal(t.verify(tok.slice(0, -2) + 'xx', 'admin'), null);
  assert.equal(t.verify('garbage', 'admin'), null);
  const other = makeTokens({ secret: 'x'.repeat(32), location: 'ER', now: () => clock });
  assert.equal(other.verify(tok, 'admin'), null);
  clock += 61000;
  assert.equal(t.verify(tok, 'admin'), null);
});

test('health reports status and returns 503 without leaking details when the DB fails', async t => {
  const ok = await start(t);
  const r = await fetch(ok.base + '/api/health');
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), {
    ok: true,
    database: 'postgresql',
    schemaVersion: 2,
    mode: 'demo',
    assetLibrary: true,
    assetWritesConfigured: false,
  });
  const down = await start(t, {}, { store: fakeStore({ healthy: false }) });
  const d = await fetch(down.base + '/api/health');
  assert.equal(d.status, 503);
  assert.deepEqual(await d.json(), { ok: false, database: 'postgresql', mode: 'demo' });
});

test('security headers are set on every response', async t => {
  const { base } = await start(t);
  for (const path of ['/', '/api/health', '/missing.html']) {
    const r = await fetch(base + path);
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  }
});

test('API rejects wrong method, cross-site origin, bad content type and bad bodies', async t => {
  const { base, post } = await start(t);
  assert.equal((await fetch(base + '/api/scan')).status, 405);
  assert.equal((await post('scan', {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('scan', {}, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await post('scan', {}, { 'content-type': 'text/plain' })).status, 415);
  const bad = await post('scan', '[1,2]');
  assert.equal(bad.status, 409);
  assert.equal((await bad.json()).code, 'INVALID');
  const big = await post('scan', JSON.stringify({ raw: 'x'.repeat(30000) }));
  assert.equal(big.status, 409);
});

test('demo mode: sign in, scan and dispense through the API with a demo identity', async t => {
  const { post, store } = await start(t);
  const login = await post('staff-login', NURSE);
  assert.equal(login.status, 200);
  assert.match(
    login.headers.get('set-cookie'),
    /^mn_demo=[0-9a-f-]{36}; .*HttpOnly; SameSite=Strict/,
  );
  const visitor = { cookie: login.headers.get('set-cookie').split(';')[0] };
  const { operator, staff } = await login.json();
  assert.equal(staff.name, 'ممرضة تجريبية');
  const r = await post('scan', { raw: 'DEMO-NS-A', operator }, visitor);
  assert.equal(r.status, 200);
  const scan = await r.json();
  assert.equal(scan.batch.quantity, 8);
  // The operator session is bound to the visitor's station; another visitor cannot use it.
  const stranger = await post('take', { session: scan.session, operator, department: 'ER' });
  assert.equal(stranger.status, 409);
  assert.equal((await stranger.json()).code, 'OPERATOR');
  const noWard = await post('take', { session: scan.session, operator }, visitor);
  assert.equal((await noWard.json()).code, 'DEPARTMENT');
  const take = await (
    await post('take', { session: scan.session, operator, department: 'ER' }, visitor)
  ).json();
  assert.equal(take.remaining, 7);
  assert.equal(take.department, 'الطوارئ');
  const audit = store.state.audit.filter(a => a.event === 'DISPENSE');
  assert.equal(audit.length, 1);
  assert.match(audit[0].actor, /^demo-device-/);
  assert.equal(audit[0].staffId, 'DEMO-NURSE');
  const unknown = await post('scan', { raw: 'NOPE', operator }, visitor);
  assert.equal(unknown.status, 409);
  const wrongPin = await post('staff-login', { ...NURSE, pin: '0000' }, visitor);
  assert.equal(wrongPin.status, 409);
  assert.equal((await wrongPin.json()).code, 'PIN');
});

test('demo mode: the admin console needs the demo administrator badge', async t => {
  const { post } = await start(t);
  const first = await post('list', {});
  assert.equal(first.status, 403);
  const visitor = { cookie: first.headers.get('set-cookie').split(';')[0] };
  assert.equal((await post('admin-login', { secret: 'x', name: 'x' }, visitor)).status, 403);
  const login = await post('admin-login', PHARMACIST, visitor);
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie');
  assert.match(
    cookie,
    /^mn_admin=[0-9a-f-]{36}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=28800$/,
  );
  const admin = { cookie: visitor.cookie + '; ' + cookie.split(';')[0] };
  assert.equal((await post('list', {}, admin)).status, 200);
  // The session belongs to this visitor's demo identity only.
  assert.equal((await post('list', {}, { cookie: cookie.split(';')[0] })).status, 403);
  // A device cannot call the engine's sign-in actions directly.
  assert.equal((await post('admin-key-signin', { name: 'x' }, visitor)).status, 403);
});

test('PIN entry is rate limited per client address', async t => {
  const { post } = await start(t);
  let last;
  for (let i = 0; i < 31; i++)
    last = await post('staff-login', { badge: 'MNS-X' + i, pin: '2468' });
  assert.equal(last.status, 403);
  assert.equal((await last.json()).error, 'محاولات كثيرة؛ حاول لاحقاً.');
});

test('live mode: every action needs a valid signed session for the right role', async t => {
  const { post, store } = await start(t, LIVE_ENV);
  const origin = { origin: LIVE_ENV.MEDNOVA_ORIGIN };
  assert.equal((await post('scan', { raw: 'DEMO-NS-A' })).status, 403, 'missing origin');
  const anon = await post('scan', { raw: 'DEMO-NS-A' }, origin);
  assert.equal(anon.status, 403);
  assert.equal((await anon.json()).code, 'AUTH');

  assert.equal((await post('enroll', { secret: 'wrong' }, origin)).status, 403);
  const enroll = await post('enroll', { secret: LIVE_ENV.MEDNOVA_DEVICE_KEY }, origin);
  assert.equal(enroll.status, 200);
  const deviceCookie = enroll.headers.get('set-cookie');
  assert.match(deviceCookie, /^mn_device=.+; HttpOnly; SameSite=Strict; Secure; Max-Age=15552000$/);
  const device = { ...origin, cookie: deviceCookie.split(';')[0] };

  const shift = await (await post('staff-login', NURSE, device)).json();
  assert.equal(
    (await post('scan', { raw: 'DEMO-NS-A', operator: shift.operator }, device)).status,
    200,
  );
  assert.equal((await post('staff-save', { name: 'x' }, device)).status, 403, 'device is no admin');
  assert.equal((await post('list', {}, device)).status, 403, 'device cannot use admin actions');

  // Administrators sign in with their own badge and PIN.
  assert.equal((await post('admin-login', NURSE, origin)).status, 403, 'not an administrator');
  const login = await post('admin-login', PHARMACIST, origin);
  assert.equal(login.status, 200);
  assert.equal((await login.json()).admin.name, 'صيدلي تجريبي');
  const admin = { ...origin, cookie: login.headers.get('set-cookie').split(';')[0] };
  assert.equal((await post('list', {}, admin)).status, 200);
  assert.equal((await post('scan', { raw: 'DEMO-NS-A' }, admin)).status, 403, 'admin is no device');
  assert.equal((await post('staff-login', NURSE, admin)).status, 403, 'admin is no device');
  const added = await post('staff-save', { name: 'سارة', role: 'nurse', pin: '2580' }, admin);
  assert.equal(added.status, 200);
  assert.equal((await added.json()).staff.pinHash, undefined);

  assert.equal(store.state.audit.at(-1).adminName, 'صيدلي تجريبي', 'the record names them');
  const status = await (await post('status', { admin: true }, admin)).json();
  assert.equal(status.authorized, true);
  assert.equal(status.admin.staffId, 'DEMO-PHARM');
  const out = await post('logout', {}, admin);
  assert.match(out.headers.get('set-cookie'), /^mn_admin=; .*Max-Age=0$/);
  // Signing out ends the session on the server, not just in the browser.
  assert.equal((await post('list', {}, admin)).status, 403);
  assert.equal((await (await post('status', { admin: true }, admin)).json()).authorized, false);

  // The shared key: emergencies only once personal administrators exist.
  const noReason = await post(
    'admin-login',
    { secret: LIVE_ENV.MEDNOVA_ADMIN_KEY, name: 'م' + 'دير' },
    origin,
  );
  assert.equal(noReason.status, 409);
  const emergency = await post(
    'admin-login',
    { secret: LIVE_ENV.MEDNOVA_ADMIN_KEY, name: 'مدير النظام', reason: 'تعذر دخول المسؤولين' },
    origin,
  );
  assert.equal(emergency.status, 200);
  assert.equal((await emergency.json()).admin.emergency, true);
  const em = { ...origin, cookie: emergency.headers.get('set-cookie').split(';')[0] };
  await post('department-save', { name: 'الأطفال' }, em);
  assert.equal(store.state.audit.at(-1).emergency, true);
  // A session ID alone, without the signature, is not accepted.
  const raw = Object.values(store.state.sessions).find(x => x.kind === 'admin');
  assert.ok(raw);
  const forged = Object.keys(store.state.sessions).find(k => store.state.sessions[k] === raw);
  assert.equal((await post('list', {}, { ...origin, cookie: 'mn_admin=' + forged })).status, 403);
});

test('live mode: repeated wrong secrets are rate limited', async t => {
  const { post } = await start(t, LIVE_ENV);
  const origin = { origin: LIVE_ENV.MEDNOVA_ORIGIN };
  const messages = [];
  for (let i = 0; i < 9; i++)
    messages.push((await (await post('admin-login', { secret: 'nope' }, origin)).json()).error);
  assert.equal(messages[7], 'رمز غير صحيح.');
  assert.equal(messages[8], 'محاولات كثيرة؛ حاول لاحقاً.');
});

test('asset writes need the separate asset key; images need a session in live mode', async t => {
  const demo = await start(t);
  assert.equal((await demo.post('asset-list', {})).status, 403, 'administrators only');
  const login = await demo.post('admin-login', PHARMACIST);
  const admin = {
    cookie: login.headers
      .getSetCookie()
      .map(c => c.split(';')[0])
      .join('; '),
  };
  const save = await demo.post('asset-save', {}, admin);
  assert.equal(save.status, 403);
  assert.equal((await demo.post('asset-list', {}, admin)).status, 200);
  assert.equal((await demo.post('asset-save', { key: 'wrong' }, admin)).status, 403);

  const live = await start(t, LIVE_ENV);
  const img = await fetch(`${live.base}/api/asset-image/${'0'.repeat(14)}/${'a'.repeat(64)}`);
  assert.equal(img.status, 403);
  const demoImg = await fetch(`${demo.base}/api/asset-image/${'0'.repeat(14)}/${'a'.repeat(64)}`);
  assert.equal(demoImg.status, 404);
});

test('static files: index, known types only, no path traversal', async t => {
  const { base } = await start(t);
  const index = await fetch(base + '/');
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type'), /text\/html/);
  assert.equal(
    (await fetch(base + '/app.mjs')).headers.get('content-type'),
    'text/javascript; charset=utf-8',
  );
  assert.equal((await fetch(base + '/missing.css')).status, 404);
  assert.equal((await fetch(base + '/%2e%2e/package.json')).status, 404);
  assert.equal((await fetch(base + '/%2e%2e/server.mjs')).status, 404);
  assert.equal((await fetch(base + '/', { method: 'DELETE' })).status, 405);
});
