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
test('valid JPEG, PNG and WebP are re-encoded as JPEG without metadata; others refused', async () => {
  const sharp = (await import('sharp')).default;
  const make = (format, size = 400) => {
    const image = sharp({
      create: { width: size, height: 300, channels: 3, background: '#3a7' },
    });
    return image[format]()
      .withMetadata({ exif: { IFD0: { Copyright: 'private' } } })
      .toBuffer();
  };
  for (const format of ['jpeg', 'png', 'webp']) {
    const out = await sanitize((await make(format)).toString('base64'));
    const m = await sharp(out).metadata();
    assert.equal(m.format, 'jpeg');
    assert.equal(m.exif, undefined);
  }
  await assert.rejects(sanitize((await make('gif')).toString('base64')));
  await assert.rejects(sanitize((await make('png', 50)).toString('base64')));
});
