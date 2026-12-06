CREATE TABLE IF NOT EXISTS mednova_assets_v1 (
 scope text NOT NULL REFERENCES mednova_namespace_v1(scope), gtin text NOT NULL CHECK(gtin ~ '^[0-9]{14}$'),
 identity jsonb NOT NULL, image bytea NOT NULL CHECK(octet_length(image)<=262144), hash text NOT NULL,
 source_type text NOT NULL CHECK(source_type IN ('physical','sfda','gs1','manufacturer')), source_url text NOT NULL, source_note text NOT NULL,
 state text NOT NULL CHECK(state IN ('pending','approved','withdrawn')), submitted_at timestamptz DEFAULT now(), reviewed_at timestamptz,
 PRIMARY KEY(scope,gtin)
);
CREATE TABLE IF NOT EXISTS mednova_asset_audit_v1 (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,scope text NOT NULL REFERENCES mednova_namespace_v1(scope),gtin text NOT NULL, event text NOT NULL,actor text NOT NULL,hash text NOT NULL,at timestamptz DEFAULT now(), details jsonb NOT NULL DEFAULT '{}'::jsonb);