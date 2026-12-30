-- Roles, the row-level security helper, and identity and tenancy tables.
--
-- Database roles
--   owner        Whoever runs the migrations. Owns every object. Apps never connect as it.
--   yoke_app     The api, worker and gateway. No BYPASSRLS, so policies always apply. Each migration
--                grants only what repositories use. `migrate` gives it a password when it has one.
--   yoke_system  Cannot log in. Owns the SECURITY DEFINER functions in 0006, which are the only way
--                to work across tenants. It has no BYPASSRLS either: it sees other tenants through
--                explicit `system_access` policies on the few tables and columns those functions need.
CREATE EXTENSION IF NOT EXISTS citext;

DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['yoke_app', 'yoke_system'] LOOP
    BEGIN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE', role_name);
    EXCEPTION
      -- Roles belong to the server, so another database may have created them already, or be doing so now.
      WHEN duplicate_object OR unique_violation THEN NULL;
    END;
  END LOOP;
  IF EXISTS (
    SELECT FROM pg_roles WHERE rolname IN ('yoke_app', 'yoke_system') AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'yoke_app and yoke_system must not be able to bypass row-level security';
  END IF;
END
$$;

-- The tenant of the current transaction, or null, which matches no row. After a transaction that set
-- it ends, the setting reads as an empty string rather than null, hence nullif.
CREATE FUNCTION current_organization_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  RETURN nullif(current_setting('app.organization_id', true), '')::uuid;

-- Call this for every tenant table, in the migration that creates it. An integration test fails otherwise.
CREATE FUNCTION enable_tenant_isolation(target regclass, organization_column name DEFAULT 'organization_id')
  RETURNS void
  LANGUAGE plpgsql
AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', target);
  EXECUTE format(
    'CREATE POLICY tenant_isolation ON %s USING (%I = current_organization_id()) WITH CHECK (%I = current_organization_id())',
    target, organization_column, organization_column
  );
END
$$;
REVOKE EXECUTE ON FUNCTION enable_tenant_isolation FROM PUBLIC;

-- ---------------------------------------------------------------- Global: a person can be in several tenants
CREATE TABLE users (
  id           uuid        PRIMARY KEY,
  email        citext      NOT NULL UNIQUE,
  display_name text        NOT NULL,
  disabled_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON users TO yoke_app;

CREATE TABLE identities (
  id         uuid        PRIMARY KEY,
  user_id    uuid        NOT NULL REFERENCES users,
  issuer     text        NOT NULL,
  subject    text        NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (issuer, subject)
);
CREATE INDEX identities_user ON identities (user_id);
GRANT SELECT, INSERT ON identities TO yoke_app;

-- ---------------------------------------------------------------- Tenants
CREATE TABLE organizations (
  id           uuid        PRIMARY KEY,
  slug         text        NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
  name         text        NOT NULL,
  sso_required boolean     NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_isolation('organizations', 'id');
GRANT SELECT ON organizations TO yoke_app;

CREATE TABLE memberships (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  user_id         uuid        NOT NULL REFERENCES users,
  role            text        NOT NULL CHECK (role IN ('viewer', 'member', 'admin', 'owner')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, user_id)
);
CREATE INDEX memberships_user ON memberships (user_id);
SELECT enable_tenant_isolation('memberships');
GRANT SELECT ON memberships TO yoke_app;

-- Global: a browser session exists before its user has chosen an organization.
CREATE TABLE web_sessions (
  id                     uuid        PRIMARY KEY,
  user_id                uuid        NOT NULL REFERENCES users,
  token_hash             text        NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  active_organization_id uuid        REFERENCES organizations,
  created_at             timestamptz NOT NULL DEFAULT now(),
  expires_at             timestamptz NOT NULL,
  revoked_at             timestamptz
);
CREATE INDEX web_sessions_user ON web_sessions (user_id);
GRANT SELECT, INSERT, UPDATE (active_organization_id, revoked_at) ON web_sessions TO yoke_app;

-- Foreign key checks ignore row-level security. References between tenant tables therefore include
-- organization_id (or session_id), which makes a reference into another tenant impossible.
CREATE TABLE projects (
  id              uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organizations,
  slug            text        NOT NULL CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
  name            text        NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, slug),
  UNIQUE (organization_id, id)
);
SELECT enable_tenant_isolation('projects');
GRANT SELECT, INSERT ON projects TO yoke_app;
