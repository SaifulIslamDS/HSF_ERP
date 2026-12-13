# Hosted pilot release delta (proposal 6)

**Status** Applied on 13 December 2026 as part of the hosted migration package;
the release remains `DISABLED`. This was the only schema change the 15 December
2026 read-only pilot added to the five reviewed R5 scripts. It grants no new
functional capability: it lets the existing COM profile release row name the
approved staging environment instead of the synthetic `ISOLATED_TEST` one.
Apply only under a separately approved hosted change window.

## 1. Release state

`ComProfileReleaseState` currently allows `DISABLED` and `TEST_APPROVED`, and
`com_profile_release_check` restricts `TEST_APPROVED` to `ISOLATED_TEST`. The
pilot needs an explicitly approved state that the runtime refuses to confuse
with the synthetic acceptance state.

PostgreSQL cannot use a new enum value in the transaction that adds it, so run
step 1 and step 2 separately.

```sql
-- Step 1
BEGIN;
ALTER TYPE "ComProfileReleaseState" ADD VALUE IF NOT EXISTS 'PILOT_APPROVED';
COMMIT;
```

```sql
-- Step 2
BEGIN;
SET LOCAL search_path = public, pg_catalog;
ALTER TABLE "com_profile_releases" DROP CONSTRAINT "com_profile_release_check";
ALTER TABLE "com_profile_releases" ADD CONSTRAINT "com_profile_release_check"
  CHECK (route = '/api/v1/administration/organization-profile'
    AND (activated_at IS NULL) = (activated_by_id IS NULL)
    AND (activated_at IS NULL OR isfinite(activated_at))
    AND (state = 'DISABLED'
      OR (environment IN ('STAGING', 'PRODUCTION')
        AND state = 'PILOT_APPROVED' AND activated_at IS NOT NULL)
      OR (environment = 'ISOLATED_TEST'
        AND state = 'TEST_APPROVED' AND activated_at IS NOT NULL)));
COMMIT;
```

Mirror in `packages/database/prisma/schema.prisma`:
`enum ComProfileReleaseState { DISABLED TEST_APPROVED PILOT_APPROVED }`.

## 2. Runtime column grants

The pilot profile now returns the verified reader's own name, unit code and
location name instead of a synthetic label. Add only these columns to the
existing restricted runtime grants; the API login already holds the rest.

```sql
GRANT SELECT (display_name) ON "users" TO hsf_com_pilot_api;
GRANT SELECT (code) ON "operational_units" TO hsf_com_pilot_api;
GRANT SELECT (name) ON "locations" TO hsf_com_pilot_api;
```

Both runtime logins also keep the accepted R5 privileges
(`hsf_com_environment_matches`, flow create/consume, session issuance,
completion, activity, revocation, `hsf_read_com_roster`), the existing
`com_profile_releases` column read, and `INSERT` on `com_profile_audits`.
The runtime still holds no table `SELECT` on `com_profile_audits`, and the
release is read inside the reviewer transaction that also re-checks the grant.

## 3. Provisioning after migration

One transaction, using the approved provisioner role, for one pilot boundary:

1. `com_environment_bindings` singleton row: `environment = 'pilot'`,
   `database` = the ERP database, `api_role` and `web_role` = the two distinct
   runtime logins. This binds the string environment to this database.
2. `com_profile_releases` row: `environment = 'STAGING'`,
   the approved organization, route
   `/api/v1/administration/organization-profile`, the approved unit and
   location, `state = 'PILOT_APPROVED'`, `activated_at` and `activated_by_id`.
   Insert it as `DISABLED` first and flip it only after acceptance.
3. `external_identities` row per approved reader, bound to the pre-approved
   `users` row and the verified Google subject. Never link by email.
4. `com_profile_grants` row per reader with the current
   `administration.organization.view` role in exactly the approved unit and
   location.
5. `hsf_auth_private.com_google_roster` synchronized with the same normalized
   addresses delivered to `HSF_ALLOWED_GOOGLE_EMAILS`.

## 4. Backup, verification and rollback

- Before any script: record the project, database, current migration order,
  `pg_dump --format=custom`, and the actual `\dp` output for both runtime
  logins. Keep the dump outside Git.
- Apply scripts 1–5 (R5) then this delta, in order, verifying each catalog
  change. The release stays `DISABLED` throughout.
- Rollback of this delta alone: drop and recreate
  `com_profile_release_check` with the original predicate, delete the pilot
  release and binding rows, and leave the added enum value in place (it is
  inert when no row uses it). Revert the code deployment at the same time.
- Full recovery: restore the verified dump to an isolated target with the
  runtime disabled, withdraw ERP sessions and provider tokens, then re-run the
  acceptance checks before reopening.
- Do not delete `com_profile_audits` rows in any rollback.
