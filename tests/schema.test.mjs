// The stores create their tables from the SCHEMA strings; db/*.sql are the reviewable copies.
// Keep both in step: change the SCHEMA string, then copy it to the .sql file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { SCHEMA as INVENTORY } from '../postgres-store.mjs';
import { SCHEMA as ASSETS } from '../asset-store.mjs';

const sql = name => readFile(new URL('../db/' + name, import.meta.url), 'utf8');

test('db/schema.sql matches the inventory store schema', async () => {
  assert.equal(await sql('schema.sql'), INVENTORY);
});
test('db/assets-schema.sql matches the asset store schema', async () => {
  assert.equal(await sql('assets-schema.sql'), ASSETS);
});
