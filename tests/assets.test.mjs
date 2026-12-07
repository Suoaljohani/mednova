import test from 'node:test';
import assert from 'node:assert/strict';
import { gtin, source, same, sanitize } from '../asset-store.mjs';
test('GTIN and source validation', () => {
  assert.equal(gtin('4006381333931'), '04006381333931');
  assert.throws(() => gtin('123'));
  assert.throws(() => source({ sourceType: 'physical', sourceNote: 'x', rights: false }));
  assert.throws(() =>
    source({
      sourceType: 'sfda',
      sourceNote: 'x',
      rights: true,
      sourceUrl: 'https://sfda.gov.sa.example.com',
    }),
  );
  assert.equal(
    source({
      sourceType: 'sfda',
      sourceNote: 'x',
      rights: true,
      sourceUrl: 'https://sdi.sfda.gov.sa/',
    }).t,
    'sfda',
  );
});
test('identity mismatch and invalid image rejected', async () => {
  assert.equal(same({ gtin: '1', strength: '10' }, { gtin: '1', strength: '20' }), false);
  await assert.rejects(sanitize('not base64!'));
  await assert.rejects(
    sanitize(Buffer.from('<svg>' + 'x'.repeat(100) + '</svg>').toString('base64')),
  );
});
