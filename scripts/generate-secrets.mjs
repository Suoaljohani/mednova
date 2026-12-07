// Prints fresh random values for MedNova's two required secrets. Run it on your own computer:
//   node scripts/generate-secrets.mjs
// Paste each value into the hosting settings (Vercel → Settings → Environment Variables).
// Never commit them, send them in chat or email, or reuse them between environments.
import { randomBytes } from 'node:crypto';

const value = bytes => randomBytes(bytes).toString('base64url');
const lines = [
  ['MEDNOVA_SESSION_SECRET', value(48)],
  ['MEDNOVA_ADMIN_KEY', value(32)],
];
if (process.argv.includes('--with-asset-key')) lines.push(['MEDNOVA_ASSET_KEY', value(36)]);

console.log('\nMedNova secrets (new each time this runs). Keep them private.\n');
for (const [name, v] of lines) console.log(`${name}=${v}`);
console.log(
  '\nMEDNOVA_ADMIN_KEY is the shared key: give it to no one who does not need it. It sets up\n' +
    'the first administrator, then works only for emergencies, with a reason, for one hour.\n',
);
