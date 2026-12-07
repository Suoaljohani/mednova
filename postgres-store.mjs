import pg from 'pg';
import { newState } from './public/engine.mjs';
import { SafetyError } from './public/core.mjs';
import { seedDepartments, seedStaff } from './public/staff.mjs';
import { REPORT_EVENTS, seedPar } from './public/inventory.mjs';
import { serverPins } from './src/pin.mjs';
const { Pool } = pg;
export const SCHEMA =
  "CREATE TABLE IF NOT EXISTS mednova_namespace_v1 (\n scope text PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now()\n);\nCREATE TABLE IF NOT EXISTS mednova_products_v1 (\n scope text NOT NULL REFERENCES mednova_namespace_v1(scope), id text NOT NULL,\n name text NOT NULL, name_ar text NOT NULL, strength text NOT NULL, form text NOT NULL,\n gtin text, lasa boolean NOT NULL, high_alert boolean NOT NULL,\n PRIMARY KEY(scope,id), UNIQUE(scope,gtin)\n);\nCREATE TABLE IF NOT EXISTS mednova_batches_v1 (\n scope text NOT NULL, id text NOT NULL, product_id text NOT NULL,\n code text NOT NULL, lot text NOT NULL, expiry date NOT NULL, location text NOT NULL,\n quantity integer NOT NULL CHECK(quantity>=0), status text NOT NULL CHECK(status IN ('active','held','recalled')),\n approved boolean NOT NULL, payload jsonb NOT NULL,\n PRIMARY KEY(scope,id), UNIQUE(scope,code), FOREIGN KEY(scope,product_id) REFERENCES mednova_products_v1(scope,id)\n);\nCREATE INDEX IF NOT EXISTS mednova_fefo_v1 ON mednova_batches_v1(scope,product_id,location,expiry)\n WHERE approved AND status='active' AND quantity>0;\nCREATE TABLE IF NOT EXISTS mednova_sessions_v1 (\n scope text NOT NULL REFERENCES mednova_namespace_v1(scope), id text NOT NULL,\n expires_ms bigint NOT NULL, payload jsonb NOT NULL, PRIMARY KEY(scope,id)\n);\nCREATE TABLE IF NOT EXISTS mednova_serials_v1 (\n scope text NOT NULL REFERENCES mednova_namespace_v1(scope), serial_key text NOT NULL,\n receipt text NOT NULL, PRIMARY KEY(scope,serial_key)\n);\nCREATE TABLE IF NOT EXISTS mednova_audit_v1 (\n seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,\n scope text NOT NULL REFERENCES mednova_namespace_v1(scope), id text NOT NULL,\n event text NOT NULL, at timestamptz NOT NULL, payload jsonb NOT NULL, UNIQUE(scope,id)\n);\nCREATE INDEX IF NOT EXISTS mednova_audit_recent_v1 ON mednova_audit_v1(scope,seq DESC);\nCREATE TABLE IF NOT EXISTS mednova_staff_v1 (\n scope text NOT NULL REFERENCES mednova_namespace_v1(scope), id text NOT NULL,\n badge text NOT NULL, active boolean NOT NULL, payload jsonb NOT NULL,\n PRIMARY KEY(scope,id), UNIQUE(scope,badge)\n);\nCREATE TABLE IF NOT EXISTS mednova_departments_v1 (\n scope text NOT NULL REFERENCES mednova_namespace_v1(scope), id text NOT NULL,\n payload jsonb NOT NULL, PRIMARY KEY(scope,id)\n);\nCREATE TABLE IF NOT EXISTS mednova_par_v1 (\n scope text NOT NULL REFERENCES mednova_namespace_v1(scope), product_id text NOT NULL,\n location text NOT NULL, min_quantity integer NOT NULL CHECK(min_quantity>0),\n PRIMARY KEY(scope,product_id,location)\n);\nCREATE INDEX IF NOT EXISTS mednova_audit_event_v1 ON mednova_audit_v1(scope,event,at);\n";
// Version 2 added the staff and department tables, version 3 reorder levels and an audit
// index for period reports. Each is created only if missing, so starting this release on an
// older database adds them without touching existing data.
export const SCHEMA_VERSION = 3;
/** The most audit events a period report reads; beyond that it says it is incomplete. */
export const REPORT_EVENT_LIMIT = 20000;
export function makeStore({
  connectionString = process.env.DATABASE_URL,
  scope = 'demo-local',
  demo = true,
  pool: provided,
  pins = serverPins,
} = {}) {
  if (!provided && !connectionString)
    throw new Error('DATABASE_URL is required; no SQLite or in-memory fallback.');
  const url = provided ? null : new URL(connectionString);
  if (url && !['postgres:', 'postgresql:'].includes(url.protocol))
    throw new Error('Invalid PostgreSQL configuration');
  if (url && process.env.VERCEL) url.searchParams.set('sslmode', 'verify-full');
  const pool =
    provided ||
    new Pool({
      connectionString: url.toString(),
      max: 3,
      connectionTimeoutMillis: 10000,
      idleTimeoutMillis: 10000,
      allowExitOnIdle: true,
    });
  pool.on?.('error', e => console.error('MedNova database pool error:', e.code || e.name));
  let initialized;
  async function writeBatch(c, b) {
    await c.query(
      'INSERT INTO mednova_products_v1(scope,id,name,name_ar,strength,form,gtin,lasa,high_alert) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(scope,id) DO UPDATE SET name=excluded.name,name_ar=excluded.name_ar,strength=excluded.strength,form=excluded.form,gtin=excluded.gtin,lasa=excluded.lasa,high_alert=excluded.high_alert',
      [scope, b.productId, b.name, b.nameAr, b.strength, b.form, b.gtin, b.lasa, b.highAlert],
    );
    await c.query(
      'INSERT INTO mednova_batches_v1(scope,id,product_id,code,lot,expiry,location,quantity,status,approved,payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb) ON CONFLICT(scope,id) DO UPDATE SET product_id=excluded.product_id,code=excluded.code,lot=excluded.lot,expiry=excluded.expiry,location=excluded.location,quantity=excluded.quantity,status=excluded.status,approved=excluded.approved,payload=excluded.payload',
      [
        scope,
        b.id,
        b.productId,
        b.code,
        b.lot,
        b.expiry,
        b.location,
        b.quantity,
        b.status,
        b.approved,
        JSON.stringify(b),
      ],
    );
  }
  async function writeStaff(c, x) {
    await c.query(
      'INSERT INTO mednova_staff_v1(scope,id,badge,active,payload) VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT(scope,id) DO UPDATE SET badge=excluded.badge,active=excluded.active,payload=excluded.payload',
      [scope, x.id, x.badge, x.active, JSON.stringify(x)],
    );
  }
  async function writeDepartment(c, d) {
    await c.query(
      'INSERT INTO mednova_departments_v1(scope,id,payload) VALUES($1,$2,$3::jsonb) ON CONFLICT(scope,id) DO UPDATE SET payload=excluded.payload',
      [scope, d.id, JSON.stringify(d)],
    );
  }
  async function writePar(c, x) {
    await c.query(
      'INSERT INTO mednova_par_v1(scope,product_id,location,min_quantity) VALUES($1,$2,$3,$4) ON CONFLICT(scope,product_id,location) DO UPDATE SET min_quantity=excluded.min_quantity',
      [scope, x.productId, x.location, x.min],
    );
  }
  async function transaction(fn) {
    const c = await pool.connect();
    let broken = false;
    try {
      await c.query('BEGIN');
      await c.query("SET LOCAL lock_timeout = '8s'");
      await c.query("SET LOCAL statement_timeout = '15s'");
      const result = await fn(c);
      await c.query('COMMIT');
      return result;
    } catch (e) {
      try {
        await c.query('ROLLBACK');
      } catch {
        broken = true;
      }
      throw e;
    } finally {
      c.release(broken);
    }
  }
  function initialize() {
    if (!initialized)
      initialized = transaction(async c => {
        await c.query('SELECT pg_advisory_xact_lock(78431921)');
        await c.query(SCHEMA);
        const first = await c.query(
          'INSERT INTO mednova_namespace_v1(scope) VALUES($1) ON CONFLICT DO NOTHING RETURNING scope',
          [scope],
        );
        if (first.rowCount && demo)
          for (const b of newState(true, pins).stock) await writeBatch(c, b);
        // Demo scopes created before staff existed get the sample staff and departments once.
        const staff = await c.query('SELECT 1 FROM mednova_staff_v1 WHERE scope=$1 LIMIT 1', [
          scope,
        ]);
        if (demo && !staff.rowCount) {
          for (const x of seedStaff(pins)) await writeStaff(c, x);
          for (const d of seedDepartments()) await writeDepartment(c, d);
        }
        // Demo scopes created before administrator sign-in: the demo pharmacist administers.
        if (demo)
          await c.query(
            "UPDATE mednova_staff_v1 SET payload = jsonb_set(payload, '{canAdmin}', 'true') WHERE scope=$1 AND id='DEMO-PHARM' AND NOT (payload ? 'canAdmin') AND NOT EXISTS (SELECT 1 FROM mednova_staff_v1 WHERE scope=$1 AND payload->>'canAdmin' = 'true')",
            [scope],
          );
        // Likewise demo scopes created before reorder levels existed.
        const par = await c.query('SELECT 1 FROM mednova_par_v1 WHERE scope=$1 LIMIT 1', [scope]);
        if (demo && !par.rowCount) {
          const products = await c.query('SELECT id FROM mednova_products_v1 WHERE scope=$1', [
            scope,
          ]);
          const known = new Set(products.rows.map(r => r.id));
          for (const x of seedPar()) if (known.has(x.productId)) await writePar(c, x);
        }
      }).catch(e => {
        initialized = undefined;
        throw e;
      });
    return initialized;
  }
  /**
   * Run `fn` on the scope's state under its lock and save what it changed. The state holds
   * the latest 100 audit events, or with `{ auditPeriod: { from, to } }` the report events of
   * that period (Riyadh dates; a day of margin each side, the report filters exactly).
   */
  async function transact(fn, { auditPeriod } = {}) {
    await initialize();
    const out = await transaction(async c => {
      // One lock for the complete shared inventory: FEFO, serial deduplication,
      // confirmations and balance change are all checked under the same lock.
      await c.query('SELECT scope FROM mednova_namespace_v1 WHERE scope=$1 FOR UPDATE', [scope]);
      // Sequential on purpose: one client runs one query at a time, and issuing them
      // concurrently is deprecated in pg 8 and removed in pg 9.
      const stock = await c.query(
        'SELECT payload FROM mednova_batches_v1 WHERE scope=$1 ORDER BY id',
        [scope],
      );
      const sessions = await c.query('SELECT id,payload FROM mednova_sessions_v1 WHERE scope=$1', [
        scope,
      ]);
      const serials = await c.query(
        'SELECT serial_key,receipt FROM mednova_serials_v1 WHERE scope=$1',
        [scope],
      );
      const audit = auditPeriod
        ? await c.query(
            "SELECT payload FROM mednova_audit_v1 WHERE scope=$1 AND event = ANY($2) AND at >= $3::date - interval '1 day' AND at < $4::date + interval '2 day' ORDER BY seq LIMIT $5",
            [scope, REPORT_EVENTS, auditPeriod.from, auditPeriod.to, REPORT_EVENT_LIMIT + 1],
          )
        : await c.query(
            'SELECT payload FROM (SELECT seq,payload FROM mednova_audit_v1 WHERE scope=$1 ORDER BY seq DESC LIMIT 100) AS latest ORDER BY seq',
            [scope],
          );
      const truncated = auditPeriod && audit.rows.length > REPORT_EVENT_LIMIT;
      if (truncated) audit.rows.pop();
      const staff = await c.query(
        'SELECT payload FROM mednova_staff_v1 WHERE scope=$1 ORDER BY id',
        [scope],
      );
      const departments = await c.query(
        'SELECT payload FROM mednova_departments_v1 WHERE scope=$1 ORDER BY id',
        [scope],
      );
      const par = await c.query(
        'SELECT product_id,location,min_quantity FROM mednova_par_v1 WHERE scope=$1 ORDER BY product_id,location',
        [scope],
      );
      const s = {
        stock: stock.rows.map(r => r.payload),
        staff: staff.rows.map(r => r.payload),
        departments: departments.rows.map(r => r.payload),
        par: par.rows.map(r => ({
          productId: r.product_id,
          location: r.location,
          min: r.min_quantity,
        })),
        sessions: Object.assign(
          Object.create(null),
          Object.fromEntries(sessions.rows.map(r => [r.id, r.payload])),
        ),
        serials: Object.assign(
          Object.create(null),
          Object.fromEntries(serials.rows.map(r => [r.serial_key, r.receipt])),
        ),
        audit: audit.rows.map(r => r.payload),
      };
      if (truncated) s.auditTruncated = true;
      const before = new Map(s.stock.map(b => [b.id, JSON.stringify(b)]));
      const staffBefore = new Map(s.staff.map(x => [x.id, JSON.stringify(x)]));
      const departmentsBefore = new Map(s.departments.map(d => [d.id, JSON.stringify(d)]));
      const parKey = x => x.productId + '|' + x.location;
      const parBefore = new Map(s.par.map(x => [parKey(x), x.min]));
      const oldSessions = new Map(
        Object.entries(s.sessions).map(([k, v]) => [k, JSON.stringify(v)]),
      );
      const oldSerials = new Set(Object.keys(s.serials)),
        auditLength = s.audit.length;
      // Some refusals still change state (a wrong PIN is counted). Save those, then refuse.
      let result, refusal;
      try {
        result = fn(s);
      } catch (e) {
        if (!e?.persist) throw e;
        refusal = e;
      }
      if (
        demo &&
        (s.stock.length > 500 ||
          Object.keys(s.sessions).length > 1000 ||
          Object.keys(s.serials).length > 10000 ||
          s.staff.length > 200 ||
          s.departments.length > 100 ||
          s.par.length > 500)
      )
        throw new SafetyError('INVALID', 'بلغت النسخة التجريبية حد التخزين.');
      for (const b of s.stock) if (before.get(b.id) !== JSON.stringify(b)) await writeBatch(c, b);
      for (const x of s.staff)
        if (staffBefore.get(x.id) !== JSON.stringify(x)) await writeStaff(c, x);
      for (const d of s.departments)
        if (departmentsBefore.get(d.id) !== JSON.stringify(d)) await writeDepartment(c, d);
      const parAfter = new Map((s.par || []).map(x => [parKey(x), x]));
      for (const [k, x] of parAfter) if (parBefore.get(k) !== x.min) await writePar(c, x);
      for (const k of parBefore.keys())
        if (!parAfter.has(k)) {
          const [productId, location] = k.split('|');
          await c.query(
            'DELETE FROM mednova_par_v1 WHERE scope=$1 AND product_id=$2 AND location=$3',
            [scope, productId, location],
          );
        }
      for (const k of oldSessions.keys())
        if (!Object.hasOwn(s.sessions, k))
          await c.query('DELETE FROM mednova_sessions_v1 WHERE scope=$1 AND id=$2', [scope, k]);
      for (const [k, v] of Object.entries(s.sessions))
        if (oldSessions.get(k) !== JSON.stringify(v))
          await c.query(
            'INSERT INTO mednova_sessions_v1(scope,id,expires_ms,payload) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(scope,id) DO UPDATE SET expires_ms=excluded.expires_ms,payload=excluded.payload',
            [scope, k, v.until, JSON.stringify(v)],
          );
      for (const [k, v] of Object.entries(s.serials))
        if (!oldSerials.has(k))
          await c.query(
            'INSERT INTO mednova_serials_v1(scope,serial_key,receipt) VALUES($1,$2,$3)',
            [scope, k, v],
          );
      for (const a of s.audit.slice(auditLength))
        await c.query(
          'INSERT INTO mednova_audit_v1(scope,id,event,at,payload) VALUES($1,$2,$3,$4,$5::jsonb)',
          [scope, a.id, a.event, a.at, JSON.stringify(a)],
        );
      return { result, refusal };
    });
    if (out.refusal) throw out.refusal;
    return out.result;
  }
  async function health() {
    await initialize();
    const r = await pool.query('SELECT 1 AS ok');
    return { ok: r.rows[0]?.ok === 1, database: 'postgresql', schemaVersion: SCHEMA_VERSION };
  }
  return { initialize, transact, health, pins, close: () => pool.end() };
}
