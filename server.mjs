// MedNova server entry point. Request handling lives in src/handler.mjs.
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './src/config.mjs';
import { createHandler } from './src/handler.mjs';
import { makeStore } from './postgres-store.mjs';
import { makeAssetStore } from './asset-store.mjs';

const config = loadConfig();
const store = makeStore({ scope: config.scope, demo: !config.live });
const assetStore = makeAssetStore({ scope: config.scope, initializeInventory: store.initialize });
const root = fileURLToPath(new URL('./public/', import.meta.url));

const server = createServer(createHandler({ config, store, assetStore, root }));
server.listen(config.port, config.host, () =>
  console.log(`MedNova ${config.live ? 'live' : 'DEMO'}: http://${config.host}:${config.port}`),
);
