# COM read-only pilot — owner activation checklist

**Scope** 4–10 approved COM Head Office readers, Google only, read-only, on the
existing `hsferp` / `hsferp-api` Netlify projects and the existing `HSF_ERP`
Supabase project. No finance mutation, no Student or Patient registry, no
public signup, no password login.

The database migration completed on 13 December 2026: `00a`, baseline, core,
master data and runtime provisioning applied; release `DISABLED`; enrollment
closed. The activation steps below remain pending. Every hosted change below
needs the owner's explicit authorization. The executable details are in the
[hosted pilot activation runbook](HOSTED-PILOT-ACTIVATION-RUNBOOK.md).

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
| `HSF_COM_ORGANIZATION_ID`        | web + API runtime  | `fe856c0b-519b-55ec-81fc-3bf59d2905c5` (HSF)                  |
| `HSF_COM_UNIT_ID`                | web + API runtime  | `91698d2f-cfcc-5430-9217-fe6a84160ce0` (COM)                  |
| `HSF_COM_LOCATION_ID`            | web + API runtime  | `9eeed7b1-3a7c-5386-bd06-dbded9e67cc7` (Head Office/HO)       |
| `HSF_COM_WEB_DATABASE_URL`       | web runtime only   | TLS URL for the restricted web login (flow + roster only)     |
| `HSF_COM_API_DATABASE_URL`       | API runtime only   | TLS URL for the restricted API login (grant, session, audit)  |
| `HSF_COM_MIGRATION_DATABASE_URL` | migration job only | Direct TLS owner URL, never present in a runtime context      |
| `NODE_EXTRA_CA_CERTS`            | web + API runtime  | Bundled public Supabase root CA path                          |

Both runtime database URLs carry `sslmode=verify-full` and must not include
`sslrootcert`, `sslcert`, `sslkey` or other conflicting SSL parameters. The web
copy is `apps/web/public/certs/supabase-prod-ca-2021.crt`; the API copy is
`infrastructure/certs/supabase-prod-ca-2021.crt` and is in the API
`includedFiles`. The server runtimes embed and pin this official root CA and
pass explicit verified TLS options, so `NODE_EXTRA_CA_CERTS` is not required at
runtime. Never fall back to `sslmode=require`.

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
   Keep the Supabase signup toggle **OFF** until the deny-only Before User
   Created hook is installed and one deny-only Google payload is verified, then
   the owner authorizes a controlled enrollment window. Every non-Google
   provider and password login stays off; roster control stays disabled until
   acceptance. See
   [enrollment and API access](PILOT-ENROLLMENT-AND-API-ACCESS-DECISION.md).
3. **Database change window — complete 13 December.** The backup, baseline,
   R5/pilot scripts, ACL lockdown, master data and runtime provisioning applied.
   Release stays `DISABLED`.
4. **Roles and grants — complete.** `hsf_com_pilot_api` and `hsf_com_pilot_web`
   exist with split grants; `com_environment_bindings`, the `DISABLED` release,
   master scope and the empty roster are in place. Runtime passwords and reader
   identities/grants remain pending.
5. **Variables.** Set every server-only variable and the CA path on both
   projects. Values never enter Git, chat, logs or a browser bundle.
6. **Deploy.** After owner approval, merge the authorized commit to `main` and
   let both Netlify projects build; confirm the API entry registers the pilot
   module and `GET /api/v1/health` returns 200. Set `hsferp-api` production
   visibility to public only after explicit owner approval and verification of
   the exposed route boundary; previews stay private. Confirm
   `/auth/com/start` answers 503 (not 404) and the disabled release denies.
7. **Enrollment and activation.** Keep the diagnostic capture hook deny-only
   until the owner approves the two-stage correction. Apply
   `-Mode ApplyCorrection`, switch the dashboard hook to
   `hsf_auth_private.com_before_user_created`, and remove the capture objects.
   Admit the first reader through the authorized roster window, run the
   provisioner (which verifies `auth.identities`), then flip the release to
   `PILOT_APPROVED` with `activated_at` and `activated_by_id`, run acceptance,
   and return it to `DISABLED`.

Production is Google-only. `/` and `/access` redirect to `/sign-in`, the legacy
PIN endpoints return 404, and preview PIN cookies never authorize production
access; the preview PIN remains available only outside production builds.
`HSF_ERP_ACCESS_GATE_ENABLED` is not required in production.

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

The database steps are complete. Next: set both runtime passwords; install the
deny-only hook grant and capture one real Google payload; approve the admission
logic; set the Netlify variables and bundled CA; deploy after owner approval;
verify health and denial while the release is `DISABLED`; then authorize the
first-reader roster/enrollment window and run the provisioning transaction.
Release activation is last. Until the switch is enabled, `/auth/com/*` returns
404 because `HSF_ERP_INSTITUTIONAL_AUTH` is absent; with the switch enabled and
the release disabled, it fails closed.
