/**
 * Verify the running local synthetic finance demonstration end to end through
 * the loopback API (the same credential/guard path the Next.js server uses) and
 * the database, then check that the rendered workbench pages read the persisted
 * totals.
 *
 * Run only against a freshly reset demo database. The script refuses to start if
 * A2PHC Bogura already contains requisitions, so the mandatory expected totals
 * remain exact.
 *
 * Usage: node scripts/demo/verify-demo.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const demoDir = process.env.HSF_DEMO_DIR ?? join(root, ".local-demo");
const secrets = Object.fromEntries(
  readFileSync(join(demoDir, "demo.env"), "utf8")
    .split(/\r?\n/)
    .filter((line) => line.includes("="))
    .map((line) => {
      const index = line.indexOf("=");
      return [line.slice(0, index), line.slice(index + 1)];
    }),
);

const fixtures = await import(
  pathToFileURL(join(root, "packages/database/dist/demo-fixtures.js")).href
);
const { DEMO_AREAS, DEMO_ORGANIZATION_ID } = fixtures;
const area = (key) => DEMO_AREAS.find((entry) => entry.key === key);
const a2phc = area("a2phc");
const e4bl = area("e4bl");

const apiBase = process.env.HSF_DEMO_API_URL ?? "http://127.0.0.1:4600";
const webBase = process.env.HSF_DEMO_WEB_URL ?? "http://127.0.0.1:3000";
const bridge = secrets.HSF_DEMO_BRIDGE_SECRET;
if (!bridge) throw new Error("HSF_DEMO_BRIDGE_SECRET missing from demo.env");

const requireDatabase = createRequire(pathToFileURL(join(root, "packages/database/package.json")));
const { Client } = requireDatabase("pg");

let passed = 0;
let failed = 0;
const check = (condition, label, detail = "") => {
  if (condition) {
    passed += 1;
    console.log("PASS " + label);
  } else {
    failed += 1;
    console.log("FAIL " + label + (detail ? " — " + detail : ""));
  }
};

async function credentials(actor) {
  const response = await fetch(apiBase + "/api/v1/demo/credentials/" + encodeURIComponent(actor), {
    headers: { "x-demo-bridge": bridge },
  });
  if (!response.ok) throw new Error("Credential exchange failed for " + actor);
  return response.json();
}

async function call(actor, areaKey, path, init = {}) {
  const material = await credentials(actor);
  const method = init.method ?? "GET";
  const headers = {
    authorization: material.authorization,
    "x-hsf-session-proof": method === "POST" ? material.activityProof : material.readProof,
  };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(apiBase + "/api/v1/pilot/finance/" + areaKey + path, {
    method,
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

const post = (actor, areaKey, path, body) => call(actor, areaKey, path, { method: "POST", body });
const key = (prefix) => prefix + "-" + Math.random().toString(36).slice(2, 12);

async function main() {
  const health = await fetch(apiBase + "/api/v1/demo/health", {
    headers: { "x-demo-bridge": bridge },
  });
  check(health.status === 200, "demo API health is available");

  const before = await call("requester", "a2phc", "/requisitions");
  if (before.status !== 200 || before.body.rows.length !== 0) {
    console.log(
      "A2PHC Bogura is not empty. Run reset-demo.ps1 before repeating the mandatory demonstration.",
    );
    process.exitCode = 2;
    return;
  }

  check(
    (
      await post("outsider", "a2phc", "/requisitions", {
        reference: "OUT-1",
        purpose: "Unauthorized",
        amount: "1.00",
        idempotencyKey: key("outsider"),
      })
    ).status === 403,
    "identity without a scope grant is denied (403)",
  );

  const created = await post("requester", "a2phc", "/requisitions", {
    reference: "A2PHC-DEMO-1000",
    purpose: "Synthetic Bogura camp supplies",
    amount: "10000.00",
    idempotencyKey: key("create"),
  });
  check(created.status === 201, "requester creates the BDT 10,000 requisition");
  const id = created.body?.requisitionId;
  assert.ok(id, "requisition id missing");

  check(
    (
      await post("requester", "a2phc", `/requisitions/${id}/submit`, {
        idempotencyKey: key("submit"),
      })
    ).status === 200,
    "requester submits the requisition",
  );
  check(
    (await post("requester", "a2phc", `/requisitions/${id}/review`, { idempotencyKey: key("r") }))
      .status === 403,
    "requester cannot review its own requisition",
  );
  check(
    (await post("requester", "a2phc", `/requisitions/${id}/approve`, { idempotencyKey: key("a") }))
      .status === 403,
    "requester cannot approve its own requisition",
  );
  check(
    (
      await post("coordinator", "a2phc", `/requisitions/${id}/review`, {
        idempotencyKey: key("review"),
      })
    ).status === 200,
    "coordinator reviews the requisition",
  );
  check(
    (
      await post("approver", "a2phc", `/requisitions/${id}/approve`, {
        idempotencyKey: key("approve"),
      })
    ).status === 200,
    "independent approver approves the requisition",
  );
  check(
    (await post("cashier", "a2phc", `/requisitions/${id}/pay`, { idempotencyKey: key("pay") }))
      .status === 200,
    "cashier records the BDT 10,000 advance",
  );
  check(
    (
      await post("requester", "a2phc", `/requisitions/${id}/expense`, {
        idempotencyKey: key("over"),
        amount: "12000.00",
        evidence: "synthetic://over",
      })
    ).status === 403,
    "expense above the advance is rejected",
  );
  check(
    (
      await post("requester", "a2phc", `/requisitions/${id}/expense`, {
        idempotencyKey: key("expense"),
        amount: "8500.00",
        evidence: "synthetic://bogura/camp-receipt-1000",
      })
    ).status === 200,
    "requester submits the BDT 8,500 expense",
  );
  check(
    (await post("requester", "a2phc", `/requisitions/${id}/verify`, { idempotencyKey: key("v") }))
      .status === 403,
    "requester cannot verify its own expense",
  );
  check(
    (
      await post("finance", "a2phc", `/requisitions/${id}/verify`, {
        idempotencyKey: key("verify"),
      })
    ).status === 200,
    "finance verifies the expense",
  );
  check(
    (await post("requester", "a2phc", `/requisitions/${id}/post`, { idempotencyKey: key("p") }))
      .status === 403,
    "requester cannot post the voucher",
  );
  const postKey = key("post");
  check(
    (await post("poster", "a2phc", `/requisitions/${id}/post`, { idempotencyKey: postKey }))
      .status === 200,
    "poster posts the voucher",
  );
  check(
    (await post("poster", "a2phc", `/requisitions/${id}/post`, { idempotencyKey: postKey }))
      .status === 200,
    "an identical post replay is idempotent",
  );
  check(
    (
      await post("poster", "a2phc", `/requisitions/${id}/post`, {
        idempotencyKey: key("post-other"),
      })
    ).status === 403,
    "an unrelated new key cannot replay the completed posting",
  );

  const dashboard = await call("finance", "a2phc", "/dashboard");
  const totals = dashboard.body?.totals;
  check(
    dashboard.status === 200 &&
      Number(totals?.requisitionAmount) === 10000 &&
      Number(totals?.advancePaid) === 10000 &&
      Number(totals?.verifiedExpense) === 8500 &&
      Number(totals?.outstandingAdvance) === 1500 &&
      Number(totals?.netCashOutflow) === 10000,
    "dashboard totals are 10000 / 10000 / 8500 / 1500 / 10000",
    JSON.stringify(totals),
  );

  const cashbook = await call("finance", "a2phc", "/cashbook");
  const row = cashbook.body?.rows?.[0];
  check(
    cashbook.status === 200 &&
      Number(row?.cashOut) === 10000 &&
      Number(row?.cashIn) === 0 &&
      Number(row?.expenseTotal) === 8500 &&
      Number(row?.outstanding) === 1500,
    "cashbook shows one 10000 advance, no second cash payment",
    JSON.stringify(row),
  );

  const movements = await call("finance", "a2phc", "/cashbook/movements");
  check(
    movements.status === 200 &&
      movements.body.rows.length === 1 &&
      Number(movements.body.rows[0].payment) === 10000 &&
      Number(movements.body.rows[0].receipt) === 0,
    "cashbook has exactly one cash movement (the advance)",
    JSON.stringify(movements.body?.rows),
  );

  const detail = await call("requester", "a2phc", "/detail/" + id);
  check(
    detail.status === 200 &&
      detail.body?.detail?.status === "POSTED" &&
      Number(detail.body?.detail?.voucherAmount) === 8500 &&
      Number(detail.body?.detail?.outstanding) === 1500,
    "requisition detail returns the persisted posting and outstanding advance",
    JSON.stringify(detail.body?.detail ?? detail.body),
  );
  const history = await call("requester", "a2phc", `/requisitions/${id}/history`);
  check(
    history.status === 200 && history.body.rows.length >= 7,
    "requisition history returns the committed workflow events",
  );

  const journal = await call("requester", "a2phc", `/requisitions/${id}/journal`);
  const journalRows = journal.status === 200 ? journal.body.rows : [];
  const journalDebit = journalRows.reduce((sum, row) => sum + Number(row.debit), 0);
  const journalCredit = journalRows.reduce((sum, row) => sum + Number(row.credit), 0);
  check(
    journal.status === 200 &&
      journalRows.length === 4 &&
      Math.abs(journalDebit - journalCredit) < 0.005 &&
      Math.abs(journalDebit - 18500) < 0.005,
    "journal returns two balanced entries (advance and expense)",
    JSON.stringify(journalRows),
  );

  const detailHtml = await fetch(webBase + "/finance/workbench/requisitions/" + id, {
    headers: { Cookie: "hsf_demo_actor=requester; hsf_demo_area=a2phc" },
  }).then((response) => response.text());
  check(
    detailHtml.includes("A2PHC-DEMO-1000") &&
      detailHtml.includes("Transaction history") &&
      detailHtml.includes("Posted journal entries") &&
      detailHtml.includes("Balanced") &&
      detailHtml.includes("BDT 8,500.00"),
    "requisition detail page renders the persisted record, journal and audit history",
  );

  const capabilities = await call("requester", "a2phc", "/capabilities");
  check(
    capabilities.status === 200 &&
      capabilities.body.capabilities.canCreate === true &&
      capabilities.body.capabilities.canVerify === false &&
      capabilities.body.capabilities.canDashboard === false,
    "capabilities reflect the requester's exact-scope grants",
  );
  check(
    (await call("outsider", "a2phc", "/dashboard")).status === 403,
    "identity without a grant cannot read the dashboard",
  );

  // Shared engine in a second authorized scope, plus a self-approval denial.
  const e4blReq = await post("coordinator", "e4bl", "/requisitions", {
    reference: "E4BL-SELF-1",
    purpose: "Self-approval denial probe",
    amount: "500.00",
    idempotencyKey: key("e4bl-create"),
  });
  check(e4blReq.status === 201, "coordinator can create in the E4BL Hazaribagh scope");
  const e4blId = e4blReq.body?.requisitionId;
  await post("coordinator", "e4bl", `/requisitions/${e4blId}/submit`, {
    idempotencyKey: key("e4bl-submit"),
  });
  check(
    (
      await post("coordinator", "e4bl", `/requisitions/${e4blId}/review`, {
        idempotencyKey: key("e4bl-review"),
      })
    ).status === 403,
    "coordinator cannot review its own E4BL requisition",
  );

  const db = new Client({
    host: "127.0.0.1",
    port: Number(process.env.HSF_DEMO_DB_PORT ?? 55432),
    database: process.env.HSF_DEMO_DB_NAME ?? "hsf_demo",
    user: process.env.HSF_DEMO_OWNER ?? "hsf_demo_owner",
    password: secrets.HSF_DEMO_OWNER_PASSWORD,
    ssl: false,
  });
  await db.connect();
  try {
    const counts = await db.query(
      `SELECT
        (SELECT count(*)::int FROM fin_requisitions WHERE organization_id=$1 AND unit_id=$2 AND location_id=$3) AS requisitions,
        (SELECT count(*)::int FROM fin_vouchers v JOIN fin_requisitions r ON r.id=v.requisition_id
          WHERE r.organization_id=$1 AND r.unit_id=$2 AND r.location_id=$3) AS vouchers,
        (SELECT count(*)::int FROM fin_journal_entries e JOIN fin_requisitions r ON r.id=e.requisition_id
          WHERE r.organization_id=$1 AND r.unit_id=$2 AND r.location_id=$3 AND e.kind='ADVANCE') AS advances,
        (SELECT count(*)::int FROM fin_journal_entries e JOIN fin_requisitions r ON r.id=e.requisition_id
          WHERE r.organization_id=$1 AND r.unit_id=$2 AND r.location_id=$3 AND e.kind='EXPENSE') AS expenses,
        (SELECT count(*)::int FROM fin_journal_lines l JOIN fin_journal_entries e ON e.id=l.entry_id
          JOIN fin_requisitions r ON r.id=e.requisition_id
          WHERE r.organization_id=$1 AND r.unit_id=$2 AND r.location_id=$3
            AND l.account_code='CASH-1000' AND l.credit > 0) AS cash_credits,
        (SELECT count(*)::int FROM fin_audits WHERE requisition_id=$4 AND decision='DENY') AS denials,
        (SELECT status::text FROM fin_requisitions WHERE id=$4) AS status`,
      [DEMO_ORGANIZATION_ID, a2phc.unitId, a2phc.locationId, id],
    );
    const value = counts.rows[0];
    check(
      value.requisitions === 1 && value.vouchers === 1,
      "database holds one requisition and one voucher",
    );
    check(
      value.advances === 1 && value.expenses === 1,
      "database holds one advance and one expense entry",
    );
    check(
      value.cash_credits === 1,
      "database holds exactly one cash credit (no duplicate outflow)",
    );
    check(value.status === "POSTED", "requisition status is POSTED in PostgreSQL");
    check(value.denials >= 3, "denied attempts are committed to the audit table");
  } finally {
    await db.end();
  }

  const html = await fetch(webBase + "/finance/workbench", {
    headers: { Cookie: "hsf_demo_actor=finance; hsf_demo_area=a2phc" },
  }).then((response) => response.text());
  check(html.includes("LOCAL SYNTHETIC DEMO"), "workbench page labels the local synthetic demo");
  check(html.includes("BDT 10,000.00"), "workbench page shows the persisted BDT 10,000 amount");
  check(html.includes("BDT 8,500.00"), "workbench page shows the persisted BDT 8,500 expense");
  check(
    html.includes("BDT 1,500.00"),
    "workbench page shows the persisted BDT 1,500 outstanding advance",
  );
  check(html.includes("BDT 10,000.00"), "dashboard net cash movement renders from the database");

  const refreshed = await fetch(webBase + "/finance/workbench", {
    headers: { Cookie: "hsf_demo_actor=finance; hsf_demo_area=a2phc" },
  }).then((response) => response.text());
  check(
    refreshed.includes("BDT 10,000.00") && refreshed.includes("BDT 1,500.00"),
    "a browser refresh reads the same persisted totals (server-rendered)",
  );

  const cashbookHtml = await fetch(webBase + "/finance/workbench/cashbook", {
    headers: { Cookie: "hsf_demo_actor=finance; hsf_demo_area=a2phc" },
  }).then((response) => response.text());
  check(
    cashbookHtml.includes("Running balance") && cashbookHtml.includes("BDT 10,000.00"),
    "cashbook page renders the persisted cash movement and running balance",
  );

  console.log("\nRESULT " + passed + " PASS " + failed + " FAIL");
  if (failed > 0) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error("FAIL " + (error instanceof Error ? error.stack : String(error)));
  process.exitCode = 1;
}
