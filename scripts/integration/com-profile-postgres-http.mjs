import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { basename, dirname, join, normalize } from "node:path";
import { tmpdir } from "node:os";
import { generateKeyPairSync, sign } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const conf = JSON.parse(readFileSync(0, "utf8"));
const label = /^hsf_com_([a-f0-9]{12})$/.exec(conf.cluster)?.[1];
assert.ok(label, "Expected a disposable cluster marker");
assert.ok(["com", "session"].includes(conf.mode), "Unknown matrix mode");
assert.equal(conf.db, "hsf_com_test_" + label);
assert.ok(Number.isInteger(conf.port) && conf.port > 0 && conf.port <= 65535);
for (const role of ["owner", "runtime", "auditor"]) {
  assert.equal(conf.users[role], role + "_" + label);
}
const storage = realpathSync(conf.root);
assert.equal(basename(storage), "cluster");
assert.match(basename(dirname(storage)), /^hsf-com-pg-/);
assert.equal(dirname(dirname(storage)), realpathSync(tmpdir()));

const root = fileURLToPath(new URL("../../", import.meta.url));
const url = (path) => pathToFileURL(join(root, path)).href;
const dbRequire = createRequire(url("packages/database/package.json"));
const apiRequire = createRequire(url("apps/api/package.json"));
const { PrismaPg } = dbRequire("@prisma/adapter-pg");
const { Client } = dbRequire("pg");
const { PrismaClient } = await import(url("packages/database/dist/generated/client.js"));
const { createComProfileStore } = await import(url("packages/database/dist/com-profile-access.js"));
apiRequire("reflect-metadata");
const { NestFactory } = apiRequire("@nestjs/core");
const { SyntheticOrganizationProfileModule } = await import(
  url("apps/api/dist/modules/administration/organization-profile.module.js")
);
function clientConfig(role) {
  const user = conf.users[role];
  const password = conf.passwords[role];
  assert.ok(
    typeof password === "string" && /^[A-Za-z0-9_-]{32}$/.test(password),
    "Missing or invalid disposable credential",
  );
  return {
    host: "127.0.0.1",
    port: conf.port,
    database: conf.db,
    user,
    password,
    ssl: false,
    connectionTimeoutMillis: 3000,
  };
}
const owner = new Client(clientConfig("owner"));
const auditor = new Client(clientConfig("auditor"));
const prisma = new PrismaClient({ adapter: new PrismaPg({ ...clientConfig("runtime"), max: 1 }) });
const keyCheck =
  "SELECT current_database() AS db, current_user AS usr, host(inet_server_addr()) AS host, inet_server_port() AS port, current_setting('cluster_name') AS cluster";
async function guard() {
  const {
    rows: [row],
  } = await owner.query(keyCheck + ", current_setting('data_directory') AS storage");
  assert.equal(normalize(row.storage).toLowerCase(), normalize(conf.root).toLowerCase());
  const { storage, ...key } = row;
  assert.deepEqual(key, {
    db: conf.db,
    usr: conf.users.owner,
    host: "127.0.0.1",
    port: conf.port,
    cluster: conf.cluster,
  });
}
async function change(query, params) {
  await guard();
  return owner.query(query, params);
}
const checkRuntime = async () => {
  const [row] = await prisma.$queryRawUnsafe(keyCheck);
  assert.deepEqual(row, {
    db: conf.db,
    usr: conf.users.runtime,
    host: "127.0.0.1",
    port: conf.port,
    cluster: conf.cluster,
  });
};
const scope = { organizationId: id(1), unitId: id(2), locationId: id(3) };
function id(n) {
  return "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
}
const route = "/api/v1/administration/organization-profile";
const issuer = "https://synthetic-i3c.invalid/auth/v1";
const audience = "authenticated";
const kid = "synthetic-session";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const input =
  b64({ alg: "RS256", kid }) +
  "." +
  b64({
    iss: issuer,
    aud: audience,
    sub: "synthetic-reader",
    role: audience,
    is_anonymous: false,
    exp: Math.floor(Date.now() / 1000) + 300,
  });
const bearer =
  "Bearer " +
  input +
  "." +
  sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
const actualStore = createComProfileStore(prisma, scope);
let pauseAfterRead;
const store = {
  inSnapshot: (work) =>
    actualStore.inSnapshot((source) =>
      work({
        ...source,
        async findAccount(identity) {
          const account = await source.findAccount(identity);
          if (pauseAfterRead) await pauseAfterRead();
          return account;
        },
      }),
    ),
};
let app;
let port;
const mark = (text) => console.log("PASS " + text);
function latch() {
  return Promise.withResolvers();
}
async function request(status, authorized = true) {
  const response = await fetch(port + route, {
    headers: authorized ? { Authorization: bearer } : {},
    signal: AbortSignal.timeout(6500),
  });
  const body = await response.json();
  if (response.status !== status) {
    const reasons = await auditor.query(
      "SELECT decision, reason FROM com_profile_audits ORDER BY timestamp DESC LIMIT 2",
    );
    throw Error(
      "HTTP expected " +
        status +
        " received " +
        response.status +
        " audit " +
        JSON.stringify(reasons.rows),
    );
  }
  assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
  if (status === 200) {
    assert.equal(body.synthetic, true);
  } else {
    assert.deepEqual(body, {
      statusCode: status,
      message: { 401: "Unauthorized", 403: "Forbidden", 503: "Service Unavailable" }[status],
    });
  }
  return response.headers.get("x-correlation-id");
}
async function audit(id, expected) {
  const { rows } = await auditor.query(
    "SELECT decision,reason FROM com_profile_audits WHERE correlation_id=$1",
    [id],
  );
  assert.deepEqual(rows, expected ? [expected] : []);
}
async function runComMatrix() {
  app = await NestFactory.create(
    SyntheticOrganizationProfileModule.register({
      trust: {
        issuer,
        audience,
        keys: [{ ...publicKey.export({ format: "jwk" }), kid, alg: "RS256" }],
      },
      scope,
      store,
    }),
    { logger: false, abortOnError: false },
  );
  app.setGlobalPrefix("api/v1");
  await app.listen(0, "127.0.0.1");
  port = await app.getUrl();

  await audit(await request(403), { decision: "DENY", reason: "ACCESS_DENIED" });
  await change(
    "UPDATE com_profile_releases SET state='TEST_APPROVED', activated_at=now(),activated_by_id=$1",
    [id(5)],
  );
  await audit(await request(200), { decision: "ALLOW", reason: "AUTHORIZED" });
  const serverTimezone = await owner.query("SELECT current_setting('timezone') AS timezone");
  assert.equal(serverTimezone.rows[0].timezone, "Asia/Dhaka");
  const [{ activated_at }] = (await owner.query("SELECT activated_at FROM com_profile_releases"))
    .rows;
  const clockSnapshot = await actualStore.inSnapshot(async (source) => ({
    account: await source.findAccount({ issuer, subject: "synthetic-reader" }),
    release: await source.findRelease(scope),
  }));
  const [{ valid_from }] = (await owner.query("SELECT valid_from FROM com_profile_grants")).rows;
  assert.equal(clockSnapshot.account.assignments[0].validFrom, valid_from.getTime());
  assert.equal(clockSnapshot.release, "test-approved");
  assert.ok(activated_at.getTime() <= Date.now());
  mark(
    "database timestamp decoding preserves the actual UTC instant with a non-UTC server default",
  );
  mark(
    "generated Prisma client, runtime permissions, HTTP release gate and committed audit visible before response",
  );

  await change("BEGIN");
  try {
    await change("LOCK TABLE external_identities IN ACCESS EXCLUSIVE MODE");
    const start = performance.now();
    const blocked = await request(503);
    const elapsed = Math.round(performance.now() - start);
    assert.ok(
      elapsed >= 1300 && elapsed < 4200,
      "unexpected statement-timeout duration " + elapsed,
    );
    await audit(blocked, { decision: "DENY", reason: "ACCESS_UNAVAILABLE" });
    mark("server-side statement timeout under actual lock contention (" + elapsed + " ms)");
  } finally {
    await owner.query("ROLLBACK");
  }

  const held = latch();
  const acquired = latch();
  const occupied = prisma.$transaction(
    async () => {
      acquired.resolve();
      await held.promise;
    },
    { timeout: 10000 },
  );
  await acquired.promise;
  try {
    const start = performance.now();
    await assert.rejects(
      actualStore.inSnapshot(() => Promise.resolve(true)),
      (e) => {
        return e?.code === "P2028" || /transaction|timeout/i.test(e?.message ?? "");
      },
    );
    const elapsed = Math.round(performance.now() - start);
    assert.ok(elapsed >= 350 && elapsed < 2600, "unexpected acquisition duration " + elapsed);
    mark(
      "transaction acquisition times out on the exhausted single-connection pool (" +
        elapsed +
        " ms)",
    );
  } finally {
    held.resolve();
    await occupied;
  }

  const transactionStart = performance.now();
  await assert.rejects(
    actualStore.inSnapshot(async (source) => {
      await source.findAccount({ issuer, subject: "synthetic-reader" });
      await delay(2250);
      await source.findRelease(scope);
    }),
    (error) => error?.code === "P2028" && /expired|timeout/i.test(error.message),
  );
  const transactionElapsed = Math.round(performance.now() - transactionStart);
  assert.ok(transactionElapsed >= 1900 && transactionElapsed < 4500);
  mark(
    "overall interactive transaction expires at the 2000 ms budget (" +
      transactionElapsed +
      " ms observed)",
  );

  await change(
    "CREATE FUNCTION synthetic_reject_allow_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic deferred commit outage'; END $$; CREATE CONSTRAINT TRIGGER synthetic_reject_allow_commit AFTER INSERT ON com_profile_audits DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.decision = 'ALLOW') EXECUTE FUNCTION synthetic_reject_allow_commit()",
  );
  try {
    await audit(await request(503), null);
    mark("deferred allow-audit commit failure withholds profile and rolls back audit");
  } finally {
    await change(
      "DROP TRIGGER synthetic_reject_allow_commit ON com_profile_audits; DROP FUNCTION synthetic_reject_allow_commit()",
    );
  }

  await change("REVOKE INSERT ON com_profile_audits FROM " + conf.users.runtime);
  try {
    await audit(await request(503), null);
    await audit(await request(401, false), null);
    mark("audit INSERT outage sends no profile, preserves invalid-identity denial");
  } finally {
    await change("GRANT INSERT ON com_profile_audits TO " + conf.users.runtime);
  }

  const opened = latch();
  const unblock = latch();
  pauseAfterRead = async () => {
    pauseAfterRead = undefined;
    opened.resolve();
    await unblock.promise;
  };
  const inflight = request(200);
  try {
    await Promise.race([
      opened.promise,
      inflight,
      delay(1300).then(() => {
        throw Error("snapshot pause was not reached");
      }),
    ]);
    await change(
      "UPDATE com_profile_grants SET status='INACTIVE',revoked_at=now(),revoked_by_id=$1",
      [id(5)],
    );
  } finally {
    unblock.resolve();
  }
  await audit(await inflight, { decision: "ALLOW", reason: "AUTHORIZED" });
  await audit(await request(403), { decision: "DENY", reason: "ACCESS_DENIED" });
  mark("actual repeatable-read revocation race and same-token next-request denial");
  await change("UPDATE com_profile_grants SET status='ACTIVE',revoked_at=NULL,revoked_by_id=NULL");
  await audit(await request(200), { decision: "ALLOW", reason: "AUTHORIZED" });
  await change("UPDATE com_profile_releases SET state='DISABLED'");
  await audit(await request(403), { decision: "DENY", reason: "ACCESS_DENIED" });
  mark("release disable is visible on next request");
  await change("REVOKE USAGE ON SCHEMA public FROM " + conf.users.runtime);
  try {
    await audit(await request(503), null);
    mark("runtime schema privilege withdrawal denies reads on the already-open pool");
  } finally {
    await change("GRANT USAGE ON SCHEMA public TO " + conf.users.runtime);
  }
}

try {
  await owner.connect();
  await auditor.connect();
  await guard();
  await checkRuntime();
  if (conf.mode === "session") {
    const { runSessionMatrix } = await import("./erp-session-postgres-http.mjs");
    await runSessionMatrix({
      conf,
      owner,
      auditor,
      actualStore,
      change,
      clientConfig,
      keyCheck,
      checkRuntime,
      scope,
      id,
    });
  } else {
    await runComMatrix();
  }
} finally {
  await app?.close();
  await prisma.$disconnect();
  await auditor.end();
  await owner.end();
}
