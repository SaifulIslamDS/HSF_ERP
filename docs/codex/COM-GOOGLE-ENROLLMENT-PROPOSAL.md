# Proposed controlled Google enrollment

**Correction 14 December 2026:** Hosted evidence shows the pre-creation payload
has `identities: []`. The identity requirement in the original hook below is
superseded by `08-google-enrollment-correction.sql`: stage 1 admits by exact
private roster and server-managed Google provider context; stage 2 verifies the
provider-owned identity after creation before ERP provisioning. See the
[activation runbook](HOSTED-PILOT-ACTIVATION-RUNBOOK.md).

The Supabase Before User Created event supplies `metadata` and `user`.
The documented user fields include `email`, `app_metadata`, `identities`
and `is_anonymous`. The hook returns an empty object to allow creation or
an error object to deny it. The local policy requires a Google-only
provider marker and a provider-owned Google identity with boolean
`email_verified` and the same normalized email. It ignores
`user_metadata`. [Supabase hook event and result](https://supabase.com/docs/guides/auth/auth-hooks/before-user-created-hook)

The published contract permits an empty identity list and does not
guarantee that a new Google account has provider-owned identity evidence
before the hook runs. The proposed hook denies that payload. Keep public
signup disabled. Before activation, approve an isolated synthetic
provider trace that establishes the evidence's provenance or approve a
separate pre-verification and controlled provisioning design. Never
relax the hook to trust a user-editable field.

```sql
BEGIN;
CREATE SCHEMA hsf_auth_private;
REVOKE ALL ON SCHEMA hsf_auth_private FROM PUBLIC;

CREATE TABLE hsf_auth_private.com_roster_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE hsf_auth_private.com_google_roster (
  email varchar(254) PRIMARY KEY CHECK (email = lower(email) AND email <> '')
);
INSERT INTO hsf_auth_private.com_roster_control(singleton) VALUES (true);
REVOKE ALL ON hsf_auth_private.com_roster_control, hsf_auth_private.com_google_roster FROM PUBLIC;

CREATE FUNCTION hsf_auth_private.com_before_user_created(event jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  identity jsonb;
  email_address text := event #>> '{user,email}';
  denied jsonb := '{"error":{"http_code":403,"message":"Account creation is restricted"}}'::jsonb;
BEGIN
  IF jsonb_typeof(event->'metadata') IS DISTINCT FROM 'object'
     OR jsonb_typeof(event->'user') IS DISTINCT FROM 'object'
     OR jsonb_typeof(event#>'{user,email}') IS DISTINCT FROM 'string'
     OR event#>'{user,is_anonymous}' IS DISTINCT FROM 'false'::jsonb
     OR event#>'{user,app_metadata,provider}' IS DISTINCT FROM to_jsonb('google'::text)
     OR event#>'{user,app_metadata,providers}' IS DISTINCT FROM '["google"]'::jsonb
     OR jsonb_typeof(event#>'{user,identities}') IS DISTINCT FROM 'array'
     OR NOT EXISTS (SELECT 1 FROM hsf_auth_private.com_roster_control WHERE singleton AND enabled)
  THEN RETURN denied; END IF;
  IF jsonb_array_length(event#>'{user,identities}') <> 1 THEN RETURN denied; END IF;
  identity := event#>'{user,identities,0}';
  IF identity->'provider' IS DISTINCT FROM to_jsonb('google'::text)
     OR identity#>'{identity_data,email_verified}' IS DISTINCT FROM 'true'::jsonb
     OR jsonb_typeof(identity#>'{identity_data,email}') IS DISTINCT FROM 'string'
     OR lower(identity#>>'{identity_data,email}') IS DISTINCT FROM lower(email_address)
     OR length(email_address) > 254 OR length(split_part(email_address,'@',1)) > 64
     OR email_address COLLATE "C" !~ '^[A-Za-z0-9_%+-]+(\.[A-Za-z0-9_%+-]+)*@([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$'
     OR NOT EXISTS (SELECT 1 FROM hsf_auth_private.com_google_roster WHERE email=lower(email_address))
  THEN RETURN denied; END IF;
  RETURN '{}'::jsonb;
END;
$fn$;

CREATE FUNCTION public.hsf_read_com_roster(p_environment text, p_role text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT string_agg(email, ',' ORDER BY email)
  FROM hsf_auth_private.com_google_roster
  WHERE public.hsf_com_environment_matches(p_environment, p_role)
    AND EXISTS (SELECT 1 FROM hsf_auth_private.com_roster_control WHERE singleton AND enabled)
$fn$;

REVOKE ALL ON FUNCTION hsf_auth_private.com_before_user_created(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hsf_read_com_roster(text,text) FROM PUBLIC;
COMMIT;
```

The reviewed grant step must allow schema usage and hook execution to
`supabase_auth_admin` only. Give the dedicated API and web roles execute
on the read function only. The runtime reader verifies the role, database
and environment and returns the private normalized list to the server.
Neither runtime can write that list. Grant no Data API role any hook,
roster table or roster-reader privilege. Keep the schema unexposed and
verify actual inherited grants. [Supabase Auth Hooks](https://supabase.com/docs/guides/auth/auth-hooks)

The access owner updates the approved roster privately. Close the release
and suspend new enrollment during synchronization. Normalize and verify
the same exact members in the provider roster and each server-only
`HSF_ALLOWED_GOOGLE_EMAILS`. Web and API compare the current canonical
sets against the controlled source. A mismatch, empty policy or outage
fails closed. Verify direct Auth signup and role absence with synthetic
fixtures. Offboarding removes the email from enrollment, withdraws the
ERP identity or grant in a committed action, revokes ERP sessions,
coordinates provider revocation and confirms denial before reopening.
Keep addresses, correlations and credentials out of public logs and Git.
