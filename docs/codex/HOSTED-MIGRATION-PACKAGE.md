# Hosted migration package — COM read-only pilot

**Status** Executed on 13 December 2026: `00a`, baseline, core, master data and
runtime provisioning applied with 0 failures; release `DISABLED` and enrollment
closed. Target was verified empty by the owner before the run: Supabase
`pphowjtlaoojobpnnjit`, PostgreSQL 17.12, 0 public tables, 0 Auth users,
0 HSF roles, no migration history. Backup
`D:\MyProjects\Backups\HSF_ERP\HSF_ERP_PrePilot_20261212.dump`
(SHA-256 `D740E9FF…A32B12`, 389323 bytes) restored successfully in isolation.
Backup-volume encryption is deferred by a time-limited owner exception recorded
in [ADR-0007](../decisions/ADR-0007-pilot-backup-encryption-exception.md); it is
not a current migration blocker.

Package sources: `infrastructure/hosted-migration/src/*.sql.md` (authored
master-data, provisioning and rollback, kept as reviewable markdown because the
repository guard prohibits committed `.sql`). The builder materialises the
runnable package and its hash manifest into the gitignored
`infrastructure/hosted-migration/dist/`. Runner:
`scripts/hosted/migrate-hosted.ps1`. Local rehearsal:
`scripts/hosted/verify-package-local.mjs` (**38 PASS / 0 FAIL**).

**Execution order is staged.** Script 07 requires the approved organization,
COM operational unit and Head Office location rows, but those tables only exist
after the baseline and scripts 01–06. The runner therefore separates
`-Stage core` (00a + baseline + 01–06), `-Mode SeedMasterData` (06a) and
`-Stage provision` (00a + 07) so owner-approved master data can be written
between the schema and the runtime grants. The master-data script is
hash-pinned too.

## 1. Exact execution command

Run from the repository root with the verified 17.12 tools and the owner's root
CA file. The builder is deterministic; re-running it must reproduce the hashes
below. Nothing is written until the confirmation phrase is typed.

```powershell
# 0. Materialise the package and its hash manifest.
node .\scripts\hosted\build-migration-package.mjs

# 1. Hash-verify the package. No network.
.\scripts\hosted\migrate-hosted.ps1 -Mode VerifyOnly

# 2. Read-only target check (password read securely, never logged).
#    Prints PostgreSQL version, database, session user, existing tables and
#    roles, live pg_default_acl (with client-role grant count), the ensure_rls
#    event trigger, postgres role memberships, extensions and client schema
#    usage. Nothing is written.
.\scripts\hosted\migrate-hosted.ps1 -Mode Preflight `
  -SslRootCert 'D:\MyProjects\DevTools\Supabase\prod-ca-2021.crt'

# 3. Core schema: default-privilege lockdown, baseline, R5 and delta (01-06).
.\scripts\hosted\migrate-hosted.ps1 -Mode Apply -Stage core -IncludeBaseline `
  -SslRootCert 'D:\MyProjects\DevTools\Supabase\prod-ca-2021.crt'

# 4. Insert the owner-approved master data (hash-pinned 06a).
.\scripts\hosted\migrate-hosted.ps1 -Mode SeedMasterData `
  -SslRootCert 'D:\MyProjects\DevTools\Supabase\prod-ca-2021.crt' `
  -OrganizationId <org-uuid> -OrgLegalName '<approved legal name>' `
  -OrgShortName '<approved short name>' `
  -UnitId <com-unit-uuid> -UnitCode '<approved COM code>' `
  -LocationId <head-office-uuid> -LocationCode '<approved code>' `
  -LocationName '<approved name>' -LocationType '<approved type>'

# 5. Runtime provisioning (00a + 07): logins, grants, disabled release.
.\scripts\hosted\migrate-hosted.ps1 -Mode Apply -Stage provision `
  -SslRootCert 'D:\MyProjects\DevTools\Supabase\prod-ca-2021.crt' `
  -OrganizationId <org-uuid> -UnitId <com-unit-uuid> -LocationId <head-office-uuid>

# 6. Emergency stop and removal (audit rows are preserved).
.\scripts\hosted\migrate-hosted.ps1 -Mode Rollback `
  -SslRootCert 'D:\MyProjects\DevTools\Supabase\prod-ca-2021.crt'
```

The first hosted run must use the staged sequence; `-Stage core` and
`-Stage provision` are the only apply stages.

The runner refuses to start when any script hash differs from `manifest.json`,
when the login name does not carry the project reference, when the server is not
17.12, when `session_user` is not `postgres`, when the baseline is requested on a
non-empty `public` schema, when `-Stage provision` runs before scripts 01–06,
when `-Mode ApplyCorrection` runs before the core/provisioning stages, when
master data is missing or blank, or when the confirmation phrase does not match.
Every script runs with `ON_ERROR_STOP=1`. The baseline is wrapped in a single
transaction; `00a`, `06a` and `08` carry their own `BEGIN`/`COMMIT` and are not
wrapped by `psql -1`. psql warnings and notices are logged; only a non-zero exit
code or `ON_ERROR_STOP` failure stops the run. Output is logged to
`artifacts/hosted-migration-logs/`.

## 2. Ordered, hash-verified scripts

| #   | File                                  | SHA-256 (prefix)   | Transaction      |
| --- | ------------------------------------- | ------------------ | ---------------- |
| 1   | `00a-client-role-lockdown.sql`        | `cacfe914ec4d5500` | own BEGIN/COMMIT |
| 2   | `00-baseline-public-schema.sql`       | `8757c4a8c811e0d6` | wrapped          |
| 3   | `01-com-profile.sql`                  | `fe2c1e6379f5b9f4` | own BEGIN/COMMIT |
| 4   | `02-erp-session.sql`                  | `a44225a1515e7a0b` | own BEGIN/COMMIT |
| 5   | `03-com-environment-and-flow.sql`     | `bcd5bee21e24cdbc` | own BEGIN/COMMIT |
| 6   | `04-google-enrollment.sql`            | `fe65cdf45072e312` | own BEGIN/COMMIT |
| 7   | `05-pilot-release-state.sql`          | `af38719291f6df62` | own BEGIN/COMMIT |
| 8   | `06-pilot-release-check.sql`          | `73b884d744f100c4` | own BEGIN/COMMIT |
| 9   | `06a-pilot-master-data.sql`           | `38c19ee9ec7b9d2b` | own BEGIN/COMMIT |
| 10  | `07-runtime-provisioning.sql`         | `7101889d6ccabb5d` | own BEGIN/COMMIT |
| 11  | `08-google-enrollment-correction.sql` | `ec8f723cd07631ae` | own BEGIN/COMMIT |
| 12  | `90-rollback-pilot.sql`               | `878b31da5b05d7e2` | own BEGIN/COMMIT |

Scripts `01`–`05` reproduce the accepted R5 hashes exactly. Scripts `06` and
`07` add the `PILOT_APPROVED` state and restrict it to
`STAGING`/`PRODUCTION`. `06a` is the only data script and accepts every
institutional value from the owner. `00a` removes client-role default
privileges for objects the migration owner creates. `08` is the owner-approved
two-stage Google enrollment correction; it is applied only with
`-Mode ApplyCorrection` after the core and provisioning stages. Its targeted
disposable-PostgreSQL test is **13 PASS / 0 FAIL**
(`scripts/hosted/verify-enrollment-correction.mjs`).

## 3. Owner preconditions before script 10 (07)

Script 10 refuses to run unless the approved master data already exists. It
never invents institutional facts.

1. `organizations`, `locations` (Head Office), `operational_units` (`COM`) and
   the matching `operational_unit_locations` row, inserted by the hash-pinned
   `06a-pilot-master-data.sql` with owner-supplied values.
2. The 4–10 `users` rows, the `administration.organization.view` permission and
   role, `user_roles`, `com_profile_grants` and `external_identities` bindings
   written by the provisioner after verified enrollment. These contain staff
   data and stay out of Git.
3. Runtime passwords, set by the owner only:
   `\password hsf_com_pilot_api` and `\password hsf_com_pilot_web` in psql.

The pinned baseline defines **13 tables, 3 enums, 12 indexes, 13 primary keys
and 18 foreign keys**. A hosted `public` schema with 13 baseline tables and 3
enums is therefore complete; do not expect 15 tables.

### Approved pilot master data (13 December 2026)

| Record               | Owner-approved value                              | Stable UUID                            |
| -------------------- | ------------------------------------------------- | -------------------------------------- |
| Organization         | Human Safety Foundation / HSF                     | `fe856c0b-519b-55ec-81fc-3bf59d2905c5` |
| COM operational unit | code `COM`                                        | `91698d2f-cfcc-5430-9217-fe6a84160ce0` |
| Head Office location | code `HO`, name `Head Office`, type `HEAD_OFFICE` | `9eeed7b1-3a7c-5386-bd06-dbded9e67cc7` |

The UUIDs are UUIDv5 values in the standard DNS namespace with the names
`erp.hsfbd.org/organization/human-safety-foundation`,
`erp.hsfbd.org/operational-unit/com` and
`erp.hsfbd.org/location/head-office`; they are stable and reproducible. The
schema stores `locations.type` as free text, so `HEAD_OFFICE` is
schema-compatible.

## 4. Supabase-specific findings

The isolated restore and hosted preflight exposed four platform behaviours
that overrule the disposable-cluster assumptions:

- **`ensure_rls` forces RLS on every new public table.** Script 07 disables RLS on
  all public tables; without it every non-owner read returns empty.
- **Default privileges are not in the dump.** Hosted Preflight found **180**
  default-ACL grants reaching `anon`/`authenticated`/`service_role`, plus public
  schema USAGE for those roles. `00a-client-role-lockdown.sql` removes the
  table, sequence and function defaults for objects the migration owner creates;
  `07-runtime-provisioning.sql` then revokes any existing object grants. Public
  schema USAGE is retained because it confers no object access and the Data API
  is disabled. The platform-wide `ensure_rls` trigger is untouched.
- **`postgres` owns the objects** and is the migration login; the security-definer
  functions keep their fixed `search_path`, and the runtime logins are
  `NOINHERIT NOBYPASSRLS`. Do not create a separate owner role for this pilot.
- **TLS root.** Use the existing
  `D:\MyProjects\DevTools\Supabase\prod-ca-2021.crt` (file SHA-256
  `70072358…C2F3B7`; `CN=Supabase Root 2021 CA`; valid to 2031-04-26). The
  pooler presents `*.pooler.supabase.com` → `Supabase Intermediate 2021 CA` →
  this root, and the hostname matches. A libpq `sslmode=verify-full` probe
  reached password authentication without executing SQL.

Extensions `supabase_vault` and `pg_stat_statements` are platform-managed and
must not be recreated. `public.rls_auto_enable()` belongs to the platform.

## 5. Immediate post-migration hook configuration

After script 07, and while the release is `DISABLED`:

```sql
GRANT USAGE ON SCHEMA hsf_auth_private TO supabase_auth_admin;
GRANT EXECUTE ON FUNCTION hsf_auth_private.com_before_user_created(jsonb)
  TO supabase_auth_admin;
REVOKE ALL ON FUNCTION hsf_auth_private.com_before_user_created(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
```

The original hook requires a provider identity, but the hosted contract supplies
`identities: []` before creation. Apply the owner-approved
`08-google-enrollment-correction.sql` with `-Mode ApplyCorrection` to install the
two-stage admission: pre-creation exact roster + Google provider context;
post-creation `auth.identities` subject/email verification before provisioning.
Then in the Supabase dashboard: Auth → Hooks → **Before User Created** →
`hsf_auth_private.com_before_user_created`, and keep the roster control row
`enabled = false` until acceptance. Add the approved addresses to
`hsf_auth_private.com_google_roster` and set `HSF_ALLOWED_GOOGLE_EMAILS` to the
same list on both runtimes before enabling enrollment.

## 6. Deny-state and effective-privilege verification after migration

Run as `postgres` with the release disabled; all must hold before deployment.
Every statement is read-only.

```sql
-- Release, enrollment, binding and scope.
select environment, state, activated_at from com_profile_releases;    -- STAGING, DISABLED, null
select enabled from hsf_auth_private.com_roster_control;              -- false
select count(*) from hsf_auth_private.com_google_roster;              -- 0
select singleton, environment, database, api_role, web_role
  from com_environment_bindings;                                      -- true, pilot, postgres, hsf_com_pilot_api, hsf_com_pilot_web
select count(*) from organizations
 where id='fe856c0b-519b-55ec-81fc-3bf59d2905c5'
   and legal_name='Human Safety Foundation' and short_name='HSF' and status='ACTIVE'; -- 1
select count(*) from operational_units
 where id='91698d2f-cfcc-5430-9217-fe6a84160ce0' and code='COM' and status='ACTIVE';  -- 1
select count(*) from locations
 where id='9eeed7b1-3a7c-5386-bd06-dbded9e67cc7'
   and code='HO' and name='Head Office' and type='HEAD_OFFICE' and status='ACTIVE';   -- 1
select count(*) from operational_unit_locations
 where organization_id='fe856c0b-519b-55ec-81fc-3bf59d2905c5'
   and unit_id='91698d2f-cfcc-5430-9217-fe6a84160ce0'
   and location_id='9eeed7b1-3a7c-5386-bd06-dbded9e67cc7' and status='ACTIVE';        -- 1

-- Client-role defaults and object privileges (all zero).
select count(*) from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
  join pg_roles r on r.oid = a.grantee
 where r.rolname in ('anon','authenticated','service_role');           -- 0
select count(*) from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
 where a.grantee = 0;                                                  -- 0
select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname in ('public','hsf_auth_private') and c.relkind in ('r','p')
   and (has_table_privilege('anon',c.oid,'SELECT')
     or has_table_privilege('authenticated',c.oid,'SELECT')
     or has_table_privilege('service_role',c.oid,'SELECT'));           -- 0
select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname in ('public','hsf_auth_private') and p.proname <> 'rls_auto_enable'
   and (has_function_privilege('anon',p.oid,'EXECUTE')
     or has_function_privilege('authenticated',p.oid,'EXECUTE')
     or has_function_privilege('service_role',p.oid,'EXECUTE'));       -- 0
select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname in ('public','hsf_auth_private') and c.relkind='S'
   and (has_sequence_privilege('anon',c.oid,'USAGE')
     or has_sequence_privilege('authenticated',c.oid,'USAGE')
     or has_sequence_privilege('service_role',c.oid,'USAGE'));         -- 0

-- Runtime roles and split privileges.
select rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole,
       rolinherit, rolbypassrls
  from pg_roles where rolname like 'hsf_com_pilot_%' order by rolname;
  -- both: login true; super/createdb/createrole/inherit/bypassrls false
select has_table_privilege('hsf_com_pilot_api','com_profile_audits','SELECT');   -- false
select has_table_privilege('hsf_com_pilot_web','com_profile_grants','SELECT');   -- false
select has_column_privilege('hsf_com_pilot_api','com_profile_releases','state','SELECT'); -- true
select has_function_privilege('hsf_com_pilot_api',
  'hsf_auth_private.com_before_user_created(jsonb)','EXECUTE');                  -- false

-- Platform controls and RLS.
select count(*) from pg_event_trigger where evtname='ensure_rls';      -- 1
select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relkind='r' and c.relrowsecurity;      -- 0
```

If any script fails, the runner now logs every psql line and the numeric exit
code. The authoritative SQL error and SQLSTATE are also in the Supabase Postgres
logs. In the dashboard Logs Explorer, run:

```sql
select timestamp, event_message,
       log_attributes['parsed.error_severity'] as severity,
       log_attributes['parsed.user_name'] as user_name,
       log_attributes['parsed.query'] as query,
       log_attributes['parsed.detail'] as detail,
       log_attributes['parsed.hint'] as hint,
       log_attributes['parsed.sql_state_code'] as sqlstate
from logs
where source = 'postgres_logs'
  and timestamp between '2026-12-13 11:55:00+00' and '2026-12-13 11:57:00+00'
order by timestamp asc;
```

Hook denial: with roster control disabled, attempt one unapproved Google
sign-in through the provider; creation must fail and `auth.users` must stay at 0. Re-run the same query after enabling the roster with one approved address to
confirm only that address is created.

## 7. Rollback

Run `-Mode Rollback`, then clear `HSF_ERP_INSTITUTIONAL_AUTH` on both Netlify
projects and redeploy. The rollback disables and removes the release and binding,
drops both runtime logins, closes enrollment and preserves every
`com_profile_audits` row. The `00a` default-privilege tightening is intentionally
not reverted: it removes client defaults rather than granting access. Restore the
backup only to an approved isolated target.
