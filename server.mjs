// MedNova server entry point. Request handling lives in src/handler.mjs.
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { ConfigError, loadConfig } from './src/config.mjs';
import { createHandler } from './src/handler.mjs';
import { makeSharedRateLimiter } from './src/http.mjs';
import { setupPage } from './src/setup-page.mjs';
import { makeStore } from './postgres-store.mjs';
import { makeAssetStore } from './asset-store.mjs';

function build() {
  const config = loadConfig();
  const store = makeStore({ connectionString: config.databaseUrl, scope: config.scope });
  const assetStore = makeAssetStore({
    connectionString: config.databaseUrl,
    scope: config.scope,
    initializeInventory: store.initialize,
  });
  const root = fileURLToPath(new URL('./public/', import.meta.url));
  return {
    config,
    handle: createHandler({
      config,
      store,
      assetStore,
      root,
      permit: makeSharedRateLimiter({ hit: store.hit }),
      permitPin: makeSharedRateLimiter({ hit: store.hit, max: 30 }),
    }),
  };
}

let app;
try {
  app = build();
} catch (e) {
  if (!(e instanceof ConfigError)) throw e;
  // Not configured: refuse to run, and say what is missing (names only, never values).
  console.error(e.message);
  app = { handle: setupPage(e.problems) };
}

const port = Number(process.env.PORT || 3000),
  host = process.env.HOST || '127.0.0.1';
createServer(app.handle).listen(port, host, () =>
  console.log(
    app.config
      ? `MedNova (${app.config.environment}): http://${host}:${port} — served as ${app.config.origin}`
      : `MedNova is NOT configured; serving the setup page on http://${host}:${port}`,
  ),
);
