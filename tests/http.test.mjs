// HTTP-layer tests: routing, authorization, origin checks and headers.
// Uses in-memory fakes for the stores, so no database is needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { ConfigError, loadConfig } from '../src/config.mjs';
import { createHandler } from '../src/handler.mjs';
import { makeTokens } from '../src/auth.mjs';
import { makeRateLimiter, makeSharedRateLimiter } from '../src/http.mjs';
import { setupPage } from '../src/setup-page.mjs';
import { fixtureState } from './fixtures.mjs';
import { pins, NURSE, PHARMACIST } from './helpers.mjs';

const root = fileURLToPath(new URL('../public/', import.meta.url));
const ENV = {
  DATABASE_URL: 'postgresql://user@db.example/mednova',
  MEDNOVA_ORIGIN: 'https://mednova.example.org',
  MEDNOVA_SESSION_SECRET: 's'.repeat(32),
  MEDNOVA_ADMIN_KEY: 'a'.repeat(24),
};
const ORIGIN = { origin: ENV.MEDNOVA_ORIGIN };

function fakeStore({ healthy = true, state = fixtureState(pins) } = {}) {
  return {
    state,
    health: async () => {
      if (!healthy) throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' });
      return { ok: true, database: 'postgresql', schemaVersion: 4 };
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
  const config = loadConfig({ ...ENV, ...env });
  const store = opts.store || fakeStore();
  const handler = createHandler({
    config,
    store,
    assetStore: fakeAssets,
    root,
    pins,
    ...(opts.permit ? { permit: opts.permit, permitPin: opts.permit } : {}),
  });
  const server = createServer(handler);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  // Requests come from the configured origin unless a test says otherwise.
  const post = (action, body = {}, headers = {}) =>
    fetch(`${base}/api/${action}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...ORIGIN, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  return { base, post, store, config };
}
const cookieOf = res => res.headers.get('set-cookie').split(';')[0];

/** Sign the fixture pharmacist in; returns headers that carry the administrator cookie. */
async function signInAdmin(post) {
  const login = await post('admin-login', PHARMACIST);
  assert.equal(login.status, 200);
  return { cookie: cookieOf(login) };
}
/** Register this "browser" as a scan station; returns headers that carry its cookie. */
async function enrollStation(post, admin, name = 'الطوارئ ١') {
  const r = await post('station-enroll', { name }, admin);
  assert.equal(r.status, 200);
  return { cookie: cookieOf(r), id: (await r.json()).station.id };
}

test('config: one real mode; nothing runs without every required setting', () => {
  const c = loadConfig(ENV);
  assert.equal(c.scope, 'live-local');
  assert.equal(c.environment, 'local');
  assert.equal(c.secure, true);
  assert.equal(c.mode, undefined, 'there is no demo mode any more');
  // Nothing set: every missing setting is named, and no fallback runs.
  const none = (() => {
    try {
      loadConfig({});
    } catch (e) {
      return e;
    }
  })();
  assert.ok(none instanceof ConfigError);
  for (const name of [
    'DATABASE_URL',
    'MEDNOVA_SESSION_SECRET',
    'MEDNOVA_ADMIN_KEY',
    'MEDNOVA_ORIGIN',
  ])
    assert.ok(
      none.problems.some(p => p.startsWith(name)),
      name,
    );
  const refuses = (env, pattern) =>
    assert.throws(
      () => loadConfig({ ...ENV, ...env }),
      e => e instanceof ConfigError && pattern.test(e.message),
    );
  refuses({ MEDNOVA_ADMIN_KEY: 'short' }, /MEDNOVA_ADMIN_KEY/);
  refuses({ MEDNOVA_ADMIN_KEY: ENV.MEDNOVA_SESSION_SECRET }, /must be different/);
  refuses({ MEDNOVA_ORIGIN: 'http://insecure.example' }, /MEDNOVA_ORIGIN/);
  refuses({ MEDNOVA_ORIGIN: 'https://x.example/path' }, /MEDNOVA_ORIGIN/);
  refuses({ DATABASE_URL: 'mysql://x' }, /DATABASE_URL/);
  refuses({ MEDNOVA_LOCATION: 'main ward' }, /MEDNOVA_LOCATION/);
  refuses({ MEDNOVA_ASSET_KEY: 'k'.repeat(31) }, /MEDNOVA_ASSET_KEY/);
  // The problems name settings, never their values.
  try {
    loadConfig({ ...ENV, MEDNOVA_ADMIN_KEY: ENV.MEDNOVA_SESSION_SECRET });
  } catch (e) {
    assert.doesNotMatch(e.message, /s{32}/);
  }
  // Plain http is accepted only for localhost on one's own computer, never on Vercel.
  assert.equal(loadConfig({ ...ENV, MEDNOVA_ORIGIN: 'http://localhost:3000' }).secure, false);
  refuses({ MEDNOVA_ORIGIN: 'http://localhost:3000', VERCEL: '1' }, /MEDNOVA_ORIGIN/);
  // Vercel is allowed, and each of its environments keeps separate records.
  assert.equal(
    loadConfig({ ...ENV, VERCEL: '1', VERCEL_ENV: 'production' }).scope,
    'live-production',
  );
  assert.equal(loadConfig({ ...ENV, VERCEL: '1', VERCEL_ENV: 'preview' }).scope, 'live-preview');
  assert.equal(loadConfig({ ...ENV, MEDNOVA_ASSET_KEY: 'k'.repeat(32) }).assetConfigured, true);
  assert.equal(
    loadConfig({ ...ENV, MEDNOVA_ORIGIN: ENV.MEDNOVA_ORIGIN + '/' }).origin,
    ENV.MEDNOVA_ORIGIN,
  );
});

test('an unconfigured deployment serves only the setup page, with 503', async t => {
  const server = createServer(
    setupPage(['MEDNOVA_ADMIN_KEY: a random value', 'DATABASE_URL: <x>']),
  );
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = await fetch(base + '/');
  assert.equal(page.status, 503);
  const html = await page.text();
  assert.match(html, /MEDNOVA_ADMIN_KEY/);
  assert.match(html, /DATABASE_URL: &lt;x&gt;/, 'escaped');
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  const api = await fetch(base + '/api/scan', { method: 'POST' });
  assert.equal(api.status, 503);
  assert.equal((await api.json()).code, 'SETUP');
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
    schemaVersion: 4,
    environment: 'local',
    assetLibrary: true,
    assetWritesConfigured: false,
  });
  const down = await start(t, {}, { store: fakeStore({ healthy: false }) });
  const d = await fetch(down.base + '/api/health');
  assert.equal(d.status, 503);
  assert.deepEqual(await d.json(), { ok: false, database: 'postgresql' });
});

test('security headers, HSTS included, are set on every response', async t => {
  const { base } = await start(t);
  for (const path of ['/', '/api/health', '/missing.html']) {
    const r = await fetch(base + path);
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.match(r.headers.get('strict-transport-security'), /max-age=63072000/);
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  }
});

test('API rejects wrong method, other origins, bad content type and bad bodies', async t => {
  const { base, post } = await start(t);
  assert.equal((await fetch(base + '/api/scan')).status, 405);
  assert.equal((await post('status', {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('status', {}, { origin: '' })).status, 403, 'no origin');
  assert.equal((await post('status', {}, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await post('status', {}, { 'content-type': 'text/plain' })).status, 415);
  const bad = await post('scan', '[1,2]');
  assert.equal(bad.status, 409);
  assert.equal((await bad.json()).code, 'INVALID');
  const big = await post('scan', JSON.stringify({ raw: 'x'.repeat(30000) }));
  assert.equal(big.status, 409);
});

test('an empty system: nothing to dispense, the shared key sets up the first administrator', async t => {
  const empty = fakeStore({
    state: { stock: [], staff: [], departments: [], par: [], sessions: {}, audit: [], serials: {} },
  });
  const { post, store } = await start(t, {}, { store: empty });
  const device = await (await post('status')).json();
  assert.equal(device.authorized, false, 'no station is registered');
  assert.equal((await post('admin-login', PHARMACIST)).status, 403, 'no staff exist');
  const key = await post('admin-login', { secret: ENV.MEDNOVA_ADMIN_KEY, name: 'مدير النظام' });
  assert.equal(key.status, 200);
  assert.equal((await key.json()).admin.shared, true);
  const admin = { cookie: cookieOf(key) };
  const list = await (await post('list', {}, admin)).json();
  assert.deepEqual([list.stock, list.staff, list.departments, list.stations], [[], [], [], []]);
  const added = await post(
    'staff-save',
    { name: 'د. سارة', role: 'pharmacist', pin: '2580', canVerify: true, canAdmin: true },
    admin,
  );
  assert.equal(added.status, 200);
  assert.equal(store.state.audit.at(-1).event, 'STAFF_ADD');
  assert.equal(store.state.audit.at(-1).sharedKey, true);
  // From now on the shared key is for emergencies only: a reason is required.
  assert.equal(
    (await post('admin-login', { secret: ENV.MEDNOVA_ADMIN_KEY, name: 'x' })).status,
    409,
  );
});

test('stations: only a device an administrator registered can dispense; revoking stops it', async t => {
  const { post, store } = await start(t);
  const unregistered = await post('scan', { raw: 'MN-NS-A' });
  assert.equal(unregistered.status, 403);
  assert.equal((await unregistered.json()).code, 'AUTH');
  assert.equal((await post('staff-login', NURSE)).status, 403);

  const admin = await signInAdmin(post);
  const enroll = await post('station-enroll', { name: 'الطوارئ ١' }, admin);
  assert.match(
    enroll.headers.get('set-cookie'),
    /^mn_device=.+; Path=\/; HttpOnly; SameSite=Strict; Secure; Max-Age=15552000$/,
  );
  const er = { cookie: cookieOf(enroll) };
  const { station } = await enroll.json();
  assert.equal(
    (await post('station-enroll', { name: 'الطوارئ ١' }, admin)).status,
    409,
    'duplicate',
  );
  assert.equal(
    (await post('station-enroll', { name: 'x' }, er)).status,
    403,
    'stations do not enroll',
  );
  const status = await (await post('status', {}, er)).json();
  assert.deepEqual([status.authorized, status.station.name], [true, 'الطوارئ ١']);

  // A station is open by default: it scans and dispenses with no one signing in, and every
  // record names the station.
  const scan = await (await post('scan', { raw: 'MN-NS-A' }, er)).json();
  assert.equal(scan.batch.quantity, 8);
  // Another station cannot finish it.
  const icu = await enrollStation(post, admin, 'العناية ١');
  const stranger = await post('take', { session: scan.session, department: 'ER' }, icu);
  assert.equal((await stranger.json()).code, 'SESSION');
  const take = await (await post('take', { session: scan.session, department: 'ER' }, er)).json();
  assert.equal(take.remaining, 7);
  assert.equal(take.station, 'الطوارئ ١');
  assert.equal(take.operator, null);
  const dispense = store.state.audit.find(a => a.event === 'DISPENSE');
  assert.equal(dispense.actor, station.id);
  assert.equal(dispense.stationName, 'الطوارئ ١');
  assert.equal(dispense.staffId ?? null, null);
  // Staff can still sign in on an open station; their PIN is checked.
  const wrongPin = await post('staff-login', { ...NURSE, pin: '0000' }, er);
  assert.equal((await wrongPin.json()).code, 'PIN');

  // The list shows both stations; revoking one stops it at once, its cookie notwithstanding.
  const list = await (await post('list', {}, admin)).json();
  assert.deepEqual(list.stations.map(x => x.name).sort(), ['الطوارئ ١', 'العناية ١'].sort());
  const again = await (await post('staff-login', NURSE, er)).json();
  assert.equal((await post('station-revoke', { id: station.id }, admin)).status, 200);
  assert.equal(store.state.audit.at(-1).event, 'STATION_REVOKE');
  assert.equal(store.state.audit.at(-1).adminName, 'صيدلي تجريبي');
  const after = await post('scan', { raw: 'MN-D5-A', operator: again.operator }, er);
  assert.equal(after.status, 403);
  assert.equal((await (await post('status', {}, er)).json()).authorized, false);
  assert.equal(
    Object.values(store.state.sessions).some(x => x.actor === station.id),
    false,
    'its sign-ins and open dispenses end with it',
  );
  assert.equal(
    (await post('staff-login', NURSE, icu)).status,
    200,
    'the other station still works',
  );
  // A forged station cookie is refused.
  assert.equal((await post('status', {}, { cookie: 'mn_device=' + station.id })).status, 200);
  assert.equal(
    (await (await post('status', {}, { cookie: 'mn_device=' + station.id })).json()).authorized,
    false,
  );
});

test('a station registered to require sign-in dispenses only for a signed-in member of staff', async t => {
  const { post, store } = await start(t);
  const admin = await signInAdmin(post);
  const enroll = await post('station-enroll', { name: 'الممر', signIn: true }, admin);
  assert.equal((await enroll.json()).station.signIn, true);
  const hall = { cookie: cookieOf(enroll) };
  assert.equal((await (await post('status', {}, hall)).json()).station.signIn, true);
  const list = await (await post('list', {}, admin)).json();
  assert.equal(list.stations.find(x => x.name === 'الممر').signIn, true);

  const anonymous = await post('scan', { raw: 'MN-NS-A' }, hall);
  assert.equal((await anonymous.json()).code, 'OPERATOR');
  const shift = await (await post('staff-login', NURSE, hall)).json();
  const scan = await (
    await post('scan', { raw: 'MN-NS-A', operator: shift.operator }, hall)
  ).json();
  const take = await (
    await post('take', { session: scan.session, operator: shift.operator, department: 'ER' }, hall)
  ).json();
  assert.equal(take.operator, 'ممرضة تجريبية');
  const dispense = store.state.audit.find(a => a.event === 'DISPENSE');
  assert.deepEqual([dispense.staffId, dispense.stationName], ['DEMO-NURSE', 'الممر']);
});

test('administrators: personal sign-in, roles kept apart, emergencies marked', async t => {
  const { post, store } = await start(t);
  const station = await enrollStation(post, await signInAdmin(post));
  assert.equal((await post('list', {}, station)).status, 403, 'a station is no administrator');
  assert.equal((await post('staff-save', { name: 'x' }, station)).status, 403);

  assert.equal((await post('admin-login', NURSE)).status, 403, 'not an administrator');
  const login = await post('admin-login', PHARMACIST);
  assert.equal((await login.json()).admin.name, 'صيدلي تجريبي');
  assert.match(
    login.headers.get('set-cookie'),
    /^mn_admin=.+; HttpOnly; SameSite=Strict; Secure; Max-Age=28800$/,
  );
  const admin = { cookie: cookieOf(login) };
  assert.equal((await post('list', {}, admin)).status, 200);
  assert.equal((await post('scan', { raw: 'MN-NS-A' }, admin)).status, 403, 'admin is no station');
  assert.equal((await post('staff-login', NURSE, admin)).status, 403);
  const added = await post('staff-save', { name: 'سارة', role: 'nurse', pin: '2580' }, admin);
  assert.equal(added.status, 200);
  assert.equal((await added.json()).staff.pinHash, undefined);
  assert.equal(store.state.audit.at(-1).adminName, 'صيدلي تجريبي', 'the record names them');
  const status = await (await post('status', { admin: true }, admin)).json();
  assert.equal(status.admin.staffId, 'DEMO-PHARM');
  const out = await post('logout', {}, admin);
  assert.match(out.headers.get('set-cookie'), /^mn_admin=; .*Max-Age=0$/);
  assert.equal((await post('list', {}, admin)).status, 403, 'signed out on the server too');
  assert.equal((await (await post('status', { admin: true }, admin)).json()).authorized, false);
  // A device cannot call the engine's sign-in actions directly.
  assert.equal((await post('admin-key-signin', { name: 'x' })).status, 403);

  // The shared key: emergencies only once personal administrators exist.
  assert.equal(
    (await post('admin-login', { secret: ENV.MEDNOVA_ADMIN_KEY, name: 'مدير' })).status,
    409,
  );
  const emergency = await post('admin-login', {
    secret: ENV.MEDNOVA_ADMIN_KEY,
    name: 'مدير النظام',
    reason: 'تعذر دخول المسؤولين',
  });
  assert.equal((await emergency.json()).admin.emergency, true);
  await post('department-save', { name: 'الأطفال' }, { cookie: cookieOf(emergency) });
  assert.equal(store.state.audit.at(-1).emergency, true);
  // A session ID alone, without the signature, is not accepted.
  const id = Object.keys(store.state.sessions).find(k => store.state.sessions[k].kind === 'admin');
  assert.equal((await post('list', {}, { cookie: 'mn_admin=' + id })).status, 403);
});

test('PIN entry and the shared key are rate limited per client address', async t => {
  const { post } = await start(t);
  let last;
  for (let i = 0; i < 31; i++)
    last = await post('admin-login', { badge: 'MNS-X' + i, pin: '2468' });
  assert.equal(last.status, 403);
  assert.equal((await last.json()).error, 'محاولات كثيرة؛ حاول لاحقاً.');
  const messages = [];
  for (let i = 0; i < 9; i++)
    messages.push((await (await post('admin-login', { secret: 'nope' })).json()).error);
  assert.equal(messages[7], 'رمز غير صحيح.');
  assert.equal(messages[8], 'محاولات كثيرة؛ حاول لاحقاً.');
});

test('the database-backed limit is shared by every server instance', async t => {
  const counts = new Map();
  const hit = async key => {
    counts.set(key, (counts.get(key) || 0) + 1);
    return counts.get(key);
  };
  const permit = makeSharedRateLimiter({ hit, max: 3 });
  const a = await start(t, {}, { permit });
  const b = await start(t, {}, { permit });
  const tries = [];
  for (const server of [a, b, a, b])
    tries.push((await (await server.post('admin-login', { secret: 'nope' })).json()).error);
  assert.deepEqual(tries.slice(2), ['رمز غير صحيح.', 'محاولات كثيرة؛ حاول لاحقاً.']);
  assert.ok([...counts.keys()].every(k => k.endsWith('|admin-login')));
  // The in-memory limiter keeps the same contract.
  const local = makeRateLimiter({ max: 1 });
  local('k');
  assert.throws(() => local('k'), /محاولات كثيرة/);
});

test('asset writes need the separate asset key; images need a session', async t => {
  const { base, post } = await start(t);
  assert.equal((await post('asset-list', {})).status, 403, 'administrators only');
  const admin = await signInAdmin(post);
  assert.equal((await post('asset-save', {}, admin)).status, 403);
  assert.equal((await post('asset-list', {}, admin)).status, 200);
  assert.equal((await post('asset-save', { key: 'wrong' }, admin)).status, 403);
  const path = `${base}/api/asset-image/${'0'.repeat(14)}/${'a'.repeat(64)}`;
  assert.equal((await fetch(path)).status, 403);
  assert.equal((await fetch(path, { headers: admin })).status, 404);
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
