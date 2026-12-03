import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { request as httpRequest } from "node:http";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, normalize } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const config = JSON.parse(readFileSync(0, "utf8"));
const label = /^hsf_com_([a-f0-9]{12})$/.exec(config.cluster)?.[1];
assert.ok(label && process.env.NODE_ENV === "test", "Disposable test marker required");
assert.ok(Number.isInteger(config.port) && config.port > 0 && config.port <= 65535);
const storage = realpathSync(config.root);
assert.equal(basename(storage), "cluster");
assert.match(basename(dirname(storage)), /^hsf-com-pg-/);
assert.equal(dirname(dirname(storage)), realpathSync(tmpdir()));
const environments = ["alpha", "beta"];
const roleKinds = ["api", "web", "audit", "provisioner", "hook", "client"];
assert.equal(config.users.owner, "owner_" + label);
for (const environment of environments) {
  assert.equal(config.databases[environment], "hsf_com_" + environment + "_" + label);
  for (const role of roleKinds) {
    const slot = role + "_" + environment;
    assert.equal(config.users[slot], slot + "_" + label);
  }
}
const requireDatabase = createRequire(
  new URL("../../packages/database/package.json", import.meta.url),
);
const { Client } = requireDatabase("pg");
const { PrismaPg } = requireDatabase("@prisma/adapter-pg");
const { PrismaClient } = await import("../../packages/database/dist/generated/client.js");
const { createComFlowStore, createComEnrollmentRosterReader } =
  await import("../../packages/database/dist/com-flow-store.js");
const { createErpSessionRegistry } =
  await import("../../packages/database/dist/erp-session-registry.js");
const { createComProfileStore } =
  await import("../../packages/database/dist/com-profile-access.js");
const { createSessionTrust, sessionProofHeader, sessionExpiryHeader, comSessionApiPaths } =
  await import("../../packages/auth/dist/session-trust.js");
const { comEnvironment } = await import("../../packages/auth/dist/com-integration.js");
const requireApi = createRequire(new URL("../../apps/api/package.json", import.meta.url));
requireApi("reflect-metadata");
const { NestFactory } = requireApi("@nestjs/core");
const { createLocalComApiModule } =
  await import("../../apps/api/dist/modules/administration/local-com-staging.js");

const connection = (environment, slot) => {
  assert.ok(environments.includes(environment));
  assert.match(config.passwords[slot], /^[A-Za-z0-9_-]{32}$/);
  return {
    host: "127.0.0.1",
    port: config.port,
    database: config.databases[environment],
    user: config.users[slot],
    password: config.passwords[slot],
    ssl: false,
    connectionTimeoutMillis: 3000,
    statement_timeout: 8000,
    idle_in_transaction_session_timeout: 12_000,
  };
};
const peers = [];
const prismaClients = [];
async function connect(environment, role) {
  const slot = role === "owner" ? "owner" : role + "_" + environment;
  const client = new Client(connection(environment, slot));
  peers.push(client);
  await client.connect();
  const expected = {
    db: config.databases[environment],
    role: config.users[slot],
    address: "127.0.0.1",
    port: config.port,
    cluster: config.cluster,
    version: "17.12",
  };
  const [target] = (
    await client.query(`SELECT current_database() AS db, session_user::text AS role,
      host(inet_server_addr()) AS address, inet_server_port() AS port,
      current_setting('cluster_name') AS cluster, current_setting('server_version') AS version`)
  ).rows;
  assert.deepEqual(target, expected);
  if (role === "owner") {
    const [settings] = (
      await client.query(`SELECT current_setting('data_directory') AS storage,
        current_setting('listen_addresses') AS listen, current_setting('password_encryption') AS auth`)
    ).rows;
    assert.equal(normalize(settings.storage).toLowerCase(), normalize(storage).toLowerCase());
    assert.equal(settings.listen, "127.0.0.1");
    assert.equal(settings.auth, "scram-sha-256");
  }
  return client;
}

const mark = (id, detail = "") =>
  console.log("PASS COM-DEADLINE " + id + (detail ? " " + detail : ""));
const acceptance = (id, detail) => console.log("PASS R4 " + id + " " + detail);
const environment = "alpha";
const uuid = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const issuer = "https://synthetic-deadline.invalid/auth/v1";
const subject = uuid(30);
const organization = uuid(1);
const actor = uuid(4);
const browser = "a".repeat(64);
const context = "b".repeat(64);
const callback = "https://web-alpha.com-test.invalid/auth/com/callback";
const profileRoute = "/api/v1/administration/organization-profile";
const rosterEmail = "reader@synthetic.invalid";
const scope = { organizationId: organization, unitId: uuid(2), locationId: uuid(3) };
const flowKey = (id, phase) => ({
  environment,
  id,
  phase,
  callback,
  context,
  browserDigest: browser,
});
const value = async (client, sql, args) =>
  Object.values((await client.query(sql, args)).rows[0])[0];
const clock = async (client) =>
  Number(await value(client, "SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint"));
const timed = (expiresAt) => new Date(expiresAt).toISOString();
async function create(client, id, expiresAt, phase = "callback", provider = null) {
  return value(
    client,
    "SELECT public.hsf_create_com_flow($1,$2,$3,$4,$5,$6,$7::timestamptz,$8,$9::uuid,$10::uuid)",
    [
      environment,
      id,
      phase,
      callback,
      context,
      browser,
      timed(expiresAt),
      provider && issuer,
      provider && subject,
      provider,
    ],
  );
}
async function consume(client, id, phase) {
  return (
    await client.query("SELECT * FROM public.hsf_consume_com_flow($1,$2,$3,$4,$5,$6)", [
      environment,
      id,
      phase,
      callback,
      context,
      browser,
    ])
  ).rows;
}
async function currentCount(client, id) {
  return (
    await client.query(
      `SELECT
      (SELECT count(*)::int FROM erp_sessions WHERE authentication_flow_id=$1::uuid) AS session,
      (SELECT count(*)::int FROM com_profile_audits WHERE correlation_id=$1::uuid) AS audit`,
      [id],
    )
  ).rows[0];
}
const issue = (peer, parameters) =>
  value(
    peer,
    "SELECT public.hsf_issue_com_erp_session($1,$2::uuid,$3,$4,$5::uuid,$6::uuid,$7::uuid,$8::bigint,$9::bigint,$10,$11)",
    [parameters[0], randomUUID(), ...parameters.slice(1, 4), organization, ...parameters.slice(4)],
  );
const ready = (peer, parameters) =>
  value(
    peer,
    "SELECT public.hsf_com_issued_until($1,$2::uuid,$3,$4,$5::uuid,$6::bigint,$7::bigint,$8,$9) IS NOT NULL",
    [parameters[0], parameters[4], ...parameters.slice(1, 4), ...parameters.slice(5)],
  );
const audit = (peer, id) =>
  peer.query(
    `INSERT INTO public.com_profile_audits
    (id,"timestamp",action,decision,reason,correlation_id,actor_id,organization_id,unit_id,location_id,event_kind)
  VALUES ($1::uuid,clock_timestamp(),'administration.organization.view','ALLOW','AUTHORIZED',$2::uuid,
    $3::uuid,$4::uuid,$5::uuid,$6::uuid,'CANDIDATE_ISSUED')`,
    [randomUUID(), id, actor, organization, uuid(2), uuid(3)],
  );

async function waitForBlock(observer, waiter, blocker) {
  const limit = Date.now() + 3000;
  do {
    if (
      await value(observer, "SELECT $2::int = ANY(pg_blocking_pids($1::int))", [
        waiter.processID,
        blocker.processID,
      ])
    )
      return;
    await delay(10);
  } while (Date.now() < limit);
  assert.fail("Expected blocked PostgreSQL backend was not observed");
}

async function awaitExpiry(observer, expiresAt) {
  await observer.query(
    "SELECT pg_sleep(greatest(0, $1::numeric/1000 - extract(epoch FROM clock_timestamp())) + 0.025)",
    [expiresAt],
  );
  const releasedAt = await clock(observer);
  assert.ok(releasedAt >= expiresAt);
  return releasedAt;
}

function prisma(role, name = environment) {
  const instance = new PrismaClient({
    adapter: new PrismaPg(connection(name, role + "_" + name)),
  });
  prismaClients.push(instance);
  return instance;
}

const apiApps = [];
async function startApi(
  name,
  database,
  pair,
  sessionKey,
  afterIssue,
  requestedScope = scope,
  subjectId = subject,
) {
  const config = {
    environment: name,
    webOrigin: "https://web-" + name + ".com-test.invalid",
    apiOrigin: "https://api-" + name + ".com-test.invalid",
    supabaseOrigin: new URL(issuer).origin,
  };
  const store = createComProfileStore(database, requestedScope, name);
  const decisions = {
    ...store,
    async inSnapshot(work) {
      const result = await store.inSnapshot(work);
      if (typeof result === "number") await afterIssue?.();
      return result;
    },
  };
  const publicKey = {
    ...pair.publicKey.export({ format: "jwk" }),
    kid: "disposable",
    alg: "ES256",
  };
  const publishableKey = "sb_publishable_disposable_test";
  const module = createLocalComApiModule(
    {
      ...config,
      supabasePublishableKey: publishableKey,
      sessionKey,
      store: decisions,
      scope: requestedScope,
      integration: {
        ...config,
        readEnrollmentRoster: createComEnrollmentRosterReader(database, name, "api"),
      },
    },
    async (url, options) => {
      assert.equal(new Headers(options.headers).get("apikey"), publishableKey);
      if (url === issuer + "/.well-known/jwks.json") return Response.json({ keys: [publicKey] });
      assert.equal(url, issuer + "/user");
      return Response.json({
        id: subjectId,
        email: rosterEmail,
        email_confirmed_at: new Date().toISOString(),
        app_metadata: { provider: "google" },
        identities: [
          {
            user_id: subjectId,
            provider: "google",
            identity_data: { email: rosterEmail, email_verified: true },
          },
        ],
      });
    },
  );
  const app = await NestFactory.create(module, { logger: false, abortOnError: false });
  apiApps.push(app);
  app.setGlobalPrefix("api/v1");
  await app.listen(0, "127.0.0.1");
  const origin = await app.getUrl();
  assert.equal(new URL(origin).hostname, "127.0.0.1");
  const host = new URL(config.apiOrigin).host;
  return {
    host,
    trust: createSessionTrust(sessionKey, Date.now, comEnvironment(config)),
    request(path, bearer, proof, method = "GET", overrideHost = host) {
      return new Promise((resolve, reject) => {
        const headers = {
          Host: overrideHost,
          Authorization: bearer,
          ...(proof ? { [sessionProofHeader]: proof } : {}),
        };
        const outgoing = httpRequest(
          origin + path,
          { method, headers, signal: AbortSignal.timeout(12_000) },
          (incoming) => {
            const body = [];
            incoming.on("data", (chunk) => body.push(chunk));
            incoming.once("error", reject);
            incoming.once("end", () =>
              resolve({
                status: incoming.statusCode,
                headers: incoming.headers,
                body: Buffer.concat(body).toString("utf8"),
              }),
            );
          },
        );
        outgoing.once("error", reject);
        outgoing.end();
      });
    },
  };
}
function tokenFor(pair, provider, lifetime = 300, subjectId = subject) {
  const now = Math.floor(Date.now() / 1000);
  const jwt = [
    { alg: "ES256", kid: "disposable" },
    {
      iss: issuer,
      aud: "authenticated",
      role: "authenticated",
      sub: subjectId,
      session_id: provider,
      iat: now,
      exp: now + lifetime,
      aal: "aal2",
      is_anonymous: false,
      amr: [{ method: "oauth" }],
    },
  ]
    .map((value) => Buffer.from(JSON.stringify(value)).toString("base64url"))
    .join(".");
  return (
    "Bearer " +
    jwt +
    "." +
    sign("sha256", Buffer.from(jwt), {
      key: pair.privateKey,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url")
  );
}

try {
  const owner = await connect(environment, "owner");
  const blocker = await connect(environment, "owner");
  const web = await connect(environment, "web");
  const web2 = await connect(environment, "web");
  const api = await connect(environment, "api");
  const api2 = await connect(environment, "api");
  const client = await connect(environment, "client");
  const betaOwner = await connect("beta", "owner");
  const betaApi = await connect("beta", "api");
  const flowPrisma = prisma("web");
  const apiPrisma = prisma("api");
  for (const [database, slot] of [
    [flowPrisma, "web_alpha"],
    [apiPrisma, "api_alpha"],
  ]) {
    const [row] =
      await database.$queryRaw`SELECT current_database() AS db, session_user::text AS role,
      host(inet_server_addr()) AS address, inet_server_port() AS port, current_setting('cluster_name') AS cluster`;
    assert.deepEqual(row, {
      db: config.databases.alpha,
      role: config.users[slot],
      address: "127.0.0.1",
      port: config.port,
      cluster: config.cluster,
    });
  }
  const flowStore = createComFlowStore(flowPrisma, environment);
  const noCommit = { session: 0, audit: 0 };
  const sqlDenied = { code: "42501" };
  const crossed = new Client(connection("beta", "api_alpha"));
  peers.push(crossed);
  await assert.rejects(crossed.connect(), sqlDenied);
  assert.equal(await value(api, "SELECT public.hsf_com_environment_matches('alpha','api')"), true);
  assert.equal(
    await value(betaApi, "SELECT public.hsf_com_environment_matches('alpha','api')"),
    false,
  );
  assert.equal(
    await value(betaApi, "SELECT public.hsf_com_environment_matches('beta','api')"),
    true,
  );
  assert.equal(
    await value(owner, "SELECT issuer FROM external_identities WHERE id=$1::uuid", [uuid(20)]),
    issuer,
  );
  assert.equal(
    await value(betaOwner, "SELECT issuer FROM external_identities WHERE id=$1::uuid", [uuid(20)]),
    issuer,
  );
  acceptance("E-01", "distinct target databases and logins verified with one synthetic issuer");
  assert.equal(
    await value(owner, "SELECT has_database_privilege($1,$2,'CONNECT')", [
      config.users.api_alpha,
      config.databases.beta,
    ]),
    false,
  );
  assert.equal(
    await value(betaOwner, "SELECT has_database_privilege($1,$2,'CONNECT')", [
      config.users.web_alpha,
      config.databases.beta,
    ]),
    false,
  );
  await assert.rejects(
    value(api, "SELECT public.hsf_issue_erp_session(NULL,NULL,NULL,NULL,NULL,NULL,NULL)"),
    sqlDenied,
  );
  await assert.rejects(
    value(api, "SELECT public.hsf_eligible_erp_identity(NULL,NULL,NULL)"),
    sqlDenied,
  );
  await assert.rejects(
    value(api, "SELECT public.hsf_erp_session_active(NULL,NULL,NULL,NULL)"),
    sqlDenied,
  );
  await assert.rejects(
    value(api, "SELECT public.hsf_record_erp_session_activity(NULL,NULL,NULL,NULL,NULL)"),
    sqlDenied,
  );
  await assert.rejects(api.query("INSERT INTO erp_sessions DEFAULT VALUES"), sqlDenied);
  await assert.rejects(
    api.query("UPDATE erp_sessions SET last_activity_at=clock_timestamp()"),
    sqlDenied,
  );
  await assert.rejects(
    api.query("UPDATE com_profile_releases SET state='TEST_APPROVED'"),
    sqlDenied,
  );
  await assert.rejects(api.query("UPDATE com_profile_grants SET status='ACTIVE'"), sqlDenied);
  for (const peer of [api, web, client]) {
    await assert.rejects(
      peer.query("UPDATE com_auth_flows SET consumed_at=NULL, expires_at=clock_timestamp()"),
      sqlDenied,
    );
    await assert.rejects(
      peer.query("UPDATE com_environment_bindings SET environment='alpha'"),
      sqlDenied,
    );
  }
  await assert.rejects(
    client.query("SELECT public.hsf_com_issue_ready(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)"),
    sqlDenied,
  );
  for (const peer of [api, web, client]) {
    await assert.rejects(peer.query("SELECT id FROM com_auth_flows"), sqlDenied);
    await assert.rejects(peer.query("DELETE FROM com_auth_flows"), sqlDenied);
    await assert.rejects(peer.query("TRUNCATE com_auth_flows"), sqlDenied);
    await assert.rejects(
      peer.query("UPDATE com_session_completions SET admitted_at=NULL"),
      sqlDenied,
    );
    await assert.rejects(
      peer.query("SELECT completion_digest FROM com_session_completions"),
      sqlDenied,
    );
  }
  for (const table of [
    "com_profile_grants",
    "external_identities",
    "erp_sessions",
    "com_profile_audits",
  ]) {
    await assert.rejects(client.query("SELECT * FROM " + table), sqlDenied);
  }
  acceptance(
    "E-03",
    "cross-boundary connection, runtime rebinding and restricted record access denied",
  );
  acceptance("F-06", "direct runtime reads, mutation and clearing of flows denied");
  const newFunctions = {
    hsf_com_environment_matches: [true, false],
    hsf_create_com_flow: [false, true],
    hsf_consume_com_flow: [false, true],
    hsf_com_issue_ready: [false, false],
    hsf_com_api_enforced: [false, false],
    hsf_issue_com_erp_session: [true, false],
    hsf_com_issued_until: [true, false],
    hsf_com_completion_id: [false, false],
    hsf_use_com_completion: [true, false],
    hsf_record_com_activity: [true, false],
    hsf_guard_com_issue_at_commit: [false, false],
    hsf_stamp_com_audit_environment: [false, false],
  };
  const functions = (
    await owner.query(
      `SELECT p.proname::text AS name, pg_get_userbyid(p.proowner)::text AS owner, p.prosecdef,
          p.proconfig, has_function_privilege($1::name,p.oid,'EXECUTE') AS api,
          has_function_privilege($2::name,p.oid,'EXECUTE') AS web,
          EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
            WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS publicly_executable
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname::text=ANY($3::text[])`,
      [config.users.api_alpha, config.users.web_alpha, Object.keys(newFunctions)],
    )
  ).rows;
  assert.equal(functions.length, Object.keys(newFunctions).length);
  for (const entry of functions) {
    assert.equal(entry.owner, config.users.owner);
    assert.equal(entry.prosecdef, true);
    assert.deepEqual(entry.proconfig, ["search_path=pg_catalog, pg_temp"]);
    assert.equal(entry.publicly_executable, false);
    assert.deepEqual([entry.api, entry.web], newFunctions[entry.name]);
  }
  assert.equal(
    await value(
      owner,
      "SELECT count(*)::int FROM pg_auth_members WHERE member IN (SELECT oid FROM pg_roles WHERE rolname::text=ANY($1::text[]))",
      [[config.users.api_alpha, config.users.web_alpha]],
    ),
    0,
  );
  mark("01", "effective role, environment and legacy bypass denials");

  for (const finish of ["COMMIT", "ROLLBACK", "expired"]) {
    const id = randomUUID();
    const expiresAt = (await clock(owner)) + 2500;
    await web.query("BEGIN");
    assert.equal(await create(web, id, expiresAt), true);
    const pending = create(web2, id, expiresAt);
    pending.catch(() => {});
    await waitForBlock(owner, web2, web);
    assert.ok((await clock(owner)) < expiresAt);
    const releasedAt =
      finish === "expired" ? await awaitExpiry(owner, expiresAt) : await clock(owner);
    await web.query(finish === "COMMIT" ? "COMMIT" : "ROLLBACK");
    assert.equal(await pending, finish === "ROLLBACK");
    assert.equal(
      await value(owner, "SELECT count(*)::int FROM com_auth_flows WHERE id=$1", [id]),
      finish === "expired" ? 0 : 1,
    );
    mark(
      finish === "COMMIT" ? "02" : finish === "ROLLBACK" ? "03" : "04",
      "unique wait release minus deadline (ms) " + (releasedAt - expiresAt),
    );
  }

  const relationId = randomUUID();
  const relationExpiry = (await clock(owner)) + 2200;
  await blocker.query("BEGIN");
  await blocker.query("LOCK TABLE com_auth_flows IN ACCESS EXCLUSIVE MODE");
  const relationCreate = create(web, relationId, relationExpiry);
  relationCreate.catch(() => {});
  await waitForBlock(owner, web, blocker);
  const relationRelease = await awaitExpiry(owner, relationExpiry);
  await blocker.query("ROLLBACK");
  assert.equal(await relationCreate, false);
  assert.equal(
    await value(owner, "SELECT count(*)::int FROM com_auth_flows WHERE id=$1", [relationId]),
    0,
  );
  mark("05", "relation wait release minus deadline (ms) " + (relationRelease - relationExpiry));

  const rowId = randomUUID();
  const rowExpiry = (await clock(owner)) + 2200;
  assert.equal(await create(web, rowId, rowExpiry), true);
  await blocker.query("BEGIN");
  await blocker.query("SELECT id FROM com_auth_flows WHERE id=$1 FOR UPDATE", [rowId]);
  const rowConsume = consume(web, rowId, "callback");
  rowConsume.catch(() => {});
  await waitForBlock(owner, web, blocker);
  const rowRelease = await awaitExpiry(owner, rowExpiry);
  await blocker.query("ROLLBACK");
  assert.deepEqual(await rowConsume, []);
  assert.equal(
    await value(owner, "SELECT consumed_at FROM com_auth_flows WHERE id=$1", [rowId]),
    null,
  );
  mark("06", "row lock release minus deadline (ms) " + (rowRelease - rowExpiry));

  const [defaultZone] = await flowPrisma.$queryRaw`SELECT current_setting('TimeZone') AS zone`;
  assert.equal(defaultZone.zone, "Asia/Dhaka");
  for (const zone of ["UTC", "Asia/Dhaka"]) {
    // Transaction-local settings pin both flow phases to the same verified connection.
    const { id, expiresAt } = await flowPrisma.$transaction(async (tx) => {
      const [setting] = await tx.$queryRaw`
        SELECT set_config('TimeZone', ${zone}, true) AS zone`;
      assert.equal(setting.zone, zone);
      const [sample] = await tx.$queryRaw`
        SELECT floor(extract(epoch FROM clock_timestamp()))::bigint AS second`;
      const expiresAt = Number(sample.second) * 1000 + 30_517;
      const scoped = createComFlowStore(tx, environment);
      const id = randomUUID();
      const initial = { ...flowKey(id, "callback"), expiresAt, identity: null };
      assert.equal(await scoped.create(initial), true);
      assert.deepEqual(await scoped.consume(initial), initial);
      const final = {
        ...flowKey(id, "mfa"),
        expiresAt,
        identity: { issuer, subject, providerSessionId: randomUUID() },
      };
      assert.equal(await scoped.create({ ...final, expiresAt: expiresAt + 1 }), false);
      assert.equal(await scoped.create(final), true);
      assert.deepEqual(await scoped.consume(final), final);
      assert.equal(
        await scoped.create({
          ...initial,
          id: randomUUID(),
          expiresAt: Number(sample.second) * 1000 - 1,
        }),
        false,
      );
      assert.equal(await scoped.create({ ...initial, id: randomUUID(), expiresAt: NaN }), false);
      const [atDatabaseClock] = await tx.$queryRaw`
        WITH boundary AS MATERIALIZED (SELECT clock_timestamp() AS deadline)
        SELECT public.hsf_create_com_flow(
          ${environment}, ${randomUUID()}, 'callback', ${callback}, ${context}, ${browser},
          deadline, NULL, NULL, NULL
        ) AS ok FROM boundary`;
      assert.equal(atDatabaseClock.ok, false);
      return { id, expiresAt };
    });
    const stored = await owner.query(
      `SELECT phase, (extract(epoch FROM expires_at) * 1000)::bigint::text AS epoch
       FROM public.com_auth_flows WHERE id=$1 ORDER BY phase`,
      [id],
    );
    assert.deepEqual(stored.rows, [
      { phase: "callback", epoch: String(expiresAt) },
      { phase: "mfa", epoch: String(expiresAt) },
    ]);
    console.log(
      "PASS TIMESTAMP " +
        zone +
        " callback and MFA preserved the same UTC epoch ending in 517 ms, denied extension and rejected invalid, elapsed and database-clock deadlines",
    );
  }
  const [restoredZone] = await flowPrisma.$queryRaw`SELECT current_setting('TimeZone') AS zone`;
  assert.equal(restoredZone.zone, "Asia/Dhaka");

  async function consumedFlow(lifetime = 2500, provider = randomUUID()) {
    const id = randomUUID(),
      expiry = (await clock(owner)) + lifetime;
    const initial = { ...flowKey(id, "callback"), expiresAt: expiry, identity: null };
    assert.equal(await flowStore.create(initial), true);
    const claimed = await flowStore.consume(initial);
    assert.equal(claimed?.expiresAt, expiry);
    assert.equal(await create(web, id, expiry + 1, "mfa", provider), false);
    const final = {
      ...flowKey(id, "mfa"),
      expiresAt: expiry,
      identity: { issuer, subject, providerSessionId: provider },
    };
    assert.equal(await flowStore.create(final), true);
    assert.equal(await flowStore.consume({ ...final, browserDigest: "c".repeat(64) }), null);
    assert.deepEqual(await flowStore.consume(final), final);
    assert.deepEqual(await consume(web2, id, "mfa"), []);
    return {
      id,
      expiry,
      provider,
      args: [
        environment,
        issuer,
        subject,
        provider,
        id,
        await clock(owner),
        expiry,
        browser,
        randomBytes(32).toString("hex"),
      ],
    };
  }

  const expired = await consumedFlow();
  await awaitExpiry(owner, expired.expiry);
  expired.args[5] = await clock(owner);
  assert.equal(await issue(api, expired.args), false);
  assert.deepEqual(await currentCount(owner, expired.id), noCommit);
  mark("07", "fresh proof cannot authorize expired original flow");

  const eligibility = await consumedFlow();
  await blocker.query("BEGIN");
  await blocker.query("SELECT id FROM users WHERE id=$1::uuid FOR UPDATE", [actor]);
  const waitedIssue = issue(api, eligibility.args);
  waitedIssue.catch(() => {});
  await waitForBlock(owner, api, blocker);
  const eligibleRelease = await awaitExpiry(owner, eligibility.expiry);
  await blocker.query("ROLLBACK");
  assert.equal(await waitedIssue, false);
  assert.deepEqual(await currentCount(owner, eligibility.id), noCommit);
  mark(
    "08",
    "eligibility wait release minus deadline (ms) " + (eligibleRelease - eligibility.expiry),
  );

  const uniqueness = await consumedFlow();
  await api.query("BEGIN");
  assert.equal(await issue(api, uniqueness.args), true);
  const sameIssue = issue(api2, uniqueness.args);
  sameIssue.catch(() => {});
  await waitForBlock(owner, api2, api);
  const uniqueRelease = await awaitExpiry(owner, uniqueness.expiry);
  await api.query("ROLLBACK");
  assert.equal(await sameIssue, false);
  assert.deepEqual(await currentCount(owner, uniqueness.id), noCommit);
  mark(
    "09",
    "session unique wait release minus deadline (ms) " + (uniqueRelease - uniqueness.expiry),
  );

  const blockedAudit = await consumedFlow();
  await api.query("BEGIN");
  assert.equal(await issue(api, blockedAudit.args), true);
  await blocker.query("BEGIN");
  await blocker.query("LOCK TABLE com_profile_audits IN ACCESS EXCLUSIVE MODE");
  const queuedAudit = audit(api, blockedAudit.id);
  queuedAudit.catch(() => {});
  await waitForBlock(owner, api, blocker);
  const auditRelease = await awaitExpiry(owner, blockedAudit.expiry);
  await blocker.query("ROLLBACK");
  await queuedAudit;
  assert.equal(await ready(api, blockedAudit.args), false);
  await api.query("ROLLBACK");
  assert.deepEqual(await currentCount(owner, blockedAudit.id), noCommit);
  mark("10", "audit wait release minus deadline (ms) " + (auditRelease - blockedAudit.expiry));

  const deferred = await consumedFlow();
  await api.query("BEGIN");
  assert.equal(await issue(api, deferred.args), true);
  await audit(api, deferred.id);
  assert.equal(await ready(api, deferred.args), true);
  const commitAttempt = await awaitExpiry(owner, deferred.expiry);
  await assert.rejects(api.query("COMMIT"), { code: "HSF06" });
  assert.deepEqual(await currentCount(owner, deferred.id), noCommit);
  mark(
    "11",
    "deferred rejection, commit attempt minus deadline (ms) " + (commitAttempt - deferred.expiry),
  );

  const missingAudit = await consumedFlow();
  await api.query("BEGIN");
  assert.equal(await issue(api, missingAudit.args), true);
  await assert.rejects(api.query("COMMIT"), { code: "HSF06" });
  assert.deepEqual(await currentCount(owner, missingAudit.id), noCommit);
  mark("12", "deferred guard requires correlated committed audit");

  const valid = await consumedFlow(6000);
  const binding = { issuer, subject, providerSessionId: valid.provider };
  const signed = {
    expiresAt: valid.expiry,
    providerSessionId: valid.provider,
    browserDigest: browser,
    completionDigest: valid.args[8],
  };
  await apiPrisma.$transaction(async (tx) => {
    const sessions = createErpSessionRegistry(tx, environment);
    assert.equal(await sessions.issue(binding, organization, valid.id, valid.args[5]), false);
    assert.equal(
      await sessions.issueForFlow(binding, organization, valid.id, valid.args[5], {
        ...signed,
        expiresAt: valid.expiry + 1,
      }),
      false,
    );
    assert.equal(
      await sessions.issueForFlow(binding, organization, valid.id, valid.args[5], signed),
      true,
    );
    await tx.$executeRawUnsafe(
      `INSERT INTO com_profile_audits
      (id,"timestamp",action,decision,reason,correlation_id,actor_id,organization_id,unit_id,location_id,event_kind)
      VALUES ($1::uuid,clock_timestamp(),'administration.organization.view','ALLOW','AUTHORIZED',$2::uuid,
        $3::uuid,$4::uuid,$5::uuid,$6::uuid,'CANDIDATE_ISSUED')`,
      randomUUID(),
      valid.id,
      actor,
      organization,
      uuid(2),
      uuid(3),
    );
    assert.ok(
      (await sessions.checkFlowIssue(binding, valid.id, valid.args[5], signed)) > valid.expiry,
    );
  });
  assert.deepEqual(await currentCount(owner, valid.id), { session: 1, audit: 1 });
  assert.equal(
    await value(
      owner,
      "SELECT environment_key FROM com_profile_audits WHERE correlation_id=$1::uuid",
      [valid.id],
    ),
    environment,
  );
  assert.equal(await issue(api, valid.args), false);
  mark("13", "persisted identity, expiry, Prisma issuance, audit stamp and durable replay");

  const consumeId = randomUUID();
  const shared = {
    ...flowKey(consumeId, "callback"),
    expiresAt: (await clock(owner)) + 10_000,
    identity: null,
  };
  assert.equal(await flowStore.create(shared), true);
  assert.equal(
    await flowStore.consume({ ...shared, callback: "https://other.invalid/auth/com/callback" }),
    null,
  );
  assert.equal(await flowStore.consume({ ...shared, phase: "mfa" }), null);
  await assert.rejects(flowStore.consume({ ...shared, environment: "beta" }));
  assert.equal(await flowStore.consume({ ...shared, browserDigest: "c".repeat(64) }), null);
  await assert.rejects(
    value(web, "SELECT count(*) FROM public.hsf_consume_com_flow($1,$2,$3,$4,$5,$6)", [
      "beta",
      shared.id,
      "callback",
      callback,
      context,
      browser,
    ]),
    { code: "P0001" },
  );
  const winners = await Promise.all([
    consume(web, consumeId, "callback"),
    consume(web2, consumeId, "callback"),
  ]);
  assert.deepEqual(winners.map((rows) => rows.length).sort(), [0, 1]);
  assert.deepEqual(await consume(web2, consumeId, "callback"), []);
  assert.equal(
    await value(owner, "SELECT consumed_at IS NOT NULL FROM com_auth_flows WHERE id=$1", [
      consumeId,
    ]),
    true,
  );
  mark("F-01", "independent consumption, exact context and phase, durable replay row");
  acceptance("F-01", "independent connections committed exactly one consumption");
  acceptance(
    "F-02",
    "correct context succeeded and callback, browser and environment mismatches denied",
  );
  await assert.rejects(create(web, "!", (await clock(owner)) + 5000), { code: "23514" });
  const newFlowArgs = [environment, randomUUID(), "callback", callback, context, browser];
  for (const expiry of [null, "infinity", "2000-01-01T00:00:00Z"]) {
    assert.equal(
      await value(
        web,
        "SELECT public.hsf_create_com_flow($1,$2,$3,$4,$5,$6,$7::timestamptz,NULL,NULL,NULL)",
        [...newFlowArgs, expiry],
      ),
      false,
    );
  }
  const capped = (await clock(owner)) + 600_000;
  const createdAt = await clock(owner);
  assert.equal(await create(web, newFlowArgs[1], capped), true);
  assert.ok(
    Number((await consume(web, newFlowArgs[1], "callback"))[0].expiresMs) - createdAt <= 300_100,
  );
  mark("F-02", "malformed timestamp and identifier checks and maximum lifetime");
  acceptance("F-03", "invalid identifier, null, infinite, expired and capped deadline checked");
  const premature = randomUUID();
  const prematureExpiry = (await clock(owner)) + 10000;
  assert.equal(await create(web, premature, prematureExpiry), true);
  assert.equal(await create(web, premature, prematureExpiry, "mfa", randomUUID()), false);
  assert.equal((await consume(web, premature, "callback")).length, 1);
  assert.equal(await create(web, premature, prematureExpiry, "mfa", randomUUID()), true);
  acceptance(
    "F-04",
    "MFA requires the matching consumed phase and retains the original deadline and identity",
  );
  assert.deepEqual(await consume(web2, premature, "callback"), []);
  const wrongProvider = valid.args.map((item, i) => (i === 3 ? randomUUID() : item));
  assert.equal(await issue(api, wrongProvider), false);
  acceptance("F-05", "wrong phase, provider and replay denied with tombstone preserved");
  const rolledBack = randomUUID();
  await web.query("BEGIN");
  assert.equal(await create(web, rolledBack, (await clock(owner)) + 10000), true);
  await web.query("ROLLBACK");
  assert.deepEqual(await consume(web2, rolledBack, "callback"), []);
  await owner.query("ALTER TABLE public.com_auth_flows RENAME TO com_auth_flows_unavailable");
  try {
    await assert.rejects(consume(web, premature, "mfa"), { code: "42P01" });
  } finally {
    await owner.query("ALTER TABLE public.com_auth_flows_unavailable RENAME TO com_auth_flows");
  }
  const cleanup = await owner.query(
    "DELETE FROM public.com_auth_flows WHERE id=$1 AND expires_at <= clock_timestamp()",
    [rowId],
  );
  assert.equal(cleanup.rowCount, 1);
  assert.equal(
    await value(owner, "SELECT count(*)::int FROM public.com_auth_flows WHERE id=$1", [premature]),
    2,
  );
  acceptance("F-07", "flow rollback, injected storage outage and scoped expired-row cleanup");

  const provisioner = await connect("alpha", "provisioner");
  const hook = await connect("alpha", "hook");
  const auditReader = await connect("alpha", "audit");
  const betaProvisioner = await connect("beta", "provisioner");
  const roster = (peer, role, name = "alpha") =>
    value(peer, "SELECT public.hsf_read_com_roster($1,$2)", [name, role]);
  const enroll = (data) =>
    value(hook, "SELECT hsf_auth_private.com_before_user_created($1::jsonb)", [data]);
  const payload = (email = rosterEmail, provider = "google", verified = true) => ({
    metadata: {},
    user: {
      email,
      is_anonymous: false,
      app_metadata: { provider, providers: [provider] },
      identities: [{ provider, identity_data: { email, email_verified: verified } }],
    },
  });
  const denied = (result) => assert.equal(result.error?.http_code, 403);
  denied(await enroll(payload()));
  assert.equal(await roster(api, "api"), null);
  acceptance("N-01", "disabled roster denied");
  await provisioner.query("UPDATE hsf_auth_private.com_roster_control SET enabled=true");
  denied(await enroll(payload()));
  assert.equal(await roster(web, "web"), null);
  await provisioner.query("INSERT INTO hsf_auth_private.com_google_roster VALUES ($1)", [
    rosterEmail,
  ]);
  const approved = payload(rosterEmail.toUpperCase());
  assert.deepEqual(await enroll(approved), {});
  denied(await enroll(payload("reader+near@synthetic.invalid")));
  denied(await enroll(payload("unapproved@synthetic.invalid")));
  acceptance("N-03", "case-normalized exact entry accepted and near or unapproved entries denied");
  denied(await enroll(payload(rosterEmail, "email")));
  acceptance("N-04", "wrong provider denied on the approved email");
  for (const rejected of [
    payload("unapproved@synthetic.invalid"),
    payload(rosterEmail, "email"),
    payload(rosterEmail, "google", false),
    { ...approved, user: { ...approved.user, identities: [] } },
    { ...approved, user: { ...approved.user, identities: null } },
    { user: "invalid" },
  ]) {
    denied(await enroll(rejected));
  }
  const { identities: _identities, ...withoutIdentity } = approved.user;
  denied(await enroll({ metadata: {}, user: withoutIdentity }));
  acceptance("N-05", "absent, empty, malformed and unverified provider-owned identity denied");
  assert.equal(await value(owner, "SELECT count(*)::int FROM com_profile_grants"), 1);
  assert.equal(await value(owner, "SELECT count(*)::int FROM user_roles"), 1);
  assert.equal(
    await value(
      owner,
      "SELECT count(*)::int FROM com_profile_releases WHERE state='TEST_APPROVED'",
    ),
    0,
  );
  acceptance("N-06", "synthetic hook success does not create ERP authority");
  assert.equal(await roster(api, "api"), rosterEmail);
  assert.equal(await roster(web, "web"), rosterEmail);
  assert.equal(await roster(web, "api"), null);
  assert.equal(await roster(api, "api", "beta"), null);
  for (const peer of [api, web, hook, auditReader, client]) {
    await assert.rejects(peer.query("SELECT * FROM hsf_auth_private.com_google_roster"), sqlDenied);
    await assert.rejects(peer.query("SELECT * FROM public.com_session_completions"), sqlDenied);
  }
  await assert.rejects(
    provisioner.query("SELECT hsf_auth_private.com_before_user_created('{}')"),
    sqlDenied,
  );
  await assert.rejects(client.query("SELECT public.hsf_read_com_roster('alpha','api')"), sqlDenied);
  await assert.rejects(
    auditReader.query("UPDATE com_profile_audits SET event_kind=event_kind"),
    sqlDenied,
  );
  await auditReader.query("SELECT event_kind FROM com_profile_audits");
  await assert.rejects(
    hook.query("UPDATE hsf_auth_private.com_roster_control SET enabled=false"),
    sqlDenied,
  );
  await assert.rejects(
    provisioner.query("UPDATE com_profile_releases SET state='TEST_APPROVED'"),
    sqlDenied,
  );
  acceptance(
    "N-08",
    "the five intended roles have effective separate hook, roster, runtime and audit access",
  );
  const hookPrivileges = (
    await owner.query(
      `SELECT p.proconfig, p.prosecdef, pg_get_userbyid(p.proowner)::text AS owner,
      NOT EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) x
        WHERE x.grantee=0) AS private_function,
      NOT EXISTS(SELECT 1 FROM aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) x
        WHERE x.grantee=0) AS private_schema
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='hsf_auth_private' AND p.proname='com_before_user_created'`,
    )
  ).rows;
  assert.deepEqual(hookPrivileges, [
    {
      proconfig: ["search_path=pg_catalog, pg_temp"],
      prosecdef: true,
      owner: config.users.owner,
      private_function: true,
      private_schema: true,
    },
  ]);
  await assert.rejects(
    client.query("SELECT hsf_auth_private.com_before_user_created('{}')"),
    sqlDenied,
  );
  acceptance("N-09", "PUBLIC ACL, fixed definer path, and simulated client denials verified");
  mark("N-01", "synthetic provider admission, fail-closed roster and role separation");

  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const sessionKey = randomBytes(32);
  process.env.HSF_ALLOWED_GOOGLE_EMAILS = rosterEmail;
  let delayAfterIssue = 0;
  let observedResponseDelay = 0;
  const alpha = await startApi("alpha", apiPrisma, pair, sessionKey, async () => {
    if (delayAfterIssue) {
      observedResponseDelay = (await awaitExpiry(owner, delayAfterIssue)) - delayAfterIssue;
    }
  });
  const betaPrisma = prisma("api", "beta");
  const beta = await startApi("beta", betaPrisma, pair, sessionKey);
  await betaProvisioner.query("INSERT INTO hsf_auth_private.com_google_roster VALUES ($1)", [
    rosterEmail,
  ]);
  await betaProvisioner.query("UPDATE hsf_auth_private.com_roster_control SET enabled=true");
  const possession = (flow) => ({ browserDigest: browser, completionDigest: flow.args[8] });
  const get = async (target, bearer, completion, signing = target) =>
    target.request(
      profileRoute,
      bearer,
      await signing.trust.sign("read", bearer, undefined, undefined, completion),
    );
  const change = async (target, action, bearer, completion) =>
    target.request(
      comSessionApiPaths[action],
      bearer,
      await target.trust.sign(action, bearer, undefined, undefined, completion),
      "POST",
    );
  function expectHttp(response, status) {
    assert.equal(response.status, status);
    assert.equal(response.headers["cache-control"], "private, no-store, max-age=0");
    assert.equal(response.body.includes("Synthetic COM Organization"), status === 200);
  }
  const bearer = tokenFor(pair, valid.provider);
  assert.equal(await value(owner, "SELECT state::text FROM com_profile_releases"), "DISABLED");
  expectHttp(await get(alpha, bearer, possession(valid)), 403);
  const enable =
    "UPDATE com_profile_releases SET state='TEST_APPROVED', activated_at=clock_timestamp(), activated_by_id=$1::uuid";
  await owner.query(enable, [actor]);
  await betaOwner.query(enable, [actor]);
  acceptance(
    "E-04",
    "default-disabled compiled endpoint and runtime grant and release writes denied",
  );
  const admissionTime = () =>
    value(
      owner,
      "SELECT admitted_at FROM com_session_completions c JOIN erp_sessions s ON s.id=c.session_id WHERE s.authentication_flow_id=$1::uuid",
      [valid.id],
    );
  const countAdmissions = () =>
    value(owner, "SELECT count(*)::int FROM com_profile_audits WHERE event_kind='ERP_ADMISSION'");
  assert.equal(await admissionTime(), null);
  assert.equal(await countAdmissions(), 0);
  const apiRole = config.users.api_alpha;
  await owner.query("REVOKE INSERT ON com_profile_audits FROM " + apiRole);
  try {
    expectHttp(await get(alpha, bearer, possession(valid)), 503);
    assert.equal(await admissionTime(), null);
    assert.equal(await countAdmissions(), 0);
  } finally {
    await owner.query("GRANT INSERT ON com_profile_audits TO " + apiRole);
  }
  acceptance("E-08", "required audit failure withheld the profile and rolled back first admission");
  await blocker.query("BEGIN");
  await blocker.query(
    "SELECT c.session_id FROM com_session_completions c JOIN erp_sessions s ON s.id=c.session_id WHERE s.authentication_flow_id=$1::uuid FOR UPDATE OF c",
    [valid.id],
  );
  const pendingReads = Promise.all([
    get(alpha, bearer, possession(valid)),
    get(alpha, bearer, possession(valid)),
  ]);
  pendingReads.catch(() => {});
  const waitLimit = Date.now() + 1050;
  let concurrentWaiters = 0;
  try {
    while (Date.now() < waitLimit) {
      concurrentWaiters = await value(
        owner,
        "SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND usename=$1 AND wait_event_type='Lock'",
        [apiRole],
      );
      if (concurrentWaiters === 2) break;
      await delay(10);
    }
    assert.equal(
      concurrentWaiters,
      2,
      "both candidate reads must reach independent database waits",
    );
  } finally {
    await blocker.query("ROLLBACK");
  }
  const overlap = await pendingReads;
  assert.ok(overlap.some((res) => res.status === 200));
  for (const response of overlap) {
    assert.ok([200, 503].includes(response.status), "concurrent read unexpectedly denied");
    expectHttp(response, response.status);
  }
  const admissionAudit = await value(
    owner,
    "SELECT count(*)::int FROM com_profile_audits WHERE event_kind='ERP_ADMISSION'",
  );
  assert.equal(admissionAudit, 1);
  acceptance(
    "E-05",
    "actual compiled scoped profile returned and concurrent first admission audited exactly once",
  );
  expectHttp(await get(alpha, tokenFor(pair, valid.provider, 600), possession(valid)), 200);
  expectHttp(await alpha.request(profileRoute, bearer), 403);
  expectHttp(await get(beta, bearer, possession(valid), alpha), 403);
  expectHttp(await get(beta, bearer, possession(valid)), 403);
  const wrongHostProof = await alpha.trust.sign(
    "read",
    bearer,
    undefined,
    undefined,
    possession(valid),
  );
  expectHttp(await alpha.request(profileRoute, bearer, wrongHostProof, "GET", beta.host), 403);
  expectHttp(await get(alpha, tokenFor(pair, randomUUID()), possession(valid)), 403);
  const otherIdentity = await startApi(
    "alpha",
    apiPrisma,
    pair,
    sessionKey,
    undefined,
    scope,
    uuid(113),
  );
  expectHttp(
    await get(otherIdentity, tokenFor(pair, valid.provider, 300, uuid(113)), possession(valid)),
    403,
  );
  expectHttp(
    await get(alpha, bearer, { ...possession(valid), browserDigest: "c".repeat(64) }),
    403,
  );
  acceptance(
    "E-06",
    "shared issuer, trusted proof, browser, host and provider-identity denials verified",
  );
  const beforeActivity = () =>
    value(
      owner,
      `SELECT json_build_array(
       (extract(epoch FROM issued_at)*1000000)::bigint::text,
       (extract(epoch FROM expires_at)*1000000)::bigint::text,
       (extract(epoch FROM last_activity_at)*1000000)::bigint::text)
     FROM erp_sessions WHERE authentication_flow_id=$1::uuid`,
      [valid.id],
    );
  const idleBefore = await beforeActivity();
  assert.equal(BigInt(idleBefore[1]) - BigInt(idleBefore[0]), 28_800_000_000n);
  expectHttp(await change(alpha, "activity", bearer, possession(valid)), 204);
  const idleAfter = await beforeActivity();
  assert.deepEqual(idleAfter.slice(0, 2), idleBefore.slice(0, 2));
  assert.ok(BigInt(idleAfter[2]) > BigInt(idleBefore[2]));
  expectHttp(await change(alpha, "refresh", bearer, possession(valid)), 204);
  assert.deepEqual(await beforeActivity(), idleAfter);
  const eventKinds = (
    await owner.query("SELECT DISTINCT event_kind FROM com_profile_audits ORDER BY event_kind")
  ).rows.map((r) => r.event_kind);
  assert.deepEqual(eventKinds, [
    "ACTIVITY",
    "CANDIDATE_ISSUED",
    "ERP_ADMISSION",
    "PROTECTED_ACCESS",
    "REFRESH_CHECK",
  ]);
  assert.equal(
    await value(
      owner,
      "SELECT count(*)::int FROM com_profile_audits WHERE environment_key IS DISTINCT FROM 'alpha' OR strpos(to_jsonb(com_profile_audits)::text,$1)>0",
      [valid.args[8]],
    ),
    0,
  );
  await assert.rejects(
    api.query(
      `INSERT INTO com_profile_audits(id,"timestamp",action,decision,reason,correlation_id,environment_key)
    VALUES($1,clock_timestamp(),'administration.organization.view','DENY','INVALID_IDENTITY',$2,'beta')`,
      [randomUUID(), randomUUID()],
    ),
    { code: "P0001" },
  );
  acceptance(
    "E-07",
    "audit classifications, environment stamp, forged stamp denial and absence of digest verified",
  );
  mark(
    "E-01",
    "real NestJS and Prisma through loopback, same-issuer boundary, activity and refresh",
  );

  await owner.query("REVOKE INSERT ON com_profile_audits FROM " + apiRole);
  try {
    expectHttp(await get(alpha, bearer, possession(valid)), 503);
  } finally {
    await owner.query("GRANT INSERT ON com_profile_audits TO " + apiRole);
  }
  await provisioner.query("DELETE FROM hsf_auth_private.com_google_roster WHERE email=$1", [
    rosterEmail,
  ]);
  expectHttp(await get(alpha, bearer, possession(valid)), 503);
  const webRoster = createComEnrollmentRosterReader(flowPrisma, "alpha", "web");
  assert.equal(await webRoster(), null);
  acceptance("N-07", "real web and API roster readers fail closed under divergence");
  await provisioner.query("INSERT INTO hsf_auth_private.com_google_roster VALUES ($1)", [
    rosterEmail,
  ]);
  await owner.query(
    "ALTER TABLE hsf_auth_private.com_google_roster RENAME TO com_google_roster_unavailable",
  );
  try {
    expectHttp(await get(alpha, bearer, possession(valid)), 503);
    await assert.rejects(webRoster());
    await assert.rejects(enroll(approved), { code: "42P01" });
  } finally {
    await owner.query(
      "ALTER TABLE hsf_auth_private.com_google_roster_unavailable RENAME TO com_google_roster",
    );
  }
  acceptance("N-02", "empty roster and deliberate unavailable-table conditions denied");
  await owner.query("UPDATE com_environment_bindings SET \"database\"='wrong_disposable_boundary'");
  try {
    assert.equal(
      await value(api, "SELECT public.hsf_com_environment_matches('alpha','api')"),
      false,
    );
  } finally {
    await owner.query('UPDATE com_environment_bindings SET "database"=current_database()');
  }
  assert.equal(await roster(web, "api"), null);
  acceptance("E-02", "incorrect environment, wrong database and incorrect runtime role denied");
  mark("E-02", "audit outage, roster divergence or outage, and wrong database fail closed");

  async function sendIssue(flow) {
    const bearer = tokenFor(pair, flow.provider);
    const proof = await alpha.trust.sign("issue", bearer, flow.id, {
      ...possession(flow),
      expiresAt: flow.expiry,
      providerSessionId: flow.provider,
    });
    return {
      bearer,
      proof,
      response: await alpha.request(comSessionApiPaths.issue, bearer, proof, "POST"),
    };
  }
  const late = await consumedFlow(6500);
  delayAfterIssue = late.expiry;
  const withheld = await sendIssue(late);
  delayAfterIssue = 0;
  expectHttp(withheld.response, 403);
  assert.equal(withheld.response.headers[sessionExpiryHeader], undefined);
  assert.deepEqual(await currentCount(owner, late.id), { session: 1, audit: 1 });
  assert.equal(
    await value(owner, "SELECT event_kind FROM com_profile_audits WHERE correlation_id=$1::uuid", [
      late.id,
    ]),
    "CANDIDATE_ISSUED",
  );
  assert.equal(await countAdmissions(), 1);
  const oldToken = withheld.bearer;
  expectHttp(await alpha.request(profileRoute, oldToken), 403);
  await assert.rejects(alpha.trust.sign("read", oldToken));
  const ordinaryProof = await alpha.trust.sign("logout", oldToken);
  expectHttp(await alpha.request(profileRoute, oldToken, ordinaryProof), 403);
  expectHttp(await alpha.request(comSessionApiPaths.activity, oldToken, undefined, "POST"), 403);
  expectHttp(await alpha.request(comSessionApiPaths.refresh, oldToken, undefined, "POST"), 403);
  expectHttp(await change(alpha, "refresh", oldToken, possession(valid)), 403);
  expectHttp(await get(alpha, tokenFor(pair, late.provider, 600), possession(valid)), 403);
  await assert.rejects(
    alpha.trust.sign("read", oldToken, undefined, undefined, {
      browserDigest: browser,
      completionDigest: "malformed",
    }),
  );
  expectHttp(await alpha.request(comSessionApiPaths.issue, oldToken, withheld.proof, "POST"), 403);
  assert.equal(
    await value(
      owner,
      "SELECT admitted_at FROM com_session_completions c JOIN erp_sessions s ON s.id=c.session_id WHERE s.authentication_flow_id=$1::uuid",
      [late.id],
    ),
    null,
  );
  mark(
    "LC-01",
    "real committed candidate, observed late API response, refresh/replay cannot complete it",
  );
  acceptance(
    "LC-01",
    "real committed candidate, deferred guard retained; response released " +
      observedResponseDelay +
      " ms after original deadline on the database clock",
  );
  acceptance(
    "LC-03",
    "same-session rotated bearer, fresh ordinary proof, read, activity and refresh denied without completion",
  );
  assert.deepEqual(await consume(web2, late.id, "mfa"), []);
  await assert.rejects(
    value(api, "SELECT public.hsf_com_completion_id(NULL,NULL,NULL,NULL,NULL,NULL,NULL)"),
    sqlDenied,
  );
  acceptance("LC-04", "issue and MFA replay did not recreate a credential or session");
  acceptance("LC-05", "timely controls, mandatory audits, exact scope and no legacy fallback");
  for (const key of ["unitId", "locationId"]) {
    const wrongScope = await startApi("alpha", apiPrisma, pair, sessionKey, undefined, {
      ...scope,
      [key]: uuid(123),
    });
    expectHttp(await get(wrongScope, bearer, possession(valid)), 403);
  }
  await owner.query("UPDATE com_profile_grants SET status='INACTIVE'");
  expectHttp(await get(alpha, bearer, possession(valid)), 403);
  await owner.query("UPDATE com_profile_grants SET status='ACTIVE'");
  expectHttp(await get(alpha, bearer, possession(valid)), 200);
  expectHttp(await change(alpha, "logout", bearer), 204);
  expectHttp(await get(alpha, bearer, possession(valid)), 403);
  expectHttp(await change(alpha, "logout", oldToken), 204);
  assert.equal(
    await value(
      owner,
      "SELECT count(*)::int FROM erp_sessions WHERE authentication_flow_id=ANY($1::uuid[]) AND revoked_at IS NOT NULL",
      [[valid.id, late.id]],
    ),
    2,
  );
  mark("LC-02", "grant withdrawal and durable logout including abandoned candidate");
  const withdrawal = await consumedFlow(10000);
  const withdrawalIssue = await sendIssue(withdrawal);
  expectHttp(withdrawalIssue.response, 204);
  expectHttp(await get(alpha, withdrawalIssue.bearer, possession(withdrawal)), 200);
  await owner.query("UPDATE users SET status='SUSPENDED' WHERE id=$1::uuid", [actor]);
  expectHttp(await get(alpha, withdrawalIssue.bearer, possession(withdrawal)), 403);
  await owner.query("UPDATE users SET status='ACTIVE' WHERE id=$1::uuid", [actor]);
  expectHttp(await get(alpha, withdrawalIssue.bearer, possession(withdrawal)), 403);
  assert.equal(
    await value(
      owner,
      "SELECT revocation_reason::text FROM erp_sessions WHERE authentication_flow_id=$1::uuid",
      [withdrawal.id],
    ),
    "ACCOUNT_WITHDRAWAL",
  );
  acceptance(
    "E-09",
    "wrong unit, wrong Head Office location, grant withdrawal and committed account withdrawal deny next request",
  );
  const recovery = await consumedFlow(10000, uuid(9820));
  expectHttp((await sendIssue(recovery)).response, 204);
  assert.equal(
    await value(owner, "SELECT revoked_at FROM erp_sessions WHERE provider_session_id=$1::uuid", [
      uuid(9820),
    ]),
    null,
  );
} finally {
  const appResults = await Promise.allSettled(apiApps.map((app) => app.close()));
  const prismaResults = await Promise.allSettled(
    prismaClients.map((client) => client.$disconnect()),
  );
  const connectionResults = await Promise.allSettled(peers.map((client) => client.end()));
  assert.ok(
    [...appResults, ...prismaResults, ...connectionResults].every(
      (result) => result.status === "fulfilled",
    ),
    "A disposable HTTP or PostgreSQL client failed to close",
  );
  console.log("CLEANUP R4 bound API servers and clients closed");
}
