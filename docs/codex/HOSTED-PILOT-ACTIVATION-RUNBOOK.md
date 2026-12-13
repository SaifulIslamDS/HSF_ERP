# Hosted COM pilot activation runbook

**Status:** database migration complete on 13 December 2026. `00a` ACL
lockdown, baseline, core, master data and runtime provisioning applied. Release
is `DISABLED`; roster control is `false`; no reader has been created. No
activation, deployment or visibility change has been made.

**Scope:** 4–10 approved COM Head Office readers, Google only, read-only, on
`hsferp` / `hsferp-api` and Supabase `pphowjtlaoojobpnnjit`. No password login,
public signup surface, finance mutation, student or patient data.

**Safety:** every hosted write below needs the owner's explicit authorization.
Never paste passwords, service keys, roster addresses or hook payloads into
Git, chat, browser bundles or logs.

## 1. Consolidated read-only verification

Run as the migration owner with the validated CA:

```powershell
$env:PGSSLMODE='verify-full'
$env:PGSSLROOTCERT='D:\MyProjects\DevTools\Supabase\prod-ca-2021.crt'
& 'D:\MyProjects\DevTools\PostgreSQL\17.12\pgsql\bin\psql.exe' `
  -h 'aws-1-ap-southeast-1.pooler.supabase.com' -p 5432 `
  -U 'postgres.pphowjtlaoojobpnnjit' -d postgres -X -v ON_ERROR_STOP=1 -A -F '|' -t `
  -c "select
  (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind='r') as public_tables,
  (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname like 'hsf\_%') as hsf_routines,
  (select count(*) from pg_roles where rolname in ('hsf_com_pilot_api','hsf_com_pilot_web')
    and rolcanlogin and not rolsuper and not rolcreatedb and not rolcreaterole
    and not rolinherit and not rolbypassrls) as restricted_roles_ok,
  (select count(*) from com_environment_bindings
    where singleton and environment='pilot' and database=current_database()
      and api_role='hsf_com_pilot_api' and web_role='hsf_com_pilot_web') as binding_ok,
  (select count(*) from organizations o
    join operational_units u on u.organization_id=o.id
    join operational_unit_locations l on l.organization_id=o.id and l.unit_id=u.id
    join locations loc on loc.organization_id=o.id and loc.id=l.location_id
    where o.id='fe856c0b-519b-55ec-81fc-3bf59d2905c5'
      and o.legal_name='Human Safety Foundation' and o.short_name='HSF' and o.status='ACTIVE'
      and u.id='91698d2f-cfcc-5430-9217-fe6a84160ce0' and u.code='COM' and u.status='ACTIVE'
      and loc.id='9eeed7b1-3a7c-5386-bd06-dbded9e67cc7' and loc.code='HO'
      and loc.name='Head Office' and loc.type='HEAD_OFFICE' and loc.status='ACTIVE'
      and l.status='ACTIVE') as master_scope_ok,
  (select count(*) from com_profile_releases
    where environment='STAGING' and state='DISABLED' and activated_at is null) as release_disabled_ok,
  (select count(*) from hsf_auth_private.com_roster_control
    where singleton and not enabled) as enrollment_closed_ok,
  (select count(*) from hsf_auth_private.com_google_roster) as roster_count,
  (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind='r' and c.relrowsecurity) as public_rls_tables,
  (select count(*) from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
    join pg_roles r on r.oid=a.grantee
    where r.rolname in ('anon','authenticated','service_role')) as client_default_grants,
  (select count(*) from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
    where a.grantee=0) as public_default_grants,
  (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('public','hsf_auth_private') and c.relkind in ('r','p')
      and (has_table_privilege('anon',c.oid,'SELECT')
        or has_table_privilege('authenticated',c.oid,'SELECT')
        or has_table_privilege('service_role',c.oid,'SELECT'))) as client_table_privs,
  (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','hsf_auth_private') and p.proname <> 'rls_auto_enable'
      and (has_function_privilege('anon',p.oid,'EXECUTE')
        or has_function_privilege('authenticated',p.oid,'EXECUTE')
        or has_function_privilege('service_role',p.oid,'EXECUTE'))) as client_function_privs,
  (select has_column_privilege('hsf_com_pilot_api','com_profile_releases','state','SELECT')) as api_release_read,
  (select has_table_privilege('hsf_com_pilot_api','com_profile_audits','SELECT')) as api_audit_read,
  (select has_table_privilege('hsf_com_pilot_web','com_profile_grants','SELECT')) as web_grant_read;"
```

Expected: `23|20|2|1|1|1|1|0|0|0|0|0|0|t|f|f`.

- `public_tables=23`, `hsf_routines=20`.
- Both runtime roles are login-only, non-superuser, no create rights, `NOINHERIT`, `NOBYPASSRLS`.
- One `pilot` binding, one active scope, `DISABLED` release, enrollment closed.
- No client default/object/function privileges; no RLS on public tables.
- API reads the release column but not the audit table; web cannot read grants.

## 2. Runtime passwords and login verification

Run interactively as the migration owner. `\password` prompts twice, does not
echo and sends a SCRAM hash; never put the password on a command line.

```powershell
$env:PGSSLMODE='verify-full'
$env:PGSSLROOTCERT='D:\MyProjects\DevTools\Supabase\prod-ca-2021.crt'
& 'D:\MyProjects\DevTools\PostgreSQL\17.12\pgsql\bin\psql.exe' `
  -h 'aws-1-ap-southeast-1.pooler.supabase.com' -p 5432 `
  -U 'postgres.pphowjtlaoojobpnnjit' -d postgres -X
```

At the psql prompt:

```text
\password hsf_com_pilot_web
\password hsf_com_pilot_api
\q
```

Verify each restricted login through the same session pooler. Each psql
command prompts for that role's password.

```powershell
# Web: login + TLS + split privilege
& 'D:\MyProjects\DevTools\PostgreSQL\17.12\pgsql\bin\psql.exe' `
  -h 'aws-1-ap-southeast-1.pooler.supabase.com' -p 5432 `
  -U 'hsf_com_pilot_web.pphowjtlaoojobpnnjit' -d postgres -X -v ON_ERROR_STOP=1 `
  -c "select current_user, ssl_is_used(),
      has_table_privilege(current_user,'com_profile_grants','SELECT') as can_read_grants,
      has_function_privilege(current_user,'public.hsf_read_com_roster(text,text)','EXECUTE') as can_read_roster;"

# API: login + TLS + split privilege
& 'D:\MyProjects\DevTools\PostgreSQL\17.12\pgsql\bin\psql.exe' `
  -h 'aws-1-ap-southeast-1.pooler.supabase.com' -p 5432 `
  -U 'hsf_com_pilot_api.pphowjtlaoojobpnnjit' -d postgres -X -v ON_ERROR_STOP=1 `
  -c "select current_user, ssl_is_used(),
      has_column_privilege(current_user,'com_profile_releases','state','SELECT') as can_read_release,
      has_table_privilege(current_user,'com_profile_audits','SELECT') as can_read_audit,
      has_function_privilege(current_user,'public.hsf_issue_com_erp_session(text,uuid,text,text,uuid,uuid,uuid,bigint,bigint,text,text)','EXECUTE') as can_issue;"
```

Expected: web `can_read_grants=false`, `can_read_roster=true`; API
`can_read_release=true`, `can_read_audit=false`, `can_issue=true`; both
`ssl_is_used=true`. Do not proceed if any differs.

## 3. Supabase Before User Created hook

The migration created `hsf_auth_private.com_before_user_created(jsonb)` but did
not grant it to the Auth service. Run this once, with owner authorization:

```sql
GRANT USAGE ON SCHEMA hsf_auth_private TO supabase_auth_admin;
GRANT EXECUTE ON FUNCTION hsf_auth_private.com_before_user_created(jsonb)
  TO supabase_auth_admin;
REVOKE ALL ON FUNCTION hsf_auth_private.com_before_user_created(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
```

Do **not** install the admission hook yet. First capture one real, deny-only
Google payload. With `com_roster_control.enabled = false`, run this temporary
capture hook (owner-authorized write):

```sql
BEGIN;
CREATE TABLE IF NOT EXISTS hsf_auth_private.com_hook_capture (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  event jsonb NOT NULL
);
REVOKE ALL ON hsf_auth_private.com_hook_capture
  FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION hsf_auth_private.com_before_user_created_capture(event jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  INSERT INTO hsf_auth_private.com_hook_capture(event) VALUES (event);
  RETURN '{"error":{"http_code":403,"message":"Account creation is restricted"}}'::jsonb;
END;
$fn$;
REVOKE ALL ON FUNCTION hsf_auth_private.com_before_user_created_capture(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION hsf_auth_private.com_before_user_created_capture(jsonb)
  TO supabase_auth_admin;
COMMIT;
```

Dashboard: **Authentication → Hooks → Before User Created** → select
`hsf_auth_private.com_before_user_created_capture` and save. Keep the roster
control disabled. The Supabase internal signup toggle may need to be enabled
for the provider attempt to reach the hook; enable it only for this
owner-authorized deny-only window, because the hook denies every request. The
ERP still has no registration surface.

Attempt one unapproved Google sign-in. Then inspect the payload shape without
printing values:

```sql
select id, captured_at,
  event #>> '{user,email}' is not null as has_email,
  event #> '{user,is_anonymous}' as is_anonymous,
  event #>> '{user,app_metadata,provider}' as provider,
  jsonb_typeof(event #> '{user,identities}') as identities_type,
  coalesce(jsonb_array_length(event #> '{user,identities}'), 0) as identities_length,
  (event #> '{user,identities,0,identity_data}') ? 'sub' as identity_has_sub,
  (event #> '{user,identities,0,identity_data}') ? 'email_verified' as identity_has_email_verified,
  (event #> '{user,user_metadata}') ? 'sub' as metadata_has_sub
from hsf_auth_private.com_hook_capture
order by id desc limit 1;

select count(*) from auth.users;
```

Require `auth.users = 0` and `identity_has_sub = true` with
`identity_has_email_verified = true` before allowing admission. The current
admission hook intentionally denies an empty identity list. If the real payload
has `identities_length = 0`, stop: do not weaken provider verification and do
not trust `user_metadata`. A separate pre-verification design needs owner
approval. After capture, remove the dashboard hook, then drop the capture
function and table (owner-authorized), and install the real
`hsf_auth_private.com_before_user_created` hook only after the payload is
approved.

## 4. First approved reader provisioning

Preconditions: the hook admitted the reader, `auth.users` contains exactly that
reader, `auth.identities` has `provider = 'google'` with a Google `sub` and
`email_verified = true`, and the email is in the private roster and
`HSF_ALLOWED_GOOGLE_EMAILS`.

Read-only identity check (owner runs; use the approved address):

```sql
select u.id as auth_user_id, u.email, u.email_confirmed_at is not null as email_confirmed,
       i.provider, i.identity_data->>'sub' as google_subject,
       i.identity_data->>'email_verified' as google_email_verified
from auth.users u
join auth.identities i on i.user_id = u.id
where lower(u.email) = lower(:'reader_email') and i.provider = 'google';
```

The runtime `external_identities` lookup uses the **Supabase JWT issuer and
subject**, not the Google issuer. Bind the auth user id for runtime access and
record the verified Google subject as a second provider identity row. Never
link by email. One transaction, with psql variables:

```sql
BEGIN;
SET LOCAL search_path = public, pg_catalog;

INSERT INTO users (id, organization_id, email, display_name, preferred_language,
                   two_factor_enabled, status, updated_at)
VALUES (:'auth_user_id'::uuid, :'hsf_org'::uuid, lower(:'reader_email'),
        :'reader_name', 'en', true, 'ACTIVE', CURRENT_TIMESTAMP);

INSERT INTO permissions (id, code, module, action, description)
VALUES (gen_random_uuid(), 'administration.organization.view',
        'administration', 'organization.view', 'Read the COM organization profile')
ON CONFLICT (code) DO NOTHING;

INSERT INTO roles (id, organization_id, code, name, description,
                   is_system_role, status, updated_at)
VALUES (gen_random_uuid(), :'hsf_org'::uuid, 'COM_PILOT_READER',
        'COM Pilot Reader', 'Read-only COM Head Office reader', false, 'ACTIVE', CURRENT_TIMESTAMP)
ON CONFLICT (organization_id, code) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r
JOIN permissions p ON p.code = 'administration.organization.view'
WHERE r.organization_id = :'hsf_org'::uuid AND r.code = 'COM_PILOT_READER'
ON CONFLICT DO NOTHING;

INSERT INTO user_roles (user_id, role_id, valid_from)
SELECT :'auth_user_id'::uuid, r.id, CURRENT_TIMESTAMP
FROM roles r
WHERE r.organization_id = :'hsf_org'::uuid AND r.code = 'COM_PILOT_READER';

INSERT INTO external_identities (id, issuer, subject, organization_id, user_id)
VALUES
  (gen_random_uuid(), :'hsf_supabase_issuer', :'auth_user_id',
   :'hsf_org'::uuid, :'auth_user_id'::uuid),
  (gen_random_uuid(), 'https://accounts.google.com', :'google_subject',
   :'hsf_org'::uuid, :'auth_user_id'::uuid);

INSERT INTO com_profile_grants
  (id, organization_id, user_id, role_id, unit_id, location_id, status, valid_from)
SELECT gen_random_uuid(), :'hsf_org'::uuid, :'auth_user_id'::uuid, r.id,
       :'hsf_unit'::uuid, :'hsf_location'::uuid, 'ACTIVE', CURRENT_TIMESTAMP
FROM roles r
WHERE r.organization_id = :'hsf_org'::uuid AND r.code = 'COM_PILOT_READER';

INSERT INTO hsf_auth_private.com_google_roster (email)
VALUES (lower(:'reader_email')) ON CONFLICT DO NOTHING;

INSERT INTO audit_events
  (id, organization_id, user_id, entity_type, entity_id, action, after_data, created_at)
VALUES (gen_random_uuid(), :'hsf_org'::uuid, NULL, 'user', :'auth_user_id'::uuid,
        'pilot.reader.provisioned',
        jsonb_build_object('role_code','COM_PILOT_READER','google_subject', :'google_subject',
                           'identity_provider','google'), CURRENT_TIMESTAMP);
COMMIT;
```

Variables: `auth_user_id` = `auth.users.id`; `google_subject` =
`auth.identities.identity_data->>'sub'`; `hsf_supabase_issuer` =
`https://pphowjtlaoojobpnnjit.supabase.co/auth/v1`; `hsf_org`, `hsf_unit`,
`hsf_location` are the approved UUIDs. Use an owner-approved `reader_name`.
The two `external_identities` rows bind the runtime Supabase subject and the
verified Google subject to the same ERP user. The table is immutable; do not
update or delete either row.

Roster control may be enabled only for the owner-authorized enrollment window:

```sql
UPDATE hsf_auth_private.com_roster_control SET enabled = true WHERE singleton;
```

Keep it `false` outside the acceptance window. `HSF_ALLOWED_GOOGLE_EMAILS` must
contain the same lowercase address on both runtimes.

## 5. Netlify environment variables and TLS

The public Supabase root CA is bundled in the repository:
`infrastructure/certs/supabase-prod-ca-2021.crt` (API `includedFiles`) and
`apps/web/public/certs/supabase-prod-ca-2021.crt` (web runtime). Both have
SHA-256 `70072358…C2F3B7`. Node trusts it through `NODE_EXTRA_CA_CERTS`, so the
database URLs use `sslmode=verify-full` without `sslrootcert`.

Set values in the Netlify UI (or a private env import); never paste secrets into
chat, Git or logs. `hsferp` = frontend, `hsferp-api` = backend.

| Variable                         | hsferp | hsferp-api | Value                                              |
| -------------------------------- | ------ | ---------- | -------------------------------------------------- |
| `HSF_ERP_INSTITUTIONAL_AUTH`     | yes    | yes        | `enabled` when activation starts; absent otherwise |
| `HSF_COM_ENVIRONMENT`            | yes    | yes        | `pilot`                                            |
| `HSF_COM_RELEASE_ENVIRONMENT`    | yes    | yes        | `STAGING`                                          |
| `HSF_COM_WEB_ORIGIN`             | yes    | yes        | `https://erp.hsfbd.org`                            |
| `HSF_COM_API_ORIGIN`             | yes    | yes        | `https://hsferp-api.netlify.app`                   |
| `HSF_SUPABASE_ORIGIN`            | yes    | yes        | `https://pphowjtlaoojobpnnjit.supabase.co`         |
| `HSF_SUPABASE_PUBLISHABLE_KEY`   | yes    | yes        | `sb_publishable_…`                                 |
| `HSF_COM_SESSION_PROOF_KEY`      | yes    | yes        | 43-char unpadded base64url, identical              |
| `HSF_ALLOWED_GOOGLE_EMAILS`      | yes    | yes        | private lowercase CSV                              |
| `HSF_COM_ORGANIZATION_ID`        | yes    | yes        | `fe856c0b-519b-55ec-81fc-3bf59d2905c5`             |
| `HSF_COM_UNIT_ID`                | yes    | yes        | `91698d2f-cfcc-5430-9217-fe6a84160ce0`             |
| `HSF_COM_LOCATION_ID`            | yes    | yes        | `9eeed7b1-3a7c-5386-bd06-dbded9e67cc7`             |
| `HSF_COM_WEB_DATABASE_URL`       | yes    | no         | web role URL below                                 |
| `HSF_COM_API_DATABASE_URL`       | no     | yes        | API role URL below                                 |
| `HSF_COM_MIGRATION_DATABASE_URL` | no     | no         | never set on Netlify                               |
| `NODE_EXTRA_CA_CERTS`            | yes    | yes        | path below                                         |

Web database URL (web project only):

```text
postgresql://hsf_com_pilot_web.pphowjtlaoojobpnnjit:<password>@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres?sslmode=verify-full
```

API database URL (API project only):

```text
postgresql://hsf_com_pilot_api.pphowjtlaoojobpnnjit:<password>@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres?sslmode=verify-full
```

CA paths:

```text
hsferp:      NODE_EXTRA_CA_CERTS=/var/task/public/certs/supabase-prod-ca-2021.crt
hsferp-api:  NODE_EXTRA_CA_CERTS=/var/task/infrastructure/certs/supabase-prod-ca-2021.crt
```

Generate the proof key locally; do not paste the output:

```powershell
$bytes = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
[Convert]::ToBase64String($bytes).Replace('+','-').Replace('/','_').TrimEnd('=')
```

If Netlify reports the CA path missing, verify the deployed file path in the
function bundle before changing the URL; do not fall back to `sslmode=require`.

## 6. Shortest safe activation sequence

1. Commit locally (no push). Set both runtime passwords and verify both logins.
2. Install the hook grant and deny-only capture hook; run one Google probe;
   confirm `auth.users = 0` and inspect the payload shape. Keep public signup
   effectively closed; any Supabase toggle change is an owner-authorized
   deny-only window.
3. Approve the admission logic. If identities are empty, stop and approve a
   separate pre-verification design; do not weaken the hook. Install the real
   hook and remove the capture objects.
4. Set the Netlify variables and CA paths. Push only after owner approval.
5. Deploy both projects. Keep `hsferp-api` previews private; change production
   visibility only after the exposed boundary is verified.
6. Verify `GET /api/v1/health` returns 200 and `/auth/com/start` returns 503
   while the release is `DISABLED`.
7. With owner authorization, add the first reader email to the roster, enable
   roster control, synchronize `HSF_ALLOWED_GOOGLE_EMAILS`, and enable the
   Supabase signup toggle if required for first-time Google creation.
8. The reader signs in with Google and TOTP. Verify the Google subject and
   email, run the provisioning transaction, and keep the release `DISABLED`.
9. Activate `PILOT_APPROVED` with `activated_at` and `activated_by_id` (owner
   authorization), test the read-only profile, then return the release to
   `DISABLED` and verify immediate denial.
10. Verify durable logout, committed audit, and that no roster address, token,
    code or cookie reached logs or the browser bundle.

Keep public registration unavailable until the deny-only hook is installed and
controlled enrollment is explicitly authorized. No release activation, API
visibility change or additional hosted write occurs without the owner.
