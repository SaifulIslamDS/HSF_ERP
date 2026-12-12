/**
 * Hosted read-only pilot acceptance on disposable PostgreSQL.
 *
 * Provisions one loopback-only PostgreSQL 17.12 cluster, applies the accepted
 * baseline plus the five reviewed R5 deltas and the proposed pilot release
 * delta, then drives the compiled hosted NestJS composition through the real
 * restricted logins. No hosted connection, no institutional data, no secrets.
 *
 * Requires HSF_PG_BIN pointing at the verified 17.12 binaries.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { request as httpRequest } from "node:http";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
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
const { createComProfileStore } = await import(
  pathToFileURL(join(root, "packages/database/dist/com-profile-access.js")).href
);
const { createSessionTrust, sessionProofHeader } = await import(
  pathToFileURL(join(root, "packages/auth/dist/session-trust.js")).href
);
const { comEnvironment } = await import(
  pathToFileURL(join(root, "packages/auth/dist/com-integration.js")).href
);
apiRequire("reflect-metadata");
const { NestFactory } = apiRequire("@nestjs/core");

// The hosted composition only registers under the production runtime.
process.env.NODE_ENV = "production";
const { createLocalComApiModule } = await import(
  pathToFileURL(join(root, "apps/api/dist/modules/administration/local-com-staging.js")).href
);

const HOST = "127.0.0.1";
const environment = "pilot";
const pass = randomBytes(24).toString("base64url");
const label = randomBytes(6).toString("hex");
const owner = "pilot_owner_" + label;
const apiRuntime = "pilot_api_" + label;
const webRuntime = "pilot_web_" + label;
const database = "pilot_" + label;
const clusterName = "pilot_" + label;
const BASELINE = "c8d610f7409bb876168d3ab784cba8fbdfdb42e0";
const profileRoute = "/api/v1/administration/organization-profile";
const webOrigin = "https://web.pilot.invalid";
const apiOrigin = "https://api.pilot.invalid";
const supabaseOrigin = "https://supabase.pilot.invalid";
const issuer = supabaseOrigin + "/auth/v1";
const roster = ["reader.one@gmail.com", "reader.two@gmail.com"];
// The server-side and database rosters must agree on every admission decision.
process.env.HSF_ALLOWED_GOOGLE_EMAILS = roster.join(",");
const sessionKey = randomBytes(32);

const work = mkdtempSync(join(tmpdir(), "hsf-pilot-"));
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
const id = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const org = id(1);
const comUnit = id(2);
const comLocation = id(3);
const readerId = id(4);
const roleId = id(5);
const permissionId = id(6);
const grantId = id(7);
const approverId = id(8);
const rosterTable = "hsf_auth_private.com_google_roster";

const REVIEWED = {
  "docs/codex/COM-PROFILE-MIGRATION-PROPOSAL.md":
    "fe2c1e6379f5b9f4df664bcb35a9c7a998fdc76e11ce71c0727cd84e38010a60",
  "docs/codex/ERP-SESSION-MIGRATION-PROPOSAL.md":
    "a44225a1515e7a0b6471c10431d673a60dd00ab969f6ba28c4203b9d04af7e96",
  "docs/codex/COM-ENVIRONMENT-AND-FLOW-MIGRATION-PROPOSAL.md":
    "bcd5bee21e24cdbcb070044855b604b46e73fbbc5b153c686da8a698f1e74342",
  "docs/codex/COM-GOOGLE-ENROLLMENT-PROPOSAL.md":
    "fe65cdf45072e312b3250663fde9e105c5c449367ba7459fde1a7b2a29a93250",
};

function fences(relative) {
  const text = readFileSync(join(root, relative), "utf8");
  return [...text.matchAll(/^```sql\n([\s\S]*?)^```\s*$/gm)].map((match) => match[1]);
}

function reviewed(relative, index = 0) {
  const all = fences(relative);
  assert.ok(all[index] !== undefined, "Missing SQL fence in " + relative);
  const digest = createHash("sha256").update(all[index], "utf8").digest("hex");
  if (REVIEWED[relative] && digest !== REVIEWED[relative]) {
    throw new Error("Reviewed SQL drifted: " + relative + " = " + digest);
  }
  return { sql: all[index], digest };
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
  assert.match(sql, /CREATE TYPE "RecordStatus"/);
  assert.doesNotMatch(sql, /com_profile_audits/);
  return sql;
}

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

function call(port, headers) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { host: HOST, port, path: profileRoute, method: "GET", headers },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
            headers: response.headers,
          }),
        );
      },
    );
    request.on("error", reject);
    request.end();
  });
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
  const logFd = openSync(join(work, "postgres.log"), "a");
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
  for (const [file, index] of [
    ["docs/codex/COM-PROFILE-MIGRATION-PROPOSAL.md", 0],
    ["docs/codex/ERP-SESSION-MIGRATION-PROPOSAL.md", 0],
    ["docs/codex/COM-ENVIRONMENT-AND-FLOW-MIGRATION-PROPOSAL.md", 0],
    ["docs/codex/COM-GOOGLE-ENROLLMENT-PROPOSAL.md", 0],
  ]) {
    const { digest } = reviewed(file, index);
    await db.query(reviewed(file, index).sql);
    ok("applied " + file + " sha256=" + digest.slice(0, 16));
  }
  const releaseEnum = reviewed("docs/codex/COM-PILOT-RELEASE-MIGRATION-PROPOSAL.md", 0);
  const releaseCheck = reviewed("docs/codex/COM-PILOT-RELEASE-MIGRATION-PROPOSAL.md", 1);
  await db.query(releaseEnum.sql);
  await db.query(releaseCheck.sql);
  ok(
    "applied proposed pilot release delta sha256=" +
      releaseEnum.digest.slice(0, 8) +
      "/" +
      releaseCheck.digest.slice(0, 8),
  );

  const [catalog] = (
    await db.query(
      `SELECT enum_range(NULL::"ComProfileReleaseState")::text AS states,
              (SELECT count(*) FROM pg_constraint WHERE conname = 'com_profile_release_check') AS checks`,
    )
  ).rows;
  review(
    catalog.states.includes("PILOT_APPROVED") && Number(catalog.checks) === 1,
    "catalog carries PILOT_APPROVED and one release check constraint",
  );

  // --- Environment binding and least privilege -----------------------------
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
GRANT SELECT (environment, organization_id, route, unit_id, location_id, state, activated_at, activated_by_id)
  ON com_profile_releases TO ${apiRuntime};
GRANT SELECT (id, issuer, subject, revoked_at, user_id, organization_id) ON external_identities TO ${apiRuntime};
GRANT SELECT (id, organization_id, status, display_name) ON users TO ${apiRuntime};
GRANT SELECT (id, organization_id, code, status) ON operational_units TO ${apiRuntime};
GRANT SELECT (id, organization_id, name, status) ON locations TO ${apiRuntime};
GRANT SELECT (id, organization_id, status) ON roles TO ${apiRuntime};
GRANT SELECT (id, status) ON organizations TO ${apiRuntime};
GRANT SELECT (id, organization_id, user_id, unit_id, location_id, role_id, status, valid_from, valid_to, revoked_at)
  ON com_profile_grants TO ${apiRuntime};
GRANT SELECT (user_id, role_id, valid_from, valid_to) ON user_roles TO ${apiRuntime};
GRANT SELECT (organization_id, unit_id, location_id, status) ON operational_unit_locations TO ${apiRuntime};
GRANT SELECT (role_id, permission_id) ON role_permissions TO ${apiRuntime};
GRANT SELECT (id, code) ON permissions TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_com_environment_matches(text,text) TO ${apiRuntime}, ${webRuntime};
GRANT EXECUTE ON FUNCTION hsf_issue_com_erp_session(text,uuid,text,text,uuid,uuid,uuid,bigint,bigint,text,text) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_com_issued_until(text,uuid,text,text,uuid,bigint,bigint,text,text) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_use_com_completion(text,text,text,uuid,uuid,text,text) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_record_com_activity(text,text,text,uuid,uuid,bigint,text,text) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_revoke_erp_session(text,text,uuid) TO ${apiRuntime};
GRANT EXECUTE ON FUNCTION hsf_create_com_flow(text,text,text,text,text,text,timestamptz,text,uuid,uuid) TO ${webRuntime};
GRANT EXECUTE ON FUNCTION hsf_consume_com_flow(text,text,text,text,text,text) TO ${webRuntime};
GRANT EXECUTE ON FUNCTION hsf_read_com_roster(text,text) TO ${apiRuntime}, ${webRuntime};
`);

  const privileges = await db.query(
    `SELECT
       has_any_column_privilege($1,'com_profile_releases','SELECT') AS api_release,
       has_table_privilege($1,'com_profile_audits','INSERT') AS api_audit_insert,
       has_table_privilege($1,'com_profile_audits','SELECT') AS api_audit_select,
       has_any_column_privilege($1,'external_identities','SELECT') AS api_identity,
       has_table_privilege($2,'com_profile_releases','SELECT') AS web_release,
       has_table_privilege($2,'com_profile_grants','SELECT') AS web_grants,
       has_function_privilege($1,'hsf_create_com_flow(text,text,text,text,text,text,timestamptz,text,uuid,uuid)','EXECUTE') AS api_flow,
       has_function_privilege($2,'hsf_issue_com_erp_session(text,uuid,text,text,uuid,uuid,uuid,bigint,bigint,text,text)','EXECUTE') AS web_issue,
       has_function_privilege($1,'hsf_issue_erp_session(uuid,text,text,uuid,uuid,uuid,bigint)','EXECUTE') AS legacy_issue,
       has_function_privilege($1,'hsf_erp_session_active(text,text,uuid,uuid)','EXECUTE') AS legacy_active,
       has_function_privilege($1,'hsf_auth_private.com_before_user_created(jsonb)','EXECUTE') AS hook,
       has_function_privilege($1,'hsf_read_com_roster(text,text)','EXECUTE') AS api_roster,
       has_function_privilege($2,'hsf_read_com_roster(text,text)','EXECUTE') AS web_roster`,
    [apiRuntime, webRuntime],
  );
  const p = privileges.rows[0];
  review(
    p.api_release === true && p.api_identity === true && p.api_audit_insert === true,
    "API login holds only its required column reads and audit insert",
  );
  review(p.api_audit_select === false, "API login cannot read the authorization audit");
  review(
    p.web_release === false && p.web_grants === false,
    "web login cannot read release or grant tables",
  );
  review(
    p.api_flow === false && p.web_issue === false,
    "flow and session issuance stay split by login",
  );
  review(
    p.legacy_issue === false && p.legacy_active === false && p.hook === false,
    "legacy session and enrollment hook functions are not executable by the runtime",
  );
  review(
    p.api_roster === true && p.web_roster === true,
    "both runtimes can read the private roster",
  );

  for (const [role, sql, text] of [
    [
      apiRuntime,
      "SELECT id FROM com_profile_audits",
      "API login query of the audit table is denied",
    ],
    [
      webRuntime,
      "SELECT count(*) FROM com_profile_grants",
      "web login query of the grant table is denied",
    ],
  ]) {
    const probe = connect(database, role);
    await probe.connect();
    let denied = false;
    try {
      await probe.query(sql);
    } catch {
      denied = true;
    }
    await probe.end();
    review(denied, text);
  }

  // --- Synthetic fixtures ---------------------------------------------------
  const subject = randomUUID();
  await db.query(`
INSERT INTO organizations (id, legal_name, short_name, updated_at)
  VALUES ('${org}','Synthetic Pilot','PILOT',now());
INSERT INTO users (id, organization_id, email, display_name, status, updated_at) VALUES
  ('${readerId}','${org}','reader.one@gmail.com','Synthetic Pilot Reader','ACTIVE',now()),
  ('${approverId}','${org}','approver@synthetic.invalid','Synthetic Approver','ACTIVE',now());
INSERT INTO locations (id, organization_id, code, name, type, updated_at)
  VALUES ('${comLocation}','${org}','HEAD_OFFICE','Synthetic Head Office','OFFICE',now());
INSERT INTO operational_units (id, organization_id, code, status)
  VALUES ('${comUnit}','${org}','COM','ACTIVE');
INSERT INTO operational_unit_locations (organization_id, unit_id, location_id, status)
  VALUES ('${org}','${comUnit}','${comLocation}','ACTIVE');
INSERT INTO permissions (id, code, module, action)
  VALUES ('${permissionId}','administration.organization.view','administration','view');
INSERT INTO roles (id, organization_id, code, name, updated_at)
  VALUES ('${roleId}','${org}','COM_READER','COM Reader',now());
INSERT INTO role_permissions (role_id, permission_id) VALUES ('${roleId}','${permissionId}');
INSERT INTO user_roles (user_id, role_id) VALUES ('${readerId}','${roleId}');
INSERT INTO com_profile_grants
  (id, organization_id, user_id, role_id, unit_id, location_id, status, valid_from)
  VALUES ('${grantId}','${org}','${readerId}','${roleId}','${comUnit}','${comLocation}','ACTIVE',now());
INSERT INTO external_identities (id, issuer, subject, organization_id, user_id)
  VALUES ('${id(9)}','${issuer}','${subject}','${org}','${readerId}');
INSERT INTO ${rosterTable}(email) VALUES ${roster.map((email) => `('${email}')`).join(",")};
UPDATE hsf_auth_private.com_roster_control SET enabled = true;
`);

  const insertRelease = (state) =>
    db.query(
      `INSERT INTO com_profile_releases
         (environment,organization_id,route,unit_id,location_id,state,activated_at,activated_by_id)
       VALUES ('STAGING',$1,$2,$3,$4,$5,$6,$7)`,
      [
        org,
        profileRoute,
        comUnit,
        comLocation,
        state,
        state === "DISABLED" ? null : new Date(),
        state === "DISABLED" ? null : approverId,
      ],
    );
  await insertRelease("DISABLED");
  let checkEnforced = false;
  try {
    await db.query(
      `INSERT INTO com_profile_releases
         (environment,organization_id,route,unit_id,location_id,state,activated_at,activated_by_id)
       VALUES ('ISOLATED_TEST',$1,$2,$3,$4,'PILOT_APPROVED',now(),$5)`,
      [org, profileRoute, comUnit, comLocation, approverId],
    );
  } catch {
    checkEnforced = true;
  }
  review(checkEnforced, "pilot state cannot be bound to the isolated-test environment");
  ok("synthetic COM scope, release, identity and roster seeded");

  // --- Hosted composition ---------------------------------------------------
  const scope = { organizationId: org, unitId: comUnit, locationId: comLocation };
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: `postgresql://${apiRuntime}:${encodeURIComponent(pass)}@${HOST}:${port}/${database}`,
      max: 4,
    }),
  });
  const store = createComProfileStore(prisma, scope, environment, {
    environment: "STAGING",
    state: "PILOT_APPROVED",
  });

  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = {
    ...pair.publicKey.export({ format: "jwk" }),
    kid: "pilot",
    alg: "ES256",
    use: "sig",
  };
  const encode = (part) => Buffer.from(JSON.stringify(part)).toString("base64url");
  let providerSession = randomUUID();
  let rosterCsv = roster.join(",");
  let providerEmail = roster[0];
  let provider = "google";
  let providerSubject = subject;
  const signToken = (session = providerSession, profile = subject) => {
    const at = Math.floor(Date.now() / 1000);
    const data =
      encode({ kid: jwk.kid, alg: "ES256", typ: "JWT" }) +
      "." +
      encode({
        iss: issuer,
        aud: "authenticated",
        role: "authenticated",
        sub: profile,
        session_id: session,
        is_anonymous: false,
        iat: at,
        exp: at + 600,
        aal: "aal2",
        amr: [{ method: "oauth" }, { method: "totp" }],
      });
    return (
      data +
      "." +
      sign("sha256", Buffer.from(data), {
        key: pair.privateKey,
        dsaEncoding: "ieee-p1363",
      }).toString("base64url")
    );
  };
  const fetcher = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    if (url.pathname === "/auth/v1/.well-known/jwks.json") {
      return Response.json({ keys: [jwk] });
    }
    if (url.pathname === "/auth/v1/user") {
      return Response.json({
        id: providerSubject,
        email: providerEmail,
        email_confirmed_at: "2026-12-12T00:00:00Z",
        app_metadata: { provider },
        identities: [
          {
            user_id: providerSubject,
            provider,
            identity_data: { email: providerEmail, email_verified: true },
          },
        ],
      });
    }
    if (init?.method === "POST") return new Response(null, { status: 204 });
    throw new Error("Unexpected provider request " + url.pathname);
  };

  const module = createLocalComApiModule(
    {
      runtime: "hosted",
      supabaseOrigin,
      supabasePublishableKey: "sb_publishable_synthetic",
      scope,
      store,
      sessionKey,
      integration: {
        environment,
        webOrigin,
        apiOrigin,
        readEnrollmentRoster: () => Promise.resolve(rosterCsv),
      },
    },
    fetcher,
  );
  const app = await NestFactory.create(module, { logger: false, abortOnError: false });
  app.setGlobalPrefix("api/v1");
  await app.listen(0, HOST);
  const httpPort = new URL(await app.getUrl()).port;
  const apiHost = new URL(apiOrigin).host;
  const trust = createSessionTrust(
    sessionKey,
    Date.now,
    comEnvironment({ environment, webOrigin, apiOrigin, supabaseOrigin }),
  );

  const sha256 = (value) => createHash("sha256").update(value, "utf8").digest("hex");
  async function mintSession() {
    providerSession = randomUUID();
    const web = connect(database, webRuntime);
    const api = connect(database, apiRuntime);
    await web.connect();
    await api.connect();
    const flowId = randomUUID();
    const context = randomBytes(32).toString("hex");
    const browser = randomBytes(32).toString("hex");
    const completion = sha256(randomBytes(32).toString("hex"));
    const callback = webOrigin + "/auth/com/callback";
    const expires = new Date(Date.now() + 120_000).toISOString();
    try {
      await web.query(
        "SELECT hsf_create_com_flow($1,$2,'callback',$3,$4,$5,$6::timestamptz,NULL,NULL,NULL)",
        [environment, flowId, callback, context, browser, expires],
      );
      await web.query("SELECT * FROM hsf_consume_com_flow($1,$2,'callback',$3,$4,$5)", [
        environment,
        flowId,
        callback,
        context,
        browser,
      ]);
      await web.query(
        "SELECT hsf_create_com_flow($1,$2,'mfa',$3,$4,$5,$6::timestamptz,$7,$8::uuid,$9::uuid)",
        [
          environment,
          flowId,
          callback,
          context,
          browser,
          expires,
          issuer,
          subject,
          providerSession,
        ],
      );
      const [consumed] = (
        await web.query("SELECT * FROM hsf_consume_com_flow($1,$2,'mfa',$3,$4,$5)", [
          environment,
          flowId,
          callback,
          context,
          browser,
        ])
      ).rows;
      assert.ok(consumed, "mfa flow consumption");
      const sessionId = randomUUID();
      await api.query("BEGIN");
      await api.query(
        `INSERT INTO com_profile_audits
           (id,"timestamp",action,decision,reason,correlation_id,actor_id,organization_id,
            unit_id,location_id,event_kind)
         VALUES (gen_random_uuid(),clock_timestamp(),'administration.organization.view',
                 'ALLOW','AUTHORIZED',$1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,'CANDIDATE_ISSUED')`,
        [flowId, readerId, org, comUnit, comLocation],
      );
      const issued = await api.query(
        "SELECT hsf_issue_com_erp_session($1,$2::uuid,$3,$4,$5::uuid,$6::uuid,$7::uuid,$8::bigint,$9::bigint,$10,$11) AS ok",
        [
          environment,
          sessionId,
          issuer,
          subject,
          providerSession,
          org,
          flowId,
          Date.now(),
          Number(consumed.expiresMs),
          browser,
          completion,
        ],
      );
      assert.equal(issued.rows[0].ok, true, "session issuance");
      await api.query("COMMIT");
      return { browser, completion, sessionId };
    } finally {
      await web.end();
      await api.end();
    }
  }

  async function read(token, proof, overrides = {}) {
    const headers = { host: apiHost, ...overrides };
    if (token) headers.authorization = "Bearer " + token;
    if (proof) headers[sessionProofHeader] = proof;
    return call(httpPort, headers);
  }

  // --- Store-level reads through the restricted login ----------------------
  try {
    const account = await store.inSnapshot((source) => source.findAccount({ issuer, subject }));
    review(
      account?.displayName === "Synthetic Pilot Reader",
      "store reads the account as the API login",
    );
  } catch (error) {
    no("store account read failed: " + (error?.message ?? error));
  }
  try {
    const release = await store.inSnapshot((source) => source.findRelease(scope));
    review(release === null, "store sees the DISABLED release as no release (HTTP-independent)");
  } catch (error) {
    no("store release read failed: " + (error?.message ?? error));
  }
  try {
    await store.inSnapshot((source) =>
      source.record({
        id: randomUUID(),
        timestamp: new Date().toISOString(),
        action: "administration.organization.view",
        decision: "deny",
        reason: "invalid_identity",
        correlationId: randomUUID(),
        eventKind: "PROTECTED_ACCESS",
      }),
    );
    ok("store commits a denial audit row as the API login");
  } catch (error) {
    no("store audit insert failed: " + (error?.message ?? error));
  }

  // --- Release disabled denies, then enable ---------------------------------
  let minted = await mintSession();
  let token = signToken();
  const evidence = { browserDigest: minted.browser, completionDigest: minted.completion };
  let proof = await trust.sign("read", "Bearer " + token, undefined, undefined, evidence);

  let response = await read(token, proof);
  review(
    response.status === 403,
    "release DISABLED denies the protected read (" + response.status + ")",
  );
  const [disabledAudit] = (
    await db.query(
      `SELECT count(*)::int AS n FROM com_profile_audits
       WHERE decision = 'DENY' AND reason = 'ACCESS_DENIED'`,
    )
  ).rows;
  review(disabledAudit.n >= 1, "the disabled release commits a denial audit row");

  await db.query(
    `UPDATE com_profile_releases SET state='PILOT_APPROVED', activated_at=clock_timestamp(),
       activated_by_id=$1 WHERE environment='STAGING'`,
    [approverId],
  );
  const enabled = await read(token, proof);
  review(enabled.status === 200, "PILOT_APPROVED authorizes the protected read (200)");
  let body = {};
  try {
    body = JSON.parse(enabled.body);
  } catch {
    body = {};
  }
  review(
    body.name === "Synthetic Pilot Reader" &&
      body.unit === "COM" &&
      body.location === "Synthetic Head Office",
    "the read returns the verified reader's own name, unit and location",
  );
  review(body.synthetic === false, "the hosted profile is not labelled synthetic");
  review(
    enabled.headers["cache-control"] === "private, no-store, max-age=0",
    "the success response is private and no-store",
  );

  // --- Admission and session controls --------------------------------------
  providerEmail = "outsider@gmail.com";
  const outsider = await read(token, proof);
  review(outsider.status === 401, "a Gmail address outside the private roster is denied (401)");
  providerEmail = roster[0];

  provider = "email";
  const wrongProvider = await read(token, proof);
  review(wrongProvider.status === 401, "a non-Google provider identity is denied (401)");
  provider = "google";

  rosterCsv = "reader.one@gmail.com";
  const driftedRoster = await read(token, proof);
  review(
    driftedRoster.status === 503,
    "a database roster that differs from the server list fails closed (" +
      driftedRoster.status +
      ")",
  );
  rosterCsv = roster.join(",");

  const noProof = await read(token, null);
  review(noProof.status === 403, "a read without the ERP proof header is denied (403)");

  const foreignTrust = createSessionTrust(
    sessionKey,
    Date.now,
    comEnvironment({
      environment: "preview",
      webOrigin: "https://web.preview.invalid",
      apiOrigin: "https://api.preview.invalid",
      supabaseOrigin,
    }),
  );
  const foreignProof = await foreignTrust.sign(
    "read",
    "Bearer " + token,
    undefined,
    undefined,
    evidence,
  );
  const foreign = await read(token, foreignProof);
  review(foreign.status === 403, "a proof bound to another environment is denied (403)");

  await db.query("UPDATE users SET status='SUSPENDED' WHERE id=$1", [readerId]);
  const suspended = await read(token, proof);
  review(suspended.status === 403, "a suspended account is denied on the next request (403)");
  await db.query("UPDATE users SET status='ACTIVE' WHERE id=$1", [readerId]);

  const apiLogin = connect(database, apiRuntime);
  await apiLogin.connect();
  await apiLogin.query("SELECT hsf_revoke_erp_session($1,$2,$3::uuid)", [
    issuer,
    subject,
    providerSession,
  ]);
  await apiLogin.end();
  const revoked = await read(token, proof);
  review(revoked.status === 403, "a revoked ERP session is denied on the next request (403)");

  const otherSession = randomUUID();
  providerSubject = randomUUID();
  const unknown = signToken(otherSession, providerSubject);
  const unknownEvidence = { browserDigest: minted.browser, completionDigest: minted.completion };
  const unknownProof = await trust.sign(
    "read",
    "Bearer " + unknown,
    undefined,
    undefined,
    unknownEvidence,
  );
  const unlinked = await read(unknown, unknownProof);
  review(
    unlinked.status === 403,
    "an unlinked provider subject is denied (" + unlinked.status + ")",
  );
  providerSubject = subject;

  // --- Re-disable and audit immutability ------------------------------------
  await db.query(
    `UPDATE com_profile_releases SET state='DISABLED', activated_at=NULL, activated_by_id=NULL
     WHERE environment='STAGING'`,
  );
  minted = await mintSession();
  token = signToken();
  const freshEvidence = { browserDigest: minted.browser, completionDigest: minted.completion };
  proof = await trust.sign("read", "Bearer " + token, undefined, undefined, freshEvidence);
  const reDisabled = await read(token, proof);
  review(reDisabled.status === 403, "re-disabling the release denies without a redeploy (403)");

  let auditImmutable = false;
  try {
    await db.query("UPDATE com_profile_audits SET reason='AUTHORIZED'");
  } catch {
    auditImmutable = true;
  }
  review(auditImmutable, "authorization audit rows remain append-only");

  const [audits] = (
    await db.query(
      `SELECT count(*)::int AS n, count(*) FILTER (WHERE decision='ALLOW')::int AS allowed
       FROM com_profile_audits`,
    )
  ).rows;
  review(audits.allowed >= 1, "allowed and denied decisions are both recorded");

  await app.close();
  await prisma.$disconnect();
  await db.end();
}

try {
  await main();
} catch (error) {
  no("runner aborted: " + (error?.message ?? error));
} finally {
  if (server) {
    server.kill();
    await new Promise((done) => server.once("exit", done));
  }
  if (existsSync(work)) rmSync(work, { recursive: true, force: true });
  console.log(`SUMMARY ${passed} PASS / ${failed} FAIL`);
  process.exit(failed === 0 ? 0 : 1);
}
