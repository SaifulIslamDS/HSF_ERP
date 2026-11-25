# COM read-only pilot readiness checklist

**Status:** G1-I3C disposable PostgreSQL acceptance passed on 24 November 2026. The 3 December 2026 target remains conditional. Scope is one organization
profile for 4–10 individually authorized Head Office readers.

## Verified implementation and remaining risks

| Boundary          | Verified in the repository                                                                                                                                                                                                                                                                                         | Required before activation                                                                                                                                                                                                                                                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web identity      | Server-only Supabase SSR adapter; same-origin POST for Google start and logout; fixed HTTPS callback and profile destination; PKCE verifier tied to one SDK flow ID; no-store and no-referrer. Uses the session token only after SDK claim verification, configured issuer, authenticated type and subject checks. | No auth routes are registered. The approved staging project must exercise the actual Google redirect, cookie scoping, Site URL and flow ID round trip. The test-only web and API require signed MFA assurance and a stable signed provider session. Hosted MFA, factors and recovery remain unverified.                                                  |
| NestJS identity   | Test-only G1-I1 verifies issuer, audience, expiry, subject, user type and RS256 against an injected static JWKS. Rejects unknown key IDs and unsupported algorithms. The ordinary API has no profile route.                                                                                                        | Approve and verify the project's exact issuer, audience and asymmetric signing mode. Use RS256 only if the selected key matches. For a different algorithm, separately review and test support before use. Pin trusted key discovery to the approved issuer, bound cache staleness and unknown-key refresh, and test overlap, key retirement and outage. |
| Session lifecycle | One SSR client per request. Next.js wrapper preserves SDK cookie updates and emits no-store responses. Local mock tests cover fresh PKCE, MFA, refresh-cookie persistence, explicit activity and durable ERP logout. Cookies are Secure, HttpOnly, SameSite=Lax and separate from the preview PIN.                 | Any staged binding must use the writable response wrapper. Prove real PostgreSQL registry rules and provider behavior, including same-session refresh, logout, stale bearer denial, clock boundaries, contention and restore.                                                                                                                            |
| Scope and audit   | The local Prisma store reads the immutable issuer/subject link, exact active grant and test release in one transaction with the required allow audit. The adapter and test-only API passed on disposable PostgreSQL with synthetic fixtures.                                                                       | Review the target environment and approve the constraints, privileges, fields, scope, retention and offboarding before any shared application. The preview PIN conveys no business permissions.                                                                                                                                                          |

[ADR-0005](../decisions/ADR-0005-supabase-auth-and-postgresql-hosting.md) ·
[Supabase JWT signing keys](https://supabase.com/docs/guides/auth/signing-keys) ·
[Supabase session and logout semantics](https://supabase.com/docs/guides/auth/sessions)

## Local persistence candidate

The Prisma source adds an external identity link, an organizational unit and
location relationship, a scoped COM grant, an environment-specific route
release, and a minimal decision audit. The existing organization, user, role,
permission, role assignment and location are reused. The general AuditEvent
requires an organization and permits arbitrary before/after payloads, so it
cannot represent an unaffiliated denial with the same minimal contract.

The [migration proposal](COM-PROFILE-MIGRATION-PROPOSAL.md) is a
delta against the accepted G1-I3A schema. The tracked Prisma migrations
directory has only its placeholder. The proposal includes immutability,
append-only triggers and a role privilege template. A request uses a fresh
repeatable-read transaction with UTC timestamp reads. A revocation
committed before the next request takes its snapshot denies that request.
An in-flight request can still complete under an earlier snapshot if its
audit commits. Database access uses a 500 ms transaction acquisition budget,
a 2 s interactive transaction budget and a 1.5 s statement timeout. Verify
acquisition, network stalls and failure signaling with the actual driver.

The API returns 401 for invalid identity, 403 for valid but unauthorized
identity and 503 for lookup or required allow-audit failure. A denial never
opens access when its audit fails. A fixed operational warning reports the
failure without logging a token, claim, request or profile. Independent
readers, grant/release operators and audit reviewers remain a proposed
separation of duties pending approval. No audit retention period is set.

After a local build, run `node --test scripts/com-profile-persistence-built.test.mjs`
to verify the compiled NestJS and store composition with mocked transactions
and confirm the ordinary API starts without database configuration.

## Disposable database acceptance evidence

On 24 November 2026, the reviewed bootstrap and delta passed in one
loopback-only PostgreSQL 17.12 cluster. The live catalog matched the
Prisma-managed schema. Actual database tests passed for identity uniqueness
and immutability, cross-organization and unit/location foreign keys,
grant validity, release defaults, audit append-only behavior, and narrow
runtime access. The Prisma runtime needed internal identity and grant ID
read access and a transaction-local UTC timezone. Runtime still could
neither read audit rows nor edit the access controls.

Real Prisma-backed HTTP tests verified commit-before-response, a deferred
allow-audit commit failure, denial on audit outage, a same-token denial
after a concurrent revoke, and release disablement. Under controlled
contention, the observed statement and acquisition timeouts were 1,551 ms
and 513 ms. Removing schema usage denied an already-open runtime pool.
Removing database CONNECT denied a new runtime connection. A restart and
restore into a second database in the same cluster preserved the synthetic
records and demonstrated restored audit mutation protection. The instance
was stopped. Shared infrastructure, live provider sessions and operational
disaster recovery still require their own acceptance.

The corrected G1-I3S-R1 runner passed all 44 cases in a single fresh
PostgreSQL 17.12 loopback execution on 25 November 2026. The rerun also
proved the overall Prisma interactive transaction expiry. The listener
and cluster storage were removed. The [regression runbook](COM-POSTGRES-REGRESSION.md)
records both the earlier harness failure and the passing fresh run.

## Disposable database acceptance procedure

Use the [repository regression runner](COM-POSTGRES-REGRESSION.md) for an
authorized repeat. Its instructions distinguish manual setup from
automated DDL, privilege, HTTP, timeout, and recovery checks.

1. Review the proposal and target the exact accepted baseline. Authorize a
   disposable PostgreSQL instance bound to loopback, with dedicated secrets,
   an explicit target/port guard, no institutional network access or data,
   and separate owner/migrator, synthetic fixture writer, runtime and
   auditor roles. Use only synthetic records.
2. Export the accepted baseline schema to a temporary file. Generate the
   bootstrap offline with
   `pnpm --filter @hsf/database exec prisma migrate diff --from-empty --to-schema <baseline.prisma> --script`.
   Review it and the SQL block in the proposal. Apply both in order with
   `psql -X -v ON_ERROR_STOP=1 -f <reviewed-file>` against the confirmed
   disposable target. Set up the minimum runtime SELECT and audit INSERT
   privileges and check for inherited access.
3. Attempt duplicate and reassigned identities, update/delete/truncate,
   cross-organization links, unregistered unit/location pairs, invalid grant
   windows, incomplete revocation/activation and a production test-state
   release. Verify the runtime role cannot read or tamper with audit or
   modify any grant or release. Verify audit column/query privileges,
   trigger enforcement and statements using the real Prisma adapter.
4. Run the loopback API using the real Prisma store with disposable data.
   Use separate transactions for revocation, release disable, audit
   denial/commit outage, lock timeout and committed-audit readback. Test
   in-flight snapshot semantics, next-request denial and persistence across
   restart. Confirm omitted credentials, wrong scope and forbidden methods
   still disclose no profile.
5. Prove disablement and restore on a separately designated disposable
   target. A failed application before COMMIT should roll back atomically.
   After commit, prefer disabling the release and removing runtime access.
   Any destructive rollback would erase history and needs an approved,
   tested recovery plan. Preservation, restore authority, disposal and
   retention remain explicit sign-offs. Revoke temporary access and tear
   down the authorized instance after recording sanitized evidence.

## Hosting and approval gates

Use the [Google and functional-session staging runbook](COM-GOOGLE-STAGING-RUNBOOK.md) for
the isolated web and API composition, enrollment controls, and exact
hosted acceptance matrix. The current factories are test-only. Hosted
staging needs a separately reviewed release state, verified Google
payloads, and the remaining OPD-023 implementation and key-retirement
decisions. Apply the
[approved 25 November policy and focused session matrix](../decisions/COM-TECHNICAL-PILOT-SESSION-POLICY.md).

1. **Platform and Product Owners — OPD-020.** HSF's Netlify preview origin is
   `https://erp.hsfbd.org/`. The tracked Netlify build publishes Next.js only.
   NestJS has its own `/api/v1` service and local port configuration; no
   separate hosted API origin was verified. Approve a separate HTTPS API
   origin and ingress, staging region and operators, and the exact
   web/API origins, Netlify context, Google client and secret scopes.
   Management selected the existing `HSF_ERP` Supabase project and
   retained the institutional Netlify project, GitHub repository and
   ERP domain. Verify isolation inside that arrangement before hosted
   use. A shared issuer cannot establish the ERP environment.
   If isolation is unavailable, keep testing local. Approve backup/restore
   ownership for encrypted backups, a verified disable and rollback path,
   and separate migration, runtime, provisioning and audit credentials.
   Review exposed Supabase schemas, Data API restrictions, and public,
   default and effective role privileges on the exact approved staging
   target. The web SSR adapter accepts only the publishable key. Google
   OAuth secret stays in the provider configuration.
2. **Access owner — OPD-023.** Verify the approved Google-only authentication,
   disabled password registration and public self-registration, a private server-only Netlify email
   allowlist and provider-side prevention of unauthorized enrollment.
   Require immutable issuer/subject linkage and persistent API authorization
   independent of the email allowlist. Approve bootstrap and recovery
   operators, allowed MFA factors, roster synchronization, exact
   issuer/audience/signing mode, trusted key discovery and rotation, and
   the session enforcement design. Verify mandatory MFA, 30-minute
   inactivity and 8-hour absolute expiry on the API.
   Review the impact of shared Auth settings, preserve the approved
   default Site URL, and approve the Supabase Google callback and exact
   staging web `/auth/com/callback`. Verify the
   `sb_flow_id` survives without wildcard redirects. Redact callback queries,
   auth headers and cookies from ingress and application logs. Successful
   logout must commit ERP session revocation before returning success.
   Verify stale bearer denial after logout and next-request denial after
   committed account withdrawal, independent of provider refresh.
3. **COM, security and release owners — OPD-021/022/024/025/028.** Approve the
   role/permission, organization/unit/Head Office IDs, minimal field set,
   private roster within the approved 4–10-reader limit, activation owner,
   separation of duties, audit retention and oversight, and the dated
   COM-first scope record. Require a committed audit for protected access.
   Verify fail-closed behavior if it cannot commit.
   Approve exact staging environment binding and a staging-only release state.
   Prove that a staged account, flow, token, service credential or release
   cannot grant access from production or preview.
   Approve schema changes and each migration separately. Keep private records
   and cohort lists outside this public repository.

Official guides: [Google setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-google)
· [Redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)
· [SSR cookie handling](https://supabase.com/docs/guides/auth/server-side/advanced-guide).
Existing staging and production configurations were not queried.

## Staging sequence and acceptance

1. Retain the accepted G1-I3R source and disposable database evidence.
   Review the reproducible acceptance and [migration proposal](MIGRATION-GOVERNANCE-PROPOSAL.md)
   before authorizing an exact staging target.
2. Review the G1-I4B-DB-R2 session acceptance and prove the shared project's
   environment binding in a separately authorized task. After staging
   approval, bind the reviewed web and API composition to the exact
   staging target. Preserve the preview PIN and ordinary application isolation.
3. Run the matrix below on one exact staging build. Record evidence and
   owner sign-off before separate production approval. If a gate is missing
   on 3 December, keep functional production access disabled.

External identity revocation is immutable under the tested SQL trigger.
Scoped grant revocation currently depends on controlled provisioning
privileges and has a different lifecycle. Approve and audit grant
issuance, suspension, expiry, revocation and reauthorization before
introducing administration CRUD.

Before any push, have the authorized Netlify owner confirm the linked
repository, production branch, build status and auto-publishing status.
The tracked build publishes Next.js to `apps/web/.next`. Account-level
deployment controls are independent of the GitHub validation workflow.

| Case                                                                                                  | Local evidence                                                                                           | Required staged result                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Invited, unknown, unassigned or suspended identity                                                    | Mock OAuth and exact synthetic account allow/deny                                                        | Invited MFA-backed reader sees only approved fields; uninvited first-time account creation is refused; unknown/unassigned/suspended returns no data.                                                     |
| Exact unit/location; wrong organization, unit or location; missing or revoked grant; disabled release | Synthetic NestJS scope and revocation tests                                                              | Repeat with durable records. Same-token next request denied after committed revoke or disable; no browser-supplied scope or role grants authority.                                                       |
| Wrong issuer, audience, algorithm, key, expiry or missing credentials                                 | Synthetic JWT denial cases                                                                               | Both direct API and browser deny. Verify key rotation, retirement and discovery outage. Preview PIN alone cannot read data.                                                                              |
| Direct API, forbidden writes and audit-store failure                                                  | Synthetic method denial and 503/no data; built-preview isolation                                         | Unauthorized direct reads fail, mutation routes are absent, only minimal append-only audit survives, and failed required audit prevents data response. Verify no shared caching or direct-access bypass. |
| Logout, refresh, inactivity, recovery and rollback                                                    | Local mock cookie refresh/persistence and provider sign-out. Functional registry enforcement is proposed | Prove the fixed deadlines, explicit activity, stale bearer denial, committed withdrawal and recovery without reopening access.                                                                           |
