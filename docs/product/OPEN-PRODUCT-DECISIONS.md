# HSF ERP Open Product Decisions

This register contains unresolved product decisions introduced or clarified by
the latest product-vision update.

Codex must not invent answers to these items.

| ID      | Decision                                               | Required before                      | Current position                                                                |
| ------- | ------------------------------------------------------ | ------------------------------------ | ------------------------------------------------------------------------------- |
| OPD-001 | Authentication provider and session architecture       | Auth implementation                  | Closed 13 July 2026 — Supabase Auth; see ADR-0005                               |
| OPD-002 | Final role-to-daily/monthly reporting-frequency matrix | Achievement reporting implementation | Open                                                                            |
| OPD-003 | Monthly field-requisition cut-off date                 | Requisition rollout                  | Configurable until approved                                                     |
| OPD-004 | Field-requisition reviewer and escalation rules        | Requisition workflow                 | Project Coordinator review is expected; detailed authority open                 |
| OPD-005 | MFR approval authority and thresholds                  | Finance workflow                     | Must follow approved authority matrix                                           |
| OPD-006 | Final Doctor patient-level clinical fields             | A2PHC clinical implementation        | Recommendation documented; approval pending                                     |
| OPD-007 | Final Doctor daily camp-summary fields                 | A2PHC doctor reporting               | Recommendation documented; approval pending                                     |
| OPD-008 | Mandatory vitals and responsible recorder              | Patient-visit implementation         | Open                                                                            |
| OPD-009 | Diagnosis coding method                                | Clinical reporting                   | Open                                                                            |
| OPD-010 | Prescription, referral, and follow-up policy           | Clinical workflow                    | Open                                                                            |
| OPD-011 | Digital clinical sign-off policy                       | Clinical workflow                    | Open                                                                            |
| OPD-012 | Teacher daily-entry minimum fields                     | E4BL implementation                  | Recommended list exists; final minimum open                                     |
| OPD-013 | Achievement indicator weights                          | Performance scoring                  | No weighted score until approved                                                |
| OPD-014 | Evidence requirements by activity type                 | Reporting implementation             | Open                                                                            |
| OPD-015 | Centre-level fee and waiver approval for Uttara        | E4BL fee module                      | Open                                                                            |
| OPD-016 | Data retention and deletion policy                     | Production readiness                 | Open                                                                            |
| OPD-017 | Child and patient safeguarding/privacy policy          | Sensitive-data implementation        | Open                                                                            |
| OPD-018 | Human-readable numbering schemes                       | Transaction implementation           | Open                                                                            |
| OPD-019 | Historical Excel import scope and cut-off              | Data migration                       | Open                                                                            |
| OPD-020 | Production hosting for API, database, files, and jobs  | Production backend deployment        | Existing `HSF_ERP` project selected. Hosted boundaries and other services open. |

## Decision process

For each decision:

1. Record the question and options.
2. Identify the HSF decision owner.
3. Document operational, security, and technical implications.
4. Obtain approval.
5. Update the controlling requirement.
6. Add an ADR when architecture is affected.
7. Mark the decision closed with date and reference.

## OPD-001 decision record

**Status:** Closed on 13 July 2026
**Decision reference:** `docs/decisions/ADR-0005-supabase-auth-and-postgresql-hosting.md`

HSF approved Supabase Auth for Phase 1A sign-in, sign-out, password reset, email
verification, session management, identity, and access-token and refresh-token
issuance. Next.js will use `@supabase/ssr` with secure, server-managed cookies.
NestJS will validate Supabase-issued access tokens using the configured Supabase
project issuer and JWKS endpoint. Local HSF users will be linked through the
immutable Supabase Auth user identifier represented by JWT `sub`.

HSF also selected Supabase PostgreSQL as the preferred production database host
and Prisma for HSF ERP schema definitions, migrations, and queries. HSF ERP tables remain
authoritative for organization membership, internal user profile, roles,
permissions, project/location assignments, separation of duties, approval
authority, account status, and audit history. Supabase user metadata, custom
claims, and RLS are not the sole source of HSF business authorization. Browser
access to core ERP business data must go through the NestJS domain API rather
than direct exposure of business tables.

Supabase region, environments, provisioning, recovery, external users, JWT
verification configuration, key rotation, database pooling, and backups
remain implementation decisions under the accepted provider and trust
boundary. The
[25 November 2026 COM pilot addendum](../decisions/COM-TECHNICAL-PILOT-SESSION-POLICY.md)
sets the approved MFA and session policy for that pilot.

## COM-first follow-up decisions

Management approved the requirements in the
[COM technical pilot policy](../decisions/COM-TECHNICAL-PILOT-SESSION-POLICY.md)
on 25 November 2026. The table identifies the decisions that remain open
after that approval. Implementation and activation require separate
authorization.

| ID      | Pending controlled decision                                                                                                                                                                                                                                                                                                                                                                          | Gate                    | Status                                       |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------- |
| OPD-021 | Pilot membership is limited to 4–10 approved COM Head Office readers. Confirm the canonical reader role and permission mapping, provisioning authority, and separation of duties.                                                                                                                                                                                                                    | G1 authorization        | OPEN for role implementation and ownership   |
| OPD-022 | Read scope is COM Head Office. Confirm exact organization, unit and location IDs, permitted field set, and responsible business owner.                                                                                                                                                                                                                                                               | G1/G2                   | OPEN for scope binding and fields            |
| OPD-023 | Google-only admission, private exact-email allowlist, controlled enrollment, mandatory MFA, 30-minute inactivity, 8-hour maximum, logout revocation and next-request denial after committed withdrawal are approved. Decide provider configuration and verification, accepted MFA factors and recovery, private roster ownership and synchronization, key retirement, and server enforcement design. | G1                      | OPEN for configuration and implementation    |
| OPD-024 | The cohort and read-only boundary are approved. Confirm staging-only release state, environment binding, activation and rollback authority, and separately authorize release.                                                                                                                                                                                                                        | G2                      | OPEN for release controls and authority      |
| OPD-025 | A committed audit is required for protected access, with fail-closed behavior on outage. Confirm session lifecycle audit scope, retention, oversight, safe export, incident handling and recovery.                                                                                                                                                                                                   | G1/G2                   | OPEN for audit operations                    |
| OPD-026 | COM first transactional workflow, approved requisition roles/authority and data forms                                                                                                                                                                                                                                                                                                                | G3                      | OPEN; proposed only                          |
| OPD-027 | Canonical `CLIMATE_ACTION` name vs newer management-facing Climate Action & Resilience name across ERP/Knowledge Hub                                                                                                                                                                                                                                                                                 | G9 or governance review | OPEN; do not mutate mirror without authority |
| OPD-028 | The 25 November policy applies to the conditional COM read-only technical pilot. Record the dated scope and change control, acceptance and go/no-go owners, and separate Cashbook planning reconciliation.                                                                                                                                                                                           | Before stage sign-off   | OPEN for change control and release approval |
