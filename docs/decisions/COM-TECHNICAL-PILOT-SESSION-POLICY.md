# COM technical pilot access and session policy

**Decision date:** 25 November 2026  
**Authority:** HSF management, COM technical pilot policy addendum  
**Status:** Policy approved. Implementation design proposed for separate
authorization.

## Approved requirements

1. Use Google-only authentication with no password registration.
2. Admit only verified identities on a private exact-email allowlist.
3. Keep enrollment controlled and public self-registration disabled.
4. Require MFA for every pilot participant.
5. Expire the functional ERP session after 30 minutes of inactivity.
6. Enforce an absolute functional ERP session duration of 8 hours.
7. Revoke the functional ERP session on logout.
8. Deny the next request after committed account withdrawal.
9. Restrict access to 4–10 approved COM Head Office readers.
10. Require a committed audit record before returning protected data. Deny
    access if the required audit cannot commit.

These requirements apply to the conditional COM read-only technical
pilot. The preview PIN is a separate control. The Cashbook transactional
pilot follows its own approval process. Keep participant identities,
allowlist addresses and credentials outside the public repository.
Implementation, database changes, hosted configuration and activation
require separate authorization.

## Proposed minimum enforcement design

### Start and bind a functional session

- Keep the fixed Google PKCE path, trusted Supabase issuer and signing
  keys, exact audience, and verified Google identity admission. Provision
  accounts and grants through the approved private process. The allowlist
  establishes admission and the immutable issuer/subject link identifies
  the ERP account. Neither one assigns business permissions.
- After a fresh, controlled Google sign-in and successful MFA, have
  NestJS verify the signed provider `aal` and `session_id` claims along
  with issuer, subject, audience and token validity. Map mandatory MFA to
  Supabase `aal2` for the proposed composition. Require it at session
  admission and on every protected API request. Missing, malformed or
  insufficient assurance or session claims deny access. Verify the
  initial MFA and recovery flows on the staged provider. Accepted
  factors, recovery and emergency operator procedures remain open under
  OPD-023. [Supabase JWT claims](https://supabase.com/docs/guides/auth/jwt-fields)
- Issue one ERP session only after a fresh, server-bound sign-in and MFA
  flow completes, and eligibility and release checks pass. Bind it to
  the existing immutable ERP identity link and the verified provider
  session. Consume the sign-in flow once. Ordinary profile requests,
  provider token refresh and repeated callbacks cannot create or reopen
  a registry row. After expiry or logout, require a fresh Google sign-in
  and MFA in a new provider session. Eligibility still requires a
  current approved account and scope at that point.

### Enforce both deadlines in NestJS

On every protected request, including direct API access, verify the
bearer and current Google admission, and consult the authoritative ERP
database in a fresh authorization transaction. Resolve the matching
session, account, organization, unit, location, read grant and
environment release. Deny if either deadline has been reached using
database time, if the session is missing or revoked, or if assurance,
eligibility, scope or release validation fails. Use the same decision
and required allow-audit commit boundary for browser-mediated and direct
calls. Return the profile only after commit. Use generic, private
no-store responses. Authentication, session or audit-store outages fail
closed. A snapshot started before a withdrawal commit may already be in
flight. Every new authorization snapshot after the commit must deny.

Proposed boundaries are inclusive. Deny when database time is at or
after `last_activity_at + 30 minutes` or `expires_at`. Set the
immutable deadline to `issued_at + 8 hours` on initial functional
session creation after Google and MFA. Initialize activity to that same
server timestamp. Keep the original deadline through refresh, normal
activity and repeated sign-in callbacks. The provider JWT expiration
remains an additional validity check. Expiry of a provider token and
expiry of the functional ERP session are independent.
[Supabase session lifecycle](https://supabase.com/docs/guides/auth/sessions)

### Count deliberate pilot activity

The proposed qualifying action is a successful, explicit foreground
**Open profile** or **Continue profile** action initiated by the reader.
Use a designated same-origin, CSRF-protected web action forwarded through
an authenticated server-to-server activity path. NestJS checks the
session and COM authorization again, including required audit, and sets
activity using database time. The browser supplies no activity timestamp.
A plain profile GET, a direct bearer-only API request, page prefetch,
polling, heartbeat, tab focus, background refresh, token refresh, failed
request or preview PIN activity does not update the timer. The UI can
show a warning or request continuation without extending it automatically.

Use a conditional update or equivalent row lock so activity succeeds
only while the session is current and unrevoked. Check both deadlines
after any lock wait. Activity cannot restore a session or extend the
absolute deadline. A first-party action is an explicit product signal.
It does not prove human presence against scripted interactions. The
staging review must confirm the trusted web-to-API mechanism and the
approved foreground action set before binding it.

### Revoke on logout or withdrawal

A same-origin, CSRF-protected logout request asks NestJS to durably
revoke the current functional session. Return successful logout only
after commit. Clear the functional browser cookies and use provider
sign-out as an additional measure. Provider failure after the ERP
revocation commit must not reopen ERP access. If the ERP store fails,
deny protected requests during the outage and return a retryable
logout failure with a safe operational signal. Do not report revocation
until it commits. A stale bearer may still need operational withdrawal
if revocation could not be recorded before recovery.

Recheck durable account eligibility for every protected request.
Committed account withdrawal denies the next request from every
session, even if provider tokens remain cryptographically valid. Revoke
the associated functional sessions in the same withdrawal transaction
in the proposed design, so later reauthorization requires a new sign-in
and MFA. Logout revokes the current session, while account withdrawal applies across
sessions. Retain a revoked or expired key through the approved replay
window. Hold the release disabled after restore until later revocations
are reconciled or all restored sessions are invalidated. The recovery
procedure must prevent old provider sessions reopening access.

### Changes to review before implementation

| Area                     | Minimum proposed change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prisma and PostgreSQL    | Add a private COM session registry keyed uniquely by trusted issuer and provider session ID, linked to the existing immutable identity. Record server-generated `issued_at`, fixed `expires_at`, monotonic `last_activity_at`, and immutable revocation time and reason. Enforce valid timestamp ordering, one issuance and no reopening. Index the identity link for account withdrawal.                                                                                                                                                 |
| Migration and privileges | Review additive DDL and rollback separately, including deployment order, uniqueness and invariants, limited runtime operations, immutable revocation, retention and replay after restore. Keep the registry outside browser-accessible Data API scopes. Preserve the tested SQL and protective defaults. A hosted staging-only release state and environment binding need a separate approval.                                                                                                                                            |
| API and audit            | Retain verified session ID and MFA assurance in the authentication context. Add narrow ERP session issuance, activity and revocation operations, and include registry checks in the existing protected decision transaction. Preserve the committed allow-audit requirement. Review bounded lifecycle audit events and retention under OPD-025. Revocation must durably close access even when auxiliary lifecycle audit delivery fails. Store and log no bearer, refresh token, PIN, roster address or raw provider session ID in audit. |
| Next.js                  | Use a writable SSR flow for MFA completion, refresh, explicit activity and logout. Keep secure cookies, restricted origins, PKCE and no-store responses. Present expiration and retry states without handling a client-side timer as the authorization source. Keep ordinary production routes unregistered pending separate approval.                                                                                                                                                                                                    |

## Proposed security acceptance matrix

| Case                                                 | Required result                                                                                                                                                                                                                                                   |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approved Google enrollment and exact allowlist match | Only the approved linked COM Head Office reader progresses. Deny password registration, public signup, alternate providers and unverified or unapproved email.                                                                                                    |
| MFA and stable session identity                      | Google-only sign-in with missing or lower assurance cannot open or use an ERP session. An approved MFA result and verified session ID can open one eligible session. Forged, missing, mismatched and cross-project session claims deny direct API and web access. |
| Scope and cohort                                     | Enforce the exact Head Office unit/location and approved reader permission. Verify the restricted 4–10 roster before release. Browser roles, preview PIN and grants for other scopes confer no COM access.                                                        |
| Inactivity and explicit activity                     | Before the 30-minute boundary, successful explicit activity advances only the inactivity deadline. At the boundary, deny. Refresh, polling, prefetch, focus, direct bearer GETs, and failed or CSRF-rejected actions leave activity unchanged.                    |
| Absolute expiry and refresh                          | Refresh before and near the boundary keeps the original issuance and deadline. Even with recent qualifying activity and a fresh valid JWT, a protected request at 8 hours denies. No refresh or callback replay creates a replacement row.                        |
| Logout and replay                                    | Revocation commits before logout success. Reusing the old bearer, including after refresh, fails on the next API request. Verify repeat logout, logout racing with activity, and provider sign-out failure after ERP commit.                                      |
| Account withdrawal                                   | After a committed withdrawal, the next request using any previously valid session denies. Repeat through the web and direct API without waiting for provider refresh.                                                                                             |
| Audit and infrastructure failure                     | Committed allow-audit precedes data. Real insert or commit failure, missing registry state, and database outage yield no protected data. An uncommitted logout cannot return success.                                                                             |
| Restart, restore and composition                     | Decisions survive restart and replicas share authoritative state. Verify recovery preserves revocations and disables the release when consistency cannot be confirmed. Ordinary production remains isolated and preview PIN behavior is unchanged.                |

## G1-I4B implementation and verification status

The local candidate checks signed `aal2` and a canonical signed provider
session ID at both boundaries. A fresh PKCE exchange creates a one-use
server flow. If assurance is still `aal1`, a five-minute server-side flow
and opaque cookie bind a mock factor challenge to that same session.
Profile reads and refresh cannot issue a session. A short-lived,
action-bound proof from the web accompanies issuance, activity and logout.
The only qualifying action is the same-origin POST from Continue profile.

The [additive SQL proposal](../codex/ERP-SESSION-MIGRATION-PROPOSAL.md)
specifies database time, original expiry, conditional activity, logout and
withdrawal, privilege boundaries and replay preservation. G1-I4B-DB-R2
passed the real database suite for locking, privileges and recovery on
one disposable PostgreSQL 17.12 cluster with a synthetic provider.
Approved MFA factors and enrollment, recovery, roster operation,
hosted trust and release authority remain open. Ordinary production
continues to exclude the functional routes.

## Future operational ERP sign-in

Management directs that the operational entry page replace the promotional
landing page with a simple HSF ERP sign-in using the official HSF logo and
institutional branding. The page offers **Sign in with Google**, requires
the private server-side `HSF_ALLOWED_GOOGLE_EMAILS` and mandatory MFA, and
redirects authorized users to their dashboard. Public registration,
password login, promotional statistics and programme showcases are outside
this entry page. Access assistance information must be protected. Keep the
development preview separate until management authorizes its retirement.
This records the UI requirement for a separately approved implementation.
