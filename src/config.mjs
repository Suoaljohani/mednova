// Runtime configuration, read once from the environment and validated up front. There is one
// mode: the real one. A deployment that lacks any required setting does not run; it serves a
// page naming what is missing (never the values) until it is configured.

export class ConfigError extends Error {
  constructor(problems) {
    super('MedNova is not configured: ' + problems.join('; '));
    this.problems = problems;
  }
}

const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;
const HTTPS_ORIGIN = /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i;

export function loadConfig(env = process.env) {
  const vercel = Boolean(env.VERCEL);
  const environment = env.VERCEL_ENV || 'local';
  const origin = String(env.MEDNOVA_ORIGIN || '').replace(/\/+$/, '');
  const config = {
    port: Number(env.PORT || 3000),
    host: env.HOST || '127.0.0.1',
    location: env.MEDNOVA_LOCATION || 'MAIN',
    origin,
    secure: origin.startsWith('https://'),
    secret: env.MEDNOVA_SESSION_SECRET || '',
    adminKey: env.MEDNOVA_ADMIN_KEY || '',
    assetKey: env.MEDNOVA_ASSET_KEY || '',
    databaseUrl: env.DATABASE_URL || '',
    vercel,
    environment,
    // Each Vercel environment (production, preview, development) keeps its own records, even
    // if two of them were pointed at the same database by mistake.
    scope: 'live-' + environment,
  };
  config.assetConfigured = config.assetKey.length >= 32;

  const problems = [];
  if (!/^postgres(ql)?:\/\//.test(config.databaseUrl))
    problems.push('DATABASE_URL: the PostgreSQL (Neon) connection string');
  if (config.secret.length < 32)
    problems.push('MEDNOVA_SESSION_SECRET: a random value of at least 32 characters');
  if (config.adminKey.length < 24)
    problems.push('MEDNOVA_ADMIN_KEY: a random value of at least 24 characters');
  if (config.secret && config.secret === config.adminKey)
    problems.push('MEDNOVA_SESSION_SECRET and MEDNOVA_ADMIN_KEY must be different values');
  if (!(HTTPS_ORIGIN.test(origin) || (!vercel && LOCAL_ORIGIN.test(origin))))
    problems.push(
      'MEDNOVA_ORIGIN: the exact https:// address people open, e.g. https://mednova.example.org' +
        (vercel ? '' : ' (http://localhost:PORT is accepted on a local computer only)'),
    );
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(config.location))
    problems.push('MEDNOVA_LOCATION: letters, digits, - or _ only (for example MAIN)');
  if (
    config.assetKey &&
    (!config.assetConfigured || [config.secret, config.adminKey].includes(config.assetKey))
  )
    problems.push('MEDNOVA_ASSET_KEY (optional): at least 32 characters and its own value');
  if (problems.length) throw new ConfigError(problems);
  return config;
}
