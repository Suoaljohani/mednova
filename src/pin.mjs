// Server-side PIN hashing for staff sign-in. PINs are short, so the real protection is the
// per-badge lockout in the engine plus rate limiting; scrypt slows offline guessing if the
// database leaks.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const N = 16384,
  KEY_LENGTH = 32;

export const serverPins = {
  hashPin(pin) {
    const salt = randomBytes(16);
    const hash = scryptSync(String(pin), salt, KEY_LENGTH, { N });
    return `scrypt$${N}$${salt.toString('base64')}$${hash.toString('base64')}`;
  },
  verifyPin(pin, stored) {
    const [kind, n, salt, hash] = String(stored || '').split('$');
    if (kind !== 'scrypt' || Number(n) !== N || !salt || !hash) return false;
    const expected = Buffer.from(hash, 'base64');
    const actual = scryptSync(String(pin), Buffer.from(salt, 'base64'), expected.length, { N });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  },
};
