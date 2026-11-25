# Next task — proposed G1-I4C-A local integration

**Status:** Separate staging and publication authorization pending. The 3 December 2026 target for 4–10
authorized Head Office readers remains conditional on staging evidence and
separate production approval. The proposed Cashbook operational pilot has
its own scope and release decision.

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

## G1-I4C-A scope for separate authorization

Implement and exercise one local, synthetic COM integration slice. The
[revised hosting decision](../decisions/ADR-0005-supabase-auth-and-postgresql-hosting.md)
retains the existing `HSF_ERP` Supabase project, `hsferp` Netlify project,
GitHub repository and `erp.hsfbd.org`. This design uses one Supabase project.

1. Bind authorization, callbacks, sessions, service proofs, grants and
   release decisions to an explicitly configured server-side
   environment. Use trusted web and API origin configuration. The shared
   issuer and browser-provided environment values convey no ERP access.
2. Implement shared, expiring, one-time authentication flow state with
   atomic consume across server instances. Bind state to the initiating
   browser, environment and exact callback. Fail closed on replay,
   mismatch, expiration or store outage.
3. Verify asymmetric JWT signatures with `ES256` and an EC `P-256` key.
   Pin the algorithm and curve strictly, keep issuer, audience, expiry
   and MFA checks, and exercise modern Supabase publishable keys with
   synthetic values. Verify key selection and deny wrong algorithm,
   curve or signature. [Supabase signing keys](https://supabase.com/docs/guides/auth/signing-keys) ·
   [Supabase publishable keys](https://supabase.com/docs/guides/getting-started/api-keys)
4. Build a simple local Google-only operational entry with the official
   HSF logo and institutional branding. Show sign-in and protected
   assistance without promotional content. Redirect authorized users to
   their dashboard and keep the existing protected preview separate.
5. Define and test the reviewed **Before User Created** hook contract for
   controlled enrollment. Use a private synchronized exact-email roster
   across the provider, web and API. Default to denial on unknown
   identities, roster drift or unavailable policy. Exclude public
   registration and password login. [Supabase enrollment hook](https://supabase.com/docs/guides/auth/auth-hooks/before-user-created-hook)
6. Specify restricted migrator, provisioner, runtime and audit roles,
   disabled Data API and default-deny release controls. Verify the proposed
   boundaries with local fixtures. Approve hosted role, schema, secret and
   release changes separately.

Local acceptance must include valid Google/MFA admission, denied
cross-environment access with a valid shared-issuer JWT, one-time
completion under concurrency, direct API denial, and unchanged preview
behavior. Preserve the accepted COM session, audit and read-only controls.
A separate hosted decision must approve the exact origins, hook rollout
and shared-project impact, private roster owner, roles, release state and
rollback before any configuration or activation. Cashbook remains the
first planned operational transactional pilot under its own approvals.
