# Proposed Cashbook-first operational pilot

**Status:** Proposed for controlled reconciliation on 24 November 2026. The
transactional rollout and business controls require separate approval.
The conditional 3 December COM Head Office pilot is a read-only technical
milestone for 4–10 approved identities. It has no cash posting or operational
data scope. The Cashbook pilot has its own release decision.

## Sequence and current evidence

[ADR-0004](../decisions/ADR-0004-finance-first.md) places finance controls
before programme rollout. [ADR-0006](../decisions/ADR-0006-com-first-pilot-sequence.md)
places Head Office ahead of E4BL Hazaribagh and A2PHC Bogura and describes
the initial COM transaction as a proposed minimum requisition. The new
direction proposes an end-to-end Cashbook workflow as the first operational
transactional pilot at the approved scope. Record the approved change
through OPD-026 and OPD-028 and update the roadmap and affected requirements
through document change control. Preserve the three approved programmes and
COM's operational-unit boundary.

The repository has fiscal-period and organization schema foundations, a
synthetic COM access candidate and preview routes for finance workflows.
The normal NestJS composition serves the platform and health surface. The
transactional finance models, state transitions, posting engine,
reconciliation and Cashbook are blueprint/design scope. The PRD remains the
requirements baseline at its recorded approval status.
[PRD](../PRODUCT-REQUIREMENTS.md) · [Roadmap](../ROADMAP.md) ·
[Open product decisions](../product/OPEN-PRODUCT-DECISIONS.md)

## Minimum workflow to propose for approval

| Stage                                         | Existing requirement anchors                                                        | Minimum pilot outcome                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Field requisition and coordinator acceptance  | [Field requisition workflow](../workflows/FIELD-REQUISITION-TO-MFR.md), MFR-001–004 | Approved field roles submit needs. The coordinator checks duplicate, stock, plan, priority and budget context, returns with reasons or accepts lines, and preserves each accepted line’s source and any variation reason. Confirm the Head Office requester and field participation under OPD-026.                                                             |
| MFR consolidation and budget                  | BUD-001–008, MFR-001–013, AMFR-001–005                                              | Create a separate scoped monthly MFR. Derive annex totals, show previous actuals, commitments and remaining budget, prevent duplicate active submissions, and retain check, recommendation, decision and approver history. Use the approved over-budget rule. Additional MFR follows its own approval where included.                                          |
| Purchase requisition and procurement          | PR-001–009                                                                          | Apply PR, quotation, vendor and receipt controls where required. Cash disbursement cannot serve as a path around required procurement. Exclude cases that need a control the pilot cannot support.                                                                                                                                                             |
| Cash disbursement and advance                 | DIS-001–006, IOU-001–008, FIN-004–005                                               | Link release to valid authorization and a cash account, capture recipient acknowledgement, support approved partial disbursement, and show unsettled advances. Recognize an IOU as an advance pending adjustment.                                                                                                                                              |
| Expense, verification, voucher and settlement | EXP-001–009, IOU-003–008                                                            | Submit evidence with authorization and scope links. Independent Finance verification precedes voucher posting. Posting is atomic and idempotent, balances debit and credit, preserves supporting evidence and settles only the covered advance. Record unused cash returned and show residual amounts. Correct posted records by authorized, audited reversal. |
| Cashbook, reconciliation and close            | CBM-001–008, CLS-001–007                                                            | Derive Cashbook from posted cash ledger lines and advance ageing from posted issuance and settlement. Each can trace back to authorization and evidence. Reconcile cash and reconcile linked bank entries where applicable. Require approved closing and lock the period. Reopening requires reason, approval and audit.                                       |

For the first end-to-end synthetic acceptance, limit the fixture to one
approved organizational scope, cash account, fiscal period and approved
authority path. The flow should demonstrate one field-originated request,
one consolidated MFR, any required procurement, cash issue, an advance
with partial or full settlement, a verified posted voucher, reconciled
Cashbook and a closed period. Confirm the real pilot limits separately.
Bank/MFS rollout, historical import, additional scopes and broad exports
can follow under their own approvals. Handle budget commitment release and
actual recognition in one controlled flow to avoid double counting.
[Finance workflow](../FINANCE-WORKFLOWS.md) ·
[Data model](../DATA-MODEL.md) · [Finance module](../modules/finance/README.md)

### Roles, masters and decisions

- Propose scoped requester, coordinator, Finance reviewer, approved final
  approver, cashier/disburser, expense submitter, verifier/poster,
  reconciler and read-only auditor. Approve incompatible combinations
  and any allowable delegation explicitly. A requester cannot final-approve
  the same request. Administrative access carries no posting or approval
  authority by itself. [RBAC and approvals](../RBAC-AND-APPROVALS.md)
- Finance must approve the chart of accounts and control accounts, funds
  and restrictions, programme/unit/location and activity dimensions,
  cash ledger and custody owners, fiscal year/period, document numbering,
  budgets, approved recipients and vendors where applicable, and signed-off
  opening balances. Apply the controlled account-head mapping process in
  a restricted environment. Keep real source data and balances private.
  [Account-head mapping](../finance/FY2025-26-ACCOUNT-HEAD-MAPPING.md)
- HSF management and Finance must approve scope, field forms and workflow
  owners, authority matrix and limits, budget policy, procurement controls,
  evidence standards, settlement/overdue and reversal policy, reconciliation,
  close/reopen ownership, and release criteria. Specify whether required
  outputs such as MFR PDF or finance export are in the first pilot or
  handled through a separately approved interim process. OPD-026 and
  OPD-028 stay open until a dated decision is recorded.

### Synthetic acceptance

- Trace accepted and returned lines, duplicate rejection, explained changes,
  valid MFR approvals, and two submissions racing for the same budget.
- Reject self-approval, cross-scope access, an over-budget request according
  to approved policy, release without valid authority, required PR bypass,
  missing evidence, and unaudited master or accounting mutations.
- Verify partial disbursement, partial settlement, returned cash, residual
  and overdue advances, idempotent posting under retries and exactly
  balanced journals. Reconcile Cashbook and advance totals with the ledger.
- Block edits to posted vouchers and closed-period transactions. Test
  audited reversal, close blockers, approved reopening and denial on
  audit failure. Show prior versions and direct links to source evidence.

## Proposed Google-only admission

Keep the approved Supabase identity and NestJS business authorization
boundary. Configure one Google provider, disable alternate sign-in and
anonymous enrollment, and provide no public sign-up surface. For the
initial cohort, use a private production-context Netlify variable such as
`HSF_ERP_GOOGLE_EMAIL_ALLOWLIST` in the server-only auth module. Treat absent
or malformed configuration as disabled, exclude it from client builds and
logs, use approved comparison rules for verified Google email, and retain
no cohort list in Git. Recheck eligibility at controlled enrollment and
according to the approved session policy. The variable name is proposed.

Pair the web admission list with provider-side prevention before an
unauthorized Auth user is created. Evaluate closed enrollment with
operator provisioning. If approved first Google sign-in must create the
Supabase user, prove a provider Before User Created hook enforces the
approved cohort and provider from trusted signals, including a direct call
that bypasses Next.js. Reconcile both private lists when approving or
withdrawing an invitation. A hook needs a reviewed fail-closed operational
path. [Supabase auth settings](https://supabase.com/docs/guides/auth/general-configuration) ·
[Before User Created hook](https://supabase.com/docs/guides/auth/auth-hooks/before-user-created-hook)

After the fixed PKCE callback verifies server-side identity and admission,
a controlled approval binds the provider issuer and immutable subject to
one preapproved ERP user. Avoid automatic linking to existing ERP records
based on email. The NestJS API must independently verify issuer, audience,
algorithm, expiry and required assurance and resolve the approved local
account and exact role/scope on every protected decision. Offboard through
local suspension or withdrawal, both admission controls and provider
session revocation. Define and prove server-side inactivity and the
post-logout bearer policy. Exercise MFA, refresh, direct API denial,
unauthorized first enrollment, relinking rejection, recovery and
offboarding in approved staging before pilot authorization. OPD-023,
hosting, retention and release approvals remain open.

## Proposed Admin Control Centre phases

| Phase                                | Capability and guardrail                                                                                                                                                                                                                                                                      |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Identity and access               | Controlled invitation and subject-link workflow, suspension, role/permission catalogue and exact scope grants. Separate issuer, approver and auditor where required. Reauthenticate privileged operators and record before/after metadata appropriate to the change.                          |
| 2. Institutional and finance masters | Typed management screens for organization, unit, project, location, approved chart of accounts, funds, periods and workflow parameters. Apply server-side validation, effective dates and independent approval. Deactivate used masters under policy and preserve existing ledger references. |
| 3. Presentation settings             | Approved logo/assets, labels, English/Bangla text, configurable navigation and supported dashboard layouts through versioned, allowlisted settings. Validate safe media and translations. API authorization and route release state stay independent of navigation.                           |
| 4. Forms and report templates        | Version templates from approved fields, validation rules and layouts. Review and activate versions by scope and effective date. Preserve the version used by historical records and support approved configuration rollback.                                                                  |

Use versioned typed configuration, scoped domain commands and protected
audit for changes. Engineering review and deployment remain required for
new schema fields or business logic, new route capabilities, posting rules,
data classification changes, and code or provider integrations. Exclude
arbitrary SQL, scripts, markup execution and unrestricted record editing.
Financial approvals, immutable audit, separation of duties and period
controls also apply to administrative actions.
