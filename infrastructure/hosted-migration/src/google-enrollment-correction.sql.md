# Google enrollment correction

Reviewed by the migration owner. The package builder extracts this fence verbatim.

The hosted Before User Created payload for a first-time Google user contains
`identities: []`; the current hook therefore rejects every legitimate user.
This delta keeps the pre-creation boundary to the exact private roster and
server-managed Google provider context, and leaves identity, role, grant and
release provisioning to the post-creation verification stage. It ignores
`user_metadata`.

```sql
-- Two-stage Google enrollment, stage 1.
--
-- The Before User Created hook runs before auth.identities exists. Admit only
-- a non-anonymous Google provider context whose provider-supplied email is in
-- the private roster. Do not read user_metadata and do not grant any ERP
-- identity, role, grant or release access here.
--
-- Stage 2 (owner-run provisioning) must verify auth.users.email_confirmed_at
-- and the Google row in auth.identities (provider, email_verified, stable sub)
-- before writing external_identities, user_roles or com_profile_grants.

BEGIN;
SET LOCAL search_path = public, pg_catalog;

CREATE OR REPLACE FUNCTION hsf_auth_private.com_before_user_created(event jsonb)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  email_address text := event #>> '{user,email}';
  denied jsonb := '{"error":{"http_code":403,"message":"Account creation is restricted"}}'::jsonb;
BEGIN
  -- pre-creation-v2: identities are unavailable; use only provider-owned fields.
  IF jsonb_typeof(event->'metadata') IS DISTINCT FROM 'object'
     OR jsonb_typeof(event->'user') IS DISTINCT FROM 'object'
     OR jsonb_typeof(event#>'{user,email}') IS DISTINCT FROM 'string'
     OR event#>'{user,is_anonymous}' IS DISTINCT FROM 'false'::jsonb
     OR event#>'{user,app_metadata,provider}' IS DISTINCT FROM to_jsonb('google'::text)
     OR event#>'{user,app_metadata,providers}' IS DISTINCT FROM '["google"]'::jsonb
     OR NOT EXISTS (SELECT 1 FROM hsf_auth_private.com_roster_control WHERE singleton AND enabled)
     OR length(email_address) > 254
     OR length(split_part(email_address, '@', 1)) > 64
     OR email_address COLLATE "C" !~ '^[A-Za-z0-9_%+-]+(\.[A-Za-z0-9_%+-]+)*@([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$'
     OR NOT EXISTS (
       SELECT 1 FROM hsf_auth_private.com_google_roster
        WHERE email = lower(email_address))
  THEN
    RETURN denied;
  END IF;
  RETURN '{}'::jsonb;
END;
$fn$;

GRANT USAGE ON SCHEMA hsf_auth_private TO supabase_auth_admin;
GRANT EXECUTE ON FUNCTION hsf_auth_private.com_before_user_created(jsonb)
  TO supabase_auth_admin;
REVOKE ALL ON FUNCTION hsf_auth_private.com_before_user_created(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
```
