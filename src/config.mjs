// Runtime configuration, read once from the environment and validated up front.
export function loadConfig(env = process.env) {
  const live = env.MEDNOVA_MODE === 'live';
  const config = {
    live,
    mode: live ? 'live' : 'demo',
    port: Number(env.PORT || 3000),
    host: env.HOST || '127.0.0.1',
    location: env.MEDNOVA_LOCATION || 'MAIN',
    origin: env.MEDNOVA_ORIGIN,
    secret: env.MEDNOVA_SESSION_SECRET || '',
    adminKey: env.MEDNOVA_ADMIN_KEY || '',
    deviceKey: env.MEDNOVA_DEVICE_KEY || '',
    assetKey: env.MEDNOVA_ASSET_KEY || '',
    vercel: Boolean(env.VERCEL),
  };
  config.assetConfigured = config.assetKey.length >= 32;
  config.scope = config.mode + '-' + (env.VERCEL_ENV || 'local');

  if (
    live &&
    (config.secret.length < 32 ||
      config.adminKey.length < 24 ||
      config.deviceKey.length < 24 ||
      new Set([config.secret, config.adminKey, config.deviceKey]).size !== 3 ||
      !config.origin?.startsWith('https://'))
  )
    throw Error('Live mode requires separate strong secrets and HTTPS MEDNOVA_ORIGIN.');
  // Clinical mode is intentionally disabled on public Vercel deployments until institutional approval.
  if (config.vercel && live)
    throw new Error('Clinical mode on Vercel is not approved in this release.');
  return config;
}
