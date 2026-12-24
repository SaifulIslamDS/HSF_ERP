# ADR-0008 — Google-only production sign-in

**Status:** Accepted (owner-approved)  
**Date:** 24 December 2026

## Context

The temporary six-digit preview PIN introduced in v0.1.6 remained the outer
entry on the deployed production frontend. The root URL redirected to
`/access?returnTo=%2F` and displayed the PIN page even after the institutional
Google sign-in page and hosted read-only pilot wiring were available.

The owner requires Google Sign-in to be the only production login interface
while preserving the approved sign-in page design and the isolated preview PIN
for non-production development and preview contexts.

## Decision

- In production (`NODE_ENV === "production"`), `/` and `/access`
  (including any `returnTo`) redirect directly to `/sign-in`.
- The production preview PIN flow is removed: `/api/access/verify` and
  `/api/access/logout` return 404, and preview-session cookies never authorize
  production routes.
- Signed-out protected routes redirect to `/sign-in`; APIs return 401, or 503
  when institutional configuration is missing. Missing configuration shows the
  safe unavailable state on `/sign-in` and never falls back to the PIN, demo
  access or unauthenticated application access.
- `/sign-in` and `/auth/com/*` remain reachable so Google OAuth, MFA, profile,
  activity and logout work as before. `/auth/com/logout` keeps server-side
  revocation and returns to `/sign-in`.
- The preview PIN remains available only when `NODE_ENV !== "production"`.
- All existing security controls are unchanged: exact verified Gmail allowlist,
  Google provider identity, mandatory MFA/AAL2, server-side RBAC, project and
  location authorization, audit-before-data, session expiry, durable logout,
  TLS verification and API service-proof requirements.

## Consequences

- The production login surface is Google-only; the legacy PIN page, its
  endpoints and its cookies grant no production access.
- Non-production development and preview environments keep the preview gate.
- No database, provider, allowlist, membership, role or Netlify visibility
  change is implied by this decision.
