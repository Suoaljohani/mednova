import pg from 'pg';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { normalizeGTIN, fail, clean } from './public/core.mjs';
const { Pool } = pg;
export const SCHEMA =
  "CREATE TABLE IF NOT EXISTS mednova_assets_v1 (\n scope text NOT NULL REFERENCES mednova_namespace_v1(scope), gtin text NOT NULL CHECK(gtin ~ '^[0-9]{14}$'),\n identity jsonb NOT NULL, image bytea NOT NULL CHECK(octet_length(image)<=262144), hash text NOT NULL,\n source_type text NOT NULL CHECK(source_type IN ('physical','sfda','gs1','manufacturer')), source_url text NOT NULL, source_note text NOT NULL,\n state text NOT NULL CHECK(state IN ('pending','approved','withdrawn')), submitted_at timestamptz DEFAULT now(), reviewed_at timestamptz,\n PRIMARY KEY(scope,gtin)\n);\nCREATE TABLE IF NOT EXISTS mednova_asset_audit_v1 (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,scope text NOT NULL REFERENCES mednova_namespace_v1(scope),gtin text NOT NULL, event text NOT NULL,actor text NOT NULL,hash text NOT NULL,at timestamptz DEFAULT now(), details jsonb NOT NULL DEFAULT '{}'::jsonb);";
const META = 'gtin,identity,hash,source_type,source_url,source_note,state,submitted_at,reviewed_at';
const PRODUCT = 'id AS "productId",name,name_ar AS "nameAr",strength,form,gtin';
export const same = (a, b) =>
  !!a &&
  !!b &&
  ['productId', 'name', 'nameAr', 'strength', 'form', 'gtin'].every(k => a[k] === b[k]);
export function gtin(raw) {
  const g = normalizeGTIN(raw);
  if (!g) fail('INVALID', 'رقم GTIN غير صالح.');
  return g;
}
export function source(p) {
  const t = clean(p.sourceType),
    u = clean(p.sourceUrl),
    n = clean(p.sourceNote);
  if (
    !['physical', 'sfda', 'gs1', 'manufacturer'].includes(t) ||
    p.rights !== true ||
    !n ||
    n.length > 500 ||
    u.length > 1200 ||
    (t !== 'physical' && !u)
  )
    fail('INVALID', 'حدد المصدر وحق استخدام الصورة.');
  if (u) {
    try {
      const x = new URL(u);
      if (x.protocol !== 'https:' || x.username || x.password) throw Error();
      if (t === 'sfda' && !(x.hostname === 'sfda.gov.sa' || x.hostname.endsWith('.sfda.gov.sa')))
        throw Error();
      if (
        t === 'gs1' &&
        !['gs1.org', 'gs1.org.sa'].some(h => x.hostname === h || x.hostname.endsWith('.' + h))
      )
        throw Error();
    } catch {
      fail('INVALID', 'رابط المصدر غير صالح.');
    }
  }
  return { t, u, n };
}
export async function sanitize(v) {
  if (typeof v !== 'string' || v.length > 820000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(v))
    fail('INVALID', 'الصورة غير صالحة.');
  try {
    const b = Buffer.from(v, 'base64');
    if (b.length < 32 || b.length > 600000) throw Error();
    const im = sharp(b, { limitInputPixels: 12000000, failOn: 'error' }),
      m = await im.metadata();
    if (
      !['jpeg', 'png', 'webp'].includes(m.format) ||
      m.width < 80 ||
      m.height < 80 ||
      (m.pages || 1) > 1
    )
      throw Error();
    const out = await im
      .rotate()
      .resize({ width: 900, height: 900, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#fff' })
      .jpeg({ quality: 82 })
      .toBuffer();
    if (out.length > 262144) throw Error();
    return out;
  } catch {
    fail('INVALID', 'استخدم صورة JPEG أو PNG أو WebP واضحة بحجم مناسب.');
  }
}
export function makeAssetStore({
  scope,
  initializeInventory,
  connectionString = process.env.DATABASE_URL,
}) {
  const url = new URL(connectionString);
  if (process.env.VERCEL) url.searchParams.set('sslmode', 'verify-full');
  const pool = new Pool({
    connectionString: url.toString(),
    max: 2,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 10000,
    allowExitOnIdle: true,
  });
  pool.on('error', e => console.error('Asset pool', e.code || e.name));
  let initPromise;
  function init() {
    if (!initPromise)
      initPromise = (async () => {
        await initializeInventory();
        const c = await pool.connect();
        try {
          await c.query('BEGIN');
          await c.query('SELECT pg_advisory_xact_lock(78431922)');
          await c.query(SCHEMA);
          await c.query('COMMIT');
        } catch (e) {
          await c.query('ROLLBACK').catch(() => {});
          throw e;
        } finally {
          c.release();
        }
      })().catch(e => {
        initPromise = null;
        throw e;
      });
    return initPromise;
  }
  async function tx(fn) {
    await init();
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SET LOCAL lock_timeout='8s'");
      await c.query("SET LOCAL statement_timeout='15s'");
      await c.query('SELECT scope FROM mednova_namespace_v1 WHERE scope=$1 FOR UPDATE', [scope]);
      const v = await fn(c);
      await c.query('COMMIT');
      return v;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }
  const product = async (c, g) =>
    (
      await c.query('SELECT ' + PRODUCT + ' FROM mednova_products_v1 WHERE scope=$1 AND gtin=$2', [
        scope,
        g,
      ])
    ).rows[0] || null;
  async function lookup(raw, priv = false) {
    await init();
    const g = gtin(raw),
      p = await product(pool, g),
      a =
        (
          await pool.query(
            'SELECT ' +
              META +
              " FROM mednova_assets_v1 WHERE scope=$1 AND gtin=$2 AND ($3::boolean OR state='approved')",
            [scope, g, priv],
          )
        ).rows[0] || null;
    const matched = !!(a && a.state === 'approved' && same(a.identity, p));
    return { gtin: g, product: p, asset: priv || matched ? a : null, matched };
  }
  async function list(priv = false) {
    await init();
    const rows = (
      await pool.query(
        'SELECT ' +
          META +
          " FROM mednova_assets_v1 WHERE scope=$1 AND ($2::boolean OR state='approved') ORDER BY submitted_at DESC LIMIT 250",
        [scope, priv],
      )
    ).rows;
    const products = (
      await pool.query(
        'SELECT ' +
          PRODUCT +
          ' FROM mednova_products_v1 WHERE scope=$1 AND gtin IS NOT NULL ORDER BY name',
        [scope],
      )
    ).rows;
    const by = new Map(products.map(p => [p.gtin, p]));
    return {
      assets: rows
        .filter(a => priv || same(a.identity, by.get(a.gtin)))
        .map(a => ({ ...a, matched: a.state === 'approved' && same(a.identity, by.get(a.gtin)) })),
      products,
    };
  }
  async function save(p, actor) {
    const g = gtin(p.gtin),
      s = source(p),
      image = await sanitize(p.image),
      hash = createHash('sha256').update(image).digest('hex');
    return tx(async c => {
      const ident = await product(c, g);
      if (!ident) fail('UNKNOWN', 'سجل الصنف وGTIN أولاً.');
      const old = (
        await c.query('SELECT state FROM mednova_assets_v1 WHERE scope=$1 AND gtin=$2', [scope, g])
      ).rows[0];
      if (old?.state === 'approved') fail('INVALID', 'اسحب اعتماد الصورة الحالية أولاً.');
      if (
        !old &&
        (await c.query('SELECT count(*)::int AS n FROM mednova_assets_v1 WHERE scope=$1', [scope]))
          .rows[0].n >= 250
      )
        fail('INVALID', 'بلغت المكتبة حد 250 صورة.');
      await c.query(
        "INSERT INTO mednova_assets_v1(scope,gtin,identity,image,hash,source_type,source_url,source_note,state) VALUES($1,$2,$3::jsonb,$4,$5,$6,$7,$8,'pending') ON CONFLICT(scope,gtin) DO UPDATE SET identity=excluded.identity,image=excluded.image,hash=excluded.hash,source_type=excluded.source_type,source_url=excluded.source_url,source_note=excluded.source_note,state='pending',submitted_at=now(),reviewed_at=NULL",
        [scope, g, JSON.stringify(ident), image, hash, s.t, s.u, s.n],
      );
      await c.query(
        "INSERT INTO mednova_asset_audit_v1(scope,gtin,event,actor,hash,details) VALUES($1,$2,'SUBMIT',$3,$4,$5::jsonb)",
        [scope, g, actor, hash, JSON.stringify({ ...s, rights: true })],
      );
      return { gtin: g, state: 'pending', hash };
    });
  }
  async function review(p, actor) {
    const g = gtin(p.gtin);
    if (!['approved', 'withdrawn'].includes(p.state)) fail('INVALID', 'قرار غير صالح.');
    return tx(async c => {
      const a = (
        await c.query('SELECT ' + META + ' FROM mednova_assets_v1 WHERE scope=$1 AND gtin=$2', [
          scope,
          g,
        ])
      ).rows[0];
      if (!a || a.hash !== p.hash) fail('CHANGED', 'تغيرت الصورة، أعد المعاينة.');
      if (
        p.state === 'approved' &&
        (a.state !== 'pending' || p.verified !== true || !same(a.identity, await product(c, g)))
      )
        fail('INVALID', 'راجع مطابقة العبوة وGTIN والاسم والتركيز والشكل أولاً.');
      await c.query(
        'UPDATE mednova_assets_v1 SET state=$3,reviewed_at=now() WHERE scope=$1 AND gtin=$2',
        [scope, g, p.state],
      );
      await c.query(
        'INSERT INTO mednova_asset_audit_v1(scope,gtin,event,actor,hash) VALUES($1,$2,$3,$4,$5)',
        [scope, g, p.state === 'approved' ? 'APPROVE' : 'WITHDRAW', actor, a.hash],
      );
      return { gtin: g, state: p.state };
    });
  }
  async function preview(raw) {
    await init();
    const r = await pool.query(
      'SELECT image,hash FROM mednova_assets_v1 WHERE scope=$1 AND gtin=$2',
      [scope, gtin(raw)],
    );
    if (!r.rowCount) fail('UNKNOWN', 'لا توجد صورة.');
    return { image: r.rows[0].image.toString('base64'), hash: r.rows[0].hash };
  }
  async function image(raw, hash) {
    await init();
    const r = await pool.query(
      "SELECT a.image FROM mednova_assets_v1 a JOIN mednova_products_v1 p ON p.scope=a.scope AND p.gtin=a.gtin WHERE a.scope=$1 AND a.gtin=$2 AND a.state='approved' AND a.hash=$3 AND a.identity=jsonb_build_object('productId',p.id,'name',p.name,'nameAr',p.name_ar,'strength',p.strength,'form',p.form,'gtin',p.gtin)",
      [scope, gtin(raw), hash],
    );
    return r.rows[0]?.image || null;
  }
  async function match(batch) {
    if (!batch?.gtin || !batch.approved) return null;
    const v = await lookup(batch.gtin);
    return v.matched && same(v.asset.identity, batch)
      ? '/api/asset-image/' + v.gtin + '/' + v.asset.hash
      : null;
  }
  async function health() {
    await init();
    return true;
  }
  return { lookup, list, save, review, preview, image, match, health };
}
