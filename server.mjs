import { createServer } from 'node:http';
import { makeStore } from './postgres-store.mjs';
import { makeAssetStore } from './asset-store.mjs';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newState, processRequest } from './public/engine.mjs';
import { SafetyError } from './public/core.mjs';
const root = fileURLToPath(new URL('./public/', import.meta.url)),
  live = process.env.MEDNOVA_MODE === 'live',
  port = Number(process.env.PORT || 3000),
  host = process.env.HOST || '127.0.0.1',
  location = process.env.MEDNOVA_LOCATION || 'MAIN';
const secret = process.env.MEDNOVA_SESSION_SECRET || '',
  adminKey = process.env.MEDNOVA_ADMIN_KEY || '',
  deviceKey = process.env.MEDNOVA_DEVICE_KEY || '';
if (
  live &&
  (secret.length < 32 ||
    adminKey.length < 24 ||
    deviceKey.length < 24 ||
    new Set([secret, adminKey, deviceKey]).size !== 3 ||
    !process.env.MEDNOVA_ORIGIN?.startsWith('https://'))
)
  throw Error('Live mode requires separate strong secrets and HTTPS MEDNOVA_ORIGIN.');
// Clinical mode is intentionally disabled on public Vercel deployments until institutional approval.
if (process.env.VERCEL && live)
  throw new Error('Clinical mode on Vercel is not approved in this release.');
const scope = (live ? 'live' : 'demo') + '-' + (process.env.VERCEL_ENV || 'local');
const store = makeStore({ scope, demo: !live });
const assetStore = makeAssetStore({ scope, initializeInventory: store.initialize });
const assetKey = process.env.MEDNOVA_ASSET_KEY || '',
  assetConfigured = assetKey.length >= 32;
const sign = v => createHmac('sha256', secret).update(v).digest('base64url');
function equal(a, b) {
  let aa = Buffer.from(String(a)),
    bb = Buffer.from(String(b));
  return aa.length === bb.length && timingSafeEqual(aa, bb);
}
function token(role, id, age) {
  const x = Buffer.from(
    JSON.stringify({ role, id, location, until: Date.now() + age * 1000 }),
  ).toString('base64url');
  return x + '.' + sign(x);
}
function parse(v, role) {
  try {
    const [x, y] = v.split('.');
    if (!equal(sign(x), y)) return null;
    const p = JSON.parse(Buffer.from(x, 'base64url'));
    return p.role === role && p.location === location && p.until > Date.now() ? p : null;
  } catch {
    return null;
  }
}
const cookies = req =>
  Object.fromEntries(
    String(req.headers.cookie || '')
      .split(';')
      .map(x => x.trim().split('='))
      .filter(x => x.length === 2),
  );
const cookie = (name, value, age) =>
  `${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=${age}`;
const setHeaders = res => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), screen-wake-lock=(self)');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  );
};
const json = (res, status, obj) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
};
async function body(req, limit = 24000) {
  let parts = [],
    size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new SafetyError('INVALID', 'الطلب كبير جداً.');
    parts.push(chunk);
  }
  try {
    let p = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw Error();
    return p;
  } catch {
    throw new SafetyError('INVALID', 'طلب غير صالح.');
  }
}
const attempts = new Map();
function permit(req, action) {
  let k = req.socket.remoteAddress + '|' + action;
  let now = Date.now(),
    a = attempts.get(k);
  if (!a || a.until < now) {
    a = { count: 0, until: now + 60000 };
    attempts.set(k, a);
  }
  if (++a.count > 8) throw new SafetyError('AUTH', 'محاولات كثيرة؛ حاول لاحقاً.');
}
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};
const server = createServer(async (req, res) => {
  setHeaders(res);
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    if (path === '/api/health' && req.method === 'GET') {
      try {
        return json(res, 200, {
          ...(await store.health()),
          mode: live ? 'live' : 'demo',
          assetLibrary: await assetStore.health().catch(() => false),
          assetWritesConfigured: assetConfigured,
        });
      } catch (e) {
        console.error('MedNova health failed:', e.code || e.name);
        return json(res, 503, { ok: false, database: 'postgresql', mode: live ? 'live' : 'demo' });
      }
    }
    if (req.method === 'GET' && /^\/api\/asset-image\/\d{14}\/[a-f0-9]{64}$/.test(path)) {
      const [, , , g, h] = path.split('/');
      if (
        live &&
        !parse(cookies(req).mn_device || '', 'kiosk') &&
        !parse(cookies(req).mn_admin || '', 'admin')
      )
        return json(res, 403, { error: 'Not authorized' });
      const img = await assetStore.image(g, h);
      if (!img) return json(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': img.length });
      return res.end(img);
    }
    if (path.startsWith('/api/')) {
      if (req.method !== 'POST')
        return json(res, 405, { code: 'INVALID', error: 'طريقة غير مدعومة.' });
      if (
        req.headers['sec-fetch-site'] === 'cross-site' ||
        (live && req.headers.origin !== process.env.MEDNOVA_ORIGIN) ||
        (!live &&
          req.headers.origin &&
          req.headers.origin !== `http://${req.headers.host}` &&
          req.headers.origin !== `https://${req.headers.host}`)
      )
        return json(res, 403, { code: 'AUTH', error: 'مصدر الطلب غير مصرح.' });
      if (!String(req.headers['content-type'] || '').startsWith('application/json'))
        return json(res, 415, { code: 'INVALID', error: 'طلب غير مدعوم.' });
      const action = path.slice(5),
        p = await body(req, action === 'asset-save' ? 850000 : 24000),
        c = cookies(req);
      let demoId = /^[0-9a-f-]{36}$/i.test(c.mn_demo || '') ? c.mn_demo : randomUUID();
      if (!live && c.mn_demo !== demoId)
        res.setHeader(
          'Set-Cookie',
          'mn_demo=' +
            demoId +
            '; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400' +
            (process.env.VERCEL ? '; Secure' : ''),
        );
      const admin = live
        ? parse(c.mn_admin || '', 'admin')
        : { id: 'demo-admin-' + demoId, role: 'admin', location, demo: true };
      const device = live
        ? parse(c.mn_device || '', 'kiosk')
        : { id: 'demo-device-' + demoId, role: 'kiosk', location, demo: true };
      if (action === 'status')
        return json(res, 200, {
          mode: live ? 'live' : 'demo',
          authorized: !!(p.admin ? admin : device),
          location,
          database: 'postgresql',
        });
      if (action === 'admin-login' || action === 'enroll') {
        if (!live) return json(res, 200, { ok: true });
        permit(req, action);
        const isAdmin = action === 'admin-login';
        if (!equal(p.secret || '', isAdmin ? adminKey : deviceKey))
          throw new SafetyError('AUTH', 'رمز غير صحيح.');
        let age = isAdmin ? 3600 * 8 : 3600 * 24 * 180;
        res.setHeader(
          'Set-Cookie',
          cookie(
            isAdmin ? 'mn_admin' : 'mn_device',
            token(isAdmin ? 'admin' : 'kiosk', randomUUID(), age),
            age,
          ),
        );
        return json(res, 200, { ok: true });
      }
      if (action === 'logout') {
        res.setHeader('Set-Cookie', cookie('mn_admin', '', 0));
        return json(res, 200, { ok: true });
      }
      const actor =
        action.startsWith('asset-') || ['list', 'save', 'intake-lookup', 'receive'].includes(action)
          ? admin
          : device;
      if (!actor) throw new SafetyError('AUTH', 'غير مصرح لهذا الجهاز أو الحساب.');
      if (action.startsWith('asset-')) {
        if (!admin) throw new SafetyError('AUTH', 'مكتبة الصور مخصصة للإدارة.');
        const hasKey = assetConfigured && equal(p.key || '', assetKey);
        if (p.key && !hasKey) {
          permit(req, 'asset-auth');
          throw new SafetyError('AUTH', 'رمز إدارة الصور غير صحيح أو غير مفعّل.');
        }
        if (action === 'asset-list')
          return json(res, 200, {
            ...(await assetStore.list(hasKey)),
            configured: assetConfigured,
            privileged: hasKey,
          });
        if (action === 'asset-find')
          return json(res, 200, {
            ...(await assetStore.lookup(p.gtin, hasKey)),
            configured: assetConfigured,
          });
        if (!hasKey) throw new SafetyError('AUTH', 'يلزم رمز إدارة الصور الخاص.');
        if (action === 'asset-save') return json(res, 200, await assetStore.save(p, admin.id));
        if (action === 'asset-review') return json(res, 200, await assetStore.review(p, admin.id));
        if (action === 'asset-preview') return json(res, 200, await assetStore.preview(p.gtin));
        throw new SafetyError('INVALID', 'طلب غير معروف.');
      }
      const result = await store.transact(s => processRequest(s, action, p, actor));
      if (action === 'scan' && result.batch) {
        try {
          result.assetImage = await assetStore.match(result.batch);
        } catch {
          result.assetImage = null;
        }
      }
      if (action === 'intake-lookup' && result.batch) {
        try {
          result.assetImage = await assetStore.match(result.batch);
        } catch {
          result.assetImage = null;
        }
      }
      return json(res, 200, result);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD')
      return json(res, 405, { error: 'Method not allowed' });
    let relative = decodeURIComponent(path === '/' ? '/index.html' : path);
    let target = resolve(root, '.' + relative);
    if (!target.startsWith(root.endsWith(sep) ? root : root + sep) || !mime[extname(target)])
      return json(res, 404, { error: 'Not found' });
    let data = await readFile(target);
    res.writeHead(200, { 'Content-Type': mime[extname(target)] });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch (e) {
    if (e instanceof SafetyError)
      return json(res, e.code === 'AUTH' ? 403 : e.code === 'NETWORK' ? 503 : 409, {
        code: e.code,
        error: e.message,
      });
    if (e.code === 'ENOENT') return json(res, 404, { error: 'Not found' });
    console.error('MedNova request failed:', e.code || e.name);
    return json(res, 503, {
      code: 'NETWORK',
      error: 'تعذر تأكيد العملية. أعد المحاولة بعد التحقق من الاتصال.',
    });
  }
});
server.listen(port, host, () =>
  console.log(`MedNova ${live ? 'live' : 'DEMO'}: http://${host}:${port}`),
);
