# HSF ERP — Current Status

**Current version:** `v0.1.6`  
**Stage:** Synthetic finance demonstration with role-based navigation; Functional Implementation Pending for all other modules and hosted release  
**Last updated:** 27 December 2026

## Hosted database authentication incident — 27 December 2026

TLS trust remains verified in production (`AUTH_START_DB_TLS_READY` with
`caLoaded: true`, `rejectUnauthorized: true`, `hostnameVerification: true`), but
the hosted web composition still returns
`AUTH_START_DB_PERMISSION / authentication_failed` while the restricted role
connects successfully from the owner's local Windows `pg.Client`. The incident
is unresolved pending hosted runtime isolation.

- **Temporary diagnostics.** `packages/database/src/postgres-diagnostics.ts` and
  `apps/web/src/lib/hosted-db-diagnostic.server.ts` are server-only, gated by
  production-only `HSF_COM_WEB_DIAG_*` variables, and log only allowlisted
  stages, booleans and SQLSTATE classifications. The runtime compares the actual
  `HSF_COM_WEB_DATABASE_URL` effective credentials using HMAC signatures and,
  only when they match, performs one bounded read-only comparison of explicit
  `pg.Client` fields, connection-string options, `PrismaPg` and the hosted
  roster read. No public diagnostic endpoint and no secret logging were added.
- **Owner local diagnostic.** `scripts/diagnostics/web-connection-diagnostic.ps1`
  prompts for the web-role password without echo, runs the local URI/credential
  and driver comparison, and with `-PrepareHostedVerification` copies the
  temporary Netlify verification variables to the clipboard without printing
  them.
- **Test C diagnosis corrected.** The Prisma diagnostic query used
  `current_database::text` instead of `current_database()::text`, causing
  `42703 ColumnNotFound`. A disposable local PostgreSQL 17.12 check with the
  installed Prisma 7.8.0 adapter confirmed `SELECT 1`, explicit `::text` casts
  and PostgreSQL `name` values all deserialize correctly; the hosted COM roster
  function returns `text`. The diagnostic query and safe error classification
  were corrected; no production query defect was demonstrated and Test D now
  runs after post-authentication Test C failures.
- **Unchanged controls.** TLS verification, Google-only authentication, MFA,
  RBAC, roster controls, release binding, least-privilege roles and private API
  access were not changed. No password was rotated.

## Explicit verified Supabase database TLS — 27 December 2026

Live evidence on production commit `649dc89` showed `POST /auth/com/start`
returning 503 with `{"diagnostic":"AUTH_START_DB_TLS","classification":"tls_certificate_untrusted"}`
from two independent Netlify Function logs. Depending on a runtime
`NODE_EXTRA_CA_CERTS` file path did not establish trust inside the packaged
serverless runtime.

- **Explicit verified TLS.** `packages/database/src/postgres-tls.ts` validates
  that the hosted URL uses a Supabase database host and `sslmode=verify-full`,
  rejects insecure or conflicting SSL parameters, removes only `sslmode` so
  node-postgres cannot overwrite the explicit `ssl` object, and returns
  `ssl: { ca, rejectUnauthorized: true }` with default hostname verification
  preserved. All unrelated connection parameters remain intact.
- **Pinned official CA.** The official Supabase Root 2021 CA is embedded in the
  server bundle and verified at runtime by its pinned SHA-256 fingerprint,
  CA flag, subject/issuer and signature. The repository copies match the same
  `70072358…C2F3B7` file hash. Missing, invalid, non-CA and non-matching
  certificates are rejected; a leaf certificate is never accepted as an anchor.
- **Web and API.** `apps/web/src/lib/hosted-com.server.ts` and
  `apps/api/src/hosted/module.ts` (same independently confirmed TLS defect)
  pass explicit verified options to `PrismaPg`. The web start boundary keeps
  the existing safe diagnostics and adds `AUTH_START_DB_TLS_READY` with
  boolean-only `caLoaded`, `rejectUnauthorized` and `hostnameVerification`
  values. No certificate contents, credentials, hosts or connection URLs are
  logged.
- **Unchanged boundaries.** Google allowlist, MFA/AAL2, RBAC, session, audit,
  release, hosted records, Supabase settings, Netlify variables and visibility
  are unchanged. No insecure TLS fallback was introduced.

## Google-only production sign-in — 24 December 2026

Owner-approved requirement: Google Sign-in is the only production login
interface for HSF ERP. See [ADR-0008](decisions/ADR-0008-google-only-production-sign-in.md).

- **Production entry.** `apps/web/src/proxy.ts` redirects `/` and `/access`
  (including any `returnTo`) directly to `/sign-in`. The legacy six-digit PIN
  page is no longer the production entry and arbitrary return destinations are
  never trusted.
- **PIN removal in production.** `/api/access/verify` and
  `/api/access/logout` return 404 in production, and an existing signed preview
  cookie never authorizes production routes. `isPreviewGateEnabled()` is
  unconditionally false in production, even when `HSF_ERP_ACCESS_GATE_ENABLED`
  or a PIN is configured.
- **OAuth entry preserved.** `/sign-in` keeps the approved HSF-branded
  Google-only page; `/auth/com/*` start, callback, MFA, activity, profile and
  logout routes remain reachable. Authenticated requests continue to route to
  `/dashboard` → `/auth/com/profile`.
- **Protected routes.** Signed-out requests to protected pages redirect to
  `/sign-in`; APIs return 401 (503 when institutional configuration is
  missing). Missing configuration shows the safe unavailable state on
  `/sign-in` and never falls back to the PIN, demo data or unauthenticated
  access. Unreleased modules remain 404 in production.
- **Logout.** `/auth/com/logout` keeps server-side revocation and now returns
  directly to `/sign-in`.
- **Preview isolation preserved.** The temporary preview PIN remains available
  only in isolated non-production development and preview contexts
  (`NODE_ENV !== "production"`). Hosted Google handlers already ignore the
  preview cookie.
- **Unchanged controls.** The exact verified Gmail allowlist, Google provider
  identity, mandatory MFA/AAL2, server-side RBAC, project/location scope,
  audit-before-data, session expiry, durable logout and API proof requirements
  are unchanged. No allowlist, provider, Netlify visibility, database or
  production record was modified.

## OAuth start diagnostics and certificate bundling — 24 December 2026

- **Certificate trace fix.** The production Next build trace for
  `/auth/com/[...action]` and `/auth/com/profile` did not include
  `public/certs/supabase-prod-ca-2021.crt`, even though the documented runtime
  TLS contract references `NODE_EXTRA_CA_CERTS=/var/task/public/certs/...`.
  `apps/web/next.config.ts` now sets `outputFileTracingIncludes` for
  `/auth/com/**`; both route traces contain the certificate.
- **Safe server-only diagnostics.** A new
  `apps/web/src/lib/auth-start-diagnostics.server.ts` emits structured
  `AUTH_START_*` identifiers with allowlisted classifications only. Failures
  use `console.error`; success uses `console.info` with `AUTH_START_SUCCESS`.
  Raw exceptions, stack traces, addresses, hosts, connection strings, tokens,
  cookies and OAuth URLs are never emitted. Browser-facing errors remain
  unchanged.
- **Stage coverage.** Every start failure path is classified: configuration,
  database connection/TLS/permission, roster read/parse/mismatch, provider URL,
  callback validation, flow creation and unexpected failures. Roster sync
  failures now carry typed safe reasons in `@hsf/auth/com-integration`.
- **Validation.** Web tests **87 PASS**, auth package tests **102 PASS**,
  built auth/preview HTTP suite **7 PASS**, web lint/typecheck and production
  web build passed. No hosted database, environment, visibility, signup,
  release, commit, push or deployment change was made.

## Netlify backend build configuration — 24 December 2026

`prisma generate` no longer requires `DATABASE_URL`. The backend build failed
because `packages/database/prisma.config.ts` resolved `env("DATABASE_URL")`
eagerly; the Netlify environment supplies `HSF_COM_API_DATABASE_URL` but not
`DATABASE_URL`. The config now supplies the datasource URL only when
`DATABASE_URL` is configured. Prisma 7.8 treats the datasource as optional for
generation and still requires it for migrations and introspection.

- **Preserved validation.** Runtime client initialization still throws without
  `DATABASE_URL`; the hosted web and API compositions still require their own
  database variables. `prisma migrate status` and `prisma db pull` fail closed
  without datasource configuration; `prisma validate` and generation succeed.
- **Validation evidence.** Clean `--force` builds of `@hsf/api` and `@hsf/web`,
  lint, typecheck, tests, repository checks, Netlify API health, production
  artifacts, package inclusion, compiled COM persistence and preview HTTP all
  passed without a database connection. `scripts/prisma-config.test.mjs` adds
  regression coverage, and CI no longer injects a placeholder `DATABASE_URL`.
- **Certificate warning.** The Netlify Server runtime sets
  `NODE_EXTRA_CA_CERTS` to a `/var/task/...` path that is absent during build.
  Node ignores the extra certificates for build-time TLS. The bundled CA is
  included for runtime use, and runtime TLS was not re-tested here. No
  certificate or TLS configuration changed.
- **Super Admin variable.** `HSF_SUPER_ADMIN_EMAIL` is not referenced anywhere
  in the repository and grants no privileges.

No deployment, migration, hosted setting change or commit was performed.

## Hosted read-only pilot wiring — 12 December 2026

The accepted R5 handlers are now reachable from the ordinary applications
behind one explicit server-side switch. Nothing is deployed, migrated or
enabled, and no hosted configuration was changed.

- **Activation switch.** `HSF_ERP_INSTITUTIONAL_AUTH=enabled` plus the complete
  validated contract registers the pilot. Absent, blank or malformed values
  leave `/auth/com/*` unregistered (404) and the API health-only.
- **Web.** `apps/web/src/lib/hosted-com.server.ts` composes the accepted
  Google admission, PKCE/MFA, environment-bound session proofs and durable
  logout over PostgreSQL. `apps/web/src/app/auth/com/[...action]/route.ts`
  serves start, callback, MFA, activity and logout; `/auth/com/profile` is the
  single released read route. `/dashboard` redirects there in pilot mode.
- **API.** `apps/api/src/hosted/module.ts` registers the accepted COM profile
  and session surface with the Prisma store, the pilot release binding and the
  R5 verifier. `src/main.ts` and the Netlify Server entry keep the health-only
  application when the switch is off; the Server entry falls back to health
  if the pilot bundle cannot be resolved.
- **Release binding.** `createComProfileStore` now takes the release
  environment and state. The synthetic acceptance keeps
  `ISOLATED_TEST/TEST_APPROVED`; the pilot uses the approved environment with
  the new `PILOT_APPROVED` state. Anything else denies.
- **Profile fields.** The read returns the verified reader's own display name,
  unit code and location name instead of a synthetic label. Missing grants for
  those columns fail closed.
- **Origins.** `comOrigin` accepts exact institutional HTTPS origins; the
  disposable composition keeps its reserved `.invalid` isolation.
- **Preview PIN.** `apps/web/src/proxy.ts` releases only `/sign-in`,
  `/dashboard` and `/auth/com/*` from the temporary preview PIN, and only while
  the institutional configuration validates. Every other route keeps the PIN.

Local probes of the production build:

- Pilot off, gate off: `/auth/com/*` 404, `/dashboard` → `/sign-in`,
  `/finance/workbench` 404.
- Pilot on, database URL absent: `/sign-in` 200, `/dashboard` →
  `/auth/com/profile`, and `/auth/com/profile` and `/auth/com/start` return
  503 with `private, no-store`; `/finance/workbench` stays behind the PIN.
- `GET /api/v1/health` on the Netlify entry still returns 200 and the pilot
  routes 404 when the switch is absent.

Proposed, unapplied: [hosted release delta](codex/COM-PILOT-RELEASE-MIGRATION-PROPOSAL.md)
and the [owner activation checklist](codex/PILOT-ACTIVATION-CHECKLIST.md).
Enrollment and backend-access decisions are recorded in
[PILOT-ENROLLMENT-AND-API-ACCESS-DECISION](codex/PILOT-ENROLLMENT-AND-API-ACCESS-DECISION.md).
Hosted migration, Google enrollment, deployment and real-user access remain
unauthorized.

### Disposable PostgreSQL pilot acceptance — 12 December 2026

One fresh loopback PostgreSQL 17.12 cluster applied the accepted baseline, the
four SHA-256 pinned R5 deltas and the two proposed pilot-release scripts, then
drove the compiled hosted NestJS module through the real restricted logins:
**36 PASS / 0 FAIL** (`scripts/integration/run-pilot-hosted-acceptance.mjs`).
Evidence covers the catalog enum and release check, API/web privilege splits
(no audit read, no grant/release table read for web, split flow/issuance
functions, revoked legacy and hook functions), roster read for both runtimes,
`DISABLED` denial with a committed audit row, `PILOT_APPROVED` success returning
the reader's own name/unit/location, non-roster Gmail, non-Google provider,
roster drift, missing proof, foreign-environment proof, suspended account,
revoked session, unlinked subject, and re-disablement without a redeploy.

`node scripts/verify-api-package.mjs` proves the Netlify backend package:
**6 PASS / 0 FAIL** — every compiled pilot artifact inside `includedFiles`, the
whole relative import graph covered, all 12 bare imports declared with
resolvable ESM entries, and Prisma/pg/workspace packages installed for their
owners. The cluster and temporary storage were removed.

### Hosted migration package prepared — 12 December 2026

Backup `HSF_ERP_PrePilot_20261212.dump` matches the owner digest exactly
(`D740E9FF…A32B12`, 389323 bytes). Isolated restore rehearsal
(`scripts/hosted/restore-check.ps1`): **15 PASS / 0 FAIL** — platform schemas,
empty `public`/`auth`/`storage`, all seven event triggers restored, and the
`ensure_rls` trigger proven to force RLS on a new public table.

The reviewed package (`infrastructure/hosted-migration/`) pins its scripts by
SHA-256; the five R5 hashes are byte-identical to their accepted proposals.
Local rehearsal of the full ordered apply plus rollback on a Supabase-shaped
disposable cluster (`scripts/hosted/verify-package-local.mjs`):
**30 PASS / 0 FAIL** on 12 December, then **38 PASS / 0 FAIL** after the
13 December staged-order and default-ACL changes (below), including RLS neutralisation,
client-role revocation, least-privilege `SET ROLE` denials, a `DISABLED`
release, closed enrollment and audit preservation through rollback.

`scripts/hosted/migrate-hosted.ps1` provides VerifyOnly, Preflight, Apply,
SeedMasterData and Rollback modes with hash pinning, target identity checks,
`ON_ERROR_STOP`, secure password entry, logging and an exact confirmation
phrase; drift detection was proven to refuse a modified script (exit 2).
Procedure and the post-migration hook/deny-state checks are in
[HOSTED-MIGRATION-PACKAGE](codex/HOSTED-MIGRATION-PACKAGE.md). No hosted DDL,
credential, deployment or activation was performed.

### Hosted pilot execution day — Phase A — 13 December 2026

The local preflight is complete; hosted reads and writes remain unauthorized.

- **Working tree preserved.** The uncommitted 12 December package
  (`docs/codex/HOSTED-MIGRATION-PACKAGE.md`, `infrastructure/hosted-migration/`,
  `scripts/hosted/` and this file) is intact. No reset, discard or commit.
- **Package integrity.** `build-migration-package.mjs` regenerated the same
  hashes for all existing scripts; `-Mode VerifyOnly` passed **11/11 hashes**
  plus the login/project binding. New scripts are pinned at
  `06a-pilot-master-data` `38c19ee9…89b61` and
  `00a-client-role-lockdown` `cacfe914…7389d`.
- **Hosted Preflight accepted (owner-run).** 10/10 hashes, PostgreSQL 17.12,
  database `postgres`, `session_user` `postgres`, 0 public tables, 0 HSF
  routines, 0 HSF roles, release table absent, `ensure_rls` and
  `rls_auto_enable()` present, Data API disabled, no hosted writes. It reported
  **180 client default-ACL grants** and public schema USAGE for
  `anon`/`authenticated`/`service_role`.
- **Default ACL reconciliation.** `00a-client-role-lockdown.sql` now runs
  before the baseline in the core and provisioning stages. It removes table,
  sequence and function default privileges for objects created by the migration
  owner, including the built-in function EXECUTE-to-PUBLIC default. Script 07
  still revokes existing object grants. Public schema USAGE is retained because
  it confers no object access and the Data API is disabled; the platform-wide
  `ensure_rls` trigger and platform-owned objects are untouched.
- **Ordering fix.** Script 07 needs approved master data that only exists after
  scripts 01–06. The runner now supports `-Stage core` (00a + baseline + 01–06),
  `-Mode SeedMasterData` (hash-pinned 06a, owner-supplied values) and
  `-Stage provision` (00a + 07), with guards that refuse out-of-order execution.
- **Preflight expanded.** It now reports live `pg_default_acl` detail and
  client-role grant count, the `ensure_rls` trigger and function, `postgres`
  role memberships, platform extensions and client schema usage.
- **Backup.** Re-verified: 389,323 bytes and SHA-256 `D740E9FF…A32B12`. The
  owner confirmed `C:` and `D:` are unencrypted and accepted a temporary
  exception for this schema-only pre-pilot dump only; encryption is deferred
  until before institutional data onboarding and is not a migration blocker
  ([ADR-0007](decisions/ADR-0007-pilot-backup-encryption-exception.md)).
- **TLS certificate.** Located the existing
  `D:\MyProjects\DevTools\Supabase\prod-ca-2021.crt`: file SHA-256
  `70072358…C2F3B7`, subject `CN=Supabase Root 2021 CA`, CA root, valid
  2021-04-28 → 2031-04-26. The pooler presents
  `*.pooler.supabase.com` → `Supabase Intermediate 2021 CA` → the pinned root;
  the hostname matches. A libpq `sslmode=verify-full` probe reached password
  authentication with a deliberately invalid password, proving certificate
  verification and causing no SQL execution.
- **Transaction fix (13 December).** The first authorized hosted core run
  stopped at `00a-client-role-lockdown.sql`: the manifest marked it `psql -1`
  wrapped while the script already carried `BEGIN`/`COMMIT`. The duplicate-BEGIN
  WARNING was escalated by PowerShell's `$ErrorActionPreference='Stop'` stderr
  handling. `00a` and `06a` are now marked as own-transaction scripts, and the
  runner captures and logs psql stderr while stopping only on a non-zero exit or
  `ON_ERROR_STOP`. Script hashes are unchanged; VerifyOnly is 11/11 and the
  rehearsal is 38/0.
- **Baseline attempt 2 (13 December).** `00a` applied successfully (5504 ms).
  The baseline then reported failure after 12211 ms, but the hosted catalog
  shows 13 public tables and 3 enums. The pinned baseline defines exactly
  **13 tables, 3 enums, 12 indexes, 13 primary keys and 18 foreign keys**, so
  the schema is complete and the reported failure was false. The cause was the
  `Invoke-Script` return value: log lines plus the exit code produced
  `System.Object[]`, which the caller treated as failure. The runner now writes
  log lines with `Write-Host`, returns `[int]$exit`, and checks that all 13
  baseline tables plus the 3 enums exist before a resume without
  `-IncludeBaseline`. A local catalog run returns 13 tables with every expected
  object present. Hosted catalog comparison is prepared; no hosted write was
  made.
- **Local rehearsal.** 38 PASS / 0 FAIL on a fresh disposable PostgreSQL 17.12
  cluster, including simulated 180-grant client defaults and proof that no
  client role can select, execute or use any core ERP table, function or
  sequence; the temporary cluster was removed.

No hosted DDL, role, release, enrollment, deployment or activation was
performed in Phase A.

### Hosted migration completed — 13 December 2026

- Core, master-data and runtime-provisioning stages completed with **0
  failures**; all **11 package hashes** passed. Hosted catalog: **23 public
  tables**, **20 HSF routines**, `00a` ACL lockdown applied, `07` applied,
  `FINAL release|enrollment=DISABLED|false`.
- Tooling and documentation are ready for a local commit: staged migration
  runner, hash-pinned sources, baseline catalog comparison, ACL lockdown,
  master-data script and the [activation runbook](codex/HOSTED-PILOT-ACTIVATION-RUNBOOK.md).
- The public Supabase root CA is bundled for both runtimes
  (`infrastructure/certs/` and `apps/web/public/certs/`, SHA-256
  `70072358…C2F3B7`); the API `includedFiles` carries it. Database URLs use
  `sslmode=verify-full` with `NODE_EXTRA_CA_CERTS`.
- Runtime passwords, hook installation, deny-only Google payload capture,
  first-reader provisioning, Netlify variables, deployment and release
  activation remain unauthorized and unperformed.

### Google enrollment correction prepared — 14 December 2026

- Hosted evidence at 22:59:31 BDT: `google=t identities=0 subject=f verified=f`.
  The Before User Created hook runs before `auth.identities` exists, so the
  original hook correctly denied every first-time Google user.
- Prepared hash-pinned `08-google-enrollment-correction.sql` (`ec8f723c…7236`):
  stage 1 admits only a non-anonymous Google provider context whose exact
  lowercase `user.email` is in the private roster, using server-managed
  `app_metadata` and ignoring `user_metadata`; stage 2 requires
  `auth.users.email_confirmed_at` plus one Google `auth.identities` row with
  matching email, `email_verified=true` and a stable `sub` before ERP
  provisioning. The hook grants no ERP identity, role, grant or release access.
- Targeted disposable-PostgreSQL test
  (`scripts/hosted/verify-enrollment-correction.mjs`): **13 PASS / 0 FAIL**,
  covering empty identities allowed, non-Google/mixed providers denied,
  non-roster/anonymous/malformed/roster-closed denied, user_metadata spoof
  denied, and post-creation subject verification. Package VerifyOnly: **12/12**.
- The correction is prepared but not applied. The existing diagnostic capture
  hook stays deny-only; signup remains OFF and the release `DISABLED`.
- The production sign-in page offers Google only; `proxy.ts` releases
  `/sign-in`, `/dashboard` and `/auth/com/*` (start, callback, profile, logout)
  from the preview PIN only when the full pilot contract validates. The updated
  `proxy.test.ts` proves `/finance/workbench` and the blueprint remain gated.

## Independent-review corrections — 12 December 2026

The initial independent review identified seven findings. The changes below
include the follow-up corrections from executable acceptance.

- **Authorization freshness.** `hsf_fin_authorize` share-locks the finance
  release, keeps the accepted R5/P1-R lock order (identity, session/completion,
  release, grant, requisition) and re-checks identity, session and proof
  freshness after every lock wait.
- **Exact scope.** The authorize function returns the authorized project; every
  workflow function rejects a caller-supplied project or stored-scope mismatch
  with `SCOPE_MISMATCH` and commits a denial audit. COM keeps null-project
  semantics.
- **Separation of duties.** Submission records `submitted_by_id/submitted_at`;
  verification rejects both the requisition requester and the actual expense
  submitter.
- **Workflow history.** Submission no longer writes the reviewer columns;
  submitter, reviewer, approver and verifier identities and timestamps persist
  independently.
- **Reversal accounting.** Recognized expense, outstanding advance and cash
  balances derive from net journal movements. Reversing the 8,500 expense
  restores a 10,000 outstanding advance, zero recognized expense and unchanged
  10,000 net cash, with no second cash movement.
- **Idempotency.** Keys bind the authorized actor, exact scope, operation,
  target and canonical payload digest; conflicting reuse is denied and audited.
- **Production exclusion.** The demo and blueprint guards reject production
  unconditionally; the ordinary API build excludes `src/demo` and
  `src/modules/pilot`; the demo has a separate `build:demo` composition.

The synthetic database was upgraded in place from `finance-demo-1` to
`finance-demo-2` after a `pg_dump`; all records and balances were preserved.

### Final closure — 12 December 2026

The follow-up review covered three database controls.

- **Authorization freshness.** `hsf_fin_recheck` re-locks the account and
  durable session. `hsf_fin_guard_claim` checks eligibility after key lookup
  or reservation, before replay success or financial mutation. Expiry rolls
  back a new reservation and commits a correlated denial. The
  P1-R release read now share-locks the release row so a concurrent withdrawal
  serializes against authorization.
- **Exact scope.** A requisition scope trigger enforces the active
  unit/location mapping and the location project. Authorized project is
  compared on every mutation and on requisition, detail, history, journal,
  list, cashbook and dashboard reads.
- **Idempotency.** Replay validation no longer inserts, so completed states
  cannot manufacture a replay with an unrelated key. Every replay validates
  actor, scope, operation, target and a canonical JSON payload digest.

The demonstration database was upgraded in place from `finance-demo-2` to
`finance-demo-3` after a second `pg_dump`; records and balances were preserved.

### Local release verification, 12 December 2026

- Disposable PostgreSQL acceptance covers confirmed blocking, proof expiry on
  submission, replay and creation, a fresh control and canonical payloads.
  The isolated version 3 to 4 upgrade preserved all finance rows. The persistent
  demo remains untouched.
- The UI contract pins the approved navigation files. A preview PIN leaves
  institutional sign-in and module authorization in force. The production
  HTTP suite checks no-store responses with synthetic flags enabled.
- Count the workspace Vitest cases separately from the seven built HTTP cases.
  The earlier 68/70 P1-R result lacked per-request diagnostics. Repeated
  disposable runs passed 70/70 with correlated ALLOW audits for both reads.
- Lint and type checking build dependency declarations first. The frontend Netlify
  command builds workspace dependencies and keeps the API deployment separate.
  No hosted changes or operational rollout are included.

## Completed

### Discovery, product, and operating design

- HSF operational discovery and current-workflow documentation
- Product vision and scalability planning
- Master ERP system design
- Product Requirements Document
- Phase 1 foundation and finance scope
- Data model and ERD specification
- RBAC and approval matrix
- Decisions and open-items registers
- End-to-end operating lifecycle
- Staff daily activity and monthly achievement-reporting model
- E4BL Teacher, Head Teacher, centre, graduate, and sponsorship model
- A2PHC Health Supervisor, Doctor, patient-visit, and camp-reporting model
- Field requisition to Project Coordinator MFR workflow
- Supabase Auth and Supabase PostgreSQL hosting architecture in ADR-0005

### Repository and platform foundation

- pnpm and Turborepo monorepo
- Next.js web application
- NestJS API foundation
- Worker foundation
- Prisma and PostgreSQL foundation
- Docker Compose development services
- Shared packages for auth, configuration, contracts, database, reporting, UI,
  and validation
- CI workflow
- Repository-structure verification
- Sensitive-file guard
- Canonical documentation stack
- Codex operating instructions and task workflow

### Temporary management-preview access gate

- HSF-branded six-digit PIN access screen
- PIN stored only in a server-side environment variable
- Signed HttpOnly preview-session cookie
- 12-hour default preview session
- Safe return to the originally requested ERP route
- Lightweight repeated-failure throttling
- `/api/health` remains available for deployment health checks
- All existing ERP UI modules remain unchanged behind the gate
- This gate is temporary preview protection and does not replace future Supabase authentication or real RBAC

### Complete management UI blueprint

- Existing HSF public landing design preserved and updated
- Responsive executive ERP shell with desktop sidebar, tablet navigation, and
  mobile bottom navigation
- One executive management dashboard
- Twenty connected UI domains
- Four hundred twelve module screens represented through the route catalogue
- UI-only new-record, edit, and synthetic detail routes for applicable screens
- Reusable presentation patterns for:
  - Dashboards
  - Registries and tables
  - Draft and approval workflows
  - Data-entry forms
  - Management and project reports
  - Calendars
  - Document and training libraries
  - Profiles
  - Configuration pages
  - Detail, evidence, and audit-history views
- Visual support for Draft, Submitted, Under Review, Returned, Recommended,
  Approved, In Progress, Completed, Verified, Closed, and related states
- Corporate HSF green design with no yellow interface dependency
- Synthetic-data notice displayed throughout the protected-style workspace
- Full route catalogue documented in
  `docs/UI-BLUEPRINT-AND-ROUTE-MAP.md`

### UI domain coverage

- Planning and performance
- Projects and locations
- Field Data Gateway (offline-first UI blueprint)
- Field requisitions and MFR
- Procurement
- Finance and accounting
- Human resources and recruitment
- Payroll
- E4BL education
- A2PHC health
- Climate Action
- Women Empowerment (UI blueprint only; active programme status requires management confirmation)
- Inventory and assets
- Donors, CSR, grants, and sponsorship
- MEAL and impact
- Meetings, minutes, resolutions, notices, and communication
- Training and learning-material library
- Documents and evidence
- Reports and analytics
- Administration and system configuration

## Institutional alignment baseline — 11 September 2026

The repository now mirrors **HSF Digital Institutional System Contract v1.0.0** from the Knowledge Hub. The alignment adds explicit rules for system boundaries, programme status, evidence states, data classification, approved public information, public-repository safety and external security/accessibility baselines.

This governance alignment does **not** convert the UI blueprint into functional ERP capability. It also does not approve any unconfirmed programme merely because a module exists in the interface.

The GitHub repository is intentionally public. All committed code/documentation must therefore be safe for public disclosure; real restricted operational data remains outside source control.

## Important implementation boundary

The complete route and UI surface is available for management review, but it is
not a functional ERP release.

The following are **not implemented** merely because their screens exist:

- Production authentication and secure sessions
- Organization-membership enforcement
- Role, project, location, status, sensitivity, or ownership enforcement
- Database persistence for UI records
- Production Prisma migrations
- Live approval engines or separation-of-duties enforcement
- Financial calculation, posting, reconciliation, or period closing
- Live MFR, procurement, IOU, bill, voucher, cash, bank, or payroll processing
- E4BL operational persistence
- A2PHC clinical persistence or medical policy enforcement
- Offline-first Field Data Gateway storage, device encryption, synchronization, conflict handling, and attachment retry
- Notification delivery
- Real file uploads, exports, report generation, online meetings, or external
  integrations
- Production API, object storage, database, Redis, or worker deployment
- Historical data migration

All people, amounts, dates, records, identifiers, and performance values shown
inside the UI are synthetic demonstrations.

## Open decisions preserved

Open product decisions remain recorded in
`docs/product/OPEN-PRODUCT-DECISIONS.md`. The UI presents safe, reversible
examples and does not convert a recommendation into an approved business rule.

This includes final approval authority, reporting frequency, clinical fields,
vitals, diagnosis coding, referral policy, evidence requirements, fee and
waiver approval, retention, safeguarding, numbering, migration scope, and
production hosting details.

## Validation position

The following repository/alignment checks passed on the 11 September 2026 alignment snapshot:

- Repository structure verification
- Sensitive-file guard
- Institutional alignment verifier
- Exact Knowledge Hub ↔ ERP Digital System Contract v1.0.0 parity
- JSON parsing across repository JSON files
- TypeScript/TSX syntax transpilation check (52 source/test files, zero syntax errors)
- Previous UI baseline checks: route count/uniqueness/resolution, static internal links, CSS parsing and package-registry URL checks

A complete dependency install, Prettier check, ESLint run, Vitest run, Prisma generation/validation, and Next.js production build were not completed in this alignment environment because external npm resolution is unavailable and the available Node.js runtime is version 22 rather than the repository-required version 24.18.0.

Run the full repository gates on the user's Node 24.18.0 and pnpm 11.10.0
environment before a release-ready claim. Do not treat the static checks above
as a replacement for the real package-level gates.

## v0.1.7 candidate verification — 30 October 2026

**Classification:** verification/documentation candidate, NOT a v0.1.7 published release. The uploaded v0.1.6 source ZIP has no `.git` metadata; root and workspace package versions remain `0.1.6`, awaiting complete toolchain CI, live HTTP and browser QA, Git/tag verification and HSF approval.

Completed in this candidate:

- Three dependency-free existing repository verification commands passed (structure, sensitive files and institutional alignment).
- Dependency-free new access-contract validator passed for 20 existing domain route IDs and 30 preserved UI/asset hashes.
- Five dependency-free source-level preview-token tests passed under Node 22's experimental TypeScript stripping, including rejected PIN, token expiry, PIN rotation, secure config and ambiguous redirect prevention.
- Confirmed and fixed one preview return-path parsing risk (`/\\host` interpreted as external URL); extended Vitest regression tests, not yet run by Vitest.
- Created a draft 20-domain access-control contract, scoped role/permission proposal, security/data boundaries and G1 COM-first task.
- Recorded explicit COM → E4BL Hazaribagh → A2PHC Bogura rollout decision (ADR-0006), without changing the Knowledge Hub governance mirror or adopting the draft PRD as approved policy.
- No functional authentication, database migration, operational data, module activation or business workflow was introduced.

Still blocked/unverified: actual Git branch/tag, Node 24.18.0/pnpm 11.10.0 availability, lockfile dependency install, Prisma/format/lint/typecheck/Vitest/build, deployed access-gate behavior, desktop/mobile and role-preview visual QA. These are **not pass claims**; see `docs/reports/V017_BASELINE_VERIFICATION_REPORT_2026-10-30.md`.

**Next task:** `docs/codex/NEXT-TASK.md` — only after blockers/approvals, G1 authenticated read-only COM vertical slice.

## Phase 0D-R2 local preview correction candidate

The local candidate applies a private, no-store response policy to the preview
gate and restores the 12-hour session and 30-minute idle defaults for missing or
blank configuration. The root layout reads preview settings at request time
so the same runtime idle timeout applies on dashboard and module routes. The
browser enforces idle logout, and the server enforces absolute token expiration.

The CI workflow is configured to run the built-server HTTP suite after the build.
The suite checks protected HTML and React Server Component responses, gate
redirects, API responses, public static asset caching, and both default and
runtime idle settings. The suite passed locally, along with Chrome checks on
desktop, tablet, and mobile viewport samples. Hosted CI and deployed preview
controls are distinct gates. Hosted CI later passed for Phase 0D-R2;
production CDN and HTTPS behavior were not verified here.

## G1-I1 local synthetic authorization candidate

The NestJS integration harness registers one read-only organization-profile
route with a local JWKS, synthetic COM Head Office grants, and an in-memory
audit sink. The route verifies RS256 bearer identities, checks the exact
scope and test release state on every request, and requires an allow audit
event before returning a synthetic response.

The normal API does not register this route. The synthetic module permits
explicit registration only in the test environment. Production identity is not configured. No schema
changes or migrations were performed. Production roles, audit policy, and
pilot activation remain pending the decisions in
`docs/product/OPEN-PRODUCT-DECISIONS.md`.

## G1 local Supabase and COM web candidate

The local web candidate adds a Supabase SSR adapter, Google PKCE callback and
logout boundaries, and a server-only loader and view for the COM profile.
Local mock-provider tests exercise the SDK and read-only response handling.
There is no routing registration for the new web boundary. The management
preview and normal NestJS API retain their existing routes. Staging
provisioning, live identity, persistent grants and audit, migrations, and pilot
activation require separate approval. See
`docs/codex/COM-PILOT-STAGING-CHECKLIST.md`.

## G1-I3A authorization readiness

G1-I3A reviewed the accepted preview and COM auth baseline, and added a
local SDK regression for refresh-cookie persistence. The proposed staging
checklist records the remaining identity, durable authorization, audit,
hosting and recovery gates. The 3 December 2026 COM read-only pilot target
remains conditional on recorded approvals and staging evidence.

## G1-I3B local persistence candidate

The Prisma schema adds provider identity links, operational units and their
location relationships, exact scope grants, a disabled-by-default route
release and minimal authorization audit. A Prisma-backed store reads
authorization and commits the audit in one transaction before the test-only
NestJS module can return a synthetic profile. Mocked storage and loopback HTTP
tests cover the adapter and guard.

The ordinary API leaves the profile route unregistered. The ordinary web
build leaves the functional auth handlers unregistered. This local candidate
has no deployment or release approval. The 3 December target remains
conditional.

## G1-I3C disposable PostgreSQL acceptance

The COM candidate passed the reviewed baseline bootstrap and corrected delta
on one loopback-only PostgreSQL 17.12 instance with synthetic data. Real
storage checks covered tenant and scope constraints, immutable identity,
append-only audit, restricted database roles, audit commit failure,
concurrent revocation, release disablement, restart, and backup and restore.
The runtime template now grants the two required internal Prisma keys. The
store sets UTC before reading database timestamps. The disposable instance
was stopped. No external environment was changed.

The proposed Cashbook-first operational pilot is a separate workstream
requiring approved requirements, financial authority and release scope. See
the [Cashbook pilot proposal](codex/CASHBOOK-FIRST-PILOT-PROPOSAL.md).

## G1-I3R review and G1-I3S regression candidate

Independent G1-I3R review accepted the G1-I3B source within its synthetic
scope and the recorded G1-I3C disposable PostgreSQL evidence. G1-I3S adds a
[repository regression runner](codex/COM-POSTGRES-REGRESSION.md), a
compiled COM API check in the proposed CI workflow and a
[migration governance proposal](codex/MIGRATION-GOVERNANCE-PROPOSAL.md).
The first G1-I3S run passed 30 PostgreSQL checks and stopped at a
test-harness credential mapping error before the HTTP and recovery checks.
The mapping was corrected and initially checked offline.

## G1-I3S-R1 fresh regression

On 25 November 2026, all 44 cases passed in one fresh PostgreSQL 17.12
loopback execution. The corrected role mapping worked through the real API
test path. The run observed 1,524 ms for the statement timeout, 502 ms for
transaction acquisition, and an expired interactive transaction at the
2,263 ms probe of its 2,000 ms budget. Restart, restore and audit protections
passed. The listener and temporary cluster were removed. See the
[runbook and per-case results](codex/COM-POSTGRES-REGRESSION.md).

Hosted staging, remote publication and operational activation remain
unauthorized. The Cashbook-first operational sequence has a separate
requirement and roadmap review under OPD-026 and OPD-028.

## G1-I4A local Google staging composition

G1-I4A adds test-only web and API composition with verified Google email
admission, fail-closed server configuration and bounded API JWKS refresh.
The composition reuses Supabase SSR and the existing COM policy and
Prisma adapter. It keeps the preview PIN independent and keeps functional
routes unregistered in ordinary builds. The accepted PostgreSQL schema
and migration sources are unchanged.

The mock-provider tests exercise Google admission, PKCE, refresh,
callback rejection, logout, direct API denial and signing-key retirement.
The compiled API tests use the real store with synthetic transactions.
Hosted Google authentication and a new PostgreSQL acceptance run remain
outside G1-I4A evidence.

The [staging runbook](codex/COM-GOOGLE-STAGING-RUNBOOK.md) records pending
provider enrollment configuration, a staging-only release state,
environment approval and recovery evidence.

## G1-I4R management-approved COM pilot policy

On 25 November 2026, management approved Google-only admission, private
exact-email allowlisting, controlled enrollment, mandatory MFA,
30-minute inactivity, 8-hour absolute expiry, durable functional logout,
and next-request denial after committed account withdrawal. The pilot
is limited to 4–10 approved COM Head Office readers, and protected
access must fail closed if the required audit cannot commit.

The [decision record](decisions/COM-TECHNICAL-PILOT-SESSION-POLICY.md)
separates approved policy from implementation and staged acceptance.

## G1-I4B local functional-session candidate

The test-only web and API require signed Google admission, MFA assurance and
a stable provider session. The API checks the registry and the existing
COM authorization and audit transaction on each read. The explicit
Continue profile action is the only activity renewal. Logout commits
ERP revocation before attempting local provider sign-out. The PIN remains
independent and the ordinary applications leave functional routes unregistered.

G1-I4B-DB passes the signed proof timestamp into the registry and
rechecks it after eligibility and uniqueness waits. A fresh disposable
PostgreSQL 17.12 run applied the [additive SQL proposal](codex/ERP-SESSION-MIGRATION-PROPOSAL.md)
and passed catalog parity. It stopped at legacy case 17 when the new
foreign key rejected an identity-only truncate with SQLSTATE `0A000`
before the identity trigger could raise the expected `P0001`. The run
passed 16 legacy cases. The remaining cases did not run. The cluster
was removed. See the [regression runbook](codex/COM-POSTGRES-REGRESSION.md).

G1-I4B-DB-R1 passed all 44 legacy cases on a fresh PostgreSQL 17.12
cluster with both controls enabled. The session function privilege
catalog check passed. The session table catalog check stopped on a
harness type mismatch. The Node client decoded PostgreSQL `name[]`
as strings even though the returned names and counts matched. The
remaining session cases and conditional full local gates did not run.
The second disposable cluster was removed.

G1-I4B-DB-R2 changed the two catalog aggregates to `text[]` and kept the
exact assertions. One fresh PostgreSQL 17.12 run passed all 44 legacy
cases, including 17A–C, and all 40 functional-session checks. It used the
compiled API, real Prisma transactions and a synthetic provider. Catalog
parity, deadlines after contention, least privilege, committed audit,
revocation, restart and sibling restore passed in that local scope.
The temporary cluster and listener were removed. The disposable PostgreSQL
scope was accepted after independent review. The recorded R2
validation also passed 156 source tests and all 16 local gates.
G1-I4B-F consolidates that reviewed foundation in one local commit.
Hosted authentication, database acceptance and deployment remain pending.

## Hosted integration direction

Management selected the existing `HSF_ERP` Supabase project for future
controlled hosted integration and retained the institutional `hsferp`
Netlify project, GitHub repository and `erp.hsfbd.org`. The shared project requires
explicit staging isolation, least-privilege roles and controlled release
binding. Hosted database access, migration, OAuth, enrollment and
activation still require separate approval. See the
[hosting revision](decisions/ADR-0005-supabase-auth-and-postgresql-hosting.md).

The 3 December 2026 COM technical pilot target was missed. The pilot stays
disabled pending hosted acceptance and separate release approval. Cashbook
remains the first planned operational transactional pilot under its own
scope and approvals.

## Current next task

Follow `docs/codex/NEXT-TASK.md`.

## G1-I4C-A local integration candidate

The test-only path adds scoped environment service proofs, shared
one-time PKCE and MFA flows, strict ES256/P-256 verification and
publishable-key transport. The isolated operational entry renders
Google sign-in and TOTP prompts with the official HSF mark. Ordinary
production routes and the PIN preview keep their existing wiring.

The database boundary, shared-flow and private enrollment SQL proposals
remain unapplied. The provider contract does not guarantee
provider-owned Google identity evidence at the Before User Created
hook. Signup remains closed pending an authorized provider check.
[Controlled hosted runbook](codex/G1-I4C-A-HOSTED-INTEGRATION-RUNBOOK.md)

## G1-I4C-DB-R1 local deadline candidate

The unpublished environment SQL now rejects expired flow creation after
an insert wait, retains the original callback deadline through MFA, and
binds session issuance to the consumed provider session and browser
context. The API and proposed database functions recheck that deadline
through authorization, audit and deferred checks. The proposal describes
the remaining interval between the last check and durable commit.
The existing session migration remains byte-identical.

The guarded harness now pins the accepted session schema, prepares the
separate environment delta and includes database-measured timing cases
for later execution. No PostgreSQL migration or live acceptance was
performed for this revision. Independent review and separate authorization
remain prerequisites for the fresh disposable run and hosted integration.

## G1-I4C-DB-R3 independent ERP completion candidate

The local environment-bound composition issues an audited candidate
session and an independent browser completion credential. Protected data,
qualifying activity and provider refresh require proof of that credential.
Only timely completion prepares its secure cookie and an abandoned row
cannot be adopted from provider state. The audit separates candidate
issuance, proven admission and protected use. R5 later exercised these
paths on disposable PostgreSQL. The hosted SQL remains unapplied.

## G1-I4C-F local consolidation and accepted R5 evidence

R4 stopped at authentication-flow creation because the installed Prisma
PostgreSQL adapter omitted the offset when binding a JavaScript Date.
R5 binds a validated UTC ISO string as a parameter. The existing database
guard, original callback deadline, lifetime cap and MFA inheritance apply.
The five reviewed SQL scripts retain their accepted hashes.

On 27 November 2026 one fresh disposable PostgreSQL 17.12 run passed all
133 numbered cases and the three separate legacy truncation subchecks.
The compiled Prisma adapter round-tripped the exact callback and MFA
epoch milliseconds in UTC and Asia/Dhaka, including denial at the expiry
boundary and rejection of a 1 ms deadline extension. The database default
was Asia/Dhaka. Compiled NestJS checked the independent completion
credential, committed audit, revoked access and shared-issuer isolation.
The run also exercised restart and disabled sibling restore with replay
invalidation. The delayed web response and provider were tested with
synthetic fixtures.

The same candidate passed 173 source tests and all 16 local gates.
Independent review verified the four export hashes and accepted the
recorded disposable scope. G1-I4C-F consolidates the reviewed source, SQL
proposals and regression harness locally. Ordinary production applications
keep functional COM routes unregistered.

Hosted GitHub CI passed at the pre-consolidation baseline
`b4fb2134834644647e24a3359af0c269e6d0b250`. Synchronization of the
consolidation requires fresh Netlify owner confirmation that the published
deployment is locked and automatic publishing is disabled. Provider
enrollment evidence, hosted migration and recovery, verified origins and
release approval remain pending. See the
[proposed December work packages](codex/NEXT-TASK.md).

## G1-I4H-A Netlify backend health candidate

On 3 December 2026 the owner reported that the separate `hsferp-api`
project exists on the institutional credit-based Free team, is Private,
and has Git builds stopped. Its initial deploy used frontend settings.
The backend publishing lock remains unverified.

The local candidate adds a package-specific Netlify build and a native
Server entry that registers only NestJS health. The ordinary API, COM
security controls and frontend build retain their existing wiring.
The backend build passed in an isolated frozen hoisted checkout.
Netlify tooling resolved the two project configurations separately.
The packaged API ran on loopback from its extracted archive and
returned only the expected health route.
Hosted Server acceptance remains pending and is scoped to one
credential-free draft. See the [backend rehearsal procedure](NETLIFY-DEPLOYMENT.md#g1-i4h-a-backend-health-rehearsal).

## P1-R security remediation and minimum grant administration candidate

P1-R responds to an independent Codex REVISE of the earlier P1A slice. All four
findings are addressed in source and source-level tests. The database acceptance
run is blocked, not passed.

- **Authorization bypass.** The runtime role no longer holds any scoped table
  `SELECT` or legacy session issuance. `packages/database/src/scoped-access.ts`
  and every call now use a function-only client (`$queryRaw`/`$transaction`). A
  scope tuple that belongs to another user cannot read the store, because the
  reviewer function derives the actor from the signed identity and then requires
  that actor's own R5 completion.
- **R5 boundary.** `apps/api/src/modules/pilot/scoped-area.module.ts` keeps
  ES256, issuer, audience, AAL2, environment binding, ingress host, the
  completion possession credential, proof freshness, session expiry, revocation
  and withdrawal. It calls `hsf_com_completion_id` rather than the legacy
  activity check.
- **Permission composition.** `scoped-area.policy.ts` requires exactly one
  current, explicit `pilot.action.*` grant bound to the same organization,
  project, unit and location. Cross-scope, duplicate, pending, revoked and
  expired grants all deny. COM remains an operational unit with a null project.
- **Audit.** Decisions and grant mutations write a constrained append-only row
  in the same transaction. Audit failure rolls the protected transaction back.

The new `docs/codex/P1-R-SCOPED-GRANT-MIGRATION-PROPOSAL.md` adds only
`scoped_area_grants`, `scoped_area_releases` and `scoped_area_audits`, plus the
caller-bound functions and default-disabled release rows. The four R5 SQL
fences keep their accepted hashes. The Prisma schema mirrors the new tables.

Minimum grant administration over real HTTP: list, create, independently
approve, revoke, expiry, revocation and separation of duties, with
self-grant, escalation and cross-scope administration denied. Validation this
round: `verify:structure`, `verify:sensitive`, `verify:alignment`, lint,
typecheck, 302 source tests and the full `pnpm build` pass.

### Disposable PostgreSQL acceptance — 9 December 2026

The approved EDB PostgreSQL 17.12 portable Windows x64 archive was downloaded
to `D:\DevTools\PostgreSQL\17.12` and accepted only after its size
(`386263884`) and SHA-256
(`a2cd8a774389347b70be7748ac4a37ef43cb6ee539c5fc3e85ae264b15e4a04c`) and all
six executable hashes matched the approved values. No service was installed and
the existing program-files data directory was untouched.

One fresh loopback-only cluster with SCRAM authentication applied the accepted
baseline bootstrap plus the four SHA-256 pinned deltas (COM profile, ERP
session, COM environment/flow, P1-R) in the accepted order, then ran numbered
acceptance cases with synthetic fixtures, most recently 70 PASS / 0 FAIL. Cases
cover actual runtime privileges on both restricted logins, prohibited legacy
issuance, exact-scope authorization, R5 environment and completion enforcement,
proof freshness and replay, default-disabled release (area and grant
administration), grant issuance/approval/revocation/expiry, self-grant,
escalation, beneficiary and requester approval, cross-scope and separation of
duties, audit immutability and rollback, a synchronized concurrent-withdrawal
race on both sides, and preview isolation. Denials assert the exact status and
committed audit reason on the real restricted logins, not just through
TypeScript types.

The closure review's three blockers are resolved in this candidate: grant
authorization binds to the exact qualifying locked grant row with `SELECT ...
INTO STRICT` (no weaker secondary lookup) and includes user-role validity,
exact action, organization, project, unit and location; grant administration
has its own default-disabled release; protected decisions lock account then
session then grant, re-check account/session/proof freshness after the wait,
and pass the signed proof timestamp for database-side freshness enforcement;
verified-caller denials commit a constrained audit row.

Earlier acceptance also corrected three test/migration defects within the
approved P1-R scope: the release-route CHECK now permits digits (`e4bl`),
`hsf_com_api_enforced` is evaluated on the bound API login, and
`hsf_scoped_require` is granted as the guard's read-only permission check. The
server was stopped, all test-owned processes ended, and each temporary cluster
directory is removed by the runner. The verified portable binaries are retained
at `D:\MyProjects\DevTools\PostgreSQL\17.12\pgsql\bin` (originally acquired at
`D:\DevTools\PostgreSQL\17.12`).

## Finance MVP (synthetic) — 9 December 2026

A single shared database-backed financial engine serves COM Head Office, E4BL
Hazaribagh and A2PHC Bogura. It implements requisition creation and submission,
coordinator review, budget/authority approval, advance disbursement, expense and
evidence submission, Finance verification, voucher approval and posting,
Cashbook and advance balance, and dashboard totals. It is test-only and isolated
from the ordinary AppModule and deployed ingress; the finance runtime has
function-only database privilege.

Controls enforced at the database boundary: exact scoped action grants,
independent default-disabled finance releases, no requester/beneficiary
approval, validated state transitions, NUMERIC(14,2) money, balanced journals
via a deferred constraint trigger, atomic audit, idempotency keys plus
unique journal-kind indexes and row locks to prevent duplicate posting,
immutable posted entries and controlled reversals, and no second cash outflow
when an advance is settled.

The mandatory demonstration (A2PHC Bogura: requisition 10000, advance 10000,
verified expense 8500, outstanding 1500) is persisted from real transaction
records and derives net cash outflow of 10000, not 18500. A fresh disposable
PostgreSQL 17.12 run passed 33 finance acceptance cases with 0 failures, and the
P1-R acceptance still passes 70/0. Account codes, approval authorities, roles
and budget fixtures are clearly synthetic and do not establish HSF policy.

The finance UI (requisition form, approval actions, expense verification,
Cashbook table, dashboard) is not implemented in this sprint; the engine is
exercised through the isolated API and integration harness. Known limitation:
no production finance release, host integration or institutional approval
threshold is approved.

## Local synthetic finance UI demonstration — 10 December 2026

The management demonstration composition is now implemented locally. It is
disabled by default in ordinary builds and binds loopback only.

- **Database:** a dedicated `hsf_demo` database in a separate PostgreSQL 17.12
  cluster at `.local-demo/pgdata`, port `55432`; synthetic records persist across
  browser refreshes and normal API/web/PostgreSQL restarts. Reset is guarded by
  a cluster marker and a `demo_meta` database marker.
- **API:** an isolated demo entry (`apps/api/src/demo/main.ts`) that refuses to
  start unless `HSF_DEMO_MODE=local-synthetic` and `NODE_ENV=test`, binds
  `127.0.0.1`, reuses the accepted R5 session minting and finance guard, and
  exchanges credentials only over loopback with a per-start bridge secret. The
  ordinary `AppModule` does not import it.
- **Web:** database-backed workbench routes under `/finance/workbench`
  (dashboard, requisition register and create form, requisition detail with
  backend-computed actions and audit history, cashbook with running balance).
  The routes return 404 unless the explicit loopback demo guard is satisfied.
  The banner and preview strip display **LOCAL SYNTHETIC DEMO**.
- **Read model:** `docs/codex/FINANCE-DEMO-READ-PROPOSAL.md` adds read-only,
  caller-bound list/detail/history/capability/cash-movement projections. It does
  not modify the accepted finance migration; the five reviewed SQL hashes are
  unchanged.
- **Actors:** seven synthetic identities (requester, coordinator, approver,
  cashier, finance verifier, voucher poster, unauthorized outsider) with exact
  scope grants in COM Head Office, E4BL Hazaribagh and A2PHC Bogura. Switching
  identity is a local demonstration convenience; every action is still
  authorized by the backend and audited.

Verification on 10 December 2026:

- Demo workflow and database checks: 39 PASS / 0 FAIL
  (`node scripts/demo/verify-demo.mjs`) covering the BDT 10,000 requisition,
  10,000 advance, 8,500 verified expense, 1,500 outstanding advance, 10,000 net
  cash outflow, unauthorized and self-approval denial, duplicate posting,
  cashbook single movement, balanced journal entries, detail/history reads, and
  server-rendered totals after refresh and after a full stop/start.
- Preserved acceptance suites: finance 33 PASS / 0 FAIL; P1-R 70 PASS / 0 FAIL.
- Repository gates: `verify:structure`, `verify:sensitive`, `format:check`,
  `lint`, `typecheck`, `test:run` (serial; 315 tests) and the full production
  build all pass.

**Limitations.** Browser automation tooling is not installed, so a real
click-through was not executed. The same server actions, credential exchange,
finance guard and database functions were exercised over HTTP, and the pages
were verified by server-rendered HTML. The browser form wiring, redirects and
pending states are typechecked and built but not clicked in a browser. The demo
establishes no real HSF identity, approval authority, threshold, chart of
accounts or hosted release. No commit, push or deployment was performed.

## Role-based navigation and institutional sign-in alignment — 10 December 2026

A recoverable local checkpoint was created first under
`.local-demo/checkpoints/20261210-104054/` (source archive, binary diff against
`00d4fc5`, and a `pg_dump` custom-format dump with 349 TOC entries). No commit,
push or deployment was performed, and the demo database was not reset.

### Hydration finding

`id="dummybodyid"` and `suppressHydrationWarning` do not occur anywhere in the
application source or served HTML. The reported mismatch is consistent with a
browser-extension injected attribute, which is why it disappears in Incognito.
The root layout, the `body` element and hydration warnings were left unchanged.

### Authorized operational navigation

- `apps/web/src/lib/operational-nav.ts` defines the released module catalogue and
  a default-deny capability filter. Dashboard, requisitions and cashbook are the
  only operational items; each requires a backend-reported capability.
- `apps/web/src/lib/navigation.server.ts` derives groups, quick actions, the
  authenticated identity and the authorized scopes on the server from the
  demo context and the accepted finance guard. If capabilities cannot be
  confirmed, nothing is rendered.
- `PortalShell` is now a compact, collapsible shell with one authorized-route
  search, breadcrumbs, capability-gated quick actions, the current identity and
  scope in the header, and responsive navigation. Screen counts, blueprint
  badges and the preview strip were removed from the operational interface.
- The workbench layout fails closed for an identity with no finance capability,
  so the unauthorized synthetic identity receives no finance content or links.
- Navigation is display only. API, release, scope-grant and database checks are
  unchanged and remain authoritative.

### Released routes and blueprint reference

- `/finance/dashboard`, `/finance/requisitions` and `/finance/cashbook` redirect
  to `/finance/workbench`, `/finance/workbench/requisitions` and
  `/finance/workbench/cashbook` while the synthetic demo is enabled.
- The complete 413-route catalogue is preserved. It is served only under
  `/development/blueprint` (and `/development/blueprint/...`) and is enabled
  outside production builds or with `HSF_ERP_BLUEPRINT_REFERENCE=1`.
  Unreleased blueprint paths now return 404. `/field-gateway/dashboard` is
  gated the same way.

### Institutional sign-in page

`/sign-in` is a simple HSF-branded page whose only action is **Sign in with
Google**. It reads no `NEXT_PUBLIC_*` roster variable. The action is inert and
the page explains the configuration state until
`HSF_ERP_INSTITUTIONAL_AUTH=enabled` and the complete protected server
configuration are present. Hosted Supabase, Netlify and Google provider
settings were not changed, and the accepted R5 implementation was not replaced.
The `/auth/com/*` handlers remain unregistered in ordinary builds, so hosted
enrollment and Google acceptance are still pending.

### Verification evidence — 10 December 2026

- Running-stack HTTP verification: **39 PASS / 0 FAIL**
  (default dashboards, per-role menus, hidden dashboard/cashbook for the
  requester, default-deny outsider, scope re-derivation, capability-gated
  aliases, 404 for unreleased routes, blueprint reference, sign-in page,
  anonymous API denial, no `dummybodyid`, persisted totals
  10000 / 8500 / 1500 / 10000).
- Web unit tests: **65 PASS / 0 FAIL**, including 17 new navigation, blueprint
  and sign-in configuration tests.
- Workspace checks: `verify:structure`, `verify:sensitive`, `format:check`,
  `lint`, `typecheck` and all 12 `test:run` tasks pass (332 tests).
- Disposable acceptance reruns: finance **33 PASS / 0 FAIL**; P1-R
  **70 PASS / 0 FAIL**. Both used their own temporary PostgreSQL 17.12 clusters.
- Ordinary production build probe (`next start` on loopback, demo environment
  unset, preview gate disabled): `/finance/workbench`, `/finance/dashboard` and
  `/development/blueprint` return 404; `/dashboard` redirects 307 to
  `/sign-in`; `/sign-in` returns 200 with the Google action disabled.
- Demo restarted with `stop-demo.ps1` and `start-demo.ps1 -Fresh`; synthetic
  records persisted.

**Not run.** Hosted Google OAuth enrollment and Supabase/Netlify acceptance
(not authorized), a real browser click-through (no browser automation
installed), and `verify-demo.mjs` (it requires a freshly reset database and the
existing synthetic records were preserved).
