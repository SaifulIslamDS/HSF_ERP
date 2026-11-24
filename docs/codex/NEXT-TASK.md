# Next task — G1-I3 durable COM read-only authorization

**Status:** Proposed for approval. G1-I3A readiness review completed on
24 November 2026. The 3 December 2026 target for 4–10 authorized Head Office
readers is conditional on staging evidence and separate production approval.

## Completed and pending

- Phase 0D preview accepted. Hosted CI verified baseline
  `033d152f259611a01066b2331c60423f89bf346e` with G1-I1 synthetic NestJS
  authorization, mock Supabase web auth and built-preview isolation.
- G1-I3A audited identity, scope, session, audit and hosting boundaries and
  added local refresh-cookie regression coverage. The normal Next.js route
  remains a preview, and the normal NestJS API leaves the synthetic route
  unregistered. No live project, real users, schema changes or migrations.
- COM is an operational unit under ADR-0006. E4BL, A2PHC and Climate Action &
  Resilience remain the programme contexts. The repository governance mirror
  still uses Climate Action (`CLIMATE_ACTION`). Resolve that naming
  reconciliation through OPD-027 and the Knowledge Hub. The 30 October
  draft access contract and earlier release roadmap do not authorize a pilot.
  The historical 28 October archive comparison has no verified evidence here.

## Approval gate and first task

Use the [COM staging checklist](COM-PILOT-STAGING-CHECKLIST.md) as the
readiness record, subject to ADR-0005 and the institutional contract.
Management must confirm the narrowly scoped reader role and permission,
exact organization/unit/location master IDs, identity and session policy,
release authority, audit and recovery owners, environment isolation and the
COM-first scope record. Approve schema and migration explicitly before
editing or applying either. The existing HSF-owned Supabase project is
reserved for future live use.

**Smallest next task after approval:** Review and implement the minimum
Prisma persistence contract and one server-side authorization adapter for
this read-only route, initially against isolated synthetic storage. Prove
tenant and scope constraints, revoke behavior and required audit failure
against the reviewed design. Keep the functional web binding and production
API route unregistered.
Only after separate staging approval may a subsequent task bind the
prepared Supabase callbacks and run the hosted staging matrix.

Release requires approved grants and a successful staging matrix for exact
scope, direct API denial, unsupported writes, logout, refresh, inactivity,
offboarding, audit failure and recovery. Preserve the preview PIN as a
separate outer control. Admin CRUD, requisitions, other programmes, exports
and real records remain outside this task.
