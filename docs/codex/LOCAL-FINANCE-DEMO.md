# Local synthetic finance demonstration

**Status:** Local management demonstration only. Not a production release.
Synthetic data and identities only. Loopback only.

## Safety boundary

- Dedicated database `hsf_demo` in `.local-demo/pgdata` on `127.0.0.1:55432`.
- Demo API on `127.0.0.1:4600`; management UI on `127.0.0.1:3000`.
- The demo API refuses to start unless `HSF_DEMO_MODE=local-synthetic` and
  `NODE_ENV=test`.
- Web workbench routes return 404 unless the exact explicit demo guard is met:
  `HSF_DEMO_MODE=local-synthetic`, a 256-bit bridge secret, and an HTTP API URL
  whose host is exactly `127.0.0.1` with an explicit port.
- The API reuses the accepted R5 durable session, completion credential, proof
  freshness, exact-scope grant, independent release and audit boundary.
- The finance runtime has function-only database privilege; no table `SELECT`.
- Reset refuses to run unless the demo cluster marker and `demo_meta` database
  marker identify the synthetic database.

## Recoverable checkpoint

Before this navigation work a local checkpoint was created at
`.local-demo/checkpoints/20261210-104054/` (source archive, binary diff and a
`pg_dump` of `hsf_demo`). The demo database is never reset by the navigation
workflow.

### Finance demo schema version 4

The next authorized provisioning run applies the reviewed finance SQL and
read functions to version 3, retaining existing records and idempotency keys.
Keep a verified pre-upgrade checkpoint for rollback. Validation used an isolated
version 3 database populated with synthetic postings and reversals. No persistent
demo upgrade was performed during release acceptance.

## Role-based navigation

- Navigation is derived on the server from the selected synthetic identity and
  scope. Each item requires a capability reported by the accepted finance guard;
  absent capabilities are not rendered.
- The released menu is Finance Dashboard, Requisitions & approvals and Cashbook.
  A requester sees requisitions only; the finance verifier sees all three; the
  unauthorized identity sees none and receives a fail-closed workbench.
- The sidebar collapses to a compact rail, groups are collapsible, the global
  search lists authorized routes only, and breadcrumbs and quick actions follow
  the same capability filter.
- The header shows the current synthetic identity, role and scope. Identity and
  scope switching remains a synthetic demonstration control and never
  authenticates the ordinary application.
- `/development/blueprint` preserves the complete managed-route catalogue as a
  development reference. Unreleased blueprint paths return 404 and are never
  part of operational navigation.
- `/sign-in` is the HSF-branded Google-only institutional entry. It remains
  inert until hosted authentication is configured and approved.

## Commands

Start (first run initializes the cluster, applies the accepted baseline and
reviewed SQL deltas, seeds synthetic fixtures, builds the isolated API):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\demo\start-demo.ps1
```

If frontend route files changed and a workbench sub-route unexpectedly returns
404, start with a fresh Next.js demo cache:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\demo\start-demo.ps1 -Fresh
```

Stop the owned API, web and PostgreSQL processes:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\demo\stop-demo.ps1
```

Safely reset synthetic data and re-seed:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\demo\reset-demo.ps1
```

Reset and start again in one command:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\demo\reset-demo.ps1 -Start
```

Verify the running workflow, authorization denials, database counts and
server-rendered totals against a freshly reset database:

```powershell
node scripts\demo\verify-demo.mjs
```

## Synthetic identities

Select an identity and operational scope on any workbench page.

| Identity                        | Purpose                                     |
| ------------------------------- | ------------------------------------------- |
| Synthetic Requester             | Create/submit requisitions, submit expenses |
| Synthetic Coordinator           | Independent review                          |
| Synthetic Approver              | Budget and authority approval               |
| Synthetic Cashier               | Advance disbursement                        |
| Synthetic Finance Verifier      | Expense verification, cashbook, dashboard   |
| Synthetic Voucher Poster        | Voucher posting and controlled reversal     |
| Synthetic Unauthorized Identity | Authenticated but no finance scope grant    |

All identities hold exact-scope grants for COM Head Office, E4BL Hazaribagh and
A2PHC Bogura. The unauthorized identity holds none.

## Mandatory A2PHC Bogura walkthrough

1. Requester: create a BDT 10,000 requisition and submit it.
2. Coordinator: review it.
3. Approver: approve it.
4. Cashier: record the BDT 10,000 advance.
5. Requester: submit a BDT 8,500 expense with a synthetic evidence reference.
6. Finance Verifier: verify the expense.
7. Voucher Poster: approve and post the voucher.
8. Finance Verifier: open the cashbook and dashboard.

Expected persisted results:

- Disbursed: BDT 10,000.00
- Recognized expense: BDT 8,500.00
- Outstanding advance: BDT 1,500.00
- Net cash outflow: BDT 10,000.00 (not BDT 18,500.00)

Self-approval is denied by the backend even when the identity holds the relevant
permission. A duplicate post request does not create a second voucher or a second
cash movement.

## Verified evidence (10 December 2026)

- Running-stack navigation and authorization checks: 39 PASS / 0 FAIL,
  including per-role menus, default-deny outsider, scope re-derivation,
  capability-gated aliases, 404 for unreleased blueprint routes, the blueprint
  development reference, the Google-only sign-in page, anonymous API denial and
  the persisted totals.
- Web unit tests: 65 PASS / 0 FAIL (17 new navigation, blueprint and sign-in
  configuration tests).
- Workspace gates: structure, sensitive-file guard, formatting, lint, typecheck,
  all 12 `test:run` tasks (332 tests) and the production build pass.
- Preserved disposable acceptance suites: finance 33 PASS / 0 FAIL; P1-R
  70 PASS / 0 FAIL. Each used its own temporary PostgreSQL 17.12 cluster.
- Ordinary production build probe: the workbench, finance alias and blueprint
  reference return 404; `/dashboard` redirects to `/sign-in`; `/sign-in` renders
  with the Google action disabled.
- `node scripts/demo/verify-demo.mjs` was **not** run for this revision because
  it requires a freshly reset database and the existing synthetic records must
  be preserved.

## Limitations

- Browser automation tooling is not installed. A real click-through was not
  executed. The loopback credential exchange, finance guard, workflow, database
  persistence and server-rendered pages were verified over HTTP instead.
- Hosted Google OAuth enrollment and Supabase/Netlify configuration were not
  changed or accepted. The sign-in action remains inactive in this environment.
- No real HSF identity, approval authority, threshold, chart of accounts, hosted
  release or production finance policy is established.
- No commit, push or deployment is part of this demonstration.
