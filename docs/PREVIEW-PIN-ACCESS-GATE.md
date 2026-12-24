# HSF ERP — Temporary Management Preview PIN Gate

**Introduced:** v0.1.6  
**Purpose:** Protect the management-preview UI before production authentication is implemented.

## Scope

The PIN gate is a temporary outer access layer for the current HSF ERP UI.
It does not replace Supabase authentication, HSF user accounts, RBAC, project/location scope, or database authorization.

**Production is Google-only.** Since 24 December 2026 the PIN gate is retained
only for isolated non-production development and preview contexts
(`NODE_ENV !== "production"`). In production, `/` and `/access` redirect to
`/sign-in`, `/api/access/verify` and `/api/access/logout` return 404, and
preview-session cookies are never honoured. See
[ADR-0008](decisions/ADR-0008-google-only-production-sign-in.md).

## Request flow

```text
Browser request
→ Next.js proxy
→ valid preview-session cookie?
   ├─ Yes → existing ERP UI
   └─ No  → /access
→ six-digit PIN verified server-side
→ signed HttpOnly session cookie
→ return to originally requested ERP route
```

## Environment variables

Set these in Netlify for the web application:

```text
HSF_ERP_ACCESS_PIN=<actual six-digit PIN>
HSF_ERP_ACCESS_SECRET=<long random server-only secret, required for secure gate operation>
HSF_ERP_ACCESS_SESSION_HOURS=12
```

Optional:

```text
HSF_ERP_ACCESS_GATE_ENABLED=true
HSF_ERP_ACCESS_IDLE_MINUTES=30
```

Never prefix these values with `NEXT_PUBLIC_`.

The actual PIN and secret must never be committed. The six-digit PIN is never accepted as the session-signing secret. `HSF_ERP_ACCESS_SECRET` (or an independent strong `AUTH_SECRET`) must be at least 32 characters and must not be a placeholder.

## Generate a session secret in PowerShell

```powershell
$bytes = New-Object byte[] 48
[Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
[Convert]::ToBase64String($bytes)
```

Copy the generated value into Netlify as `HSF_ERP_ACCESS_SECRET`.

## Protected surface

All ERP UI routes are protected, including direct URLs such as:

- `/`
- `/dashboard`
- `/e4bl/...`
- `/a2phc/...`
- `/finance/...`
- `/hr/...`

Static Next.js assets and branding files are allowed so the access screen can render.

`/api/health` remains public for hosting/monitoring health checks.
The access verification and logout endpoints are also public by necessity.
Other API routes receive `401` when the preview session is missing.

When the gate is enabled, protected HTML, React Server Component responses,
API responses, and gate redirects use `Cache-Control: private, no-store, max-age=0`.
PIN verification and logout responses use the same policy. Public static assets
retain their own caching policies.

## Session behavior

- Server-side PIN comparison
- Signed preview-session token
- HttpOnly cookie
- Secure cookie in production
- SameSite=Lax
- 12-hour default lifetime
- 30-minute browser idle timeout by default
- Unset, blank, and nonnumeric timeout settings use the defaults. Numeric
  overrides are bounded to 1–24 session hours and 1–1440 idle minutes.
- Page rendering reads the idle setting from the running server. Restart the
  server with the new environment and reload open tabs to apply a change.
- PIN rotation invalidates existing preview sessions
- Safe return to the originally requested internal route

The browser tracks activity and submits logout when the idle timer expires.
Logout clears the browser cookie. The server verifies token integrity and
absolute expiration on protected requests, and PIN rotation invalidates old
sessions. It does not track browser inactivity or revoke individual issued
tokens on logout.

## Rate limiting

The verification handler implements lightweight, best-effort in-memory throttling:

- five failed attempts in a 15-minute window;
- 15-minute lockout after the threshold.

This is sufficient for a temporary management-preview gate, but it is not a globally distributed security control. Serverless instances may maintain independent counters.

Production user authentication must use the approved Supabase Auth + HSF authorization architecture.

## Local development

When no PIN is configured, development mode does not force the gate unless `HSF_ERP_ACCESS_GATE_ENABLED=true` is explicitly set. Production builds ignore the preview gate and PIN entirely.

To test locally:

```env
HSF_ERP_ACCESS_GATE_ENABLED=true
HSF_ERP_ACCESS_PIN=654321
HSF_ERP_ACCESS_SECRET=<generate-a-random-secret-of-at-least-32-characters>
HSF_ERP_ACCESS_SESSION_HOURS=12
```

Do not reuse the sample PIN in Netlify or production.

After a production build, run `node --test scripts/preview-access-http.test.mjs`
from the repository root to verify the actual loopback server headers, preview
sign-in behavior, static asset caching, and runtime idle settings using
generated test credentials. The GitHub Actions workflow runs this same suite
after its production build. Browser viewport checks are separate. Local
results do not establish deployed CDN or HTTPS behavior.

## Lock the preview session

The endpoint exists for a future UI lock button:

```text
POST /api/access/logout
```

It clears the preview-access cookie and returns to `/access`.

## Security boundary

This feature provides temporary preview protection only.

It does not provide:

- individual identity;
- role-based authentication;
- project/location authorization;
- clinical authorization;
- financial approval authority;
- durable distributed brute-force protection;
- user-level audit attribution.

Those controls remain part of the functional authentication and RBAC milestones.
