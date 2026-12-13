# Runtime provisioning script

Reviewed by the migration owner. The package builder extracts this fence verbatim.

```sql
-- Hosted pilot runtime provisioning.
--
-- Run as the migration owner (`postgres`) on the Supabase project, after the
-- baseline and R5 scripts. It creates the two restricted runtime logins,
-- removes client-role access to the ERP schema, counters the platform
-- `ensure_rls` event trigger that forces row level security onto new public
-- tables, applies the exact column/function grants the application needs, and
-- inserts a DISABLED release plus the environment binding.
--
-- It creates no passwords, no identities, no grants and no roster entries.
-- Passwords are set separately by the owner with psql `\password`.
--
-- Required psql variables (hex UUIDs). An unset or malformed value fails the
-- uuid cast and ON_ERROR_STOP aborts before anything is committed:
--   hsf_org       approved organization id
--   hsf_unit      approved COM operational unit id
--   hsf_location  approved COM Head Office location id

BEGIN;
SET LOCAL search_path = public, pg_catalog;

CREATE TEMP TABLE hsf_pilot_input ON COMMIT DROP AS
  SELECT :'hsf_org'::uuid AS org, :'hsf_unit'::uuid AS unit, :'hsf_location'::uuid AS location;

-- Restricted logins. NOINHERIT and NOBYPASSRLS keep the R5 least-privilege model.
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hsf_com_pilot_api') THEN
    CREATE ROLE hsf_com_pilot_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hsf_com_pilot_web') THEN
    CREATE ROLE hsf_com_pilot_web LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$roles$;

-- Supabase's `ensure_rls` event trigger enables RLS on every new public table.
-- The ERP authorizes through grants and fixed-search_path security-definer
-- functions, so RLS must stay off or every non-owner read is silently empty.
DO $rls$
DECLARE relation record;
BEGIN
  FOR relation IN
    SELECT c.oid::regclass AS name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
  LOOP
    EXECUTE format('ALTER TABLE %s DISABLE ROW LEVEL SECURITY', relation.name);
  END LOOP;
END
$rls$;

-- No client role may reach the ERP schema, directly or through PostgREST roles.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SCHEMA hsf_auth_private FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL TABLES IN SCHEMA hsf_auth_private FROM PUBLIC, anon, authenticated, service_role;

-- Only the ERP functions lose PUBLIC execute; platform functions stay untouched.
DO $functions$
DECLARE routine record;
BEGIN
  FOR routine IN
    SELECT p.oid::regprocedure AS name
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname ~ '^(hsf_|com_)'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', routine.name);
  END LOOP;
END
$functions$;

GRANT USAGE ON SCHEMA public TO hsf_com_pilot_api, hsf_com_pilot_web;

-- API login: reviewed reads, committed audit append, and the release row it
-- re-checks inside every authorization transaction.
GRANT SELECT (id, issuer, subject, revoked_at, user_id, organization_id)
  ON external_identities TO hsf_com_pilot_api;
GRANT SELECT (id, organization_id, status, display_name) ON users TO hsf_com_pilot_api;
GRANT SELECT (id, organization_id, code, status) ON operational_units TO hsf_com_pilot_api;
GRANT SELECT (id, organization_id, name, status) ON locations TO hsf_com_pilot_api;
GRANT SELECT (id, organization_id, status) ON roles TO hsf_com_pilot_api;
GRANT SELECT (id, status) ON organizations TO hsf_com_pilot_api;
GRANT SELECT (id, organization_id, user_id, unit_id, location_id, role_id, status,
              valid_from, valid_to, revoked_at) ON com_profile_grants TO hsf_com_pilot_api;
GRANT SELECT (user_id, role_id, valid_from, valid_to) ON user_roles TO hsf_com_pilot_api;
GRANT SELECT (organization_id, unit_id, location_id, status)
  ON operational_unit_locations TO hsf_com_pilot_api;
GRANT SELECT (role_id, permission_id) ON role_permissions TO hsf_com_pilot_api;
GRANT SELECT (id, code) ON permissions TO hsf_com_pilot_api;
GRANT SELECT (environment, organization_id, route, unit_id, location_id, state,
              activated_at, activated_by_id) ON com_profile_releases TO hsf_com_pilot_api;
GRANT INSERT ON com_profile_audits TO hsf_com_pilot_api;

-- Shared and API-only functions. The web login executes only the flow and
-- roster functions.
GRANT EXECUTE ON FUNCTION hsf_com_environment_matches(text, text)
  TO hsf_com_pilot_api, hsf_com_pilot_web;
GRANT EXECUTE ON FUNCTION hsf_issue_com_erp_session(text, uuid, text, text, uuid, uuid, uuid,
  bigint, bigint, text, text) TO hsf_com_pilot_api;
GRANT EXECUTE ON FUNCTION hsf_com_issued_until(text, uuid, text, text, uuid, bigint, bigint,
  text, text) TO hsf_com_pilot_api;
GRANT EXECUTE ON FUNCTION hsf_use_com_completion(text, text, text, uuid, uuid, text, text)
  TO hsf_com_pilot_api;
GRANT EXECUTE ON FUNCTION hsf_record_com_activity(text, text, text, uuid, uuid, bigint, text, text)
  TO hsf_com_pilot_api;
GRANT EXECUTE ON FUNCTION hsf_revoke_erp_session(text, text, uuid) TO hsf_com_pilot_api;
GRANT EXECUTE ON FUNCTION hsf_create_com_flow(text, text, text, text, text, text, timestamptz,
  text, uuid, uuid) TO hsf_com_pilot_web;
GRANT EXECUTE ON FUNCTION hsf_consume_com_flow(text, text, text, text, text, text)
  TO hsf_com_pilot_web;
GRANT EXECUTE ON FUNCTION hsf_read_com_roster(text, text)
  TO hsf_com_pilot_api, hsf_com_pilot_web;

-- Approved institutional master data must already exist: this script never
-- invents an organization, unit, location or user.
DO $scope$
DECLARE missing text;
BEGIN
  SELECT string_agg(name, ', ') INTO missing FROM (
    SELECT 'organization' AS name
     WHERE NOT EXISTS (SELECT 1 FROM organizations WHERE id = (SELECT org FROM hsf_pilot_input))
    UNION ALL SELECT 'operational_unit'
     WHERE NOT EXISTS (SELECT 1 FROM operational_units WHERE id = (SELECT unit FROM hsf_pilot_input))
    UNION ALL SELECT 'location'
     WHERE NOT EXISTS (SELECT 1 FROM locations WHERE id = (SELECT location FROM hsf_pilot_input))
    UNION ALL SELECT 'unit_location'
     WHERE NOT EXISTS (
       SELECT 1 FROM operational_unit_locations
        WHERE organization_id = (SELECT org FROM hsf_pilot_input)
          AND unit_id = (SELECT unit FROM hsf_pilot_input)
          AND location_id = (SELECT location FROM hsf_pilot_input))
  ) required;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'STOP: approved master data is missing (%); seed it before provisioning', missing;
  END IF;
END
$scope$;

-- Exactly one environment binding per database, and a release that starts off.
INSERT INTO com_environment_bindings (singleton, environment, database, api_role, web_role)
SELECT true, 'pilot', current_database(), 'hsf_com_pilot_api', 'hsf_com_pilot_web'
 WHERE NOT EXISTS (SELECT 1 FROM com_environment_bindings WHERE singleton);

INSERT INTO com_profile_releases
  (environment, organization_id, route, unit_id, location_id, state, activated_at, activated_by_id)
SELECT 'STAGING', org, '/api/v1/administration/organization-profile', unit, location,
       'DISABLED', NULL, NULL
  FROM hsf_pilot_input
ON CONFLICT (environment, organization_id, route) DO NOTHING;

-- Enrollment stays closed and the roster starts empty.
UPDATE hsf_auth_private.com_roster_control SET enabled = false WHERE singleton;

COMMIT;
```
