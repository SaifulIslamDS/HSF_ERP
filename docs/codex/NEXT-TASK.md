# Next task — approve the COM staging and publication boundaries

**Status:** Separate staging and publication authorization pending. The 3 December 2026 target for 4–10
authorized Head Office readers remains conditional on staging evidence and
separate production approval. The proposed Cashbook operational pilot has
its own scope and release decision.

## Completed

- Phase 0D and G1-I1 established the accepted preview and synthetic NestJS
  boundary. G1-I3A reviewed trust, scope, session, audit and hosting and added
  mock refresh-cookie regression coverage. Hosted CI passed at the accepted
  G1-I3A baseline `c8d610f7409bb876168d3ab784cba8fbdfdb42e0`.
- G1-I3B provides the Prisma schema, proposed migration, transaction-backed
  store and synthetic tests. G1-I3C exercised the delta on synthetic
  disposable PostgreSQL. The ordinary Next.js and NestJS apps leave the
  functional authentication and profile routes unregistered.
- G1-I3R accepted the synthetic source and recorded G1-I3C evidence.
  G1-I3S added a repeatable local harness and post-build COM API check
  to the candidate. The authorized fresh rerun stopped at a harness
  credential mapping error after 30 passes. G1-I3S-R1 ran all 44 cases
  from the start on one fresh PostgreSQL 17.12 loopback instance. The
  corrected role mapping, timeout, restart and restore checks passed.
  The instance and its temporary storage were removed.
- COM is an operational unit under ADR-0006. E4BL, A2PHC and Climate Action &
  Resilience remain the programme contexts. The repository governance mirror
  uses Climate Action (`CLIMATE_ACTION`). OPD-027 remains with the Knowledge
  Hub. Draft access and release records carry no activation approval.

## Smallest next task

Review the local candidate and
[fresh regression evidence](COM-POSTGRES-REGRESSION.md). Have the
authorized Netlify owner confirm the repository link, production branch,
build status, and auto-publishing or deploy lock. Decide separately
whether to authorize remote publication and nominate an isolated staging
target. Reconcile OPD-026 and OPD-028 through controlled review of the
[proposed Cashbook-first plan](CASHBOOK-FIRST-PILOT-PROPOSAL.md).

Management approval is still needed for the reader role and field list,
exact scope IDs, identity and session policy, release authority and
separation of duties, audit retention/oversight, recovery, and the COM-first
scope record. Staging requires a separate authorized project and hosting
configuration. The existing HSF-owned Supabase project is reserved for
future live use.

After separate staging approval, run the
provider and browser matrix for identity, exact scope, direct API denial,
unsupported writes, audit failure, logout, refresh, inactivity, offboarding
and recovery. Preserve the preview PIN as a separate outer control. Keep
other modules, writes, exports and real records outside this slice.
