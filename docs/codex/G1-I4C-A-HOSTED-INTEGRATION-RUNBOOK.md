# HSF ERP controlled hosted integration

**Status** Proposed execution plan for separate authorization. G1-I4C-A
uses synthetic fixtures and test-only routes. This document grants no
permission to connect to the hosted project, migrate, change OAuth,
enroll staff, publish or activate the pilot.

## 1. Confirm the target and preserve the release hold

1. Record the approved Supabase project reference for **HSF_ERP**, the
   project URL and its current issuer. Retain Netlify **hsferp**, GitHub
   **SaifulIslamDS/HSF_ERP**, and **https://erp.hsfbd.org/**. Keep Netlify's
   current publication lock and preview PIN until a separate release
   decision. Select one NestJS host and one exact staging web context.
2. Review the owner's inspection. The reported view showed no application
   tables in `public` and no Auth users. TOTP appeared enabled. Free
   session settings were reviewed, with access-token expiry shown as
   3,600 seconds. Current signing was reported as ES256 on P-256. A legacy
   HS256 key was still present. Modern publishable and secret keys and
   the Before User Created hook were available.
3. Confirm the saved values in the approved change window. Data API
   disablement and Site URL entry were requested and are unverified.
   Set or confirm the Site URL as `https://erp.hsfbd.org/`, review its
   impact on shared Auth, and record the save. Confirm public signup
   stays disabled, including during rollout. Review MFA enablement and
   the selected factors. Use the application's durable 30-minute idle
   and eight-hour absolute limits regardless of the provider token TTL.
   Record the approved key rotation, cancellation and retirement policy.
   Never enable a symmetric fallback. [Supabase sessions](https://supabase.com/docs/guides/auth/sessions) ·
   [Signing keys](https://supabase.com/docs/guides/auth/signing-keys)
4. Stop if the intended project, current publication, saved Auth controls
   or exact staging origins cannot be verified. Use disposable local
   PostgreSQL for destructive rehearsal.

## 2. Approve the web and API configuration

The local factories take explicit server configuration. Only
`HSF_ALLOWED_GOOGLE_EMAILS` is currently read from process environment by
the candidate. The other names below are the exact proposed server
bootstrap contract. Implement and review the loader and hosted route
registration in a separately authorized task.

| Variable                         | Destination                       | Value or constraint                                                                                            |
| -------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `HSF_COM_ENVIRONMENT`            | Netlify server runtime and NestJS | Exact approved environment binding, identical across its two services                                          |
| `HSF_COM_WEB_ORIGIN`             | Netlify server runtime and NestJS | Exact approved staging HTTPS web origin, with no path                                                          |
| `HSF_COM_API_ORIGIN`             | Netlify server runtime and NestJS | Exact approved staging HTTPS NestJS origin, with no path                                                       |
| `HSF_SUPABASE_ORIGIN`            | Netlify server runtime and NestJS | Exact HSF_ERP Auth project HTTPS origin, with no path                                                          |
| `HSF_SUPABASE_PUBLISHABLE_KEY`   | Netlify server runtime and NestJS | Modern project publishable key. Ordinary access requires no privileged secret.                                 |
| `HSF_COM_SESSION_PROOF_KEY`      | Netlify server runtime and NestJS | Same 32 random bytes encoded as unpadded base64url within one environment. Separate key for every environment. |
| `HSF_ALLOWED_GOOGLE_EMAILS`      | Netlify server runtime and NestJS | The private approved CSV roster. Normalize and compare with the private enrollment source.                     |
| `HSF_COM_WEB_DATABASE_URL`       | Netlify server runtime            | TLS endpoint and bound web login for the flow and roster APIs only                                             |
| `HSF_COM_API_DATABASE_URL`       | NestJS                            | TLS endpoint and bound API login for reviewed COM grants, sessions and committed audit                         |
| `HSF_COM_DATABASE_CA_FILE`       | Netlify server runtime and NestJS | Protected path to the approved server CA bundle for CA and hostname verification                               |
| `HSF_COM_MIGRATION_DATABASE_URL` | Authorized migration job only     | Verified direct TLS target and migration owner. Keep it out of runtime contexts.                               |

Use scoped server-only host values. Disable the production composition
until separately authorized. Keep the publishable-key field distinct
from the signing key and proof key. The signing verifier trusts only the
exact project issuer ending in `/auth/v1`, its
`/auth/v1/.well-known/jwks.json`, and the exact `authenticated` audience.
Verify ES256, EC P-256, signed MFA and provider session claims. The local
cache uses a 15-second bound and five-second outage backoff. Measure and
approve hosted values against key rotation and retirement requirements.
[Supabase JWT claims](https://supabase.com/docs/guides/auth/jwt-fields) ·
[API keys](https://supabase.com/docs/guides/getting-started/api-keys) ·
[Netlify variable scopes](https://docs.netlify.com/build/environment-variables/overview/)

Select a persistent Node.js 24 host for NestJS with HTTPS ingress, a
private secret store, PostgreSQL reachability, bounded request and
connection timeouts, health checks and rollback to the previous build.
Preserve the configured Host at trusted ingress and reject unapproved
hosts. Strip unexpected forwarding headers and redact bearer, cookie,
proof, callback-query and roster data. The pilot API uses the existing
`/api/v1` prefix. Choose direct SSL for the migration job and direct
or reviewed session pooling for the app. Verify CA and hostname with
`verify-full` or the driver's equivalent. Test that the role matches
`session_user` through the chosen pooler. Enforce bounded pools per
instance and account for the existing Free project limits.
[Supabase database connectivity](https://supabase.com/docs/guides/database/connecting-to-postgres)

## 3. Rehearse database changes, then approve the exact target

The hashes below cover the UTF-8 LF SQL used in earlier acceptance or
in the proposal fences. The last two are candidate hashes awaiting
disposable acceptance and independent review.

| Order | Delta                                                                                             | SHA-256                                                            |
| ----- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 1     | Bootstrap from the accepted pre-COM schema at `c8d610f7409bb876168d3ab784cba8fbdfdb42e0`          | `8757c4a8c811e0d6f4216ea053e0d87b7a9ed240442de7fed920154c36568a10` |
| 2     | [Durable COM authorization](COM-PROFILE-MIGRATION-PROPOSAL.md)                                    | `fe2c1e6379f5b9f4df664bcb35a9c7a998fdc76e11ce71c0727cd84e38010a60` |
| 3     | [Functional session](ERP-SESSION-MIGRATION-PROPOSAL.md)                                           | `a44225a1515e7a0b6471c10431d673a60dd00ab969f6ba28c4203b9d04af7e96` |
| 4     | [Environment and shared flow with ERP completion](COM-ENVIRONMENT-AND-FLOW-MIGRATION-PROPOSAL.md) | `bcd5bee21e24cdbcb070044855b604b46e73fbbc5b153c686da8a698f1e74342` |
| 5     | [Enrollment and private roster](COM-GOOGLE-ENROLLMENT-PROPOSAL.md)                                | `fe65cdf45072e312b3250663fde9e105c5c449367ba7459fde1a7b2a29a93250` |

1. Obtain disposable acceptance approval. Run the focused matrix for two
   independent database boundaries and the same synthetic issuer.
   Include role mismatch, atomic completion after a lock wait, expiry,
   replay, audit context and roster denial. Review the pre-commit
   authorization boundary and late-response handling in the environment
   proposal. Compare all hashes and inspect effective grants before
   applying SQL.
2. After separate hosted migration authorization, verify the exact
   project, database, role and existing migration history. Reconcile any
   preexisting objects before deciding which uninstalled deltas apply.
   Take an encrypted backup or approve equivalent recovery evidence.
   Apply only the separately reviewed, hash-pinned deltas in order.
   Keep the release closed throughout. A hosted release-state and
   environment-binding change still requires its own reviewed delta.
3. Approve distinct roles `hsf_com_migrator`, `hsf_com_provisioner`,
   `hsf_com_stage_api`, `hsf_com_stage_web`, and `hsf_com_auditor`.
   Use a restricted owner for security-definer functions with fixed
   search paths. Give the migrator schema changes, the provisioner
   approved identity/grant/roster transactions, the API its reviewed
   COM and audit boundary, and the web only flow and roster functions.
   Grant only the environment-bound issuance, completion, activity and
   readiness functions plus the existing restricted revocation path.
   Deny legacy issuance, active-session lookup and activity, including
   through inherited grants. Keep the completion table private. Require
   the independent browser credential before exposing protected data.
   Give the auditor audit read access only. Attach one environment
   binding to the exact ERP database and its two runtime logins.
   Review separate approvals for grant provision and release enablement.
4. Keep `hsf_auth_private` unexposed. Confirm the Data API is disabled
   and review project-wide impact before changing it. Check explicit,
   inherited and default privileges for the true runtime roles and
   Supabase API roles. Revoke direct client access to ERP tables,
   functions and schemas. Verify REST, GraphQL and RPC denials and that
   authorized traffic uses the NestJS API. [Supabase Data API security](https://supabase.com/docs/guides/api/securing-your-api)

## 4. Authorize and rehearse Google and enrollment

1. In the approved Google Cloud project create a **Web application**
   OAuth client after separate authorization. Approve the consent
   audience, HSF branding and allowed test identities in private.
   Use Google OAuth scopes `openid email profile`. Add the exact
   approved web origins to the JavaScript origins list as applicable.
   Add the exact callback shown on the HSF_ERP Google provider page
   to **Authorized redirect URIs**. For the standard Supabase project
   domain its form is `https://<approved-project-ref>.supabase.co/auth/v1/callback`.
   Copy the dashboard value exactly. Store Google client credentials in
   the approved Supabase provider configuration.
2. Review shared Auth impact before enabling Google. Keep password,
   alternative sign-in and public signup closed. Allow the exact
   staging application callback `<approved-staging-web-origin>/auth/com/callback`.
   The eventual institutional callback is
   `https://erp.hsfbd.org/auth/com/callback` and requires its own release
   decision. Confirm that the authorized redirect preserves the SDK
   `sb_flow_id` query parameter. Avoid wildcard destinations. Require
   exact callback origin, browser binding, one-time flow consumption and
   approved host context. [Supabase Google setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-google) ·
   [Supabase redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)
3. Review the private hook contract and confirm provider-owned verified
   identity evidence is present for a Google creation event. Its JSON
   contract permits an empty identity list. The candidate denies such a
   payload. Keep signup closed if the evidence is missing. Once the
   actual payload and least-privilege owner are approved, grant
   `supabase_auth_admin` usage of `hsf_auth_private` and execute on
   `com_before_user_created(jsonb)`. Verify no other client role can run
   it. Select **Before User Created** on the Auth Hooks page only after
   separate authorization. Prove provider, verified identity, approval,
   roster failure and direct-provider denial. No hook operation grants ERP
   roles or scope.
4. With enrollment and release suspended, privately synchronize the roster
   from one approved owner, then compare effective membership on all three
   surfaces before reopening. Unapproved or unverified Google identity,
   policy outage and mismatched rosters must fail closed. Define TOTP
   enrollment and recovery with owner approval. Enrollment, factor reset
   and offboarding require independent verification, committed role or
   account withdrawal, and ERP and provider revocation before reopening.

## 5. Hosted acceptance, cleanup and recovery

1. Keep the release disabled until the target, data boundary, signed
   claims, authorized callback, issuer, audience, key rotation, MFA,
   roster and publishable-key requests pass. Use synthetic fixtures with
   approved private test identity, one synthetic organization, COM unit,
   Head Office location, read grant, disabled release, and artificial
   denial identities. No patient, employee, student or financial records.
   The sign-in page uses the official HSF mark and no public onboarding.
2. Validate two authorized server instances with one shared flow store.
   Test expiration, cross-instance callback and MFA, concurrent one-time
   completion, invalid env/origin/proof, same-issuer cross-environment
   denial, revoked or wrong-scope grant, direct API and Data API denial.
   Verify audit rollback, durable logout, stale-bearer denial, no idle
   extension on reads or refresh, and 30-minute idle and eight-hour
   maximum lifetime. Inspect assets and redacted logs. Keep the existing
   PIN preview separate. Test on approved browsers and viewports.
3. Cleanup under the approved provisioner. Disable the release and roster,
   withdraw and revoke test identities, grants and ERP sessions, terminate
   provider sessions, remove eligible expired flows and remove temporary
   credentials. Retain append-only audit and permanent replay markers.
   Document verification and approved retention. Keep disposable fixture
   cleanup local.
4. For an outage or rollback, disable the release and hook roster, revoke
   runtime access, stop accepting new flows, rotate affected proof and
   database keys, and preserve evidence. Restore only to an approved
   isolated target with runtime disabled. Discard restored transient flows,
   reconcile revocation and retire provider tokens for any replay markers
   lost since backup. Reconfirm the full boundary before reopening.
5. Release requires named security, project, access, migration and release
   owners, approved scope and roster of 4–10 individually authorized COM
   Head Office readers, successful hosted verification, approved rollback,
   and separate publication approval. If any gate remains open, the
   proposed 3 December 2026 pilot stays disabled. Cashbook remains the
   first planned operational transactional pilot.
