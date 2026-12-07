// Signed session tokens for the admin console and enrolled scan devices.
import { createHmac, timingSafeEqual } from 'node:crypto';

/** Constant-time string comparison. */
export function equal(a, b) {
  const aa = Buffer.from(String(a)),
    bb = Buffer.from(String(b));
  return aa.length === bb.length && timingSafeEqual(aa, bb);
}

export function makeTokens({ secret, location, now = Date.now }) {
  const sign = value => createHmac('sha256', secret).update(value).digest('base64url');
  /** Issue a token for `role` valid for `ageSeconds`, bound to this location. */
  function issue(role, id, ageSeconds) {
    const body = Buffer.from(
      JSON.stringify({ role, id, location, until: now() + ageSeconds * 1000 }),
    ).toString('base64url');
    return body + '.' + sign(body);
  }
  /** Return the token payload if it is authentic, unexpired and for `role`; otherwise null. */
  function verify(token, role) {
    try {
      const [body, signature] = token.split('.');
      if (!equal(sign(body), signature)) return null;
      const p = JSON.parse(Buffer.from(body, 'base64url'));
      return p.role === role && p.location === location && p.until > now() ? p : null;
    } catch {
      return null;
    }
  }
  return { issue, verify };
}
