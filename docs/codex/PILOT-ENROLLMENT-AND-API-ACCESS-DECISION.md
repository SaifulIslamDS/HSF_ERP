# Pilot enrollment and API access decisions

**Correction 14 December 2026:** The empty pre-creation identity list is the
normal hosted payload, not a denial condition. The approved two-stage correction
admits by exact private roster and server-managed Google provider context, then
verifies `auth.identities` (email, `email_verified`, stable `sub`) after creation
before ERP provisioning. See the
[activation runbook](HOSTED-PILOT-ACTIVATION-RUNBOOK.md).

Two owner-level configuration questions must be settled before the 15 December
2026 read-only pilot can accept its first reader. Both are resolved here. No
hosted setting was changed.

## 1. First-time Google enrollment versus disabled public signup

Supabase's **Allow new users to sign up** toggle governs every provider,
including Google. With it off, a first-time Google sign-in is refused, so none
of the 4–10 approved readers could ever be created. Pre-creating each user with
the Admin API instead would require automatic identity linking so the Google
identity can attach to the existing email user — which the accepted R5 decision
forbids.

**Decision.** Public registration stays closed; approved creation stays open.

- `Allow new users to sign up` is **ON**, and the only admission path is the
  Supabase **Before User Created** hook over the private roster.
- Password, magic-link, invite and every non-Google provider stay disabled, and
  no signup screen, invite link or onboarding route exists in the ERP.
- The hook denies non-Google providers, unverified provider email, an empty
  identity list, a mismatched roster and any request while
  `hsf_auth_private.com_roster_control.enabled` is false. Enrollment therefore
  stays closed until the owner enables it for the acceptance run.
- Direct provider calls that bypass the web are subject to the same hook.
- The callback grants nothing. The provisioner writes the immutable
  issuer/subject binding and the exact com_profile_grant only after creation,
  and never links an ERP identity by email.

Consequence: for these 4–10 addresses, Google sign-in can create an Auth user
without any public registration surface. If the owner requires the signups
toggle itself to remain OFF, the pilot cannot start with the accepted controls;
that would need a new approved decision, not a configuration tweak.

## 2. Frontend reach to the private `hsferp-api` project

Netlify visibility protects a site by requiring an authenticated Netlify
session. The Next.js server-side call carries no such session and must not, so
a private backend cannot be reached by the frontend.

**Decision.** Set the `hsferp-api` **production** visibility to public and keep
its deploy previews private. Its exposed surface stays `/api/v1/health` plus the
pilot routes, and every pilot read requires:

- an ES256/P-256 bearer from the approved issuer and audience with `aal2` and a
  signed provider session;
- the environment-bound HMAC proof header, checked against the exact Host and
  the consumed completion credential;
- an active ERP session, an exact organization/unit/location grant, an enabled
  `PILOT_APPROVED` release and a committed audit row.

There is no anonymous data, no CORS-dependent browser call and no write route.
`HSF_COM_API_ORIGIN` must remain `https://hsferp-api.netlify.app` so the Host
binding matches. A same-origin rewrite from `erp.hsfbd.org` was rejected: the
proxied request no longer presents a Host that can be verified against the
configured API origin.
