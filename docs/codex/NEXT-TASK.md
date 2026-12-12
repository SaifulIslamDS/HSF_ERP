# Next task — hosted read-only pilot activation

**Status** The accepted R5 source is now reachable from the ordinary web and
API compositions behind the single `HSF_ERP_INSTITUTIONAL_AUTH` server switch,
with the pilot release binding and the PostgreSQL store wired locally. Nothing
is deployed, migrated or enabled: the five R5 SQL scripts plus the proposed
[release delta](COM-PILOT-RELEASE-MIGRATION-PROPOSAL.md) remain unapplied, and
hosted configuration requires the owner actions in the
[activation checklist](PILOT-ACTIVATION-CHECKLIST.md).

Local validation for this wiring: workspace lint, typecheck and tests pass,
`@hsf/auth` 91 tests, `@hsf/database` 82, `@hsf/api` 97, `@hsf/web` 69, and the
production build succeeds. Hosted acceptance is not evidence.

## Next authorized step

Follow `PILOT-ACTIVATION-CHECKLIST.md` in order. Stop before any hosted
migration, deploy or release enablement without explicit authorization.

## Historical record

R5 is accepted within the disposable scope. P1-R security remediation
and minimum grant administration are implemented and passed a fresh disposable
PostgreSQL 17.12 acceptance run (70 PASS / 0 FAIL) on the restricted database
logins. The 3 December 2026 COM technical pilot target was missed. G1-I4C-F is
local consolidation. Hosted configuration, migrations, activation and
publication still need separate approval. The Cashbook pilot has its own scope
and release decision. A synthetic Finance MVP (shared engine, isolated API) is implemented and passed 33/0 on disposable PostgreSQL; its UI and production release remain open. Google enrollment and roster acceptance remain a separate
deferred gate; preprovisioned synthetic identity acceptance is not Google
enrollment or production readiness.

## Completed

- Phase 0D and G1-I1 established the accepted preview and synthetic NestJS
  boundary. G1-I3A reviewed trust, scope, session, audit and hosting and added
  mock refresh-cookie regression coverage. Hosted CI passed at the accepted
  G1-I3A baseline `c8d610f7409bb876168d3ab784cba8fbdfdb42e0`.
- G1-I3B provides the Prisma schema, proposed migration, transaction-backed
  store and synthetic tests. G1-I3C exercised the delta on synthetic
  disposable PostgreSQL. The ordinary Next.js and NestJS apps leave the
  functional authentication and profile routes unregistered.
- G1-I3R accepted the synthetic source and recorded G1-I3C evidence.
  G1-I3S added a repeatable local harness and post-build COM API check
  to the candidate. The authorized fresh rerun stopped at a harness
  credential mapping error after 30 passes. G1-I3S-R1 ran all 44 cases
  from the start on one fresh PostgreSQL 17.12 loopback instance. The
  corrected role mapping, timeout, restart and restore checks passed.
  The instance and its temporary storage were removed.
- G1-I4A provides test-only local web and API composition for verified
  Google admission and the existing durable COM policy. The ordinary
  compositions remain isolated. Hosted authentication and enrollment
  controls await separate approval and evidence.
- The 25 November
  [management-approved COM policy](../decisions/COM-TECHNICAL-PILOT-SESSION-POLICY.md)
  defines mandatory MFA, 30-minute inactivity, 8-hour absolute expiry,
  durable logout, immediate next-request denial after committed withdrawal,
  and committed audit for the 4–10 approved readers.
- G1-I4B adds test-only MFA and server-bound session issuance, a reusable
  transaction-bound registry adapter, an explicit qualifying activity, and
  durable logout. The modeled compiled API passes the issuance freshness
  refinement. The first G1-I4B-DB disposable PostgreSQL 17.12 run applied
  all three scripts and passed Prisma catalog parity. It stopped after
  16 legacy passes when the session foreign key blocked identity-only
  truncation before the existing trigger. The remaining cases did not run.
- G1-I4B-DB-R1 passed all 44 legacy cases, including independent foreign
  key, trigger and preservation checks. Session function privilege
  checks passed. Session table catalog comparison stopped because the
  Node client returned the expected catalog names as `name[]` strings.
  The remaining session checks and conditional full gates were not run.
- G1-I4B-DB-R2 corrected catalog decoding and passed all 44 legacy and
  40 functional-session checks in one disposable PostgreSQL 17.12 run,
  plus 156 source tests and all 16 local gates. The disposable scope was
  accepted, and G1-I4B-F consolidates the reviewed foundation
  locally. Hosted identity and environment boundaries remain unverified.
- COM is an operational unit under ADR-0006. E4BL, A2PHC and Climate Action &
  Resilience remain the programme contexts. The repository governance mirror
  uses Climate Action (`CLIMATE_ACTION`). OPD-027 remains with the Knowledge
  Hub. Draft access and release records carry no activation approval.
- Independent review accepted the 27 November 2026 R5 disposable
  PostgreSQL 17.12 run. It passed 133 numbered cases, three legacy truncation
  subchecks, two UTC/Asia/Dhaka round trips, 173 source tests and all 16
  local gates. G1-I4C-F preserves the tested code and all five SQL scripts.
  GitHub CI for the pre-consolidation baseline passed. The new commit
  requires fresh Netlify owner confirmation before synchronization.

## G1-I4H controlled hosted integration proposal

Use the existing `HSF_ERP` Supabase project, `hsferp` Netlify project and
`erp.hsfbd.org`. Retain the ordinary production build and PIN preview.
Host NestJS separately at an approved HTTPS origin. The proposed
[hosting runbook](G1-I4C-A-HOSTED-INTEGRATION-RUNBOOK.md) lists the five
R5-verified SQL digests and server-variable contract. The runbook's
December 3 target and outstanding disposable acceptance are historical.

### G1-I4H-A backend health rehearsal

The owner reported that `hsferp-api` exists as a separate Private
Netlify project on the existing credit-based Free team, with Git builds
stopped. The local candidate gives it a package-specific build and a
native NestJS health-only Server entry. The frontend retains its
existing project. The next proposed hosted action is one private draft
for the Team Owner, after local validation and separate approval.
Verify the publishing lock independently. Functional routes and
secrets require a later approved design for runtime-only scoping and
service-to-service access. See the
[backend rehearsal procedure](../NETLIFY-DEPLOYMENT.md#g1-i4h-a-backend-health-rehearsal).

### Synthetic isolation in the existing Supabase project

Propose one exclusive synthetic-only rehearsal window for the entire
existing project before any live ERP use. The project owner must verify
that it has no live users, institutional records, integrations or
dependent workloads, and approve the impact of project-wide Auth and
Data API changes. Allow only designated test identities. Keep the live
ERP route disabled and use fresh synthetic records without importing
local fixture dumps. The current SQL binds one environment, database
and runtime role pair and uses schema-qualified ERP functions.
The separate disposable databases provided independent local evidence.
Hosted coexistence would require its own verification under the shared
issuer, hook and configuration.

If exclusivity cannot be confirmed, stop before requesting a migration
or enabling enrollment. A coexisting environment would require a
separately reviewed database, Auth isolation and configuration design.
After rehearsal, withdraw the test grants and identities, revoke ERP
and provider sessions and rotate test runtime/proof credentials.
Retain audit and replay evidence under the approved retention rules.
Require independently verified cleanup, a deny-state check and a fresh
approval before any switch to live use or new environment binding.

### Owner decisions and configuration order

1. **Project and release owners.** Confirm the Netlify production lock
   and disabled auto-publishing for GitHub sync. Separately approve
   the synthetic-only window, exact fixed HTTPS test web and NestJS API
   origins, approved API host, operators, rollback owner and go/no-go
   authority (OPD-020, OPD-024, OPD-028). Use only a fixed, restricted
   Netlify deploy context. Keep the live domain and runtime disabled
   for COM. Define private test identities and exact scope and fields
   with COM management (OPD-021, OPD-022).
2. **Engineering and security.** Separately authorize a local,
   staging-only bootstrap with a server-side allowlist of context and
   exact origins, disabled by default in ordinary builds. Keep the
   local test-only guards in place. Bind trusted ingress, issuer,
   audience, tenant, DB runtime roles and shared flow to the same
   environment. Use strict ES256/P-256 JWKS verification, a modern
   Supabase publishable key, separate proof keys, bounded pools, TLS
   hostname/CA verification, and redacted logs. Verify `session_user`
   through the selected direct connection or session pooler. Agree
   key retirement, redaction, limits and recovery (OPD-023, OPD-025).
3. **Database and audit owners.** Under a separately approved change
   window, confirm target, catalog, migration history, backup and
   rollback. Approve distinct migration, function-owner, provisioner,
   web, API, hook and audit roles and verify their effective, default
   and inherited privileges, including restricted legacy functions.
   Approve Data API disablement and direct REST, GraphQL and RPC
   denials. Keep `hsf_auth_private` private. Apply the applicable
   hash-pinned scripts in order after reconciling the target. Review the
   hosted role and environment/release binding delta separately. Keep
   the release disabled through target and privilege verification.
4. **Identity and roster owners.** Approve Google-only OAuth, the exact
   Supabase callback shown in the provider configuration, the fixed
   `<approved-test-web-origin>/auth/com/callback`, the private test
   roster, TOTP enrollment and recovery, and prompt withdrawal. Use a
   deny-only Before User Created hook for the first authorized creation
   attempt where necessary to inspect field presence safely. Record
   only whether provider-owned verified identity fields are present.
   Verify direct-provider denials and absence of unwanted account
   creation. Keep enrollment closed if trusted evidence is absent,
   including on an empty identities array. After approval, match the
   private roster at hook, web and API and bind the verified
   issuer/subject to a separately approved ERP identity. Keep automatic
   email linking and end-user password signup disabled.
5. **Independent acceptance and release owners.** Test in the approved
   synthetic context before a separate live release decision. Verify
   Google sign-in/TOTP across two app instances, exact origin and
   one-time PKCE/MFA flow, independent ERP completion credential,
   direct API denial, wrong environment/scope/key and replay denials,
   audit failure rollback, 30-minute inactivity and eight-hour
   absolute session limits, logout and next-request withdrawal.
   Check security headers, cookies, PIN preview and release isolation
   in real desktop and mobile browsers. Rehearse disable, revoke,
   rollback, restore and invalidation of restored flows/sessions.
   Sign the evidence and cleanup before requesting publication,
   operational activation or real enrollment.

## Cashbook MVP and minimum Admin proposal

The [Cashbook proposal](CASHBOOK-FIRST-PILOT-PROPOSAL.md),
[ADR-0004](../decisions/ADR-0004-finance-first.md) and
[ADR-0006](../decisions/ADR-0006-com-first-pilot-sequence.md) support
Finance Core and COM-first sequencing. The COM technical pilot stays
read-only. Review the transactional workflow separately under OPD-026
and OPD-028.

- **Confirmed controls.** Trace a separate field requisition through
  coordinator review to a consolidated MFR, Finance budget and coding
  review, and approved authority. Preserve reasons and line provenance.
  Require the purchase requisition and procurement link where applicable.
  No requester may final-approve their request. Track commitment and
  actuals without double counting. Keep IOUs as advances until
  settlement. Require expense evidence and independent Finance
  verification. Post each voucher atomically to a balanced journal.
  Derive Cashbook from posted cash lines. Reconcile, close the period,
  and allow correction only through controlled reversal or reopening
  with durable audit.
- **Proposed first synthetic package.** Use one scope, cash account and
  period. Configure synthetic hierarchy, chart/control accounts, fund,
  budget, activity, approved counterparty and opening balance. Trace
  returned/accepted lines, MFR approval, applicable procurement, cash
  disbursement, IOU, expense evidence, Finance verification, voucher,
  balanced posting, partial settlement/returned cash, Cashbook,
  reconciliation and close. Test scope and self-approval denial,
  concurrent commitments, retry-safe posting, audit failure, locked
  period and controlled reversal. Production release and migrations
  require separate approval.
- **Minimum Admin Control Centre.** Provide scoped access provisioning,
  suspension and withdrawal, versioned organization/unit/project/location
  and finance masters, authority/role assignments, periods and document
  numbering, and read-only audit/rollback evidence. Preserve references
  after deactivation, require independent approval and audit for sensitive
  changes, and keep editing privileges separate from finance authority.
  Broader content, forms and dashboard customization are outside the MVP.
- **Approvals still needed.** Finance and COM owners must approve actual
  forms, requester/coordinator roles, authority matrix and thresholds,
  budget and procurement rules, finance masters and opening balances,
  evidence, IOU and settlement deadlines, reconciliation, close/reopen
  authority, pilot scope and go/no-go owners. Keep missing policies
  disabled. Use explicitly synthetic rules only in test scenarios.

## Proposed December sequence and local autonomy

- **3–4 December.** Confirm synchronization eligibility and verify CI
  after any authorized push. In parallel, owners review the test-only
  window, named control owners, exact origins and Finance decisions.
- **7–11 December.** If approved, implement and test the local hosted
  bootstrap and prepare the role, migration, enrollment and recovery
  change set. Finance maps the Cashbook workflow and synthetic fixtures
  in parallel.
- **14–18 December.** After hosted approvals, target synthetic hosted
  configuration, acceptance and rollback rehearsal. Begin the
  separately authorized local Cashbook/Admin slice when its applicable
  rules and boundaries are agreed.
- **21–24 December.** Review the hosted evidence and decide whether to
  authorize a dated COM release. Review Cashbook progress at its own
  acceptance gate. Keep release disabled if any gate is open.

Propose standing authorization within each approved local milestone
to implement, test, diagnose, correct routine failures and rerun
affected checks. Retain incremental receipts and reuse unchanged
accepted evidence. Stop for material architecture or security-policy
changes, unapproved migrations, policy ambiguity that changes behavior,
baseline drift, exposure of real data or credentials, hosted changes,
or financial and release decisions. This proposal awaits owner approval.
