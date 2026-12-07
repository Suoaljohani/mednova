CREATE TABLE IF NOT EXISTS mednova_namespace_v1 (
 scope text PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mednova_products_v1 (
 scope text NOT NULL REFERENCES mednova_namespace_v1(scope), id text NOT NULL,
 name text NOT NULL, name_ar text NOT NULL, strength text NOT NULL, form text NOT NULL,
 gtin text, lasa boolean NOT NULL, high_alert boolean NOT NULL,
 PRIMARY KEY(scope,id), UNIQUE(scope,gtin)
);
CREATE TABLE IF NOT EXISTS mednova_batches_v1 (
 scope text NOT NULL, id text NOT NULL, product_id text NOT NULL,
 code text NOT NULL, lot text NOT NULL, expiry date NOT NULL, location text NOT NULL,
 quantity integer NOT NULL CHECK(quantity>=0), status text NOT NULL CHECK(status IN ('active','held','recalled')),
 approved boolean NOT NULL, payload jsonb NOT NULL,
 PRIMARY KEY(scope,id), UNIQUE(scope,code), FOREIGN KEY(scope,product_id) REFERENCES mednova_products_v1(scope,id)
);
CREATE INDEX IF NOT EXISTS mednova_fefo_v1 ON mednova_batches_v1(scope,product_id,location,expiry)
 WHERE approved AND status='active' AND quantity>0;
CREATE TABLE IF NOT EXISTS mednova_sessions_v1 (
 scope text NOT NULL REFERENCES mednova_namespace_v1(scope), id text NOT NULL,
 expires_ms bigint NOT NULL, payload jsonb NOT NULL, PRIMARY KEY(scope,id)
);
CREATE TABLE IF NOT EXISTS mednova_serials_v1 (
 scope text NOT NULL REFERENCES mednova_namespace_v1(scope), serial_key text NOT NULL,
 receipt text NOT NULL, PRIMARY KEY(scope,serial_key)
);
CREATE TABLE IF NOT EXISTS mednova_audit_v1 (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 scope text NOT NULL REFERENCES mednova_namespace_v1(scope), id text NOT NULL,
 event text NOT NULL, at timestamptz NOT NULL, payload jsonb NOT NULL, UNIQUE(scope,id)
);
CREATE INDEX IF NOT EXISTS mednova_audit_recent_v1 ON mednova_audit_v1(scope,seq DESC);
CREATE TABLE IF NOT EXISTS mednova_staff_v1 (
 scope text NOT NULL REFERENCES mednova_namespace_v1(scope), id text NOT NULL,
 badge text NOT NULL, active boolean NOT NULL, payload jsonb NOT NULL,
 PRIMARY KEY(scope,id), UNIQUE(scope,badge)
);
CREATE TABLE IF NOT EXISTS mednova_departments_v1 (
 scope text NOT NULL REFERENCES mednova_namespace_v1(scope), id text NOT NULL,
 payload jsonb NOT NULL, PRIMARY KEY(scope,id)
);
CREATE TABLE IF NOT EXISTS mednova_par_v1 (
 scope text NOT NULL REFERENCES mednova_namespace_v1(scope), product_id text NOT NULL,
 location text NOT NULL, min_quantity integer NOT NULL CHECK(min_quantity>0),
 PRIMARY KEY(scope,product_id,location)
);
CREATE INDEX IF NOT EXISTS mednova_audit_event_v1 ON mednova_audit_v1(scope,event,at);
CREATE TABLE IF NOT EXISTS mednova_rate_v1 (
 scope text NOT NULL, key text NOT NULL, hits integer NOT NULL,
 until timestamptz NOT NULL, PRIMARY KEY(scope,key)
);
