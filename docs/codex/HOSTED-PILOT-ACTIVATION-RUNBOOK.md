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

## 3. Supabase Before User Created hook — two-stage enrollment

Hosted evidence at 22:59:31 BDT: `google=t identities=0 subject=f verified=f`.
The Supabase contract confirms the pre-creation payload carries `identities: []`
and supplies `email` plus server-managed `app_metadata`; it does not guarantee a
provider identity before insertion. The hook must therefore not require
identities and must not trust `user_metadata`.

**Stage 1 (pre-creation).** Hash-pinned correction `08` admits an account only
when the payload is a non-anonymous Google provider context
(`app_metadata.provider = 'google'`, `providers = ["google"]`), the email is
well-formed, the roster control is enabled, and the exact lowercase email is in
the private roster. It returns `{}` or the 403 denial. It creates no ERP user,
identity, role, grant, session or release access.

**Stage 2 (post-creation).** Before any ERP provisioning, require
`auth.users.email_confirmed_at`, exactly one `auth.identities` row with
`provider = 'google'`, matching email, `email_verified = true` and a stable
non-empty `sub`. The provisioning SQL below enforces this and derives the Google
subject from `auth.identities`, not from a supplied variable.

Keep the existing diagnostic capture hook deny-only until the owner approves
this design. After approval, apply the correction:

```powershell
.\scripts\hosted\migrate-hosted.ps1 -Mode ApplyCorrection `
  -SslRootCert 'D:\MyProjects\DevTools\Supabase\prod-ca-2021.crt'
```

Confirmation phrase: `APPLYCORRECTION pphowjtlaoojobpnnjit`. The delta hash is
`ec8f723cd07631ae`; it preserves `DISABLED|false`. Then in Supabase
**Authentication → Hooks → Before User Created**, change the hook from
`hsf_auth_private.com_before_user_created_capture` to
`hsf_auth_private.com_before_user_created` and save. Remove the capture
function/table only after the owner has the required diagnostic evidence.

The existing capture hook remains selected until this switch. Do not enable the
roster or the Supabase signup toggle until the correction is approved and the
first-reader window is explicitly authorized.

## 4. First approved reader provisioning

Preconditions: the corrected hook admitted the reader, `auth.users` contains
exactly that reader, and the email is in the private roster and
`HSF_ALLOWED_GOOGLE_EMAILS`. The provisioning transaction verifies the
provider-owned Google identity and derives the Google subject; never link by
email.

One transaction, with psql variables `auth_user_id`, `reader_email`,
`reader_name`, `hsf_org`, `hsf_unit`, `hsf_location` and
`hsf_supabase_issuer` (`https://pphowjtlaoojobpnnjit.supabase.co/auth/v1`):

```sql
BEGIN;
SET LOCAL search_path = public, pg_catalog;

CREATE TEMP TABLE hsf_reader_input ON COMMIT DROP AS
SELECT
  :'auth_user_id'::uuid AS auth_user_id,
  lower(:'reader_email') AS reader_email,
  :'reader_name' AS reader_name,
  :'hsf_org'::uuid AS org,
  :'hsf_unit'::uuid AS unit,
  :'hsf_location'::uuid AS location,
  :'hsf_supabase_issuer' AS supabase_issuer,
  (SELECT i.identity_data->>'sub'
     FROM auth.identities i
     JOIN auth.users u ON u.id = i.user_id
    WHERE u.id = :'auth_user_id'::uuid
      AND i.provider = 'google'
      AND lower(i.identity_data->>'email') = lower(:'reader_email')
      AND (i.identity_data->>'email_verified')::boolean IS TRUE
      AND u.email_confirmed_at IS NOT NULL
      AND coalesce(i.identity_data->>'sub', '') <> ''
    LIMIT 1) AS google_subject;

DO $guard$
DECLARE
  v_count integer;
BEGIN
  SELECT count(*) INTO v_count
  FROM auth.identities i
  JOIN auth.users u ON u.id = i.user_id
  JOIN hsf_reader_input r ON r.auth_user_id = u.id
  WHERE i.provider = 'google'
    AND lower(i.identity_data->>'email') = r.reader_email
    AND (i.identity_data->>'email_verified')::boolean IS TRUE
    AND u.email_confirmed_at IS NOT NULL
    AND coalesce(i.identity_data->>'sub', '') <> '';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'STOP: verified Google identity is not available for this reader';
  END IF;
END
$guard$;

INSERT INTO users (id, organization_id, email, display_name, preferred_language,
                   two_factor_enabled, status, updated_at)
SELECT auth_user_id, org, reader_email, reader_name, 'en', true, 'ACTIVE', CURRENT_TIMESTAMP
FROM hsf_reader_input;

INSERT INTO permissions (id, code, module, action, description)
VALUES (gen_random_uuid(), 'administration.organization.view',
        'administration', 'organization.view', 'Read the COM organization profile')
ON CONFLICT (code) DO NOTHING;

INSERT INTO roles (id, organization_id, code, name, description,
                   is_system_role, status, updated_at)
SELECT gen_random_uuid(), org, 'COM_PILOT_READER', 'COM Pilot Reader',
       'Read-only COM Head Office reader', false, 'ACTIVE', CURRENT_TIMESTAMP
FROM hsf_reader_input
ON CONFLICT (organization_id, code) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT role.id, permission.id
FROM hsf_reader_input r
JOIN roles role ON role.organization_id = r.org AND role.code = 'COM_PILOT_READER'
JOIN permissions permission ON permission.code = 'administration.organization.view'
ON CONFLICT DO NOTHING;

INSERT INTO user_roles (user_id, role_id, valid_from)
SELECT r.auth_user_id, role.id, CURRENT_TIMESTAMP
FROM hsf_reader_input r
JOIN roles role ON role.organization_id = r.org AND role.code = 'COM_PILOT_READER';

INSERT INTO external_identities (id, issuer, subject, organization_id, user_id)
SELECT gen_random_uuid(), r.supabase_issuer, r.auth_user_id::text, r.org, r.auth_user_id
FROM hsf_reader_input r
UNION ALL
SELECT gen_random_uuid(), 'https://accounts.google.com', r.google_subject, r.org, r.auth_user_id
FROM hsf_reader_input r;

INSERT INTO com_profile_grants
  (id, organization_id, user_id, role_id, unit_id, location_id, status, valid_from)
SELECT gen_random_uuid(), r.org, r.auth_user_id, role.id, r.unit, r.location,
       'ACTIVE', CURRENT_TIMESTAMP
FROM hsf_reader_input r
JOIN roles role ON role.organization_id = r.org AND role.code = 'COM_PILOT_READER';

INSERT INTO hsf_auth_private.com_google_roster (email)
SELECT reader_email FROM hsf_reader_input ON CONFLICT DO NOTHING;

INSERT INTO audit_events
  (id, organization_id, user_id, entity_type, entity_id, action, after_data, created_at)
SELECT gen_random_uuid(), r.org, NULL, 'user', r.auth_user_id,
       'pilot.reader.provisioned',
       jsonb_build_object('role_code', 'COM_PILOT_READER',
                          'google_subject', r.google_subject,
                          'identity_provider', 'google'),
       CURRENT_TIMESTAMP
FROM hsf_reader_input r;
COMMIT;
```

The two `external_identities` rows bind the runtime Supabase subject (auth user
id) and the verified Google subject to the same ERP user. The table is
immutable; do not update or delete either row. Roster control may be enabled
only for the owner-authorized enrollment window:

```sql
UPDATE hsf_auth_private.com_roster_control SET enabled = true WHERE singleton;
```

Keep it `false` outside the acceptance window. `HSF_ALLOWED_GOOGLE_EMAILS` must
contain the same lowercase address on both runtimes.

## 5. Netlify environment variables and TLS

The public Supabase root CA is bundled in the repository:
`infrastructure/certs/supabase-prod-ca-2021.crt` (API `includedFiles`) and
`apps/web/public/certs/supabase-prod-ca-2021.crt` (web runtime). Both have
SHA-256 `70072358…C2F3B7`. The server runtimes now embed and verify this root CA
and pass explicit `ssl: { ca, rejectUnauthorized: true }` options to `pg`, so
verified TLS no longer depends on a runtime `NODE_EXTRA_CA_CERTS` file path.
Database URLs must still carry `sslmode=verify-full`; insecure or conflicting
SSL parameters are rejected. `NODE_EXTRA_CA_CERTS` may remain set but is not
required for database trust.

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
2. Keep the existing deny-only capture hook selected. The 22:59:31 BDT probe
   already established `identities=0`; do not enable signup or roster control.
3. Owner approves the two-stage design, applies `-Mode ApplyCorrection`, switches
   the dashboard hook to `hsf_auth_private.com_before_user_created`, and removes
   the capture objects. Keep roster control disabled.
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

Keep public registration unavailable until the corrected hook is installed and
controlled enrollment is explicitly authorized. No release activation, API
visibility change or additional hosted write occurs without the owner.
