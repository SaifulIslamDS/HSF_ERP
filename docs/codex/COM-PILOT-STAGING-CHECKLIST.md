# COM read-only pilot readiness checklist

**Status:** Proposed implementation and acceptance plan, reviewed 24 November 2026. The 3 December 2026 target remains conditional. Scope is one organization
profile for 4–10 individually authorized Head Office readers.

## Verified implementation and remaining risks

| Boundary          | Verified in the repository                                                                                                                                                                                                                                                                                         | Required before activation                                                                                                                                                                                                                                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web identity      | Server-only Supabase SSR adapter; same-origin POST for Google start and logout; fixed HTTPS callback and profile destination; PKCE verifier tied to one SDK flow ID; no-store and no-referrer. Uses the session token only after SDK claim verification, configured issuer, authenticated type and subject checks. | No auth routes are registered. The approved staging project must exercise the actual Google redirect, cookie scoping, Site URL and flow ID round trip. The web verifies the issuer and leaves the authoritative audience check to NestJS. Neither layer currently enforces a pilot MFA assurance level.                                                                |
| NestJS identity   | Test-only G1-I1 verifies issuer, audience, expiry, subject, user type and RS256 against an injected static JWKS. Rejects unknown key IDs and unsupported algorithms. The ordinary API has no profile route.                                                                                                        | Approve and verify the project's exact issuer, audience and asymmetric signing mode. Use RS256 only if the selected key matches. For a different algorithm, separately review and test support before use. Pin trusted key discovery to the approved issuer, bound cache staleness and unknown-key refresh, and test overlap, key retirement and outage.               |
| Session lifecycle | One SSR client per request. Next.js wrapper preserves SDK cookie updates and emits no-store responses. Local mock tests cover exchange, refresh-cookie persistence and logout. Cookies are Secure, HttpOnly, SameSite=Lax and separate from the preview PIN.                                                       | Any staged binding must use the writable response wrapper. Confirm functional inactivity, signing-key rotation, refresh races, older access token behavior, and logout with the real provider. Successful provider logout clears the browser session and revokes its refresh token, but JWT verification alone may accept an already issued access token until expiry. |
| Scope and audit   | Synthetic issuer/subject lookup, exact organization/unit/location and permission checks, test release state, and in-memory decision audit. A required allow-audit failure returns 503 with no profile. The profile loader sends no browser role/scope values and currently accepts only synthetic data.            | No durable identity links, assignments, route release state or pilot audit exist. Approve exact scope and fields, persistence, retention and offboarding before any live read. The PIN only gates the preview and conveys no business permissions.                                                                                                                     |

[ADR-0005](../decisions/ADR-0005-supabase-auth-and-postgresql-hosting.md) ·
[Supabase JWT signing keys](https://supabase.com/docs/guides/auth/signing-keys) ·
[Supabase session and logout semantics](https://supabase.com/docs/guides/auth/sessions)

## Minimum persistence proposal

The Prisma schema currently has Organization, User, Role, Permission,
UserRole, RolePermission, Project and Location models and a general AuditEvent.
Single-column joins do not enforce all cross-organization invariants. User
has no provider subject link, and Location may have no Project. The tracked
migrations directory contains only its placeholder. This is schema inspection,
with no assertion about any live database.

| Record                         | Proposed minimum and constraints                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity link                  | Link a verified, allowlisted issuer and immutable Supabase subject to one local User. Unique constraint on (issuer, subject), and an index on local user for offboarding. Retain revoked links to prevent silent reassignment. Require an active link, user and organization. Never resolve by email or provider metadata.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| COM scope and permission grant | Represent COM as an organization unit. Reuse Role and Permission and bind this explicitly approved read permission to one account and exact COM unit and Head Office location. Composite foreign keys or equivalent database constraints must enforce the same organization for account, role, unit and location and an approved unit-to-location relationship. Do not combine grants from different scopes or use UserProjectAccess as a substitute for COM membership. Add a scoped lookup index on organization, user, unit and location, enforce unique grant identity and a validity check (end after start), and preserve revoke actor and timestamp. Deny inactive role, scope, grant or account, expired rows, missing links, and broken associations. |
| Profile release state          | One server-owned row per environment, organization and route, scoped to the approved unit and location. Unique key on environment/organization/route, exact scope linkage, deny-by-default state, activation metadata and a disable switch. Only an explicitly approved pilot state can permit the read. A UI visibility flag does not grant access.                                                                                                                                                                                                                                                                                                                                                                                                           |
| Minimal decision audit         | Append event ID, UTC time, action, allow/deny, coarse reason and correlation ID. Include internal actor/organization/scope IDs only when known and allowed. Use nullable identity context for unaffiliated denials. The existing AuditEvent requires an organization and lacks typed outcome and correlation fields, so review a dedicated minimal record or a compatible extension. Index timestamp, organization/time and correlation. Give runtime credentials insert-only audit access; limit reads and approved retention to dedicated roles. Never persist JWTs, PINs, email, request headers, payloads or profiles.                                                                                                                                     |

Authorize from a fresh, consistent snapshot each request. A committed
suspension, revoke or release disable must deny the next request, even with a
still-valid provider token. For a successful read, commit the required audit
event before sending data. Use generic 401 for invalid identity, 403 for a
valid identity without access and 503 if authorization infrastructure or the
required allow-audit write fails. A failed denial write must still deny and
signal an operational fault without dumping request data. Review bounded
timeouts and safe alerting. Proposed separation of duties keeps grant/release
approval separate from the requester and keeps readers out of grant, release,
audit administration and exports. HSF must approve the actual workflow and
retention policy.

## Hosting and approval gates

1. **Platform and Product Owners — OPD-020.** HSF's Netlify preview origin is
   `https://erp.hsfbd.org/`. The tracked Netlify build publishes Next.js only.
   NestJS has its own `/api/v1` service and local port configuration; no
   separate hosted API origin was verified. Approve a separate HTTPS API
   origin and ingress, staging region and operators, and isolated staging
   web/API origins, provider project, Google client and secret stores.
   Reserve the existing HSF-owned Supabase project for future live use.
   If isolation is unavailable, keep testing local. Approve backup/restore
   ownership, a tested disable/rollback path, and separate migration and
   least-privilege runtime credentials. The web SSR adapter accepts only
   the publishable key. Google OAuth secret stays in the provider configuration.
2. **Access owner — OPD-023.** Approve Google invitation/creation restrictions,
   bootstrap and recovery operators, MFA assurance, acceptable inactivity and
   bearer-revocation semantics, issuer/audience/signing mode and key rotation.
   Set the Google redirect to the approved Supabase Auth callback and configure
   the staging Site URL and exact web `/auth/com/callback`. Verify the
   `sb_flow_id` survives without wildcard redirects. Redact callback queries,
   auth headers and cookies from ingress and application logs. Approve how to
   enforce inactivity on the API and immediate token denial after logout if
   required. Offboarding must withdraw local eligibility and revoke provider
   sessions, with the ERP denial independent of refresh timing.
3. **COM, security and release owners — OPD-021/022/024/025/028.** Approve the
   role/permission, organization/unit/Head Office IDs, minimal field set,
   named cohort within the 4–10 limit, activation owner, separation of duties,
   audit failure/retention/oversight and the dated COM-first scope record.
   Approve schema changes and each migration separately. Keep private records
   and cohort lists outside this public repository.

Official guides: [Google setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-google)
· [Redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)
· [SSR cookie handling](https://supabase.com/docs/guides/auth/server-side/advanced-guide).
Existing staging and production configurations were not queried.

## G1-I3 sequence and acceptance

1. Review the persistence and trust contract, confirm decision owners and
   approve an isolated environment. Only after separate authorization, prepare
   the reviewed schema and migration, exercise it on isolated storage, and
   prove that its down/recovery plan preserves access controls and audits.
2. Bind the prepared web handlers and a durable API adapter in the approved
   staging composition only. Keep the draft module disabled by default and
   preserve the preview PIN. Keep test fixtures out of the normal API.
3. Run the matrix below on one exact staging build. Record evidence and owner
   sign-off before separate production approval. If any gate is missing on
   3 December, keep functional production access disabled.

| Case                                                                                                  | Local evidence                                                                          | Required staged result                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Invited, unknown, unassigned or suspended identity                                                    | Mock OAuth and exact synthetic account allow/deny                                       | Invited MFA-backed reader sees only approved fields; uninvited first-time account creation is refused; unknown/unassigned/suspended returns no data.                                                     |
| Exact unit/location; wrong organization, unit or location; missing or revoked grant; disabled release | Synthetic NestJS scope and revocation tests                                             | Repeat with durable records. Same-token next request denied after committed revoke or disable; no browser-supplied scope or role grants authority.                                                       |
| Wrong issuer, audience, algorithm, key, expiry or missing credentials                                 | Synthetic JWT denial cases                                                              | Both direct API and browser deny. Verify key rotation, retirement and discovery outage. Preview PIN alone cannot read data.                                                                              |
| Direct API, forbidden writes and audit-store failure                                                  | Synthetic method denial and 503/no data; built-preview isolation                        | Unauthorized direct reads fail, mutation routes are absent, only minimal append-only audit survives, and failed required audit prevents data response. Verify no shared caching or direct-access bypass. |
| Logout, refresh, inactivity, recovery and rollback                                                    | Local mock cookie refresh/persistence and logout; production route remains unregistered | Exercise real browser refresh and logout, stale bearer behavior under approved policy, offboarding and MFA recovery. Prove restore and rollback or disable without reopening access.                     |
