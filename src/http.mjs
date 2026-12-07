// Small HTTP helpers shared by the request handler.
import { SafetyError } from '../public/core.mjs';

export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

export function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), screen-wake-lock=(self)');
  res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
}

export function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

export const parseCookies = req =>
  Object.fromEntries(
    String(req.headers.cookie || '')
      .split(';')
      .map(x => x.trim().split('='))
      .filter(x => x.length === 2),
  );

export const sessionCookie = (name, value, maxAge) =>
  `${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=${maxAge}`;

/** Read a JSON object body of at most `limit` bytes. */
export async function readJsonBody(req, limit = 24000) {
  const parts = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new SafetyError('INVALID', 'الطلب كبير جداً.');
    parts.push(chunk);
  }
  try {
    const p = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw Error();
    return p;
  } catch {
    throw new SafetyError('INVALID', 'طلب غير صالح.');
  }
}

/**
 * Per-process limit of `max` attempts per client address and action in each window.
 * Note: on serverless hosting every instance keeps its own counters.
 */
export function makeRateLimiter({ max = 8, windowMs = 60000, now = Date.now } = {}) {
  const attempts = new Map();
  return function permit(req, action) {
    const k = req.socket.remoteAddress + '|' + action;
    const t = now();
    if (attempts.size > 10000)
      for (const [key, value] of attempts) if (value.until < t) attempts.delete(key);
    let a = attempts.get(k);
    if (!a || a.until < t) {
      a = { count: 0, until: t + windowMs };
      attempts.set(k, a);
    }
    if (++a.count > max) throw new SafetyError('AUTH', 'محاولات كثيرة؛ حاول لاحقاً.');
  };
}
