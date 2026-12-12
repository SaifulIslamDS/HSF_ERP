# COM read-only pilot — owner activation checklist

**Scope** 4–10 approved COM Head Office readers, Google only, read-only, on the
existing `hsferp` / `hsferp-api` Netlify projects and the existing `HSF_ERP`
Supabase project. No finance mutation, no Student or Patient registry, no
public signup, no password login.

Nothing in this list has been executed. Every hosted change below needs the
owner's explicit authorization.

## 1. Server-only variable names

Values are never printed, committed or pasted into chat. Set them in the
Netlify project's environment settings (they are not `NEXT_PUBLIC_*`, so they
never reach a browser bundle) and in the approved private roster source.

| Variable                         | Destination        | Purpose                                                       |
| -------------------------------- | ------------------ | ------------------------------------------------------------- |
| `HSF_ERP_INSTITUTIONAL_AUTH`     | web + API runtime  | `enabled` registers the pilot; anything else keeps routes 404 |
| `HSF_COM_ENVIRONMENT`            | web + API runtime  | Boundary name, identical on both (e.g. `pilot`)               |
| `HSF_COM_RELEASE_ENVIRONMENT`    | web + API runtime  | `STAGING` (default) selects the approved release row          |
| `HSF_COM_WEB_ORIGIN`             | web + API runtime  | `https://erp.hsfbd.org`, exact, no path                       |
| `HSF_COM_API_ORIGIN`             | web + API runtime  | `https://hsferp-api.netlify.app`, exact, no path              |
| `HSF_SUPABASE_ORIGIN`            | web + API runtime  | Project HTTPS origin, no path                                 |
| `HSF_SUPABASE_PUBLISHABLE_KEY`   | web + API runtime  | Modern publishable key (`sb_publishable_…`), not a secret     |
| `HSF_COM_SESSION_PROOF_KEY`      | web + API runtime  | 32 random bytes, unpadded base64url, one key per environment  |
| `HSF_ALLOWED_GOOGLE_EMAILS`      | web + API runtime  | Private CSV roster, lowercase, exact addresses                |
| `HSF_COM_ORGANIZATION_ID`        | web + API runtime  | Approved organization UUID                                    |
| `HSF_COM_UNIT_ID`                | web + API runtime  | Approved COM operational-unit UUID                            |
| `HSF_COM_LOCATION_ID`            | web + API runtime  | Approved Head Office location UUID                            |
| `HSF_COM_WEB_DATABASE_URL`       | web runtime only   | TLS URL for the restricted web login (flow + roster only)     |
| `HSF_COM_API_DATABASE_URL`       | API runtime only   | TLS URL for the restricted API login (grant, session, audit)  |
| `HSF_COM_MIGRATION_DATABASE_URL` | migration job only | Direct TLS owner URL, never present in a runtime context      |

Both runtime database URLs must carry `sslmode=verify-full` and, where the CA
bundle is required, `sslrootcert=<path>`; the driver reads that file from the
connection string, so no separate CA variable is used.

## 2. Order of owner actions

1. **Confirm the target.** Supabase project reference, issuer ending
   `/auth/v1`, signing keys ES256/P-256, password and public signup disabled,
   Google provider enabled, MFA/TOTP enabled, Data API disabled, Site URL
   `https://erp.hsfbd.org/`, accepted redirect
   `https://erp.hsfbd.org/auth/com/callback`.
2. **Google Cloud and enrollment.** One Web OAuth client; authorized redirect
   URI exactly the Supabase callback shown on the provider page
   (`https://<project-ref>.supabase.co/auth/v1/callback`); no wildcards;
   scopes `openid email profile`; test users limited to the approved roster.
   Signups **ON** with the Before User Created hook as the only admission path,
   every non-Google provider and password login off, roster control disabled
   until acceptance. See
   [enrollment and API access](PILOT-ENROLLMENT-AND-API-ACCESS-DECISION.md).
3. **Database change window.** Approve target and history, take the encrypted
   backup, apply R5 scripts 1–5, then
   [delta 6](COM-PILOT-RELEASE-MIGRATION-PROPOSAL.md) steps 1 and 2. Release
   stays `DISABLED`.
4. **Roles and grants.** Create `hsf_com_pilot_api` and `hsf_com_pilot_web`
   (distinct logins), apply the R5 function grants plus the three columns in
   delta 6, then write `com_environment_bindings`, the `DISABLED` release row,
   identities, grants and the private roster.
5. **Deploy.** Merge the authorized commit to `main`, let both Netlify
   projects build, confirm the API entry registers the pilot module and
   `GET /api/v1/health` still returns 200. Set `hsferp-api` production
   visibility to public (previews stay private) so the frontend can reach it.
6. **Set the variables** on both projects, redeploy, and confirm
   `/auth/com/start` answers 503 (not 404) while the release is disabled.
7. **Enable.** Flip the release to `PILOT_APPROVED` with `activated_at` and
   `activated_by_id`, then run acceptance with the first reader.

The temporary preview PIN can stay as it is. While the pilot configuration
validates, only `/sign-in`, `/dashboard` and `/auth/com/*` bypass the PIN; every
other route keeps it. No `HSF_ERP_ACCESS_GATE_ENABLED` change is required.

## 3. Acceptance before real use

- Approved Gmail → Google consent → TOTP → profile shows the reader's own
  name, unit and location at `/auth/com/profile`; sign-out removes access.
- Non-roster or unverified Gmail denied at the hook and at the web start;
  direct Auth signup still disabled.
- Direct API call without the proof header → 403; with a proof bound to
  another environment → 403; expired or withdrawn account → 401/403 and
  denied on the next request.
- Release back to `DISABLED` → immediate denial without a redeploy.
- Logs show no roster addresses, tokens, codes or cookies.

## 4. Earliest safe path

Steps 1–2 are owner-only and can run today. Step 3 needs the approved change
window; steps 5–6 need an authorized commit and deploy; step 7 is the go/no-go
after the first acceptance run. If any of steps 1–4 is incomplete, the release
stays `DISABLED` and `/auth/com/*` keeps returning 404 because
`HSF_ERP_INSTITUTIONAL_AUTH` is absent.
