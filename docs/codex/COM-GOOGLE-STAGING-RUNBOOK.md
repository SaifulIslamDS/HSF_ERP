# Controlled COM Google staging runbook

**Status:** G1-I4B local composition and G1-I4B-DB-R2 disposable acceptance. Hosted
staging, enrollment, infrastructure changes, and production activation
require separate authorization. The 3 December 2026 technical pilot is
conditional and read-only. Cashbook is the first planned operational
transactional pilot under its own approvals.

The [25 November management policy](../decisions/COM-TECHNICAL-PILOT-SESSION-POLICY.md)
is the staging requirement for admission, MFA, functional session expiry,
logout, committed withdrawal, cohort and audit.

## Local comparison

The web and API factories require `NODE_ENV=test` and explicit HTTPS
origins under the reserved `.invalid` domain. The web requires three
distinct origins for web, API and Supabase. Tests inject provider transport.
The real NestJS controller is exercised over loopback with the compiled
Prisma adapter and synthetic transactions. The factories are unregistered
in the ordinary Next.js and NestJS entry points. The web composition
requires the existing preview PIN session separately, including on callback.
Preview PIN clearance never confers COM access.

Set `HSF_ALLOWED_GOOGLE_EMAILS` privately in the server environments.
The local implementation takes one comma-separated ASCII list and accepts
surrounding spaces. It lowercases addresses, rejects invalid or empty
entries and duplicates after normalization, and preserves literal dots
and aliases. It re-reads the list on each admission decision. The API
independently checks admission for direct requests. Neither admission
layer creates users, changes scopes or grants permissions.

Both boundaries require the fixed issuer and exact `authenticated`
audience, RS256, a signed OAuth method, and the provider's server-side
user result for the verified JWT subject. Require a single Google
identity with boolean verified email, a confirmed account email and an
exact matching normalized address. Ignore user-editable metadata and
browser headers for identity and business authority. Check the real
provider's emitted claims and identity fields before accepting a hosted
configuration. [Supabase identity fields](https://supabase.com/docs/guides/auth/identities) ·
[Supabase JWT claims](https://supabase.com/docs/guides/auth/jwt-fields)

The callback uses fixed PKCE and flow binding. It withholds session
cookies on failure and calls the API authorization path before publishing
the session cookies. Cookies are Secure, HttpOnly and SameSite=Lax.
Protected responses use private no-store and no-referrer. A missing
preview PIN on callback returns a generic denial without redirecting the
authorization code. The isolated handlers emit no callback URL, PII or
credentials in logs. Hosted proxy and ingress logs must enforce query,
header and cookie redaction before the first staged request.

The API derives the JWKS URL from the configured issuer. Transport
rejects redirects and uses a three-second request timeout. The local API
shares an in-flight fetch, caches validated keys for 15 seconds and
backs off a failed refresh for five seconds. Unknown keys are rejected
until normal refresh. A failed refresh after expiry does not reuse stale
keys. The web additionally uses the Supabase SDK verification behavior.
Supabase's edge and SDK cache lifetimes affect hosted key retirement.
OPD-023 must approve signing mode, rotation, refresh and emergency
retirement windows, cutover evidence and outage handling.
[Supabase signing keys](https://supabase.com/docs/guides/auth/signing-keys)

Existing durable authorization checks the immutable issuer and subject,
account status, current grant, exact organization/unit/location scope and
release state. The profile stays synthetic and returns only name, unit
and location. Authorization audits remain a condition of an allowed read.
G1-I4B requires signed Google `aal2` and a stable signed provider session
on the web and API. The mock MFA flow uses a short-lived server-side
transaction bound to the PKCE exchange and the same signed identity.
Refresh does not issue a session. Only a trusted same-origin Continue
profile action can advance inactivity. The preview PIN has separate timing.
[Supabase sessions](https://supabase.com/docs/guides/auth/sessions)

The modeled API denies signed tokens at 30 minutes idle, at eight hours
absolute, and after committed ERP logout or account withdrawal. Required
authorization audit must commit before protected data leaves the API.
Logout durably terminates ERP access before calling Supabase. A provider
sign-out failure does not restore that ERP session. The proposed database
enforcement passed the
[local disposable matrix](COM-POSTGRES-REGRESSION.md) under G1-I4B-DB-R2.
Real provider behavior and hosted access controls still need separate acceptance.
See the [approved policy and acceptance matrix](../decisions/COM-TECHNICAL-PILOT-SESSION-POLICY.md).

### Session checks before hosted activation

- Prove exact Google identity and verified-email shape, a fresh
  PKCE exchange and MFA, stable signed `session_id` through MFA and refresh,
  and signed `aal2` with the approved factors and recovery procedure. Check
  pre-session denial and reject a different or reused provider session.
- Prove controlled provider enrollment and synchronized private admission
  on both servers. Exercise actual signing-key rotation, emergency
  retirement and outage with an approved JWKS policy.
- Approve a dedicated, securely provisioned web-to-API trust mechanism
  including rotation, TLS, audience isolation, redaction and clock skew.
  The local fixture's injected proof key and single-process MFA map are
  provisional. An interrupted local MFA flow requires fresh sign-in.
- First pass the [disposable database matrix](ERP-SESSION-MIGRATION-PROPOSAL.md).
  Verify the dedicated runtime's effective privileges and prevent direct
  provider Data API access. Verify session revocation, refresh after logout,
  account withdrawal, audited reads and activity, and restore/replay
  fail-closed behavior with the actual staged stack.

## Hosted setup requiring approval

1. Use the existing management-selected `HSF_ERP` Supabase project and
   retained institutional Netlify project, GitHub repository and ERP
   domain under [ADR-0005](../decisions/ADR-0005-supabase-auth-and-postgresql-hosting.md).
   Obtain approval for the exact HTTPS staging web origin, Netlify deploy
   context, NestJS API ingress, operators and server-only secret scopes.
   Keep runtime and service credentials scoped by context. The project
   issuer and provider account are shared. Bind PKCE and one-time,
   expiring flow state, cookies, service trust, ERP sessions, grants and
   release decisions to the approved environment. Prove that shared-issuer
   staging credentials cannot cross into production or preview.
   [Netlify deploy context variables](https://docs.netlify.com/build/environment-variables/overview/)
2. Under separate authorization, apply the Google-only and controlled
   enrollment requirements to the selected project. Assess shared Auth
   settings for impact on other contexts before changing the OAuth client,
   Site URL, providers, enrollment, signing or MFA. Register the approved
   Supabase Google callback and exact staging ERP `/auth/com/callback`.
   Preserve the institutional ERP domain and the approved default redirect.
   Verify the PKCE flow parameter and reject wildcard callback
   destinations. Keep OAuth secrets in the approved provider configuration.
   Use approved invitations or
   operator provisioning. If approved first Google sign-in must create
   an Auth user, use a fail-closed Supabase-side
   **Before User Created** policy. Verify trusted Google identity and the
   approved roster before account creation. Test direct Auth calls that
   bypass the web and failure of the policy's roster source.
   [Supabase Google setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-google) ·
   [Before User Created hook](https://supabase.com/docs/guides/auth/auth-hooks/before-user-created-hook)
3. Have one access owner approve a versioned private roster. From that
   version, deliver an exact normalized snapshot to the Netlify
   server-only `HSF_ALLOWED_GOOGLE_EMAILS`, to the separate NestJS runtime,
   and to the provider-side enrollment restriction. Use the host's
   server or functions secret scope. Keep the variable out of build
   substitutions, client environment and deployment logs. Keep the
   provider copy in a restricted backing source accessible only to
   approved provisioning or hook operators. Compare versions and
   canonicalized digests privately before enabling the release and after
   every addition or withdrawal. Pause the route on a mismatch. Removal
   must withdraw the ERP grant or suspend the account and revoke
   provider sessions as required by the approved offboarding process.
   Verify the new configuration has reached both deployed runtimes and
   the provider restriction before re-enabling access.
4. After verified provider enrollment, approve and write the Supabase
   issuer and immutable user subject against the preapproved ERP
   account through the separate provisioner. Never link or recover ERP
   identity by email alone. Do not grant privileges during callback.
   Use separate migrator, scoped runtime, provisioner and audit roles.
   Review the shared project's exposed schemas, Data API restrictions and
   default, public and effective grants. Keep ERP tables and functions
   outside client Data API access. Prove direct REST, GraphQL and RPC
   denials with the actual approved browser roles.
   [Supabase API security](https://supabase.com/docs/guides/api/securing-your-api)
5. Have the database and release owners approve the target, migration
   history, audit policy and encrypted backups. Test restore with a
   separate authorized target and identify owners for disabling release,
   revoking runtime access and rollback. The current tested schema only
   allows `TEST_APPROVED` in the isolated-test environment. A hosted
   staging route requires a separately approved staging release state
   constrained to the staging environment and exact scope, with
   activation metadata and a verified disable path. Prepare and review
   the minimal state and binding migration as a separate task. Do not
   import isolated-test fixtures into a hosted database.
   [Migration governance](MIGRATION-GOVERNANCE-PROPOSAL.md)
6. Resolve the remaining OPD-020 (hosting), OPD-021/022 (role, scope and fields),
   OPD-023 (provider and session implementation), OPD-024 (release),
   OPD-025 (audit operations and recovery), and OPD-028 (pilot change control)
   details. Verify the approved 4–10-reader cohort privately. Obtain explicit
   authorization to deploy the isolated composition. Confirm Netlify
   repository mapping, production branch and publish controls before
   any independent publication decision.

## Hosted acceptance on the exact approved staging build

| Case                                                                              | Required evidence                                                                                                                                                                         |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approved invitation and verified Google identity                                  | Correct fixed callback and PKCE flow. Only the named linked account reaches the approved read slice.                                                                                      |
| Unapproved or unverified email, alternate provider, direct Auth signup            | No ERP access. Unapproved first-time identity cannot be created at the provider, including attempts that bypass the web.                                                                  |
| Missing, malformed or divergent allowlist snapshot                                | Fail closed. Compare canonical roster versions privately.                                                                                                                                 |
| Admission removal or offboarding                                                  | After committed withdrawal, the next protected browser or direct API request is denied across the withdrawn account's sessions.                                                           |
| Wrong project/audience, unsupported algorithm, invalid or retired key             | Direct API and web deny. Verify normal rotation, bounded refresh and outage without stale fallback.                                                                                       |
| Unknown or unlinked identity, suspended account, wrong organization/unit/location | No protected data. Browser values and preview PIN have no role authority.                                                                                                                 |
| Revoked grant or disabled release                                                 | Deny same-token subsequent requests. Record correlation under the approved audit policy.                                                                                                  |
| Missing/invalid PKCE, callback replay or unsafe redirect                          | No new session. No code, verifier, token, or allowlist in browser responses or ingress logs.                                                                                              |
| Refresh, MFA, inactivity, maximum age and logout                                  | Require MFA, deny at 30 minutes idle or 8 hours absolute, keep the original deadline through refresh, and deny stale bearers after committed logout. Exercise the focused session matrix. |
| Cache and direct API access                                                       | No-store on success and denial. Reject unauthorized reads and unsupported writes. Return approved fields only.                                                                            |
| Audit outage, restore or release disablement                                      | Fail closed, confirm privilege isolation, preserve audit, and prove recovery or disablement.                                                                                              |
| Production and preview                                                            | Ordinary compositions expose no functional COM route. Existing PIN behavior remains intact.                                                                                               |

Record staged observations separately from the G1-I4B mock evidence. Keep
institutional data and participant addresses out of Git, logs and reports.
