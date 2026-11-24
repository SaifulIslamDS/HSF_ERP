# COM read-only pilot staging checklist

**Status:** PROPOSED. Target 3 December 2026. Scope is one organization profile
for 4–10 explicitly authorized Head Office readers. This checklist grants no
provisioning, migration, production deployment, or pilot authority.

## Configuration and approval gates

1. **Platform owner and Product Owner.** Approve the staging region, plan and
   operators. Use a separate Supabase project, web and API HTTPS origins,
   OAuth client, credentials, and data. Keep production provisioning separate.
   Use only a project publishable key in the SSR client. Store database
   credentials and provider secrets in the appropriate server secret stores.
2. **Access owner.** Approve invitation-only Google, MFA and enrollment,
   bootstrap and recovery operators, suspension, and offboarding under
   OPD-023. Set the Google consent audience and Google callback to the approved
   Supabase project Auth callback. Set the staging Site URL to the approved
   staging web origin and restrict the callback to that origin's
   `/auth/com/callback`. Verify that Supabase preserves the SDK's
   `sb_flow_id` marker without broadening the redirect allowlist. Exclude
   callback query strings and auth headers from ingress and application logs.
   Prove the approved pre-provisioning or
   signup restriction blocks uninvited first-time Google identities. Existing
   provider accounts also need a separately authorized local identity link.
   [Google setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-google)
   · [Signup controls](https://supabase.com/docs/guides/auth/auth-hooks/before-user-created-hook)
3. **API and platform owners.** Confirm the issuer from the staging project Auth
   URL, the exact user audience, and its published JWKS. G1-I1 accepts RS256
   only. Select and verify RS256 in staging, or review and test support for
   the project's selected asymmetric algorithm before use. Pin the approved
   project and algorithm on the server. Plan bounded key refresh, rotation,
   retirement and failure behavior. The local fixture uses a static test JWKS.
4. **Data and security owners.** Approve the exact COM unit and Head Office
   location, field list, permission, release authority and audit failure
   behavior. Review an issuer/subject identity link, durable assignments,
   route activation and persistent minimal audit storage under OPD-021,
   OPD-022, OPD-024 and OPD-025. Approve schema and migration separately.
5. **Web and API owners.** Mount the callback and profile only in the approved
   staging composition after the above gates. Create one Supabase server
   client per request. Persist SDK cookie updates and their cache-prevention
   headers together on writable responses, including refresh and logout.
   Preserve the outer preview PIN. Enforce the approved MFA and inactivity
   policy on protected access. The preview idle timer does not enforce a
   functional identity session.

## Acceptance evidence and deadline

| Gate                | Local checks available now                                                                                                     | Staging evidence required                                                                                                                                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity            | Run `pnpm --filter @hsf/web test:run` for mock Google PKCE, callback, JWKS, session and logout.                                | Approved invited reader signs in with MFA. Uninvited first-time account creation is refused. An existing unassigned identity is denied ERP access. Expired or wrong-project tokens and requests after logout or approved inactivity are denied.                 |
| RBAC                | Run `pnpm --filter @hsf/api test:run` for the actual NestJS synthetic suite.                                                   | Authorized exact COM reader receives only approved fields. Unassigned or suspended users, wrong organization, unit or location, missing permission, and withdrawn grants receive no data even on direct API requests. Spoofed scope and roles confer no access. |
| Audit and isolation | The API suite checks allow-audit failure and default-app isolation. Web tests check generic failure and response minimization. | Persistent audit without credentials, tested audit outage behavior, no cacheable protected responses, and no synthetic IAM source or test grant in the deployable pilot. Record sign-out, offboarding and access-denial evidence.                               |
| Operations          | Local build and Phase 0D HTTP tests cover the preview artifact.                                                                | Platform owner demonstrates encrypted backup and restore, isolated secret storage, TLS, route disable switch and rollback. Release approver signs off on the exact artifact and cohort.                                                                         |

Approve staging and the narrow scope first. Run the local work and approved
platform preparation in parallel. Apply any reviewed migration only after
separate approval, then exercise real staged identity and durable authorization
before release review. If acceptance evidence or approvals are missing by
3 December, keep production disabled and demonstrate with synthetic data in
an isolated environment.
