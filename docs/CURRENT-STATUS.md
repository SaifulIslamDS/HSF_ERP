# HSF ERP — Current Status

**Current version:** `v0.1.6`  
**Stage:** Complete Management UI Blueprint; Functional Implementation Pending  
**Last updated:** 25 November 2026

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
