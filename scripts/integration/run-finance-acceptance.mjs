/**
 * Finance MVP acceptance: synthetic financial engine on disposable PostgreSQL.
 *
 * Applies the accepted baseline, the four P1-R deltas and the finance delta,
 * then drives the isolated finance API through the full workflow and the
 * critical failures. A2PHC Bogura: requisition 10000, advance 10000, verified
 * expense 8500, outstanding 1500, net cash outflow 10000 (not 18500).
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { createServer } from "node:net";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createSessionTrust, sessionProofHeader } from "../../packages/auth/dist/session-trust.js";
import { createFinanceEngine } from "../../packages/database/dist/finance-engine.js";
import { SyntheticFinanceModule } from "../../apps/api/dist/modules/pilot/finance.module.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
process.env.NODE_ENV = "test";
const bin = process.env.HSF_PG_BIN;
if (!bin) throw new Error("Set HSF_PG_BIN to a verified PostgreSQL 17.12 bin directory");
const exe = (name) => join(bin, name + (process.platform === "win32" ? ".exe" : ""));
assert.match(execFileSync(exe("postgres"), ["--version"], { encoding: "utf8" }), /\b17\.12\b/);

const dbRequire = createRequire(pathToFileURL(join(root, "packages/database/package.json")));
const apiRequire = createRequire(pathToFileURL(join(root, "apps/api/package.json")));
const { Client } = dbRequire("pg");
const { PrismaPg } = dbRequire("@prisma/adapter-pg");
const { PrismaClient } = await import(
  pathToFileURL(join(root, "packages/database/dist/generated/client.js")).href
);
apiRequire("reflect-metadata");
const { NestFactory } = apiRequire("@nestjs/core");

const HOST = "127.0.0.1";
const environment = "isolated-test";
const pass = randomBytes(24).toString("base64url");
const label = randomBytes(6).toString("hex");
const owner = "fin_owner_" + label;
const apiRuntime = "fin_api_" + label;
const webRuntime = "fin_web_" + label;
const database = "fin_" + label;
const clusterName = "fin_" + label;
const work = mkdtempSync(join(tmpdir(), "hsf-fin-"));
const data = join(work, "cluster");
let server;
let passed = 0;
let failed = 0;
const ok = (t) => {
  passed += 1;
  console.log("PASS " + t);
};
const no = (t) => {
  failed += 1;
  console.log("FAIL " + t);
};
const review = (c, t) => (c ? ok(t) : no(t));
// Synchronization primitive: waits until a real backend is blocked on a lock,
// rather than assuming a fixed delay proves contention.
const waitForBlockedBackend = async (observer, blocker, timeoutMs = 8000) => {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const result = await observer.query(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = $1 AND usename = $2 AND wait_event_type = 'Lock' AND $3 = ANY(pg_blocking_pids(pid))`,
      [database, apiRuntime, blocker],
    );
    if (result.rows[0].n > 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
};
const freePort = () =>
  new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, HOST, () => {
      const p = probe.address().port;
      probe.close(() => done(p));
    });
  });

const REVIEWED = {
  "docs/codex/COM-PROFILE-MIGRATION-PROPOSAL.md":
    "fe2c1e6379f5b9f4df664bcb35a9c7a998fdc76e11ce71c0727cd84e38010a60",
  "docs/codex/ERP-SESSION-MIGRATION-PROPOSAL.md":
    "a44225a1515e7a0b6471c10431d673a60dd00ab969f6ba28c4203b9d04af7e96",
  "docs/codex/COM-ENVIRONMENT-AND-FLOW-MIGRATION-PROPOSAL.md":
    "bcd5bee21e24cdbcb070044855b604b46e73fbbc5b153c686da8a698f1e74342",
  "docs/codex/P1-R-SCOPED-GRANT-MIGRATION-PROPOSAL.md":
    "048b8c42ba478f18b4a9fe099dd324323e9f74b1832ca9e4e8f007f1a34176af",
  "docs/codex/FINANCE-MVP-MIGRATION-PROPOSAL.md":
    "ee02578354f5d575631465fc935a895f136da29a6aad85e64f319b586dcb3bcb",
  "docs/codex/FINANCE-DEMO-READ-PROPOSAL.md":
    "863940293520bc304e0700eba16abb1d1e563504d2c6668599f1c58f2e17928d",
};
function reviewed(relative) {
  const text = readFileSync(join(root, relative), "utf8");
  const fence = [...text.matchAll(/^```sql\n([\s\S]*?)^```\s*$/gm)][0];
  assert.ok(fence, "Missing SQL fence in " + relative);
  const digest = createHash("sha256").update(fence[1], "utf8").digest("hex");
  assert.equal(digest, REVIEWED[relative], "Reviewed SQL drifted: " + relative + " = " + digest);
  return fence[1];
}
function baseline() {
  const schema = join(work, "baseline.prisma");
  const output = join(work, "bootstrap.sql");
  const source = execFileSync(
    "git",
    ["show", "c8d610f7409bb876168d3ab784cba8fbdfdb42e0:packages/database/prisma/schema.prisma"],
    { encoding: "utf8", cwd: root },
  );
  writeFileSync(schema, source.endsWith("\n") ? source : source + "\n", "utf8");
  execFileSync(
    process.execPath,
    [
      join(root, "packages/database/node_modules/prisma/build/index.js"),
      "migrate",
      "diff",
      "--config",
      join(root, "packages/database/prisma.config.ts"),
      "--from-empty",
      "--to-schema",
      schema,
      "--script",
      "-o",
      output,
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        DATABASE_URL: "postgresql://placeholder:placeholder@127.0.0.1:1/placeholder",
        CHECKPOINT_DISABLE: "1",
      },
    },
  );
  return readFileSync(output, "utf8");
}

const id = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const org = id(1);
const units = { com: id(2), e4bl: id(3), a2phc: id(4) };
const locations = { com: id(5), e4bl: id(6), a2phc: id(7) };
const projects = { e4bl: id(8), a2phc: id(9), extra: id(10) };
const extraUnit = id(11);
const extraLocation = id(12);
const issuer = "https://synthetic-fin.invalid/auth/v1";
const people = {
  admin: id(21),
  requester: id(22),
  coordinator: id(23),
  approver: id(24),
  cashier: id(25),
  finance: id(26),
  poster: id(27),
  outsider: id(28),
  dual: id(29),
  cashier2: id(30),
  poster2: id(31),
};
const subject = (n) => id(120 + n);
const perms = {
  create: id(40),
  submit: id(41),
  review: id(42),
  approve: id(43),
  disburse: id(44),
  expense: id(45),
  verify: id(46),
  post: id(47),
  reverse: id(48),
  read: id(49),
  cashbook: id(50),
  dashboard: id(51),
};
const roles = {
  requester: id(60),
  coordinator: id(61),
  approver: id(62),
  cashier: id(63),
  finance: id(64),
  poster: id(65),
  outsider: id(66),
  dual: id(67),
};

async function mintSession(connect, entry) {
  const web = connect(database, webRuntime);
  const api = connect(database, apiRuntime);
  await web.connect();
  await api.connect();
  const flowId = randomUUID();
  const context = randomBytes(32).toString("hex");
  const browser = randomBytes(32).toString("hex");
  const completion = createHash("sha256").update(randomBytes(32).toString("hex")).digest("hex");
  const callback = "https://api.synthetic-fin.invalid/auth/com/callback";
  const expires = new Date(Date.now() + 120_000).toISOString();
  const provider = randomUUID();
  try {
    assert.equal(
      (
        await web.query(
          "SELECT hsf_create_com_flow($1,$2,'callback',$3,$4,$5,$6::timestamptz,NULL,NULL,NULL) AS ok",
          [environment, flowId, callback, context, browser, expires],
        )
      ).rows[0].ok,
      true,
    );
    await web.query("SELECT hsf_consume_com_flow($1,$2,'callback',$3,$4,$5)", [
      environment,
      flowId,
      callback,
      context,
      browser,
    ]);
    assert.equal(
      (
        await web.query(
          "SELECT hsf_create_com_flow($1,$2,'mfa',$3,$4,$5,$6::timestamptz,$7,$8::uuid,$9::uuid) AS ok",
          [
            environment,
            flowId,
            callback,
            context,
            browser,
            expires,
            issuer,
            entry.subject,
            provider,
          ],
        )
      ).rows[0].ok,
      true,
    );
    const consumed = await web.query("SELECT * FROM hsf_consume_com_flow($1,$2,'mfa',$3,$4,$5)", [
      environment,
      flowId,
      callback,
      context,
      browser,
    ]);
    const deadlineMs = Number(consumed.rows[0].expiresMs);
    await api.query("BEGIN");
    try {
      await api.query(
        `INSERT INTO com_profile_audits
        (id,"timestamp",action,decision,reason,correlation_id,actor_id,organization_id,unit_id,location_id,event_kind)
        VALUES (gen_random_uuid(),clock_timestamp(),'administration.organization.view','ALLOW','AUTHORIZED',$1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,'CANDIDATE_ISSUED')`,
        [flowId, entry.user, org, units.com, locations.com],
      );
      assert.equal(
        (
          await api.query(
            "SELECT hsf_issue_com_erp_session($1,$2::uuid,$3,$4,$5::uuid,$6::uuid,$7::uuid,$8::bigint,$9::bigint,$10,$11) AS ok",
            [
              environment,
              randomUUID(),
              issuer,
              entry.subject,
              provider,
              org,
              flowId,
              Date.now(),
              deadlineMs,
              browser,
              completion,
            ],
          )
        ).rows[0].ok,
        true,
      );
      await api.query("COMMIT");
    } catch (e) {
      await api.query("ROLLBACK");
      throw e;
    }
    return { provider, browser, completion };
  } finally {
    await web.end();
    await api.end();
  }
}

async function main() {
  const port = await freePort();
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "pw"), pass + "\n", "ascii");
  execFileSync(
    exe("initdb"),
    [
      "-D",
      data,
      "--username=" + owner,
      "--pwfile=" + join(work, "pw"),
      "--auth=scram-sha-256",
      "--encoding=UTF8",
      "--locale=C",
      "--no-instructions",
    ],
    { stdio: "pipe" },
  );
  writeFileSync(join(data, "pg_hba.conf"), "host all all 127.0.0.1/32 scram-sha-256\n", "ascii");
  writeFileSync(
    join(data, "postgresql.conf"),
    `listen_addresses='${HOST}'\nport=${port}\ncluster_name='${clusterName}'\ntimezone='Asia/Dhaka'\nssl=off\nlogging_collector=off\nlog_statement='none'\n`,
    "ascii",
  );
  const pgLog = join(work, "postgres.log");
  writeFileSync(pgLog, "");
  const logFd = openSync(pgLog, "a");
  server = spawn(exe("postgres"), ["-D", data], {
    stdio: ["ignore", logFd, logFd],
    windowsHide: true,
  });
  closeSync(logFd);
  const connect = (db, user) => {
    const client = new Client({ host: HOST, port, database: db, user, password: pass, ssl: false });
    client.on("error", () => {});
    return client;
  };
  let admin = null;
  let lastError;
  for (let i = 0; i < 150 && admin === null; i += 1) {
    const c = connect("postgres", owner);
    try {
      await c.connect();
      admin = c;
    } catch (e) {
      lastError = e;
      await new Promise((w) => setTimeout(w, 100));
    }
  }
  assert.ok(admin, "Disposable server did not start: " + (lastError?.message ?? ""));
  await admin.query(`CREATE DATABASE ${database}`);
  for (const role of [apiRuntime, webRuntime])
    await admin.query(
      `CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${pass}'`,
    );
  await admin.end();
  const db = connect(database, owner);
  await db.connect();

  await db.query(baseline());
  for (const f of [
    "docs/codex/COM-PROFILE-MIGRATION-PROPOSAL.md",
    "docs/codex/ERP-SESSION-MIGRATION-PROPOSAL.md",
    "docs/codex/COM-ENVIRONMENT-AND-FLOW-MIGRATION-PROPOSAL.md",
    "docs/codex/P1-R-SCOPED-GRANT-MIGRATION-PROPOSAL.md",
    "docs/codex/FINANCE-MVP-MIGRATION-PROPOSAL.md",
    "docs/codex/FINANCE-DEMO-READ-PROPOSAL.md",
  ])
    await db.query(reviewed(f));
  ok("baseline + four P1-R deltas + finance delta applied (hashes verified)");

  await db.query(
    `INSERT INTO com_environment_bindings(singleton,environment,database,api_role,web_role) VALUES (true,$1,$2,$3,$4)`,
    [environment, database, apiRuntime, webRuntime],
  );
  await db.query(`
REVOKE CONNECT, TEMP ON DATABASE ${database} FROM PUBLIC;
GRANT CONNECT ON DATABASE ${database} TO ${apiRuntime}, ${webRuntime};
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO ${apiRuntime}, ${webRuntime};
GRANT INSERT ON com_profile_audits TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_com_environment_matches(text,text) TO ${apiRuntime}, ${webRuntime};
GRANT EXECUTE ON FUNCTION hsf_com_api_enforced(text) TO ${apiRuntime}, ${webRuntime};
GRANT EXECUTE ON FUNCTION hsf_issue_com_erp_session(text,uuid,text,text,uuid,uuid,uuid,bigint,bigint,text,text) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_com_issued_until(text,uuid,text,text,uuid,bigint,bigint,text,text) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_use_com_completion(text,text,text,uuid,uuid,text,text) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_record_com_activity(text,text,text,uuid,uuid,bigint,text,text) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_revoke_erp_session(text,text,uuid) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_create_com_flow(text,text,text,text,text,text,timestamptz,text,uuid,uuid) TO ${webRuntime};
GRANT EXECUTE ON FUNCTION hsf_consume_com_flow(text,text,text,text,text,text) TO ${webRuntime};
GRANT EXECUTE ON FUNCTION hsf_fin_create(text,uuid,text,text,uuid,text,text,bigint,text,uuid,uuid,uuid,uuid,text,text,numeric) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_fin_submit(text,uuid,text,text,uuid,text,text,bigint,text,uuid) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_fin_review(text,uuid,text,text,uuid,text,text,bigint,text,uuid) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_fin_approve(text,uuid,text,text,uuid,text,text,bigint,text,uuid) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_fin_pay(text,uuid,text,text,uuid,text,text,bigint,text,uuid) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_fin_expense(text,uuid,text,text,uuid,text,text,bigint,text,uuid,numeric,text) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_fin_verify(text,uuid,text,text,uuid,text,text,bigint,text,uuid) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_fin_post(text,uuid,text,text,uuid,text,text,bigint,text,uuid) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_fin_reverse(text,uuid,text,text,uuid,text,text,bigint,text,uuid,text) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_fin_requisition(text,text,text,uuid,text,text,bigint,uuid) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_fin_cashbook(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_fin_dashboard(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_fin_list(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_fin_detail(text,text,text,uuid,text,text,bigint,uuid) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_fin_history(text,text,text,uuid,text,text,bigint,uuid) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_fin_journal(text,text,text,uuid,text,text,bigint,uuid) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_fin_capabilities(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_fin_cashbook_movements(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_fin_recheck(text,text,text,uuid,uuid,text,text,bigint) TO ${apiRuntime};
`);
  const priv = await db.query(
    `SELECT has_table_privilege($1,'fin_requisitions','SELECT') AS t, has_function_privilege($1,'hsf_fin_create(text,uuid,text,text,uuid,text,text,bigint,text,uuid,uuid,uuid,uuid,text,text,numeric)','EXECUTE') AS f`,
    [apiRuntime],
  );
  review(
    priv.rows[0].t === false && priv.rows[0].f === true,
    "finance runtime has function-only privilege (no table select)",
  );

  await db.query(`
INSERT INTO organizations (id,legal_name,short_name,updated_at) VALUES ('${org}','Synthetic Finance','FIN',now());
INSERT INTO projects (id,organization_id,code,name,updated_at) VALUES
 ('${projects.e4bl}','${org}','E4BL','Education for Better Life',now()),
 ('${projects.a2phc}','${org}','A2PHC','Access to Primary Healthcare',now());
INSERT INTO locations (id,organization_id,project_id,code,name,type,updated_at) VALUES
 ('${locations.com}','${org}',NULL,'HEAD_OFFICE','Synthetic COM Head Office','OFFICE',now()),
 ('${locations.e4bl}','${org}','${projects.e4bl}','HAZARIBAGH','Synthetic Hazaribagh Centre','CENTRE',now()),
 ('${locations.a2phc}','${org}','${projects.a2phc}','BOGURA','Synthetic Bogura Camp','CAMP',now());
INSERT INTO operational_units (id,organization_id,code,status) VALUES
 ('${units.com}','${org}','COM','ACTIVE'),('${units.e4bl}','${org}','E4BL_HAZARIBAGH','ACTIVE'),('${units.a2phc}','${org}','A2PHC_BOGURA','ACTIVE');
INSERT INTO operational_unit_locations (organization_id,unit_id,location_id,status) VALUES
 ('${org}','${units.com}','${locations.com}','ACTIVE'),('${org}','${units.e4bl}','${locations.e4bl}','ACTIVE'),('${org}','${units.a2phc}','${locations.a2phc}','ACTIVE');
INSERT INTO permissions (id,code,module,action) VALUES
 ('${perms.create}','finance.requisition.create','finance','create'),('${perms.submit}','finance.requisition.submit','finance','submit'),
 ('${perms.review}','finance.requisition.review','finance','review'),('${perms.approve}','finance.requisition.approve','finance','approve'),
 ('${perms.disburse}','finance.requisition.disburse','finance','disburse'),('${perms.expense}','finance.expense.submit','finance','expense'),
 ('${perms.verify}','finance.expense.verify','finance','verify'),('${perms.post}','finance.voucher.post','finance','post'),
 ('${perms.reverse}','finance.requisition.reverse','finance','reverse'),('${perms.read}','finance.requisition.read','finance','read'),
 ('${perms.cashbook}','finance.cashbook.read','finance','cashbook'),('${perms.dashboard}','finance.dashboard.read','finance','dashboard');
INSERT INTO roles (id,organization_id,code,name,updated_at) VALUES
 ('${roles.requester}','${org}','SYN_FIN_REQUESTER','Requester',now()),('${roles.coordinator}','${org}','SYN_FIN_COORD','Coordinator',now()),
 ('${roles.approver}','${org}','SYN_FIN_APPROVER','Approver',now()),('${roles.cashier}','${org}','SYN_FIN_CASHIER','Cashier',now()),
  ('${roles.finance}','${org}','SYN_FIN_FINANCE','Finance',now()),('${roles.poster}','${org}','SYN_FIN_POSTER','Poster',now()),
  ('${roles.outsider}','${org}','SYN_FIN_OUTSIDER','Outsider',now()),('${roles.dual}','${org}','SYN_FIN_DUAL','Submitter And Verifier',now());
INSERT INTO role_permissions (role_id,permission_id) VALUES
 ('${roles.requester}','${perms.create}'),('${roles.requester}','${perms.submit}'),('${roles.requester}','${perms.expense}'),('${roles.requester}','${perms.read}'),
 ('${roles.coordinator}','${perms.create}'),('${roles.coordinator}','${perms.submit}'),('${roles.coordinator}','${perms.review}'),('${roles.coordinator}','${perms.read}'),
 ('${roles.approver}','${perms.approve}'),('${roles.approver}','${perms.read}'),
 ('${roles.cashier}','${perms.disburse}'),('${roles.cashier}','${perms.read}'),
 ('${roles.finance}','${perms.verify}'),('${roles.finance}','${perms.cashbook}'),('${roles.finance}','${perms.dashboard}'),('${roles.finance}','${perms.read}'),
 ('${roles.poster}','${perms.post}'),('${roles.poster}','${perms.reverse}'),('${roles.poster}','${perms.read}'),
 ('${roles.outsider}','${perms.read}'),
 ('${roles.dual}','${perms.expense}'),('${roles.dual}','${perms.verify}'),('${roles.dual}','${perms.read}');
INSERT INTO users (id,organization_id,email,display_name,status,updated_at) VALUES
 ('${people.admin}','${org}','admin@fin.invalid','Admin','ACTIVE',now()),('${people.requester}','${org}','req@fin.invalid','Requester','ACTIVE',now()),
 ('${people.coordinator}','${org}','coord@fin.invalid','Coordinator','ACTIVE',now()),('${people.approver}','${org}','approver@fin.invalid','Approver','ACTIVE',now()),
 ('${people.cashier}','${org}','cashier@fin.invalid','Cashier','ACTIVE',now()),('${people.finance}','${org}','finance@fin.invalid','Finance','ACTIVE',now()),
  ('${people.poster}','${org}','poster@fin.invalid','Poster','ACTIVE',now()),('${people.outsider}','${org}','outsider@fin.invalid','Outsider','ACTIVE',now()),
  ('${people.dual}','${org}','dual@fin.invalid','Dual Submitter','ACTIVE',now()),
  ('${people.cashier2}','${org}','cashier2@fin.invalid','Second Cashier','ACTIVE',now()),
  ('${people.poster2}','${org}','poster2@fin.invalid','Second Poster','ACTIVE',now());
INSERT INTO user_roles (user_id,role_id) VALUES
 ('${people.requester}','${roles.requester}'),('${people.coordinator}','${roles.coordinator}'),('${people.approver}','${roles.approver}'),
 ('${people.cashier}','${roles.cashier}'),('${people.finance}','${roles.finance}'),('${people.poster}','${roles.poster}'),('${people.outsider}','${roles.outsider}'),
 ('${people.dual}','${roles.dual}'),('${people.cashier2}','${roles.cashier}'),('${people.poster2}','${roles.poster}');
`);

  const links = [
    [people.admin, subject(1)],
    [people.requester, subject(2)],
    [people.coordinator, subject(3)],
    [people.approver, subject(4)],
    [people.cashier, subject(5)],
    [people.finance, subject(6)],
    [people.poster, subject(7)],
    [people.outsider, subject(8)],
    [people.dual, subject(9)],
    [people.cashier2, subject(10)],
    [people.poster2, subject(11)],
  ];
  for (const [user, subj] of links) {
    await db.query(
      `INSERT INTO external_identities (id,issuer,subject,organization_id,user_id) VALUES (gen_random_uuid(),$1,$2,$3,$4)`,
      [issuer, subj, org, user],
    );
  }
  for (const [u, l, p] of [
    [units.com, locations.com, null],
    [units.e4bl, locations.e4bl, projects.e4bl],
    [units.a2phc, locations.a2phc, projects.a2phc],
  ]) {
    await db.query(
      `INSERT INTO fin_releases (environment,organization_id,unit_id,location_id,state,activated_at,activated_by_id) VALUES ($1,$2,$3,$4,'TEST_APPROVED',now(),$5)`,
      [environment, org, u, l, people.admin],
    );
  }

  const roleGrants = [
    [people.requester, roles.requester, [perms.create, perms.submit, perms.expense, perms.read]],
    [people.coordinator, roles.coordinator, [perms.create, perms.submit, perms.review, perms.read]],
    [people.approver, roles.approver, [perms.approve, perms.read]],
    [people.cashier, roles.cashier, [perms.disburse, perms.read]],
    [people.finance, roles.finance, [perms.verify, perms.cashbook, perms.dashboard, perms.read]],
    [people.poster, roles.poster, [perms.post, perms.reverse, perms.read]],
    [people.outsider, roles.outsider, [perms.read]],
    [people.dual, roles.dual, [perms.expense, perms.verify, perms.read]],
    [people.cashier2, roles.cashier, [perms.disburse, perms.read]],
    [people.poster2, roles.poster, [perms.post, perms.reverse, perms.read]],
  ];
  for (const [user, role, list] of roleGrants) {
    for (const permission of list) {
      await db.query(
        `INSERT INTO scoped_area_grants
        (id,organization_id,user_id,role_id,project_id,unit_id,location_id,permission_id,status,requested_by_id,approved_by_id,approved_at,valid_from,valid_to)
        VALUES (gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,'ACTIVE',$8,$9,now(),now(),now()+interval '7 days')`,
        [
          org,
          user,
          role,
          projects.a2phc,
          units.a2phc,
          locations.a2phc,
          permission,
          people.admin,
          people.approver,
        ],
      );
    }
  }

  // Isolated reversal-accounting scope: one project/unit/location with the same
  // exact-scope grants, so the expected 10,000 / 8,500 / 1,500 totals are exact.
  await db.query(`
INSERT INTO projects (id,organization_id,code,name,updated_at) VALUES
 ('${projects.extra}','${org}','EXTRA','Synthetic Reversal Scope',now());
INSERT INTO locations (id,organization_id,project_id,code,name,type,updated_at) VALUES
 ('${extraLocation}','${org}','${projects.extra}','REVERSAL','Synthetic Reversal Camp','CAMP',now());
INSERT INTO operational_units (id,organization_id,code,status) VALUES
 ('${extraUnit}','${org}','EXTRA_REVERSAL','ACTIVE');
INSERT INTO operational_unit_locations (organization_id,unit_id,location_id,status) VALUES
 ('${org}','${extraUnit}','${extraLocation}','ACTIVE');
INSERT INTO fin_releases (environment,organization_id,unit_id,location_id,state,activated_at,activated_by_id) VALUES
 ('${environment}','${org}','${extraUnit}','${extraLocation}','TEST_APPROVED',now(),'${people.admin}');
`);
  for (const [user, role, list] of roleGrants) {
    for (const permission of list) {
      await db.query(
        `INSERT INTO scoped_area_grants
        (id,organization_id,user_id,role_id,project_id,unit_id,location_id,permission_id,status,requested_by_id,approved_by_id,approved_at,valid_from,valid_to)
        VALUES (gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,'ACTIVE',$8,$9,now(),now(),now()+interval '7 days')`,
        [
          org,
          user,
          role,
          projects.extra,
          extraUnit,
          extraLocation,
          permission,
          people.admin,
          people.approver,
        ],
      );
    }
  }
  ok("synthetic finance scope, roles, per-area release and exact-scope grants seeded");

  const sessions = {};
  for (const [key, e] of Object.entries({
    admin: { user: people.admin, subject: subject(1) },
    requester: { user: people.requester, subject: subject(2) },
    coordinator: { user: people.coordinator, subject: subject(3) },
    approver: { user: people.approver, subject: subject(4) },
    cashier: { user: people.cashier, subject: subject(5) },
    finance: { user: people.finance, subject: subject(6) },
    poster: { user: people.poster, subject: subject(7) },
    outsider: { user: people.outsider, subject: subject(8) },
    dual: { user: people.dual, subject: subject(9) },
    cashier2: { user: people.cashier2, subject: subject(10) },
    poster2: { user: people.poster2, subject: subject(11) },
  })) {
    sessions[key] = await mintSession(connect, e);
  }
  ok("environment-bound sessions minted through the R5 completion flow");

  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const kid = "synthetic-fin";
  const jwk = {
    ...publicKey.export({ format: "jwk" }),
    kid,
    alg: "ES256",
    use: "sig",
    key_ops: ["verify"],
  };
  const sessionKey = randomBytes(32);
  const trust = createSessionTrust(sessionKey, Date.now, environment);
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const bearer = (key, overrides = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const input = [
      b64({ alg: "ES256", kid }),
      b64({
        iss: issuer,
        aud: "authenticated",
        sub: subject(Object.keys(people).indexOf(key) + 1),
        role: "authenticated",
        is_anonymous: false,
        exp: now + 300,
        iat: now - 1,
        aal: "aal2",
        session_id: sessions[key].provider,
        amr: [{ method: "oauth", timestamp: now }],
        ...overrides,
      }),
    ].join(".");
    return (
      "Bearer " +
      input +
      "." +
      sign("sha256", Buffer.from(input), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString(
        "base64url",
      )
    );
  };
  const fetcher = () => Promise.resolve(Response.json({ keys: [jwk] }));
  const areas = [
    {
      key: "com",
      scope: { organizationId: org, projectId: null, unitId: units.com, locationId: locations.com },
    },
    {
      key: "e4bl",
      scope: {
        organizationId: org,
        projectId: projects.e4bl,
        unitId: units.e4bl,
        locationId: locations.e4bl,
      },
    },
    {
      key: "a2phc",
      scope: {
        organizationId: org,
        projectId: projects.a2phc,
        unitId: units.a2phc,
        locationId: locations.a2phc,
      },
    },
  ];
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      host: HOST,
      port,
      database,
      user: apiRuntime,
      password: pass,
      ssl: false,
      max: 4,
    }),
  });
  const engine = createFinanceEngine(prisma);
  const a2Scope = areas[2].scope;
  const comScope = {
    organizationId: org,
    projectId: null,
    unitId: units.com,
    locationId: locations.com,
  };
  const extraScope = {
    organizationId: org,
    projectId: projects.extra,
    unitId: extraUnit,
    locationId: extraLocation,
  };
  const identity = (key) => ({
    environment,
    issuer,
    subject: subject(Object.keys(people).indexOf(key) + 1),
    providerSessionId: sessions[key].provider,
    browserDigest: sessions[key].browser,
    completionDigest: sessions[key].completion,
    signedAt: Date.now(),
  });
  const appPort = await freePort();
  const app = await NestFactory.create(
    SyntheticFinanceModule.register({
      environment,
      apiHost: HOST + ":" + appPort,
      supabaseOrigin: "https://synthetic-fin.invalid",
      supabasePublishableKey: "sb_publishable_synthetic",
      trust,
      areas,
      engine,
      fetcher,
    }),
    { logger: false, abortOnError: false },
  );
  app.setGlobalPrefix("api/v1");
  await app.listen(appPort, HOST);
  const base = await app.getUrl();

  const call = async (key, path, init = {}) => {
    const token = bearer(key);
    const headers = new Headers();
    headers.set("Authorization", token);
    const proof = await trust.sign(
      init.method === "POST" ? "activity" : "read",
      token,
      randomUUID(),
      undefined,
      {
        browserDigest: sessions[key].browser,
        completionDigest: sessions[key].completion,
      },
    );
    headers.set(sessionProofHeader, proof);
    if (init.body !== undefined) headers.set("content-type", "application/json");
    const response = await fetch(base + "/api/v1/pilot/finance" + path, {
      method: init.method ?? "GET",
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(8000),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  const post = (key, path, body) => call(key, path, { method: "POST", body });

  const created = await post("requester", "/a2phc/requisitions", {
    reference: "A2PHC-REQ-0001",
    purpose: "Synthetic camp supplies",
    amount: "10000.00",
    idempotencyKey: "create-0001",
  });
  review(created.status === 201, "requester creates a DRAFT requisition");
  const req = created.body?.requisitionId;
  const duplicate = await post("requester", "/a2phc/requisitions", {
    reference: "A2PHC-REQ-0001",
    purpose: "Synthetic camp supplies",
    amount: "10000.00",
    idempotencyKey: "create-0001",
  });
  review(
    duplicate.status === 201 && duplicate.body?.requisitionId === req,
    "idempotent requisition create returns the same record",
  );

  review(
    (
      await post("outsider", "/a2phc/requisitions", {
        reference: "X",
        purpose: "X",
        amount: "1.00",
        idempotencyKey: "create-0002",
      })
    ).status === 403,
    "unauthorized create denied (403)",
  );
  review(
    (
      await post("requester", "/e4bl/requisitions", {
        reference: "E",
        purpose: "E",
        amount: "1.00",
        idempotencyKey: "create-0003",
      })
    ).status === 403,
    "cross-scope create denied (403)",
  );

  review(
    (
      await post("requester", "/a2phc/requisitions/" + req + "/submit", {
        idempotencyKey: "submit-0001",
      })
    ).status === 200,
    "requester submits",
  );
  review(
    (
      await post("approver", "/a2phc/requisitions/" + req + "/approve", {
        idempotencyKey: "approve-early",
      })
    ).status === 403,
    "approve before review is an invalid transition (403)",
  );
  review(
    (
      await post("requester", "/a2phc/requisitions/" + req + "/review", {
        idempotencyKey: "review-self",
      })
    ).status === 403,
    "requester cannot review own requisition (403)",
  );
  // Self-approval with the permission actually held: coordinator reviews own.
  const selfReq = (
    await post("coordinator", "/a2phc/requisitions", {
      reference: "A2PHC-REQ-0003",
      purpose: "Self review",
      amount: "500.00",
      idempotencyKey: "create-coord",
    })
  ).body?.requisitionId;
  await post("coordinator", "/a2phc/requisitions/" + selfReq + "/submit", {
    idempotencyKey: "submit-self",
  });
  const selfReview = await post("coordinator", "/a2phc/requisitions/" + selfReq + "/review", {
    idempotencyKey: "review-self-own",
  });
  await db.query("DELETE FROM fin_requisitions WHERE id=$1", [selfReq]);
  review(
    selfReview.status === 403,
    "requester with review permission still cannot review own requisition (" +
      JSON.stringify(selfReview.status) +
      " " +
      JSON.stringify(selfReview.body) +
      ")",
  );

  review(
    (
      await post("coordinator", "/a2phc/requisitions/" + req + "/review", {
        idempotencyKey: "review-0001",
      })
    ).status === 200,
    "coordinator reviews",
  );
  review(
    (
      await post("requester", "/a2phc/requisitions/" + req + "/approve", {
        idempotencyKey: "approve-self",
      })
    ).status === 403,
    "requester cannot approve own requisition (403)",
  );
  review(
    (
      await post("approver", "/a2phc/requisitions/" + req + "/approve", {
        idempotencyKey: "approve-0001",
      })
    ).status === 200,
    "independent approver approves",
  );
  review(
    (await post("cashier", "/a2phc/requisitions/" + req + "/pay", { idempotencyKey: "pay-0001" }))
      .status === 200,
    "cashier disburses the 10000 advance",
  );
  review(
    (
      await post("requester", "/a2phc/requisitions/" + req + "/expense", {
        idempotencyKey: "exp-oversettle",
        amount: "12000.00",
        evidence: "synthetic://evidence/oversettle",
      })
    ).status === 403,
    "expense above the advance is rejected",
  );
  review(
    (
      await post("requester", "/a2phc/requisitions/" + req + "/expense", {
        idempotencyKey: "exp-0001",
        amount: "8500.00",
        evidence: "synthetic://evidence/8500",
      })
    ).status === 200,
    "requester submits the 8500 expense",
  );
  review(
    (
      await post("requester", "/a2phc/requisitions/" + req + "/verify", {
        idempotencyKey: "verify-self",
      })
    ).status === 403,
    "requester cannot verify own expense (403)",
  );
  review(
    (
      await post("finance", "/a2phc/requisitions/" + req + "/verify", {
        idempotencyKey: "verify-0001",
      })
    ).status === 200,
    "finance verifies the expense",
  );
  review(
    (
      await post("requester", "/a2phc/requisitions/" + req + "/post", {
        idempotencyKey: "post-self",
      })
    ).status === 403,
    "requester cannot post the voucher (403)",
  );
  review(
    (await post("poster", "/a2phc/requisitions/" + req + "/post", { idempotencyKey: "post-0001" }))
      .status === 200,
    "poster posts the voucher",
  );
  review(
    (await post("poster", "/a2phc/requisitions/" + req + "/post", { idempotencyKey: "post-0001" }))
      .status === 200,
    "identical post replay with the same key is idempotent (no second posting)",
  );
  review(
    (await post("poster", "/a2phc/requisitions/" + req + "/post", { idempotencyKey: "post-other" }))
      .status === 403,
    "an unrelated new key cannot replay a completed posting (403)",
  );
  const replayAudit = await db.query(
    `SELECT count(*)::int AS n FROM fin_audits WHERE action='finance.voucher.post' AND reason='INVALID_STATE' AND decision='DENY'`,
  );
  review(replayAudit.rows[0].n >= 1, "completed-state bypass attempt is denied and audited");

  const get = await call("requester", "/a2phc/requisitions/" + req);
  review(
    get.status === 200 && get.body?.requisition?.status === "POSTED",
    "requisition is POSTED (" + JSON.stringify(get.status) + " " + JSON.stringify(get.body) + ")",
  );
  const dash = await call("finance", "/a2phc/dashboard");
  const t = dash.body?.totals;
  review(
    dash.status === 200 &&
      Number(t?.requisitionAmount) === 10000 &&
      Number(t?.advancePaid) === 10000 &&
      Number(t?.verifiedExpense) === 8500 &&
      Number(t?.outstandingAdvance) === 1500 &&
      Number(t?.netCashOutflow) === 10000,
    "dashboard (" + JSON.stringify(dash.status) + " " + JSON.stringify(t) + ")",
  );
  const cash = await call("finance", "/a2phc/cashbook");
  const row = cash.body?.rows?.[0];
  review(
    cash.status === 200 &&
      Number(row?.cashOut) === 10000 &&
      Number(row?.expenseTotal) === 8500 &&
      Number(row?.outstanding) === 1500 &&
      Number(row?.cashIn) === 0,
    "cashbook (" + JSON.stringify(cash.status) + " " + JSON.stringify(row) + ")",
  );
  review(Number(t?.netCashOutflow) !== 18500, "net cash is 10000, not the double-counted 18500");

  const counts = await db.query(`SELECT
    (SELECT count(*)::int FROM fin_vouchers) AS vouchers,
    (SELECT count(*)::int FROM fin_journal_entries WHERE kind='EXPENSE') AS expense_entries,
    (SELECT count(*)::int FROM fin_journal_entries WHERE kind='ADVANCE') AS advance_entries,
    (SELECT count(*)::int FROM fin_journal_lines WHERE account_code='CASH-1000' AND credit>0) AS cash_credits`);
  review(
    counts.rows[0].vouchers === 1 &&
      counts.rows[0].expense_entries === 1 &&
      counts.rows[0].advance_entries === 1 &&
      counts.rows[0].cash_credits === 1,
    "exactly one voucher, advance and expense entry, one cash credit (no duplicate outflow)",
  );

  // Concurrent duplicate posting against a second requisition.
  const req2 = (
    await post("requester", "/a2phc/requisitions", {
      reference: "A2PHC-REQ-0002",
      purpose: "Second",
      amount: "1000.00",
      idempotencyKey: "create-0004",
    })
  ).body?.requisitionId;
  await post("requester", "/a2phc/requisitions/" + req2 + "/submit", {
    idempotencyKey: "submit-two",
  });
  await post("coordinator", "/a2phc/requisitions/" + req2 + "/review", {
    idempotencyKey: "review-two",
  });
  await post("approver", "/a2phc/requisitions/" + req2 + "/approve", {
    idempotencyKey: "approve-two",
  });
  await post("cashier", "/a2phc/requisitions/" + req2 + "/pay", { idempotencyKey: "pay-two-x" });
  await post("requester", "/a2phc/requisitions/" + req2 + "/expense", {
    idempotencyKey: "expense-two",
    amount: "1000.00",
    evidence: "synthetic://e2",
  });
  await post("finance", "/a2phc/requisitions/" + req2 + "/verify", {
    idempotencyKey: "verify-two",
  });
  const posts = await Promise.all([
    post("poster", "/a2phc/requisitions/" + req2 + "/post", { idempotencyKey: "post-two-same" }),
    post("poster", "/a2phc/requisitions/" + req2 + "/post", { idempotencyKey: "post-two-same" }),
  ]);
  const voucherCount = await db.query(
    `SELECT count(*)::int AS n FROM fin_vouchers WHERE requisition_id=$1`,
    [req2],
  );
  review(
    posts.every((p) => p.status === 200) && voucherCount.rows[0].n === 1,
    "concurrent duplicate posting (" +
      JSON.stringify(posts.map((x) => x.status)) +
      " vouchers=" +
      voucherCount.rows[0].n +
      ")",
  );

  // Unbalanced journal is rejected by the deferred balance trigger.
  let unbalanced = false;
  try {
    await db.query("BEGIN");
    const entry = randomUUID();
    await db.query(
      `INSERT INTO fin_journal_entries(id,organization_id,requisition_id,kind,memo,posted_by_id) VALUES ($1,$2,$3,'REVERSAL','x',$4)`,
      [entry, org, req, people.admin],
    );
    await db.query(
      `INSERT INTO fin_journal_lines(id,entry_id,account_code,debit,credit) VALUES (gen_random_uuid(),$1,'CASH-1000',100,0)`,
      [entry],
    );
    await db.query("COMMIT");
  } catch {
    unbalanced = true;
    try {
      await db.query("ROLLBACK");
    } catch {
      /* ignore */
    }
  }
  review(unbalanced, "unbalanced journal rejects at commit");

  // Audit failure rolls the whole transition back atomically.
  const beforeStatus = (
    await db.query("SELECT status::text AS s FROM fin_requisitions WHERE id=$1", [req2])
  ).rows[0].s;
  await db.query(`CREATE FUNCTION fin_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit failure'; END $$;
    CREATE TRIGGER fin_fail_audit BEFORE INSERT ON fin_audits FOR EACH ROW EXECUTE FUNCTION fin_fail_audit();`);
  const auditFailed = await post("poster", "/a2phc/requisitions/" + req2 + "/reverse", {
    idempotencyKey: "rev-fail",
    reason: "audit",
  });
  await db.query(`DROP TRIGGER fin_fail_audit ON fin_audits; DROP FUNCTION fin_fail_audit();`);
  const afterStatus = (
    await db.query("SELECT status::text AS s FROM fin_requisitions WHERE id=$1", [req2])
  ).rows[0].s;
  review(
    auditFailed.status >= 400 && beforeStatus === afterStatus && afterStatus === "POSTED",
    "audit failure aborts the transition atomically",
  );

  // Controlled reversal creates a balanced reversing entry.
  const reversed = await post("poster", "/a2phc/requisitions/" + req2 + "/reverse", {
    idempotencyKey: "reverse-ok",
    reason: "synthetic correction",
  });
  const revStatus = (
    await db.query("SELECT status::text AS s FROM fin_requisitions WHERE id=$1", [req2])
  ).rows[0].s;
  const revBalanced = await db.query(
    `SELECT count(*)::int AS n FROM fin_journal_entries e WHERE e.requisition_id=$1 AND e.kind='REVERSAL'`,
    [req2],
  );
  review(
    reversed.status === 200 && revStatus === "REVERSED" && revBalanced.rows[0].n === 1,
    "controlled reversal posts one balanced reversing entry",
  );

  // --- Review corrections: exact scope, history, separation, reversal, idempotency.

  const mismatch = await engine.create(
    identity("requester"),
    randomUUID(),
    "scope-mismatch-1",
    { ...extraScope, projectId: projects.a2phc },
    "MISMATCH-1",
    "Synthetic",
    "10.00",
  );
  const mismatchAudit = await db.query(
    `SELECT count(*)::int AS n FROM fin_audits WHERE reason='SCOPE_MISMATCH' AND action='finance.requisition.create'`,
  );
  review(
    mismatch === null && mismatchAudit.rows[0].n >= 1,
    "caller-supplied project mismatch is rejected and audited (SCOPE_MISMATCH)",
  );

  const histReq = await engine.create(
    identity("requester"),
    randomUUID(),
    "history-create",
    a2Scope,
    "HIST-1",
    "History",
    "100.00",
  );
  await engine.transition(identity("requester"), randomUUID(), "history-submit", histReq, "submit");
  const afterSubmit = (
    await db.query(
      `SELECT submitted_by_id, reviewed_by_id, approved_by_id FROM fin_requisitions WHERE id=$1`,
      [histReq],
    )
  ).rows[0];
  await engine.transition(
    identity("coordinator"),
    randomUUID(),
    "history-review",
    histReq,
    "review",
  );
  const afterReview = (
    await db.query(
      `SELECT submitted_by_id, reviewed_by_id, approved_by_id FROM fin_requisitions WHERE id=$1`,
      [histReq],
    )
  ).rows[0];
  review(
    afterSubmit.submitted_by_id === people.requester &&
      afterSubmit.reviewed_by_id === null &&
      afterSubmit.approved_by_id === null &&
      afterReview.submitted_by_id === people.requester &&
      afterReview.reviewed_by_id === people.coordinator &&
      afterReview.approved_by_id === null,
    "submission records the submitter without overwriting review history",
  );

  // Separation of duties: a submitter who also holds verify permission.
  const dualReq = await engine.create(
    identity("requester"),
    randomUUID(),
    "dual-create",
    a2Scope,
    "DUAL-1",
    "Dual submission",
    "1000.00",
  );
  await engine.transition(identity("requester"), randomUUID(), "dual-submit", dualReq, "submit");
  await engine.transition(identity("coordinator"), randomUUID(), "dual-review", dualReq, "review");
  await engine.transition(identity("approver"), randomUUID(), "dual-approve", dualReq, "approve");
  await engine.transition(identity("cashier"), randomUUID(), "dual-pay", dualReq, "pay");
  const dualExpense = await engine.expense(
    identity("dual"),
    randomUUID(),
    "dual-expense",
    dualReq,
    "300.00",
    "synthetic://dual",
  );
  const dualVerify = await engine.transition(
    identity("dual"),
    randomUUID(),
    "dual-verify",
    dualReq,
    "verify",
  );
  const dualDetail = await db.query(
    `SELECT e.submitted_by_id, e.verified_by_id FROM fin_expenses e WHERE e.requisition_id=$1`,
    [dualReq],
  );
  review(
    dualExpense === true &&
      dualVerify === false &&
      dualDetail.rows[0].submitted_by_id === people.dual &&
      dualDetail.rows[0].verified_by_id === null,
    "expense submitter cannot verify their own expense even with verify permission",
  );
  const dualIndependent = await engine.transition(
    identity("finance"),
    randomUUID(),
    "dual-verify-finance",
    dualReq,
    "verify",
  );
  const dualVerified = await db.query(
    `SELECT verified_by_id FROM fin_expenses WHERE requisition_id=$1`,
    [dualReq],
  );
  review(
    dualIndependent === true && dualVerified.rows[0].verified_by_id === people.finance,
    "an independent finance identity verifies the submitted expense",
  );

  // Reversal accounting in an isolated exact-scope area.
  const revReq = await engine.create(
    identity("requester"),
    randomUUID(),
    "rev-create",
    extraScope,
    "REV-1",
    "Reversal accounting",
    "10000.00",
  );
  await engine.transition(identity("requester"), randomUUID(), "rev-submit", revReq, "submit");
  await engine.transition(identity("coordinator"), randomUUID(), "rev-review", revReq, "review");
  await engine.transition(identity("approver"), randomUUID(), "rev-approve", revReq, "approve");
  await engine.transition(identity("cashier"), randomUUID(), "rev-pay", revReq, "pay");
  await engine.expense(
    identity("requester"),
    randomUUID(),
    "rev-expense",
    revReq,
    "8500.00",
    "synthetic://reversal",
  );
  await engine.transition(identity("finance"), randomUUID(), "rev-verify", revReq, "verify");
  await engine.transition(identity("poster"), randomUUID(), "rev-post", revReq, "post");
  const beforeDash = await engine.dashboard(identity("finance"), extraScope);
  review(
    beforeDash &&
      Number(beforeDash.advancePaid) === 10000 &&
      Number(beforeDash.verifiedExpense) === 8500 &&
      Number(beforeDash.outstandingAdvance) === 1500 &&
      Number(beforeDash.netCashOutflow) === 10000,
    "pre-reversal totals are 10000 / 8500 / 1500 / 10000",
  );
  const revReversed = await engine.reverse(
    identity("poster"),
    randomUUID(),
    "rev-reverse",
    revReq,
    "synthetic correction",
  );
  const afterDash = await engine.dashboard(identity("finance"), extraScope);
  const afterCash = (await engine.cashbook(identity("finance"), extraScope))[0];
  const afterMovements = await engine.cashbookMovements(identity("finance"), extraScope);
  review(
    revReversed === true &&
      afterDash &&
      Number(afterDash.advancePaid) === 10000 &&
      Number(afterDash.verifiedExpense) === 0 &&
      Number(afterDash.outstandingAdvance) === 10000 &&
      Number(afterDash.netCashOutflow) === 10000,
    "post-reversal totals restore the advance and clear recognized expense (10000 / 0 / 10000 / 10000)",
  );
  review(
    Number(afterCash?.expenseTotal) === 0 &&
      Number(afterCash?.outstanding) === 10000 &&
      Number(afterCash?.cashOut) === 10000 &&
      afterMovements.length === 1 &&
      Number(afterMovements[0].payment) === 10000,
    "cashbook keeps one 10000 cash movement and no phantom refund",
  );
  const revJournal = await engine.journal(identity("finance"), revReq);
  const revDebit = revJournal.reduce((sum, row) => sum + Number(row.debit), 0);
  const revCredit = revJournal.reduce((sum, row) => sum + Number(row.credit), 0);
  review(
    revJournal.some((row) => row.kind === "REVERSAL") &&
      Math.abs(revDebit - revCredit) < 0.005 &&
      Math.abs(revDebit - 27000) < 0.005,
    "reversal adds one compensating entry and the journal remains balanced",
  );

  // Idempotency binding: payload, actor, target, concurrent replay.
  const idem = await engine.create(
    identity("requester"),
    randomUUID(),
    "idem-1",
    a2Scope,
    "IDEM-1",
    "Payload A",
    "50.00",
  );
  const idemReplay = await engine.create(
    identity("requester"),
    randomUUID(),
    "idem-1",
    a2Scope,
    "IDEM-1",
    "Payload A",
    "50.00",
  );
  const idemPayload = await engine.create(
    identity("requester"),
    randomUUID(),
    "idem-1",
    a2Scope,
    "IDEM-1",
    "Payload B",
    "50.00",
  );
  const idemActor = await engine.create(
    identity("coordinator"),
    randomUUID(),
    "idem-1",
    a2Scope,
    "IDEM-1",
    "Payload A",
    "50.00",
  );
  const idemTarget = await engine.create(
    identity("requester"),
    randomUUID(),
    "idem-target-other",
    a2Scope,
    "IDEM-2",
    "Payload A",
    "50.00",
  );
  const idemSubmit = await engine.transition(
    identity("requester"),
    randomUUID(),
    "idem-target",
    idem,
    "submit",
  );
  const idemWrongTarget = await engine.transition(
    identity("requester"),
    randomUUID(),
    "idem-target",
    idemTarget,
    "submit",
  );
  review(
    idem !== null &&
      idemReplay === idem &&
      idemPayload === null &&
      idemActor === null &&
      idemSubmit === true &&
      idemWrongTarget === false,
    "idempotency is bound to actor, payload and target; conflicting reuse is rejected",
  );
  const [concurrentA, concurrentB] = await Promise.all([
    engine.create(
      identity("requester"),
      randomUUID(),
      "idem-concurrent",
      a2Scope,
      "IDEM-C",
      "C",
      "10.00",
    ),
    engine.create(
      identity("requester"),
      randomUUID(),
      "idem-concurrent",
      a2Scope,
      "IDEM-C",
      "C",
      "10.00",
    ),
  ]);
  const concurrentRows = await db.query(
    `SELECT count(*)::int AS n FROM fin_requisitions WHERE reference='IDEM-C'`,
  );
  review(
    concurrentA !== null && concurrentA === concurrentB && concurrentRows.rows[0].n === 1,
    "concurrent identical requests create one record and return its id",
  );

  // Authorization freshness: a release withdrawal committed during the lock
  // wait is honoured even though the request started with valid authorization.
  const raceReq = await engine.create(
    identity("requester"),
    randomUUID(),
    "race-create",
    a2Scope,
    "RACE-1",
    "Withdrawal race",
    "10.00",
  );
  const admin2 = connect(database, owner);
  await admin2.connect();
  await admin2.query("BEGIN");
  await admin2.query(
    `UPDATE fin_releases SET state='DISABLED', activated_at=NULL, activated_by_id=NULL
      WHERE organization_id=$1 AND unit_id=$2 AND location_id=$3`,
    [org, units.a2phc, locations.a2phc],
  );
  const blocked = engine.transition(
    identity("requester"),
    randomUUID(),
    "race-submit",
    raceReq,
    "submit",
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  const observer = connect(database, owner);
  await observer.connect();
  const contended = await waitForBlockedBackend(observer, admin2.processID);
  await admin2.query("COMMIT");
  await admin2.end();
  const raceResult = await blocked;
  await observer.end();
  const raceAfter = await db.query(`SELECT status::text AS s FROM fin_requisitions WHERE id=$1`, [
    raceReq,
  ]);
  await db.query(
    `UPDATE fin_releases SET state='TEST_APPROVED', activated_at=now(), activated_by_id=$4
      WHERE organization_id=$1 AND unit_id=$2 AND location_id=$3`,
    [org, units.a2phc, locations.a2phc, people.admin],
  );
  review(
    contended && raceResult === false && raceAfter.rows[0].s === "DRAFT",
    "synchronized release-withdrawal contention is proven and denied, leaving the requisition unchanged",
  );

  // Exercise the real transaction and its 1500 ms statement timeout. Start with a
  // valid proof near the end of its 15 s window, then observe the exact blocker
  // before crossing expiry. A timeout, missing grant or pre-expired proof fails.
  const lockedId = await engine.create(
    identity("requester"),
    randomUUID(),
    "lock-create",
    a2Scope,
    "LOCK|A",
    "B",
    "12.00",
  );
  assert.ok(lockedId);
  const collision = await engine.create(
    identity("requester"),
    randomUUID(),
    "lock-create",
    a2Scope,
    "LOCK",
    "A|B",
    "12.00",
  );
  review(collision === null, "canonical payload distinguishes delimiter collisions");

  const locker = connect(database, owner);
  await locker.connect();
  try {
    for (const mode of ["expired submit", "fresh submit", "expired replay", "expired create"]) {
      const creating = mode === "expired create";
      const fresh = mode === "fresh submit";
      const key = creating ? "blocked-create" : "blocked-submit";
      const correlation = randomUUID();
      const snapshot = async () =>
        (
          await db.query(
            `SELECT to_jsonb(r) AS record, status,
          (SELECT count(*)::int FROM fin_idempotency WHERE key=$2) AS keys,
          (SELECT count(*)::int FROM fin_requisitions WHERE reference='CREATELOCK') AS created
          FROM fin_requisitions r WHERE id=$1`,
            [lockedId, key],
          )
        ).rows[0];
      const original = await snapshot();
      await locker.query("BEGIN");
      let pending;
      try {
        if (creating) {
          // An uncommitted competing reservation disappears on rollback.
          await locker.query(
            `INSERT INTO fin_idempotency(organization_id,action,key,actor_id,unit_id,location_id,payload_sha256,result_id)
             VALUES($1,'req.create',$2,$3,$4,$5,'pending',gen_random_uuid())`,
            [org, key, people.requester, units.a2phc, locations.a2phc],
          );
        } else {
          await locker.query("SELECT id FROM fin_requisitions WHERE id=$1 FOR UPDATE", [lockedId]);
        }
        const who = identity("requester");
        if (!fresh) who.signedAt -= 14300;
        pending = creating
          ? engine.create(who, correlation, key, a2Scope, "CREATELOCK", "Blocked create", "12.00")
          : engine.transition(who, correlation, key, lockedId, "submit");
        // Observe rejections now, then propagate them after releasing the lock.
        pending.catch(() => {});
        assert.ok(await waitForBlockedBackend(db, locker.processID, 1000), mode + " must block");
        const age = async () =>
          Number(
            (
              await db.query(
                "SELECT (extract(epoch FROM clock_timestamp())*1000)::bigint - $1::bigint AS ms",
                [who.signedAt],
              )
            ).rows[0].ms,
          );
        const before = await age();
        assert.ok(before >= 0 && before < 15000, mode + " initially valid");
        if (!fresh) await new Promise((resolve) => setTimeout(resolve, 15030 - before));
        assert.equal((await age()) < 15000, fresh, mode + " proof age at release");
      } finally {
        await locker.query("ROLLBACK");
      }
      const result = await pending;
      const audit = (
        await db.query("SELECT decision,reason FROM fin_audits WHERE correlation_id=$1", [
          correlation,
        ])
      ).rows;
      const state = await snapshot();
      if (!fresh)
        assert.deepEqual(state, original, mode + " must leave requisition and keys unchanged");
      assert.deepEqual(
        audit,
        [
          fresh
            ? { decision: "ALLOW", reason: "AUTHORIZED" }
            : { decision: "DENY", reason: "ACCESS_DENIED" },
        ],
        mode + " exact committed audit",
      );
      const submitted = mode !== "expired submit";
      assert.equal(state.status, submitted ? "SUBMITTED" : "DRAFT");
      assert.equal(state.keys, !creating && submitted ? 1 : 0);
      assert.equal(state.created, 0);
      review(result === (creating ? null : fresh), mode + " after proven lock contention");
    }
  } finally {
    await locker.end();
  }

  // Missing finance release denies.
  await db.query(
    `UPDATE fin_releases SET state='DISABLED' WHERE organization_id=$1 AND unit_id=$2 AND location_id=$3`,
    [org, units.a2phc, locations.a2phc],
  );
  review(
    (
      await post("requester", "/a2phc/requisitions", {
        reference: "X2",
        purpose: "X2",
        amount: "1.00",
        idempotencyKey: "create-0005",
      })
    ).status === 403,
    "disabled finance release denies (403)",
  );
  await db.query(
    `UPDATE fin_releases SET state='TEST_APPROVED' WHERE organization_id=$1 AND unit_id=$2 AND location_id=$3`,
    [org, units.a2phc, locations.a2phc],
  );

  // --- Final closure: completed-state idempotency and exact-scope reads.

  const idemReq = await engine.create(
    identity("requester"),
    randomUUID(),
    "final-create",
    a2Scope,
    "FINAL-1",
    "Final closure",
    "2000.00",
  );
  await engine.transition(identity("requester"), randomUUID(), "final-submit", idemReq, "submit");
  const submitReplay = await engine.transition(
    identity("requester"),
    randomUUID(),
    "final-submit",
    idemReq,
    "submit",
  );
  const submitOtherActor = await engine.transition(
    identity("coordinator"),
    randomUUID(),
    "final-submit",
    idemReq,
    "submit",
  );
  const submitNewKey = await engine.transition(
    identity("requester"),
    randomUUID(),
    "final-submit-new",
    idemReq,
    "submit",
  );
  review(
    submitReplay === true && submitOtherActor === false && submitNewKey === false,
    "completed submit replays only the authorized key, actor and target",
  );

  await engine.transition(identity("coordinator"), randomUUID(), "final-review", idemReq, "review");
  await engine.transition(identity("approver"), randomUUID(), "final-approve", idemReq, "approve");
  await engine.transition(identity("cashier"), randomUUID(), "final-pay", idemReq, "pay");
  const payReplay = await engine.transition(
    identity("cashier"),
    randomUUID(),
    "final-pay",
    idemReq,
    "pay",
  );
  const payOtherActor = await engine.transition(
    identity("cashier2"),
    randomUUID(),
    "final-pay",
    idemReq,
    "pay",
  );
  const payNewKey = await engine.transition(
    identity("cashier"),
    randomUUID(),
    "final-pay-new",
    idemReq,
    "pay",
  );
  const payCount = await db.query(
    `SELECT count(*)::int AS n FROM fin_journal_entries WHERE requisition_id=$1 AND kind='ADVANCE'`,
    [idemReq],
  );
  review(
    payReplay === true &&
      payOtherActor === false &&
      payNewKey === false &&
      payCount.rows[0].n === 1,
    "completed disbursement replays only the authorized key and actor, with one advance",
  );

  await engine.expense(
    identity("requester"),
    randomUUID(),
    "final-expense",
    idemReq,
    "700.00",
    "synthetic://final",
  );
  const expReplay = await engine.expense(
    identity("requester"),
    randomUUID(),
    "final-expense",
    idemReq,
    "700.00",
    "synthetic://final",
  );
  const expConflict = await engine.expense(
    identity("requester"),
    randomUUID(),
    "final-expense",
    idemReq,
    "701.00",
    "synthetic://final",
  );
  const expOtherActor = await engine.expense(
    identity("dual"),
    randomUUID(),
    "final-expense",
    idemReq,
    "700.00",
    "synthetic://final",
  );
  review(
    expReplay === true && expConflict === false && expOtherActor === false,
    "completed expense replays only the authorized actor and canonical payload",
  );

  await engine.transition(identity("finance"), randomUUID(), "final-verify", idemReq, "verify");
  const verifyReplay = await engine.transition(
    identity("finance"),
    randomUUID(),
    "final-verify",
    idemReq,
    "verify",
  );
  const verifyNewKey = await engine.transition(
    identity("finance"),
    randomUUID(),
    "final-verify-new",
    idemReq,
    "verify",
  );
  review(
    verifyReplay === true && verifyNewKey === false,
    "completed verification replays only the original key",
  );

  await engine.transition(identity("poster"), randomUUID(), "final-post", idemReq, "post");
  const postReplay = await engine.transition(
    identity("poster"),
    randomUUID(),
    "final-post",
    idemReq,
    "post",
  );
  const postOtherActor = await engine.transition(
    identity("poster2"),
    randomUUID(),
    "final-post",
    idemReq,
    "post",
  );
  const postNewKey = await engine.transition(
    identity("poster"),
    randomUUID(),
    "final-post-new",
    idemReq,
    "post",
  );
  const postCount = await db.query(
    `SELECT count(*)::int AS n FROM fin_vouchers WHERE requisition_id=$1`,
    [idemReq],
  );
  review(
    postReplay === true &&
      postOtherActor === false &&
      postNewKey === false &&
      postCount.rows[0].n === 1,
    "completed voucher posting rejects conflicting actor and unrelated key",
  );

  let scopeRejected = false;
  try {
    await db.query(
      `INSERT INTO fin_requisitions
        (id,organization_id,project_id,unit_id,location_id,reference,purpose,amount,status,requested_by_id)
       VALUES (gen_random_uuid(),$1,$2,$3,$4,'BAD-SCOPE','Inconsistent',10,'DRAFT',$5)`,
      [org, projects.a2phc, extraUnit, extraLocation, people.requester],
    );
  } catch {
    scopeRejected = true;
  }
  let projectChangeRejected = false;
  try {
    await db.query(`UPDATE fin_requisitions SET project_id=$2 WHERE id=$1`, [
      revReq,
      projects.a2phc,
    ]);
  } catch {
    projectChangeRejected = true;
  }
  review(
    scopeRejected && projectChangeRejected,
    "inconsistent stored project is rejected at the database boundary",
  );

  await db.query(
    `UPDATE scoped_area_grants SET status='REVOKED', revoked_at=now(), revoked_by_id=$3
      WHERE user_id=$1 AND project_id=$2`,
    [people.outsider, projects.extra, people.admin],
  );
  const crossScopeDetail = await engine.detail(identity("outsider"), revReq);
  const crossScopeList = await engine.list(identity("requester"), comScope);
  const crossScopeDash = await engine.dashboard(identity("requester"), comScope);
  review(
    crossScopeDetail === null && crossScopeList.length === 0 && crossScopeDash === null,
    "cross-scope detail, list and dashboard reads return nothing",
  );

  const apiConn = connect(database, apiRuntime);
  await apiConn.connect();
  const fresh = await apiConn.query(
    `SELECT public.hsf_fin_recheck($1,$2,$3,$4::uuid,$5,$6,$7,$8::bigint) AS ok`,
    [
      environment,
      issuer,
      subject(2),
      sessions.requester.provider,
      org,
      sessions.requester.browser,
      sessions.requester.completion,
      Date.now(),
    ],
  );
  const stale = await apiConn.query(
    `SELECT public.hsf_fin_recheck($1,$2,$3,$4::uuid,$5,$6,$7,$8::bigint) AS ok`,
    [
      environment,
      issuer,
      subject(2),
      sessions.requester.provider,
      org,
      sessions.requester.browser,
      sessions.requester.completion,
      Date.now() - 20000,
    ],
  );
  await apiConn.end();
  review(
    fresh.rows[0].ok === true && stale.rows[0].ok === false,
    "post-lock freshness recheck accepts a fresh proof and rejects a stale one " +
      JSON.stringify({ fresh: fresh.rows[0], stale: stale.rows[0] }),
  );

  await app.close();
  await prisma.$disconnect();
  await db.end();
  execFileSync(exe("pg_ctl"), ["-D", data, "-m", "fast", "stop"], { stdio: "ignore" });
  server.exitCode = 0;
  console.log("\nRESULT " + passed + " PASS " + failed + " FAIL");
  if (failed > 0) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error("FAIL " + (error instanceof Error ? error.stack : String(error)));
  try {
    if (existsSync(join(work, "postgres.log"))) {
      console.error("--- postgres.log ---");
      console.error(
        readFileSync(join(work, "postgres.log"), "utf8").split("\n").slice(-25).join("\n"),
      );
    }
  } catch {
    /* ignore */
  }
  console.log("\nRESULT " + passed + " PASS " + failed + " FAIL");
  process.exitCode = 1;
} finally {
  try {
    if (server && server.exitCode === null) server.kill();
  } catch {
    /* ignore */
  }
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}
process.exit(process.exitCode ?? 0);
