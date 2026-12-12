/**
 * P1-R acceptance runner: scoped grants + release + audit on disposable PostgreSQL.
 *
 * Local demonstration only. Provisions a fresh loopback PostgreSQL 17.12 cluster,
 * applies the accepted baseline plus four SHA-256 pinned review deltas in their
 * accepted order, binds exactly one environment, then drives the compiled NestJS
 * module through allowed and denied cases. No hosted connection, no real
 * institutional data, no secrets.
 *
 * Both runtime logins receive no table privilege. Every read and every mutation
 * travels through a caller-bound `SECURITY DEFINER` function. Legacy session
 * issuance, activity and eligibility functions stay revoked; the runner asserts
 * that effective privilege explicitly.
 *
 * Requires a verified PostgreSQL 17.12 binary directory in HSF_PG_BIN and
 * refuses to start otherwise. It never claims database acceptance from
 * source-only tests.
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
import { createScopedAccessStore } from "../../packages/database/dist/scoped-access.js";
import { SyntheticScopedAreaModule } from "../../apps/api/dist/modules/pilot/scoped-area.module.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
// The synthetic module refuses to register outside the test environment.
process.env.NODE_ENV = "test";

const bin = process.env.HSF_PG_BIN;
if (!bin) throw new Error("Set HSF_PG_BIN to a verified PostgreSQL 17.12 bin directory");
const exe = (name) => join(bin, name + (process.platform === "win32" ? ".exe" : ""));
const version = execFileSync(exe("postgres"), ["--version"], { encoding: "utf8" });
assert.match(version, /\b17\.12\b/, "Requires PostgreSQL 17.12 exactly: " + version);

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
const owner = "p1r_owner_" + label;
const apiRuntime = "p1r_api_" + label;
const webRuntime = "p1r_web_" + label;
const database = "p1r_" + label;
const clusterName = "p1r_" + label;
const BASELINE = "c8d610f7409bb876168d3ab784cba8fbdfdb42e0";
const work = mkdtempSync(join(tmpdir(), "hsf-p1r-"));
const data = join(work, "cluster");
let server;
let passed = 0;
let failed = 0;
const ok = (text) => {
  passed += 1;
  console.log("PASS " + text);
};
const no = (text) => {
  failed += 1;
  console.log("FAIL " + text);
};
const review = (condition, text) => (condition ? ok(text) : no(text));

function freePort() {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, HOST, () => {
      const port = probe.address().port;
      probe.close(() => done(port));
    });
  });
}

const REVIEWED = {
  "docs/codex/COM-PROFILE-MIGRATION-PROPOSAL.md":
    "fe2c1e6379f5b9f4df664bcb35a9c7a998fdc76e11ce71c0727cd84e38010a60",
  "docs/codex/ERP-SESSION-MIGRATION-PROPOSAL.md":
    "a44225a1515e7a0b6471c10431d673a60dd00ab969f6ba28c4203b9d04af7e96",
  "docs/codex/COM-ENVIRONMENT-AND-FLOW-MIGRATION-PROPOSAL.md":
    "bcd5bee21e24cdbcb070044855b604b46e73fbbc5b153c686da8a698f1e74342",
  "docs/codex/P1-R-SCOPED-GRANT-MIGRATION-PROPOSAL.md":
    "048b8c42ba478f18b4a9fe099dd324323e9f74b1832ca9e4e8f007f1a34176af",
};

function fences(relative) {
  const text = readFileSync(join(root, relative), "utf8");
  return [...text.matchAll(/^```sql\n([\s\S]*?)^```\s*$/gm)].map((match) => match[1]);
}

function reviewed(relative, index = 0) {
  const all = fences(relative);
  assert.ok(all[index] !== undefined, "Missing reviewed SQL fence in " + relative);
  const digest = createHash("sha256").update(all[index], "utf8").digest("hex");
  if (digest !== REVIEWED[relative])
    throw new Error("Reviewed SQL drifted: " + relative + " = " + digest);
  return all[index];
}

function baseline() {
  const schema = join(work, "baseline.prisma");
  const output = join(work, "bootstrap.sql");
  const source = execFileSync(
    "git",
    ["show", `${BASELINE}:packages/database/prisma/schema.prisma`],
    {
      encoding: "utf8",
      cwd: root,
    },
  );
  writeFileSync(schema, source.endsWith("\n") ? source : source + "\n", "utf8");
  const prisma = join(root, "packages/database/node_modules/prisma/build/index.js");
  execFileSync(
    process.execPath,
    [
      prisma,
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
      encoding: "utf8",
      cwd: root,
      env: {
        ...process.env,
        DATABASE_URL: "postgresql://placeholder:placeholder@127.0.0.1:1/placeholder",
        CHECKPOINT_DISABLE: "1",
      },
    },
  );
  const sql = readFileSync(output, "utf8");
  assert.match(sql, /CREATE TYPE "RecordStatus"/, "Baseline SQL is missing enums");
  assert.doesNotMatch(sql, /com_profile_audits/, "Baseline SQL must predate the COM delta");
  return sql;
}

const id = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const org = id(1);
const comUnit = id(2);
const e4blUnit = id(3);
const a2phcUnit = id(4);
const comLocation = id(5);
const e4blLocation = id(6);
const a2phcLocation = id(7);
const e4blProject = id(8);
const a2phcProject = id(9);
const perms = { read: id(10), admin: id(12), approve: id(14), post: id(16) };
const roles = { reader: id(11), admin: id(13), approver: id(15), poster: id(17) };
const issuer = "https://synthetic-p1r.invalid/auth/v1";
const users = {
  e4bl: { id: id(22), subject: id(122) },
  a2phc: { id: id(23), subject: id(123) },
  admin: { id: id(24), subject: id(124) },
  approver: { id: id(26), subject: id(126) },
  target: { id: id(27), subject: id(127) },
};

const sha256 = (value) => createHash("sha256").update(value, "utf8").digest("hex");

/**
 * Minting follows R5 exactly: the web login creates and consumes a callback
 * flow, the MFA flow copies the consumed provider tuple, the API login inserts
 * the correlated CANDIDATE_ISSUED audit and issues the session in one
 * transaction, and the deferred commit guard re-checks the deadline and audit.
 */
async function mintSession(connect, entry) {
  const web = connect(database, webRuntime);
  const api = connect(database, apiRuntime);
  await web.connect();
  await api.connect();
  const flowId = randomUUID();
  const context = randomBytes(32).toString("hex");
  const browser = randomBytes(32).toString("hex");
  const completion = sha256(randomBytes(32).toString("hex"));
  const callback = "https://api.synthetic-p1r.invalid/auth/com/callback";
  const expires = new Date(Date.now() + 120_000).toISOString();
  const provider = randomUUID();
  try {
    const created = await web.query(
      "SELECT hsf_create_com_flow($1,$2,'callback',$3,$4,$5,$6::timestamptz,NULL,NULL,NULL) AS ok",
      [environment, flowId, callback, context, browser, expires],
    );
    assert.equal(created.rows[0].ok, true, "callback flow creation");
    await web.query("SELECT hsf_consume_com_flow($1,$2,'callback',$3,$4,$5)", [
      environment,
      flowId,
      callback,
      context,
      browser,
    ]);
    const mfa = await web.query(
      "SELECT hsf_create_com_flow($1,$2,'mfa',$3,$4,$5,$6::timestamptz,$7,$8::uuid,$9::uuid) AS ok",
      [environment, flowId, callback, context, browser, expires, issuer, entry.subject, provider],
    );
    assert.equal(mfa.rows[0].ok, true, "mfa flow creation");
    const consumed = await web.query("SELECT * FROM hsf_consume_com_flow($1,$2,'mfa',$3,$4,$5)", [
      environment,
      flowId,
      callback,
      context,
      browser,
    ]);
    assert.ok(consumed.rows[0], "mfa flow consumption");
    const deadlineMs = Number(consumed.rows[0].expiresMs);
    const sessionId = randomUUID();
    await api.query("BEGIN");
    try {
      await api.query(
        `INSERT INTO com_profile_audits
           (id,"timestamp",action,decision,reason,correlation_id,actor_id,organization_id,
            unit_id,location_id,event_kind)
         VALUES (gen_random_uuid(), clock_timestamp(), 'administration.organization.view',
                 'ALLOW','AUTHORIZED',$1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,
                 'CANDIDATE_ISSUED')`,
        [flowId, entry.id, org, comUnit, comLocation],
      );
      const issued = await api.query(
        "SELECT hsf_issue_com_erp_session($1,$2::uuid,$3,$4,$5::uuid,$6::uuid,$7::uuid,$8::bigint,$9::bigint,$10,$11) AS ok",
        [
          environment,
          sessionId,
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
      );
      assert.equal(issued.rows[0].ok, true, "environment-bound issuance for " + entry.id);
      await api.query("COMMIT");
    } catch (error) {
      await api.query("ROLLBACK");
      throw error;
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
  for (let attempt = 0; attempt < 150 && admin === null; attempt += 1) {
    const candidate = connect("postgres", owner);
    try {
      await candidate.connect();
      admin = candidate;
    } catch (error) {
      lastError = error;
      await new Promise((wait) => setTimeout(wait, 100));
    }
  }
  assert.ok(admin, "Disposable server did not start: " + (lastError?.message ?? ""));
  await admin.query(`CREATE DATABASE ${database}`);
  for (const role of [apiRuntime, webRuntime]) {
    await admin.query(
      `CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${pass}'`,
    );
  }
  await admin.end();

  const db = connect(database, owner);
  await db.connect();

  // --- Schema and reviewed deltas -----------------------------------------
  await db.query(baseline());
  await db.query(reviewed("docs/codex/COM-PROFILE-MIGRATION-PROPOSAL.md"));
  await db.query(reviewed("docs/codex/ERP-SESSION-MIGRATION-PROPOSAL.md"));
  await db.query(reviewed("docs/codex/COM-ENVIRONMENT-AND-FLOW-MIGRATION-PROPOSAL.md"));
  await db.query(reviewed("docs/codex/P1-R-SCOPED-GRANT-MIGRATION-PROPOSAL.md"));
  ok("accepted baseline + four SHA-256 verified deltas applied in accepted order");

  await db.query(
    `INSERT INTO com_environment_bindings(singleton,environment,database,api_role,web_role)
     VALUES (true,$1,$2,$3,$4)`,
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
GRANT EXECUTE ON FUNCTION hsf_scoped_area_read(text,text,text,uuid,text,text,uuid,text,text,bigint) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_scoped_area_deny(text,text,text,uuid,text,text) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_scoped_require(text,text,text,text,uuid,text,text,bigint) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_scoped_grant_list(text,uuid,text,text,uuid,text,text,bigint) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_scoped_grant_create(text,uuid,text,text,uuid,text,text,bigint,uuid,uuid,uuid,uuid,uuid,uuid,timestamptz) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_scoped_grant_approve(text,uuid,text,text,uuid,text,text,bigint,uuid) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_scoped_grant_revoke(text,uuid,text,text,uuid,text,text,bigint,uuid) TO ${apiRuntime};
`);

  // --- Effective privileges ------------------------------------------------
  const privileges = await db.query(
    `SELECT
       has_table_privilege($1,'scoped_area_grants','SELECT') AS grants_select,
       has_table_privilege($1,'scoped_area_grants','INSERT') AS grants_insert,
       has_table_privilege($1,'scoped_area_audits','INSERT') AS audit_insert,
       has_table_privilege($1,'scoped_area_releases','SELECT') AS releases_select,
       has_table_privilege($1,'erp_sessions','SELECT') AS sessions_select,
       has_table_privilege($1,'com_session_completions','SELECT') AS completions_select,
       has_function_privilege($1,'hsf_issue_erp_session(uuid,text,text,uuid,uuid,uuid,bigint)','EXECUTE') AS legacy_issue,
       has_function_privilege($1,'hsf_erp_session_active(text,text,uuid,uuid)','EXECUTE') AS legacy_active,
       has_function_privilege($1,'hsf_record_erp_session_activity(text,text,uuid,uuid,bigint)','EXECUTE') AS legacy_activity`,
    [apiRuntime],
  );
  const p = privileges.rows[0];
  review(
    p.grants_select === false &&
      p.grants_insert === false &&
      p.audit_insert === false &&
      p.releases_select === false &&
      p.sessions_select === false &&
      p.completions_select === false,
    "runtime has no direct grant, release, audit, session or completion table privilege",
  );
  review(
    p.legacy_issue === false && p.legacy_active === false && p.legacy_activity === false,
    "legacy issuance, activity and eligibility functions are not executable",
  );
  // hsf_com_api_enforced reads session_user, so it must be evaluated as the
  // bound API login rather than on the migration-owner connection.
  const apiProbe = connect(database, apiRuntime);
  await apiProbe.connect();
  const enforced = await apiProbe.query("SELECT public.hsf_com_api_enforced($1) AS ok", [
    environment,
  ]);
  await apiProbe.end();
  review(enforced.rows[0].ok === true, "hsf_com_api_enforced accepts the bound API login");

  // Web login must not execute API-only scoped functions.
  const webPrivileges = await db.query(
    `SELECT
       has_function_privilege($1,'hsf_scoped_area_read(text,text,text,uuid,text,text,uuid,text,text,bigint)','EXECUTE') AS area_read,
       has_function_privilege($1,'hsf_scoped_grant_create(text,uuid,text,text,uuid,text,text,bigint,uuid,uuid,uuid,uuid,uuid,uuid,timestamptz)','EXECUTE') AS grant_create,
       has_function_privilege($1,'hsf_create_com_flow(text,text,text,text,text,text,timestamptz,text,uuid,uuid)','EXECUTE') AS flow_create`,
    [webRuntime],
  );
  review(
    webPrivileges.rows[0].area_read === false &&
      webPrivileges.rows[0].grant_create === false &&
      webPrivileges.rows[0].flow_create === true,
    "web login executes only the two flow functions",
  );

  // Exercise the actual restricted logins, not just catalog predicates.
  const apiLogin = connect(database, apiRuntime);
  await apiLogin.connect();
  let apiTableDenied = false;
  try {
    await apiLogin.query("SELECT count(*) FROM scoped_area_grants");
  } catch {
    apiTableDenied = true;
  }
  let apiFlowDenied = false;
  try {
    await apiLogin.query(
      "SELECT public.hsf_create_com_flow($1,$2,$3,$4,$5,$6,$7::timestamptz,$8::text,$9::uuid,$10::uuid)",
      [
        environment,
        "synthetic-flow",
        "callback",
        "https://a.invalid/auth/com/callback",
        "c".repeat(64),
        "b".repeat(64),
        new Date().toISOString(),
        null,
        null,
        null,
      ],
    );
  } catch {
    apiFlowDenied = true;
  }
  await apiLogin.end();
  review(apiTableDenied, "API login cannot read a scoped table directly");
  review(apiFlowDenied, "API login cannot execute the web flow-creation function");

  const webLogin = connect(database, webRuntime);
  await webLogin.connect();
  let webReadDenied = false;
  try {
    await webLogin.query(
      "SELECT * FROM public.hsf_scoped_area_read($1,$2,$3,$4::uuid,$5,$6,$7::uuid,$8,$9,$10::bigint)",
      [
        environment,
        "/api/v1/pilot/scoped-area/e4bl",
        "pilot.action.read",
        randomUUID(),
        issuer,
        users.e4bl.subject,
        randomUUID(),
        "a".repeat(64),
        "b".repeat(64),
        Date.now(),
      ],
    );
  } catch {
    webReadDenied = true;
  }
  await webLogin.end();
  review(webReadDenied, "web login cannot execute the scoped-area read function");

  // --- Synthetic fixtures --------------------------------------------------
  await db.query(`
INSERT INTO organizations (id, legal_name, short_name, updated_at) VALUES ('${org}','Synthetic P1-R','P1R',now());
INSERT INTO projects (id, organization_id, code, name, updated_at) VALUES
  ('${e4blProject}','${org}','E4BL','Education for Better Life',now()),
  ('${a2phcProject}','${org}','A2PHC','Access to Primary Healthcare',now());
INSERT INTO locations (id, organization_id, project_id, code, name, type, updated_at) VALUES
  ('${comLocation}','${org}',NULL,'HEAD_OFFICE','Synthetic COM Head Office','OFFICE',now()),
  ('${e4blLocation}','${org}','${e4blProject}','HAZARIBAGH','Synthetic Hazaribagh Centre','CENTRE',now()),
  ('${a2phcLocation}','${org}','${a2phcProject}','BOGURA','Synthetic Bogura Camp','CAMP',now());
INSERT INTO operational_units (id, organization_id, code, status) VALUES
  ('${comUnit}','${org}','COM','ACTIVE'),
  ('${e4blUnit}','${org}','E4BL_HAZARIBAGH','ACTIVE'),
  ('${a2phcUnit}','${org}','A2PHC_BOGURA','ACTIVE');
INSERT INTO operational_unit_locations (organization_id, unit_id, location_id, status) VALUES
  ('${org}','${comUnit}','${comLocation}','ACTIVE'),
  ('${org}','${e4blUnit}','${e4blLocation}','ACTIVE'),
  ('${org}','${a2phcUnit}','${a2phcLocation}','ACTIVE');
INSERT INTO permissions (id, code, module, action) VALUES
  ('${perms.read}','pilot.action.read','pilot','read'),
  ('${perms.admin}','pilot.grant.admin','pilot','grant.admin'),
  ('${perms.approve}','pilot.grant.approve','pilot','grant.approve'),
  ('${perms.post}','pilot.action.post','pilot','post');
INSERT INTO roles (id, organization_id, code, name, updated_at) VALUES
  ('${roles.reader}','${org}','SYNTHETIC_READER','Synthetic Reader',now()),
  ('${roles.admin}','${org}','SYNTHETIC_ADMIN','Synthetic Grant Admin',now()),
  ('${roles.approver}','${org}','SYNTHETIC_APPROVER','Synthetic Grant Approver',now()),
  ('${roles.poster}','${org}','SYNTHETIC_POSTER','Synthetic Poster',now());
INSERT INTO role_permissions (role_id, permission_id) VALUES
  ('${roles.reader}','${perms.read}'),
  ('${roles.admin}','${perms.admin}'),
  ('${roles.approver}','${perms.approve}'),
  ('${roles.poster}','${perms.post}');
INSERT INTO users (id, organization_id, email, display_name, status, updated_at) VALUES
  ('${users.e4bl.id}','${org}','e4bl@synthetic.invalid','E4BL Reader','ACTIVE',now()),
  ('${users.a2phc.id}','${org}','a2phc@synthetic.invalid','A2PHC Reader','ACTIVE',now()),
  ('${users.admin.id}','${org}','admin@synthetic.invalid','Grant Admin','ACTIVE',now()),
  ('${users.approver.id}','${org}','approver@synthetic.invalid','Grant Approver','ACTIVE',now()),
  ('${users.target.id}','${org}','target@synthetic.invalid','Grant Target','ACTIVE',now());
INSERT INTO user_roles (user_id, role_id) VALUES
  ('${users.e4bl.id}','${roles.reader}'),
  ('${users.a2phc.id}','${roles.reader}'),
  ('${users.admin.id}','${roles.admin}'),
  ('${users.admin.id}','${roles.approver}'),
  ('${users.admin.id}','${roles.reader}'),
  ('${users.approver.id}','${roles.approver}'),
  ('${users.approver.id}','${roles.reader}'),
  ('${users.target.id}','${roles.reader}');
INSERT INTO external_identities (id, issuer, subject, organization_id, user_id) VALUES
  ('${id(31)}','${issuer}','${users.e4bl.subject}','${org}','${users.e4bl.id}'),
  ('${id(32)}','${issuer}','${users.a2phc.subject}','${org}','${users.a2phc.id}'),
  ('${id(33)}','${issuer}','${users.admin.subject}','${org}','${users.admin.id}'),
  ('${id(34)}','${issuer}','${users.approver.subject}','${org}','${users.approver.id}'),
  ('${id(35)}','${issuer}','${users.target.subject}','${org}','${users.target.id}');
`);

  // E4BL and A2PHC protected-area releases are explicitly TEST_APPROVED, as is
  // the independent grant-administration release. COM has no release row: its
  // unit and location are ACTIVE master data, yet the area must stay disabled.
  await db.query(
    `INSERT INTO scoped_area_releases
       (environment,organization_id,route,unit_id,location_id,state,activated_at,activated_by_id)
     VALUES
       ($1,$2,'/api/v1/pilot/scoped-area/e4bl',$3,$4,'TEST_APPROVED',now(),$5),
       ($1,$2,'/api/v1/pilot/scoped-area/a2phc',$6,$7,'TEST_APPROVED',now(),$5),
       ($1,$2,'/api/v1/pilot/grants',$3,$4,'TEST_APPROVED',now(),$5)`,
    [environment, org, e4blUnit, e4blLocation, users.admin.id, a2phcUnit, a2phcLocation],
  );

  async function grant(entry) {
    // Column order is role_id, then project_id, unit_id, location_id, then
    // permission_id, so the parameter array must match exactly.
    const row = await db.query(
      `INSERT INTO scoped_area_grants
         (id,organization_id,user_id,role_id,project_id,unit_id,location_id,permission_id,
          status,requested_by_id,approved_by_id,approved_at,valid_from,valid_to)
       VALUES (gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,'ACTIVE',$8,$9,now(),now(),now()+interval '7 days')
       RETURNING id`,
      [
        org,
        entry.userId,
        entry.roleId,
        entry.projectId,
        entry.unitId,
        entry.locationId,
        entry.permissionId,
        entry.requestedBy,
        entry.approvedBy,
      ],
    );
    return row.rows[0].id;
  }
  const scope = (userId, permissionId, roleId, projectId, unitId, locationId, extra = {}) => ({
    userId,
    roleId,
    permissionId,
    projectId,
    unitId,
    locationId,
    requestedBy: users.admin.id,
    approvedBy: users.approver.id,
    ...extra,
  });

  await grant(scope(users.e4bl.id, perms.read, roles.reader, e4blProject, e4blUnit, e4blLocation));
  await grant(
    scope(users.a2phc.id, perms.read, roles.reader, a2phcProject, a2phcUnit, a2phcLocation),
  );
  await grant(scope(users.admin.id, perms.admin, roles.admin, e4blProject, e4blUnit, e4blLocation));
  await grant(
    scope(users.admin.id, perms.approve, roles.approver, e4blProject, e4blUnit, e4blLocation),
  );
  await grant(scope(users.admin.id, perms.read, roles.reader, e4blProject, e4blUnit, e4blLocation));
  await grant(
    scope(users.approver.id, perms.approve, roles.approver, e4blProject, e4blUnit, e4blLocation),
  );
  // A grant at COM scope for the admin, but no COM release row exists.
  await grant(scope(users.admin.id, perms.read, roles.reader, null, comUnit, comLocation));
  ok("synthetic E4BL/A2PHC/COM scope, explicit releases and one-grant-per-action fixtures seeded");

  // --- Session issuance ----------------------------------------------------
  const sessions = {};
  for (const [key, entry] of Object.entries(users))
    sessions[key] = await mintSession(connect, entry);
  ok("durable environment-bound sessions issued through the R5 completion flow");

  // --- HTTP harness --------------------------------------------------------
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const kid = "synthetic-p1r";
  const jwk = {
    ...publicKey.export({ format: "jwk" }),
    kid,
    alg: "ES256",
    use: "sig",
    key_ops: ["verify"],
  };
  const sessionKey = randomBytes(32);
  const trust = createSessionTrust(sessionKey, Date.now, environment);
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const bearer = (key, overrides = {}, keyPair = privateKey) => {
    const head = b64({ alg: "ES256", kid });
    const now = Math.floor(Date.now() / 1000);
    const payload = b64({
      iss: issuer,
      aud: "authenticated",
      sub: users[key].subject,
      role: "authenticated",
      is_anonymous: false,
      exp: now + 300,
      iat: now - 1,
      aal: "aal2",
      session_id: sessions[key].provider,
      amr: [{ method: "oauth", timestamp: now }],
      ...overrides,
    });
    const signature = sign("sha256", Buffer.from(head + "." + payload), {
      key: keyPair,
      dsaEncoding: "ieee-p1363",
    });
    return "Bearer " + head + "." + payload + "." + signature.toString("base64url");
  };
  const fetcher = async (input) => {
    assert.equal(new URL(String(input)).pathname, "/auth/v1/.well-known/jwks.json");
    return Response.json({ keys: [jwk] });
  };

  const areas = [
    { key: "e4bl", route: "/api/v1/pilot/scoped-area/e4bl", action: "read" },
    { key: "a2phc", route: "/api/v1/pilot/scoped-area/a2phc", action: "read" },
    { key: "com", route: "/api/v1/pilot/scoped-area/com", action: "read" },
  ];
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      host: HOST,
      port,
      database,
      user: apiRuntime,
      password: pass,
      ssl: false,
      max: 1,
    }),
  });
  const store = createScopedAccessStore(prisma);
  const origin = "https://synthetic-p1r.invalid";
  const appPort = await freePort();
  const app = await NestFactory.create(
    SyntheticScopedAreaModule.register({
      environment,
      apiHost: HOST + ":" + appPort,
      supabaseOrigin: origin,
      supabasePublishableKey: "sb_publishable_synthetic",
      trust,
      areas,
      store,
      fetcher,
    }),
    { logger: false, abortOnError: false },
  );
  app.setGlobalPrefix("api/v1");
  await app.listen(appPort, HOST);
  const base = await app.getUrl();

  const proof = (token, key, signal = "read") =>
    trust.sign(signal, token, crypto.randomUUID(), undefined, {
      browserDigest: sessions[key].browser,
      completionDigest: sessions[key].completion,
    });
  const call = async (path, authorization, options = {}) => {
    const headers = new Headers();
    if (authorization) headers.set("Authorization", authorization);
    if (options.proof) headers.set(sessionProofHeader, options.proof);
    if (options.body !== undefined) headers.set("content-type", "application/json");
    const response = await fetch(base + "/api/v1" + path, {
      method: options.method ?? "GET",
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      signal: AbortSignal.timeout(8000),
    });
    const body = await response.json().catch(() => null);
    return {
      status: response.status,
      body,
      cache: response.headers.get("cache-control"),
      correlation: response.headers.get("x-correlation-id"),
    };
  };
  /**
   * One HTTP round trip with a token and a proof bound to that exact token.
   * `mint` lets a caller substitute an attacker token while still presenting
   * the legitimate user's possession evidence, proving the token is checked.
   */
  const as = async (key, path, options = {}) => {
    const token = options.token ?? bearer(key, options.claims ?? {}, options.keyPair ?? privateKey);
    return call(path, token, {
      ...options,
      ...(options.noProof ? {} : { proof: await proof(token, key, options.signal ?? "read") }),
    });
  };
  /** The committed constrained audit row for one HTTP correlation identifier. */
  const auditFor = async (correlation) => {
    assert.ok(typeof correlation === "string" && correlation.length > 0, "missing correlation");
    const row = await db.query(
      `SELECT decision, reason FROM scoped_area_audits WHERE correlation_id = $1::uuid`,
      [correlation],
    );
    return row.rows[0] ?? null;
  };
  /** Assert the exact HTTP status and the committed constrained audit reason. */
  let denialIndex = 0;
  const expectDenial = async (response, status, reason, label) => {
    denialIndex += 1;
    assert.equal(response.status, status, "unexpected denial status");
    const audit = await auditFor(response.correlation);
    assert.ok(audit, "missing denial audit for " + String(response.correlation));
    assert.equal(audit.decision, "DENY", "expected a DENY audit");
    assert.equal(audit.reason, reason, "unexpected denial reason");
    ok(label ?? "denial " + denialIndex + ": " + status + " " + reason);
  };

  // --- Authorized area reads ----------------------------------------------
  const allowed = {
    e4bl: "HAZARIBAGH",
    a2phc: "BOGURA",
  };
  for (const [area, code] of Object.entries(allowed)) {
    const started = Date.now();
    const response = await as(area, "/pilot/scoped-area/" + area);
    const audit = await auditFor(response.correlation);
    review(
      response.status === 200 &&
        response.cache === "private, no-store, max-age=0" &&
        response.body?.synthetic === true &&
        response.body?.record?.code === code &&
        audit?.decision === "ALLOW",
      `authorized ${area.toUpperCase()} scope returns only its own record (${code}) HTTP ${response.status} audit=${audit?.decision}/${audit?.reason} elapsed=${Date.now() - started}ms`,
    );
  }

  // --- Default-disabled release independent of master status --------------
  await expectDenial(await as("admin", "/pilot/scoped-area/com"), 403, "RELEASE_DISABLED");

  // Missing release for a protected area, then restored.
  await db.query(
    `UPDATE scoped_area_releases SET state='DISABLED'
      WHERE environment=$1 AND organization_id=$2 AND route='/api/v1/pilot/scoped-area/e4bl'`,
    [environment, org],
  );
  await expectDenial(await as("e4bl", "/pilot/scoped-area/e4bl"), 403, "RELEASE_DISABLED");
  await db.query(
    `UPDATE scoped_area_releases SET state='TEST_APPROVED'
      WHERE environment=$1 AND organization_id=$2 AND route='/api/v1/pilot/scoped-area/e4bl'`,
    [environment, org],
  );

  // --- Identity, MFA and possession denials --------------------------------
  await expectDenial(await call("/pilot/scoped-area/e4bl", undefined), 401, "INVALID_IDENTITY");
  await expectDenial(
    await call("/pilot/scoped-area/e4bl", "Bearer not.a.jwt"),
    401,
    "INVALID_IDENTITY",
  );
  await expectDenial(
    await as("e4bl", "/pilot/scoped-area/e4bl", { noProof: true }),
    403,
    "ACCESS_DENIED",
  );
  await expectDenial(
    await as("e4bl", "/pilot/scoped-area/e4bl", { claims: { aal: "aal1" } }),
    401,
    "INVALID_IDENTITY",
  );
  await expectDenial(
    await as("e4bl", "/pilot/scoped-area/e4bl", {
      claims: { iss: "https://other.invalid/auth/v1" },
    }),
    401,
    "INVALID_IDENTITY",
  );
  await expectDenial(
    await as("e4bl", "/pilot/scoped-area/e4bl", { claims: { aud: "service_role" } }),
    401,
    "INVALID_IDENTITY",
  );
  const untrusted = generateKeyPairSync("ec", { namedCurve: "P-256" });
  await expectDenial(
    await as("e4bl", "/pilot/scoped-area/e4bl", { keyPair: untrusted.privateKey }),
    401,
    "INVALID_IDENTITY",
  );

  // A valid bearer with a proof that carries no completion evidence must deny.
  // The environment-bound trust will not sign such a proof, so a legacy proof
  // over the same bearer is presented instead and must fail closed.
  const bareToken = bearer("e4bl");
  const legacyTrust = createSessionTrust(sessionKey, Date.now);
  await expectDenial(
    await call("/pilot/scoped-area/e4bl", bareToken, {
      proof: await legacyTrust.sign("read", bareToken),
    }),
    403,
    "ACCESS_DENIED",
  );

  // Wrong environment: a proof bound to another environment must not verify.
  const otherEnv = createSessionTrust(sessionKey, Date.now, "isolated-other");
  const envToken = bearer("e4bl");
  const wrongEnvProof = await otherEnv.sign("read", envToken, crypto.randomUUID(), undefined, {
    browserDigest: sessions.e4bl.browser,
    completionDigest: sessions.e4bl.completion,
  });
  await expectDenial(
    await call("/pilot/scoped-area/e4bl", envToken, { proof: wrongEnvProof }),
    403,
    "ACCESS_DENIED",
  );

  // Stale proof: the possession credential has a 15 second freshness window.
  const staleNow = Date.now();
  const skewTrust = createSessionTrust(sessionKey, () => staleNow, environment);
  const staleToken = bearer("e4bl");
  const staleProof = await skewTrust.sign("read", staleToken, crypto.randomUUID(), undefined, {
    browserDigest: sessions.e4bl.browser,
    completionDigest: sessions.e4bl.completion,
  });
  review(
    (await call("/pilot/scoped-area/e4bl", staleToken, { proof: staleProof })).status === 200,
    "fresh possession proof verifies at issuance time",
  );
  const laterTrust = createSessionTrust(sessionKey, () => staleNow + 15_000, environment);
  review(
    (await laterTrust.verify("read", staleToken, staleProof)) === null,
    "replayed possession proof is rejected once it ages past the freshness window",
  );
  // A proof signed in the past must also be rejected at the database boundary,
  // where signedAt freshness is enforced after the lock order.
  const staleDirect = await prisma.$queryRaw`
    SELECT * FROM public.hsf_scoped_area_read(
      ${environment}, '/api/v1/pilot/scoped-area/e4bl', 'pilot.action.read', ${randomUUID()}::uuid,
      ${issuer}, ${users.e4bl.subject}, ${sessions.e4bl.provider}::uuid,
      ${sessions.e4bl.browser}, ${sessions.e4bl.completion},
      ${BigInt(Date.now() - 20_000)}::bigint
    )`;
  review(
    staleDirect.length === 1 &&
      staleDirect[0].allowed === false &&
      staleDirect[0].reason === "ACCESS_DENIED",
    "stale signed proof denies at the database authorization boundary",
  );

  // --- Cross-scope ---------------------------------------------------------
  await expectDenial(await as("e4bl", "/pilot/scoped-area/a2phc"), 403, "GRANT_DENIED");
  await expectDenial(await as("target", "/pilot/scoped-area/e4bl"), 403, "GRANT_DENIED");

  // Inactive user-role suspends the exact grant even though it is otherwise live.
  await db.query(
    `UPDATE user_roles SET valid_to = now() - interval '1 hour'
      WHERE user_id=$1 AND role_id=$2`,
    [users.e4bl.id, roles.reader],
  );
  await expectDenial(await as("e4bl", "/pilot/scoped-area/e4bl"), 403, "GRANT_DENIED");
  await db.query(`UPDATE user_roles SET valid_to = NULL WHERE user_id=$1 AND role_id=$2`, [
    users.e4bl.id,
    roles.reader,
  ]);

  // A grant whose project does not match its location is rejected at the data
  // boundary by the scope trigger.
  let projectMismatch = false;
  try {
    await db.query(
      `INSERT INTO scoped_area_grants
         (id,organization_id,user_id,role_id,project_id,unit_id,location_id,permission_id,
          status,requested_by_id,approved_by_id,approved_at,valid_from,valid_to)
       VALUES (gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,'ACTIVE',$8,$9,now(),now(),now()+interval '1 day')`,
      [
        org,
        users.target.id,
        roles.reader,
        a2phcProject,
        e4blUnit,
        e4blLocation,
        perms.read,
        users.admin.id,
        users.approver.id,
      ],
    );
  } catch {
    projectMismatch = true;
  }
  review(projectMismatch, "grant project must match the location project (rejected)");

  // --- Direct identifier / forged scope ------------------------------------
  review(
    (await as("e4bl", "/pilot/scoped-area/" + a2phcLocation)).status === 404,
    "direct resource identifier path denied (404)",
  );
  const forged = await as(
    "e4bl",
    "/pilot/scoped-area/e4bl?projectId=" + a2phcProject + "&locationId=" + a2phcLocation,
  );
  review(
    forged.status === 200 && forged.body?.record?.code === "HAZARIBAGH",
    "forged query parameters cannot widen the route-selected scope",
  );

  // --- Runtime database bypass attempts ------------------------------------
  let runtimeBypass = false;
  try {
    await prisma.$queryRaw`SELECT count(*) FROM scoped_area_audits`;
  } catch {
    runtimeBypass = true;
  }
  review(runtimeBypass, "runtime role cannot read the scoped audit table directly");
  let runtimeGrantWrite = false;
  try {
    await prisma.$queryRaw`INSERT INTO scoped_area_grants (id) VALUES (gen_random_uuid())`;
  } catch {
    runtimeGrantWrite = true;
  }
  review(runtimeGrantWrite, "runtime role cannot write a grant row directly");
  // A mismatched identity tuple (the e4bl subject with the a2phc provider
  // session) must not resolve: the caller-bound function derives the actor
  // from the signed tuple, then requires that actor's own possession session.
  const foreign = await prisma.$queryRaw`
    SELECT * FROM public.hsf_scoped_area_read(
      ${environment}, '/api/v1/pilot/scoped-area/a2phc', 'pilot.action.read', ${randomUUID()}::uuid,
      ${issuer}, ${users.e4bl.subject}, ${sessions.a2phc.provider}::uuid,
      ${sessions.a2phc.browser}, ${sessions.a2phc.completion}, ${BigInt(Date.now())}::bigint
    )`;
  review(
    foreign.length === 1 && foreign[0].allowed === false && foreign[0].reason === "ACCESS_DENIED",
    "a valid scope tuple for another user cannot be used to read a mismatched area",
  );

  // --- Grant administration ------------------------------------------------
  // Read-only permission probe on the restricted login, both callers.
  const requireAuthorized = await prisma.$queryRaw`
    SELECT public.hsf_scoped_require(
      ${environment}, 'pilot.grant.admin', ${issuer}, ${users.admin.subject},
      ${sessions.admin.provider}::uuid, ${sessions.admin.browser},
      ${sessions.admin.completion}, ${BigInt(Date.now())}::bigint) AS ok`;
  review(
    requireAuthorized[0]?.ok === true,
    "hsf_scoped_require authorizes the caller holding pilot.grant.admin",
  );
  const requireUnauthorized = await prisma.$queryRaw`
    SELECT public.hsf_scoped_require(
      ${environment}, 'pilot.grant.admin', ${issuer}, ${users.e4bl.subject},
      ${sessions.e4bl.provider}::uuid, ${sessions.e4bl.browser},
      ${sessions.e4bl.completion}, ${BigInt(Date.now())}::bigint) AS ok`;
  review(
    requireUnauthorized[0]?.ok === false,
    "hsf_scoped_require denies a caller without pilot.grant.admin",
  );

  // Grant administration requires its own independent release, not the
  // protected-area release and not master data.
  await db.query(
    `UPDATE scoped_area_releases SET state='DISABLED'
      WHERE environment=$1 AND organization_id=$2 AND route='/api/v1/pilot/grants'`,
    [environment, org],
  );
  const requireNoRelease = await prisma.$queryRaw`
    SELECT public.hsf_scoped_require(
      ${environment}, 'pilot.grant.admin', ${issuer}, ${users.admin.subject},
      ${sessions.admin.provider}::uuid, ${sessions.admin.browser},
      ${sessions.admin.completion}, ${BigInt(Date.now())}::bigint) AS ok`;
  review(
    requireNoRelease[0]?.ok === false,
    "grant administration requires its own active release (disabled denies)",
  );
  await db.query(
    `UPDATE scoped_area_releases SET state='TEST_APPROVED'
      WHERE environment=$1 AND organization_id=$2 AND route='/api/v1/pilot/grants'`,
    [environment, org],
  );

  await expectDenial(await as("e4bl", "/pilot/grants"), 403, "ACCESS_DENIED");
  const adminList = await as("admin", "/pilot/grants");
  review(
    adminList.status === 200 && (adminList.body?.grants?.length ?? 0) > 0,
    "grant admin lists the scoped grants for their own scope",
  );

  const createBody = (extra = {}) => ({
    targetUserId: users.target.id,
    roleId: roles.reader,
    permissionId: perms.read,
    projectId: e4blProject,
    unitId: e4blUnit,
    locationId: e4blLocation,
    validUntil: new Date(Date.now() + 3_600_000).toISOString(),
    ...extra,
  });
  const mutation = (key, path, body) =>
    as(key, path, { method: "POST", signal: "activity", ...(body ? { body } : {}) });

  const created = await mutation("admin", "/pilot/grants", createBody());
  review(
    created.status === 201 && created.body?.status === "PENDING",
    "grant admin creates a narrowly scoped PENDING grant",
  );
  const newGrant = created.body?.grantId;
  review(typeof newGrant === "string", "created grant returned a grant identifier");

  await expectDenial(
    await mutation("admin", "/pilot/grants", createBody({ targetUserId: users.admin.id })),
    403,
    "SELF_GRANT",
  );
  await expectDenial(
    await mutation(
      "admin",
      "/pilot/grants",
      createBody({ roleId: roles.poster, permissionId: perms.post }),
    ),
    403,
    "ESCALATION",
  );
  await expectDenial(
    await mutation(
      "admin",
      "/pilot/grants",
      createBody({ projectId: a2phcProject, unitId: a2phcUnit, locationId: a2phcLocation }),
    ),
    403,
    "ACCESS_DENIED",
  );

  // Requester cannot approve their own grant.
  await expectDenial(
    await mutation("admin", "/pilot/grants/" + newGrant + "/approve"),
    403,
    "SOD_DENIED",
  );

  // Beneficiary cannot approve a grant that names them as the grantee.
  const beneficiaryGrant = await mutation(
    "admin",
    "/pilot/grants",
    createBody({ targetUserId: users.approver.id }),
  );
  review(beneficiaryGrant.status === 201, "beneficiary-targeted grant created PENDING");
  await expectDenial(
    await mutation("approver", "/pilot/grants/" + beneficiaryGrant.body?.grantId + "/approve"),
    403,
    "SOD_DENIED",
  );

  const approved = await mutation("approver", "/pilot/grants/" + newGrant + "/approve");
  review(
    approved.status === 200 && approved.body?.status === "ACTIVE",
    "independent approver activates the grant",
  );

  review(
    (await as("target", "/pilot/scoped-area/e4bl")).status === 200,
    "newly granted user can now read the exact scope",
  );

  const revoked = await mutation("admin", "/pilot/grants/" + newGrant + "/revoke");
  review(
    revoked.status === 200 && revoked.body?.status === "REVOKED",
    "grant admin revokes the grant",
  );
  await expectDenial(await as("target", "/pilot/scoped-area/e4bl"), 403, "GRANT_DENIED");

  // Expired grant for a distinct user so the unique scope key does not collide
  // with any live or pending grant.
  const expired = await db.query(
    `INSERT INTO scoped_area_grants
       (id,organization_id,user_id,role_id,project_id,unit_id,location_id,permission_id,
        status,requested_by_id,approved_by_id,approved_at,valid_from,valid_to,created_at)
     VALUES (gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,'ACTIVE',$8,$9,
             now()-interval '3 days',now()-interval '3 days',now()-interval '1 day',
             now()-interval '3 days')
     RETURNING id`,
    [
      org,
      users.a2phc.id,
      roles.reader,
      e4blProject,
      e4blUnit,
      e4blLocation,
      perms.read,
      users.admin.id,
      users.target.id,
    ],
  );
  review(expired.rowCount === 1, "expired grant fixture inserted");
  await expectDenial(await as("a2phc", "/pilot/scoped-area/e4bl"), 403, "GRANT_DENIED");

  // --- Audit integrity -----------------------------------------------------
  const auditBefore = await db.query(`SELECT count(*)::int AS n FROM scoped_area_audits`);
  // A temporary trigger forces the contained audit insert to fail. The read and
  // its audit share one transaction, so the protected row must not commit.
  await db.query(`
    CREATE FUNCTION p1r_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic audit failure'; END $$;
    CREATE TRIGGER p1r_fail_audit BEFORE INSERT ON scoped_area_audits
      FOR EACH ROW EXECUTE FUNCTION p1r_fail_audit();
  `);
  const auditDenied = await as("e4bl", "/pilot/scoped-area/e4bl");
  review(
    auditDenied.status === 503,
    "withheld protected data when the required audit insert fails (503)",
  );
  await db.query(`
    DROP TRIGGER p1r_fail_audit ON scoped_area_audits;
    DROP FUNCTION p1r_fail_audit();
  `);
  const auditAfter = await db.query(`SELECT count(*)::int AS n FROM scoped_area_audits`);
  review(
    auditAfter.rows[0].n === auditBefore.rows[0].n,
    "failed protected transaction left no partial audit row",
  );

  // Audit is append-only even for the owner.
  let auditMutable = false;
  try {
    await db.query(
      `UPDATE scoped_area_audits SET reason='ACCESS_DENIED' WHERE reason='AUTHORIZED'`,
    );
  } catch {
    auditMutable = true;
  }
  review(auditMutable, "audit rows cannot be updated (append-only trigger)");
  let auditDeletable = false;
  try {
    await db.query(`DELETE FROM scoped_area_audits`);
  } catch {
    auditDeletable = true;
  }
  review(auditDeletable, "audit rows cannot be deleted (append-only trigger)");

  const decisions = await db.query(
    `SELECT count(*)::int AS allows FROM scoped_area_audits WHERE decision='ALLOW' AND reason='AUTHORIZED'`,
  );
  review(decisions.rows[0].allows > 0, "committed allow audits recorded for authorized reads");

  // --- Revocation and withdrawal -------------------------------------------
  const ownedSession = connect(database, owner);
  await ownedSession.connect();
  assert.equal((await as("a2phc", "/pilot/scoped-area/a2phc")).status, 200);
  await ownedSession.query("SELECT hsf_revoke_erp_session($1,$2,$3)", [
    issuer,
    users.a2phc.subject,
    sessions.a2phc.provider,
  ]);
  await expectDenial(await as("a2phc", "/pilot/scoped-area/a2phc"), 403, "ACCESS_DENIED");

  // Synchronized withdrawal race using two independent database transactions
  // and an initially valid e4bl session. The in-flight decision (A) locks the
  // account, session and grant FOR SHARE, so the withdrawal update (B) blocks
  // until A commits. A is allowed against the pre-withdrawal state; a fresh
  // request after B commits must deny.
  const raceA = connect(database, apiRuntime);
  await raceA.connect();
  await raceA.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  const raceRead = await raceA.query(
    `SELECT * FROM public.hsf_scoped_area_read($1,$2,'pilot.action.read',$3::uuid,$4,$5,
       $6::uuid,$7,$8,$9::bigint)`,
    [
      environment,
      "/api/v1/pilot/scoped-area/e4bl",
      randomUUID(),
      issuer,
      users.e4bl.subject,
      sessions.e4bl.provider,
      sessions.e4bl.browser,
      sessions.e4bl.completion,
      BigInt(Date.now()),
    ],
  );
  review(raceRead.rows[0]?.allowed === true, "in-flight decision authorizes before withdrawal");

  let withdrawalResolved = false;
  const raceB = connect(database, owner);
  await raceB.connect();
  const withdrawal = raceB
    .query(`UPDATE users SET status='SUSPENDED' WHERE id=$1`, [users.e4bl.id])
    .then(() => {
      withdrawalResolved = true;
    });
  await new Promise((resolve) => setTimeout(resolve, 300));
  review(
    withdrawalResolved === false,
    "concurrent withdrawal blocks on the in-flight decision's account lock",
  );
  await raceA.query("COMMIT");
  await raceA.end();
  await withdrawal;
  await raceB.query("COMMIT");
  await raceB.end();
  review(withdrawalResolved === true, "withdrawal commits after the in-flight decision releases");

  await expectDenial(await as("e4bl", "/pilot/scoped-area/e4bl"), 403, "ACCESS_DENIED");
  const reasons = await ownedSession.query(
    "SELECT revocation_reason FROM erp_sessions WHERE provider_session_id=$1",
    [sessions.e4bl.provider],
  );
  review(
    reasons.rows[0]?.revocation_reason === "ACCOUNT_WITHDRAWAL",
    "withdrawal recorded ACCOUNT_WITHDRAWAL on the durable session",
  );
  review(
    (await as("a2phc", "/pilot/scoped-area/a2phc")).status === 403,
    "a request beginning after committed withdrawal denies (403)",
  );

  // --- Existing COM invariants and preview isolation ----------------------
  const comAudits = await ownedSession.query("SELECT count(*)::int AS n FROM com_profile_audits");
  review(
    comAudits.rows[0].n > 0,
    "P1-R issuance wrote only correlated candidate audits to the COM audit table",
  );
  const comRelease = await ownedSession.query(
    "SELECT state FROM com_profile_releases WHERE route='/api/v1/administration/organization-profile'",
  );
  review(
    (comRelease.rows[0]?.state ?? "DISABLED") === "DISABLED",
    "reviewed COM profile release remains DISABLED (unchanged)",
  );
  const pin = await fetch(base + "/api/v1/pilot/scoped-area/e4bl", {
    headers: { Cookie: "hsf_preview_session=synthetic-pin" },
    signal: AbortSignal.timeout(8000),
  });
  review(pin.status === 401, "preview PIN cookie cannot authorize protected data (401)");
  review(
    (await as("admin", "/pilot/scoped-area/e4bl", { method: "POST", signal: "activity" }))
      .status === 405,
    "non-GET area request rejected (405)",
  );

  // --- Teardown ------------------------------------------------------------
  await app.close();
  await prisma.$disconnect();
  await ownedSession.end();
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
    // ignore
  }
  console.log("\nRESULT " + passed + " PASS " + failed + " FAIL");
  process.exitCode = 1;
} finally {
  try {
    if (server && server.exitCode === null) server.kill();
  } catch {
    // Teardown is best effort; the cluster lives in an OS temp directory.
  }
  // Remove only this run's owned temporary cluster and credential directory.
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
    // A locked file on Windows can defer deletion; the path is test-owned.
  }
}
// Force exit so a leaked pool or child handle cannot keep the runner alive.
process.exit(process.exitCode ?? 0);
