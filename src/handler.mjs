// The MedNova HTTP request handler: API routes, authorization and static files.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { processRequest } from '../public/engine.mjs';
import { SafetyError } from '../public/core.mjs';
import { reportPeriod } from '../public/inventory.mjs';
import { equal, makeTokens } from './auth.mjs';
import { serverPins } from './pin.mjs';
import {
  MIME,
  makeRateLimiter,
  parseCookies,
  readJsonBody,
  sendJson,
  sessionCookie,
  setSecurityHeaders,
} from './http.mjs';

const ADMIN_SESSION_SECONDS = 3600 * 8;
const DEVICE_SESSION_SECONDS = 3600 * 24 * 180;
const ADMIN_ACTIONS = new Set([
  'list',
  'save',
  'intake-lookup',
  'receive',
  'staff-save',
  'department-save',
  'par-save',
  'recall',
  'recall-lift',
  'stocktake',
  'report',
]);
const ASSET_IMAGE_PATH = /^\/api\/asset-image\/\d{14}\/[a-f0-9]{64}$/;

/** Add a cookie without dropping one already set on this response. */
function addCookie(res, cookie) {
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, cookie) : cookie);
}

export function createHandler({
  config,
  store,
  assetStore,
  root,
  pins = serverPins,
  permit = makeRateLimiter(),
  // Staff PIN entry, per client address. Each badge also locks after repeated wrong PINs.
  permitPin = makeRateLimiter({ max: 30 }),
}) {
  const { live, mode, location } = config;
  const tokens = makeTokens({ secret: config.secret, location });
  const publicRoot = root.endsWith(sep) ? root : root + sep;

  async function health(res) {
    try {
      return sendJson(res, 200, {
        ...(await store.health()),
        mode,
        assetLibrary: await assetStore.health().catch(() => false),
        assetWritesConfigured: config.assetConfigured,
      });
    } catch (e) {
      console.error('MedNova health failed:', e.code || e.name);
      return sendJson(res, 503, { ok: false, database: 'postgresql', mode });
    }
  }

  async function assetImage(req, res, path) {
    const [, , , gtin, hash] = path.split('/');
    const c = parseCookies(req);
    if (
      live &&
      !tokens.verify(c.mn_device || '', 'kiosk') &&
      !tokens.verify(c.mn_admin || '', 'admin')
    )
      return sendJson(res, 403, { error: 'Not authorized' });
    const img = await assetStore.image(gtin, hash);
    if (!img) return sendJson(res, 404, { error: 'Not found' });
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': img.length });
    return res.end(img);
  }

  function originAllowed(req) {
    const { origin, host } = req.headers;
    if (req.headers['sec-fetch-site'] === 'cross-site') return false;
    if (live) return origin === config.origin;
    return !origin || origin === `http://${host}` || origin === `https://${host}`;
  }

  async function assetAction(req, res, action, p, admin) {
    if (!admin) throw new SafetyError('AUTH', 'مكتبة الصور مخصصة للإدارة.');
    const hasKey = config.assetConfigured && equal(p.key || '', config.assetKey);
    if (p.key && !hasKey) {
      permit(req, 'asset-auth');
      throw new SafetyError('AUTH', 'رمز إدارة الصور غير صحيح أو غير مفعّل.');
    }
    if (action === 'asset-list')
      return sendJson(res, 200, {
        ...(await assetStore.list(hasKey)),
        configured: config.assetConfigured,
        privileged: hasKey,
      });
    if (action === 'asset-find')
      return sendJson(res, 200, {
        ...(await assetStore.lookup(p.gtin, hasKey)),
        configured: config.assetConfigured,
      });
    if (!hasKey) throw new SafetyError('AUTH', 'يلزم رمز إدارة الصور الخاص.');
    if (action === 'asset-save') return sendJson(res, 200, await assetStore.save(p, admin.id));
    if (action === 'asset-review') return sendJson(res, 200, await assetStore.review(p, admin.id));
    if (action === 'asset-preview') return sendJson(res, 200, await assetStore.preview(p.gtin));
    throw new SafetyError('INVALID', 'طلب غير معروف.');
  }

  async function api(req, res, path) {
    if (req.method !== 'POST')
      return sendJson(res, 405, { code: 'INVALID', error: 'طريقة غير مدعومة.' });
    if (!originAllowed(req))
      return sendJson(res, 403, { code: 'AUTH', error: 'مصدر الطلب غير مصرح.' });
    if (!String(req.headers['content-type'] || '').startsWith('application/json'))
      return sendJson(res, 415, { code: 'INVALID', error: 'طلب غير مدعوم.' });

    const action = path.slice(5);
    const p = await readJsonBody(req, action === 'asset-save' ? 850000 : 24000);
    const c = parseCookies(req);

    // Demo visitors each get their own anonymous identity; live mode uses signed sessions.
    const demoId = /^[0-9a-f-]{36}$/i.test(c.mn_demo || '') ? c.mn_demo : randomUUID();
    if (!live && c.mn_demo !== demoId)
      addCookie(
        res,
        'mn_demo=' +
          demoId +
          '; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400' +
          (config.vercel ? '; Secure' : ''),
      );
    // Administrators: the cookie names a session that the engine checks on every request
    // (who, still active, still an administrator, not idle or expired). In live mode the
    // cookie is also signed; in demo mode it is bound to the visitor's demo identity.
    const client = live ? 'web' : 'demo-' + demoId;
    const adminToken = live
      ? tokens.verify(c.mn_admin || '', 'admin')?.id
      : /^[0-9a-f-]{36}$/i.test(c.mn_admin || '')
        ? c.mn_admin
        : null;
    const admin = adminToken
      ? { role: 'admin', id: 'admin', session: adminToken, client, location, demo: !live }
      : null;
    const signin = { role: 'signin', id: client, location, demo: !live };
    const adminCookie = (value, age) =>
      live
        ? sessionCookie('mn_admin', value && tokens.issue('admin', value, age), age)
        : `mn_admin=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}` +
          (config.vercel ? '; Secure' : '');
    const whoami = async () => {
      if (!admin) return null;
      try {
        return (await store.transact(s => processRequest(s, 'admin-whoami', {}, admin, pins)))
          .admin;
      } catch (e) {
        if (e.code === 'AUTH') return null;
        throw e;
      }
    };
    const device = live
      ? tokens.verify(c.mn_device || '', 'kiosk')
      : { id: 'demo-device-' + demoId, role: 'kiosk', location, demo: true };

    if (action === 'status') {
      const who = p.admin ? await whoami() : null;
      return sendJson(res, 200, {
        mode,
        authorized: !!(p.admin ? who : device),
        location,
        database: 'postgresql',
        ...(who ? { admin: who } : {}),
      });
    }
    if (action === 'admin-login') {
      let r;
      if (p.badge !== undefined) {
        // Personal sign-in: badge and PIN of a staff member allowed to administer.
        permitPin(req, 'pin');
        r = await store.transact(s => processRequest(s, 'admin-signin', p, signin, pins));
      } else {
        // The shared key: setup of the first administrator, then emergencies only.
        if (!live) throw new SafetyError('AUTH', 'النسخة التجريبية تستخدم بطاقة المسؤول.');
        permit(req, action);
        if (!equal(p.secret || '', config.adminKey)) throw new SafetyError('AUTH', 'رمز غير صحيح.');
        r = await store.transact(s =>
          processRequest(s, 'admin-key-signin', { name: p.name, reason: p.reason }, signin, pins),
        );
      }
      addCookie(res, adminCookie(r.session, ADMIN_SESSION_SECONDS));
      return sendJson(res, 200, { ok: true, admin: r.admin });
    }
    if (action === 'enroll') {
      if (!live) return sendJson(res, 200, { ok: true });
      permit(req, action);
      if (!equal(p.secret || '', config.deviceKey)) throw new SafetyError('AUTH', 'رمز غير صحيح.');
      res.setHeader(
        'Set-Cookie',
        sessionCookie(
          'mn_device',
          tokens.issue('kiosk', randomUUID(), DEVICE_SESSION_SECONDS),
          DEVICE_SESSION_SECONDS,
        ),
      );
      return sendJson(res, 200, { ok: true });
    }
    if (action === 'logout') {
      if (admin)
        await store
          .transact(s => processRequest(s, 'admin-signout', {}, admin, pins))
          .catch(() => {});
      addCookie(res, adminCookie('', 0));
      return sendJson(res, 200, { ok: true });
    }

    const isAsset = action.startsWith('asset-');
    const actor = isAsset || ADMIN_ACTIONS.has(action) ? admin : device;
    if (!actor) throw new SafetyError('AUTH', 'غير مصرح لهذا الجهاز أو الحساب.');
    if (isAsset) {
      // The image library has its own store: check the administrator here and name them.
      const who = await whoami();
      if (!who) throw new SafetyError('AUTH', 'انتهت جلسة الإدارة. سجّل الدخول ببطاقتك ورمزك.');
      return assetAction(req, res, action, p, { ...admin, id: who.name });
    }

    if (action === 'staff-login' || (action === 'check' && p.verifier)) permitPin(req, 'pin');
    // A report reads the audit events of its period, not only the latest ones.
    const options = action === 'report' ? { auditPeriod: reportPeriod(p) } : undefined;
    const result = await store.transact(s => processRequest(s, action, p, actor, pins), options);
    if ((action === 'scan' || action === 'intake-lookup') && result.batch) {
      // The reference image is optional: never fail the inventory result because of it.
      try {
        result.assetImage = await assetStore.match(result.batch);
      } catch {
        result.assetImage = null;
      }
    }
    return sendJson(res, 200, result);
  }

  async function staticFile(req, res, path) {
    if (req.method !== 'GET' && req.method !== 'HEAD')
      return sendJson(res, 405, { error: 'Method not allowed' });
    const relative = decodeURIComponent(path === '/' ? '/index.html' : path);
    const target = resolve(root, '.' + relative);
    if (!target.startsWith(publicRoot) || !MIME[extname(target)])
      return sendJson(res, 404, { error: 'Not found' });
    const data = await readFile(target);
    res.writeHead(200, { 'Content-Type': MIME[extname(target)] });
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  return async function handle(req, res) {
    setSecurityHeaders(res);
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (path === '/api/health' && req.method === 'GET') return await health(res);
      if (req.method === 'GET' && ASSET_IMAGE_PATH.test(path))
        return await assetImage(req, res, path);
      if (path.startsWith('/api/')) return await api(req, res, path);
      return await staticFile(req, res, path);
    } catch (e) {
      if (e instanceof SafetyError)
        return sendJson(res, e.code === 'AUTH' ? 403 : e.code === 'NETWORK' ? 503 : 409, {
          code: e.code,
          error: e.message,
        });
      if (e.code === 'ENOENT') return sendJson(res, 404, { error: 'Not found' });
      console.error('MedNova request failed:', e.code || e.name);
      return sendJson(res, 503, {
        code: 'NETWORK',
        error: 'تعذر تأكيد العملية. أعد المحاولة بعد التحقق من الاتصال.',
      });
    }
  };
}
