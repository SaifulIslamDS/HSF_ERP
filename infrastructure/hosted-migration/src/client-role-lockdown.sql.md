# Client-role default-privilege lockdown

Reviewed by the migration owner. The package builder extracts this fence verbatim.

```sql
-- Client-role default-privilege lockdown for objects created by the migration
-- owner (the current role: `postgres` on Supabase).
--
-- Supabase's project defaults grant table, sequence and function privileges to
-- anon, authenticated and service_role, and PostgreSQL grants EXECUTE on new
-- functions to PUBLIC. This script removes those defaults for the current role
-- so every ERP object created by the baseline, the R5 deltas and provisioning
-- starts with no client access. Existing object grants are revoked again by
-- 07-runtime-provisioning.sql.
--
-- It does not alter role attributes, Supabase-managed schemas, the ensure_rls
-- event trigger, or any platform-owned object. Public schema USAGE is left to
-- the platform: it grants no object access on its own.

BEGIN;
SET LOCAL search_path = public, pg_catalog;

-- Defaults for objects the migration owner creates in any schema.
ALTER DEFAULT PRIVILEGES
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES
  REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES
  REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role;

-- Schema-scoped defaults, in case the platform recorded them for public.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
```
