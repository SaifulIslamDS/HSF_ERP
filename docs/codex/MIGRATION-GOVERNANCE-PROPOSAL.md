# Proposed PostgreSQL migration governance

**Status:** Proposed for review. The current
[COM migration proposal](COM-PROFILE-MIGRATION-PROPOSAL.md) remains the
reviewed DDL artifact. Disposable regression acceptance applies only to
the tested local target.

## Versioned source and approval

1. Agree a repository migration-source location, immutable version IDs,
   approval owners and a baseline commit before onboarding shared
   environments. Record ordered migration IDs, content SHA-256 hashes,
   dependency order, expected target schemas, and required roles. Generate
   and review DDL from schema changes. Keep custom constraints, triggers
   and privilege changes explicit and review them alongside the Prisma diff.
2. Apply a reviewed version using a dedicated migrator on an approved
   target. Record version, checksum, commit, target, UTC time and outcome
   in migration history. Keep applied source immutable. Correct an applied
   migration through a separately reviewed forward migration. Keep
   credentials and environment-specific provisioning outside Git.
3. Use a clean disposable replay to check the history and checksums and
   compare the Prisma-managed catalog with the source. Check custom SQL
   independently by catalog inspection and behavioral tests for triggers,
   constraints, schema exposure, RLS and effective privileges. Treat
   unexpected checksum or environment drift as a release blocker.
4. Separate migration, runtime, provisioning and audit-reader authority.
   Use the minimum runtime columns and append-only audit writes with
   no owner grants. Approve schema usage, default privileges, public
   grants, Supabase exposed schemas and Data API reachability. Verify
   effective permissions as the actual roles in the authorized target.
5. Require named encrypted backup and restore owners, a verified restore
   test and an approved disablement or rollback plan. Prefer disabling
   release and withdrawing runtime access while preserving audit data.
   Document irreversible operations and separately approve destructive
   recovery on a named target.

## Source DDL and prohibited artifacts

A proposed exception would permit only reviewed, checksum-listed
migration DDL in a dedicated repository path after approval. Review
Prisma-generated statements and any custom SQL by intent and scope.
Reject database exports, fixture dumps, arbitrary SQL outside that path,
unreviewed data loads, live IDs, secret literals and provider-managed
schema changes. Reproducible synthetic fixtures can remain in integration
test source. The current sensitive-file guard still prohibits standalone
SQL files. No guard exception, versioned SQL directory, shared migration
history or hosted migration is activated by this proposal.
