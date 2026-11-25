# COM disposable PostgreSQL regression

The local integration suite preserves the 43 G1-I3C checks and adds a
check for the overall interactive transaction deadline. It uses the
compiled, test-only COM NestJS route and the real Prisma adapter. The
suite was adapted from the recovered G1-I3C source. The original
temporary runner was removed at G1-I3C completion.

## Manual prerequisites

- Obtain authorization for a fresh local disposable database. Use a
  development machine with an available IPv4 loopback port and a private
  writable temporary directory outside the checkout.
- Install or locate trusted PostgreSQL 17 tools. PostgreSQL 17.12 portable
  Windows executables were used for acceptance. Pass the binary directory
  containing `postgres`, `initdb`, `pg_ctl`, `psql`, `pg_dump`, and
  `pg_restore`. The harness starts its own server process.
- Use Python 3.11 or later, Git, Node.js 24.18.0, and pnpm 11.10.0. Have
  the accepted G1-I3A commit in the local Git object store. Install
  workspace dependencies with `pnpm install --frozen-lockfile` when
  needed.
- Review the [DDL and role template](COM-PROFILE-MIGRATION-PROPOSAL.md)
  for the candidate. Use a separate shell and clear inherited application
  database variables. The runner rejects their presence and strips
  libpq environment settings before launching subprocesses. It requires a
  newly created cluster and has no resume mode.

From the checkout, run the following on Windows. The connection string
for build-time Prisma generation is an inert loopback placeholder.

```powershell
if (Test-Path Env:DATABASE_URL) { throw 'Use a shell without inherited DATABASE_URL' }
try {
    $env:DATABASE_URL = 'postgresql://placeholder:placeholder@127.0.0.1:1/placeholder'
    pnpm build
    if ($LASTEXITCODE -ne 0) { throw 'Workspace build failed' }
} finally {
    Remove-Item Env:DATABASE_URL
}
python -O scripts/integration/com-profile-postgres.py --pg-bin '<trusted PostgreSQL bin directory>'
```

## Automated steps

The runner exports the exact accepted baseline Prisma schema from Git,
uses offline Prisma diffs to create and cross-check the bootstrap and
reviewed delta, and writes SQL only in verified temporary storage. It
creates an IPv4 loopback cluster with unique identifiers and SCRAM
credentials for the owner, runtime and auditor. Mutating psql operations
verify the database name, role, server address, port, cluster identity and
owner-visible storage. Scenario mutations from the HTTP harness use its
verified owner connection. Connection and credential material is local
to the process and redacted from diagnostics.

The matrix checks DDL and catalog parity, COM scope and grant constraints,
immutable identity, append-only audit, effective role restrictions,
HTTP response and audit ordering, transaction timeouts, concurrent
revocation, release disablement, restart, restore and runtime access
withdrawal. Restore uses a second database on the same instance. The
runner stops the process and removes its owned temporary directory on
completion or failure. PostgreSQL binaries supplied by the operator are
outside that directory and are managed separately.

## Hosted CI follow-up

The current workflow runs `node --test scripts/com-profile-persistence-built.test.mjs`
after all workspace builds, alongside the existing built-preview check.
The compiled COM check exercises the production route boundary with a
synthetic adapter and needs no database service.

A future hosted PostgreSQL job could provision one ephemeral isolated
service per job with a pinned reviewed PostgreSQL image, no institutional
credentials, and a fresh database and role set. Bind runner-visible
connections to loopback and restrict the service network to the job.
Review a CI-specific driver for cluster creation, exact target and storage
verification, credential masking, restart and restore before adopting an
external service dependency. Preserve the same constraints, timeout,
audit and recovery matrix. Hosted execution requires separate approval.

## Run on 25 November 2026

The authorized fresh PostgreSQL 17.12 loopback instance passed checks
1?30. The HTTP harness then failed SCRAM client setup because it indexed
the generated passwords by username while the runner supplied them by
role. No HTTP request ran. The correction uses the role consistently and
rejects a missing credential before constructing the client. An offline
check covered all three roles and the missing-password case. The cluster
and its temporary files were removed. The remaining live cases required
another authorized fresh run.

### G1-I3S-R1 fresh run on 25 November 2026

The separately authorized rerun started from case 1 on one new PostgreSQL
17.12 instance. All 44 passed in that execution. The owner, runtime and
auditor role mappings worked and the test-only API ran with the actual
Prisma adapter. The server listened only on IPv4 loopback with SCRAM.
The runner exited 0, and a separate post-run check found no listener or
temporary cluster directory.

The statement response took 1,524 ms and transaction acquisition
expired in 502 ms. For the 2,000 ms interactive transaction budget, a
follow-up query after a deliberate pause reported an expired transaction
at 2,263 ms elapsed. The observations measure the corresponding probes.
All 13 original cases left incomplete by G1-I3S and the new deadline
case passed.

|   # | Case                                                                                                        | Original G1-I3S run                   | Fresh G1-I3S-R1 run |
| --: | ----------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------- |
|   1 | baseline bootstrap from accepted schema                                                                     | PASS                                  | PASS                |
|   2 | candidate DDL delta committed                                                                               | PASS                                  | PASS                |
|   3 | Prisma-managed schema matches live disposable catalog                                                       | PASS                                  | PASS                |
|   4 | default-disabled release                                                                                    | PASS                                  | PASS                |
|   5 | issuer/subject unique                                                                                       | PASS                                  | PASS                |
|   6 | cross-organization identity link                                                                            | PASS                                  | PASS                |
|   7 | cross-organization role grant                                                                               | PASS                                  | PASS                |
|   8 | cross-organization unit membership                                                                          | PASS                                  | PASS                |
|   9 | cross-organization location membership                                                                      | PASS                                  | PASS                |
|  10 | grant without exact unit-to-location membership                                                             | PASS                                  | PASS                |
|  11 | grant without existing user-role pair                                                                       | PASS                                  | PASS                |
|  12 | invalid grant window                                                                                        | PASS                                  | PASS                |
|  13 | incomplete grant revocation                                                                                 | PASS                                  | PASS                |
|  14 | immutable link target                                                                                       | PASS                                  | PASS                |
|  15 | immutable link subject                                                                                      | PASS                                  | PASS                |
|  16 | identity delete protected                                                                                   | PASS                                  | PASS                |
|  17 | identity truncate protected                                                                                 | PASS                                  | PASS                |
|  18 | release rejects incomplete activation                                                                       | PASS                                  | PASS                |
|  19 | release rejects wrong scope                                                                                 | PASS                                  | PASS                |
|  20 | release rejects production test state                                                                       | PASS                                  | PASS                |
|  21 | audit rejects allow without internal scope                                                                  | PASS                                  | PASS                |
|  22 | runtime insert and separate auditor read                                                                    | PASS                                  | PASS                |
|  23 | audit trigger and runtime privilege UPDATE                                                                  | PASS                                  | PASS                |
|  24 | audit trigger and runtime privilege DELETE                                                                  | PASS                                  | PASS                |
|  25 | audit trigger and runtime privilege TRUNCATE                                                                | PASS                                  | PASS                |
|  26 | forbid audit read                                                                                           | PASS                                  | PASS                |
|  27 | forbid identity email read                                                                                  | PASS                                  | PASS                |
|  28 | forbid grant mutation                                                                                       | PASS                                  | PASS                |
|  29 | forbid release mutation                                                                                     | PASS                                  | PASS                |
|  30 | forbid audit truncate by auditor                                                                            | PASS                                  | PASS                |
|  31 | Non-UTC server timestamp decoding                                                                           | NOT RUN                               | PASS                |
|  32 | generated Prisma client, runtime permissions, HTTP release gate and committed audit visible before response | BLOCKED by harness credential handoff | PASS                |
|  33 | server-side statement timeout under actual lock contention                                                  | NOT RUN                               | PASS (1,524 ms)     |
|  34 | transaction acquisition times out on the exhausted single-connection pool                                   | NOT RUN                               | PASS (502 ms)       |
|  35 | deferred allow-audit commit failure withholds profile and rolls back audit                                  | NOT RUN                               | PASS                |
|  36 | audit INSERT outage sends no profile, preserves invalid-identity denial                                     | NOT RUN                               | PASS                |
|  37 | actual repeatable-read revocation race and same-token next-request denial                                   | NOT RUN                               | PASS                |
|  38 | release disable is visible on next request                                                                  | NOT RUN                               | PASS                |
|  39 | runtime schema privilege withdrawal denies reads on the already-open pool                                   | NOT RUN                               | PASS                |
|  40 | recorded identity revocation cannot be cleared                                                              | NOT RUN                               | PASS                |
|  41 | restart preserves revoked identity, active grant, disabled release and exact audit set                      | NOT RUN                               | PASS                |
|  42 | custom backup and restore preserve data, audit and append-only trigger in a sibling disposable database     | NOT RUN                               | PASS                |
|  43 | runtime connection revoked after disablement                                                                | NOT RUN                               | PASS                |
|  44 | Overall interactive transaction deadline                                                                    | NOT RUN                               | PASS (2,263 ms)     |
