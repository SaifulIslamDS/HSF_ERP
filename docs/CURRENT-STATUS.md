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
hosting and recovery gates. The existing HSF-owned Supabase project is
reserved for future live use. The 3 December 2026 COM read-only pilot
target remains conditional on recorded approvals and staging evidence.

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

## Current next task

Follow `docs/codex/NEXT-TASK.md`.
