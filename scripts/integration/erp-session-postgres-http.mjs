import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import {
  comSessionApiPaths,
  createSessionTrust,
  sessionProofHeader,
} from "../../packages/auth/dist/session-trust.js";
import { createLocalComApiModule } from "../../apps/api/dist/modules/administration/local-com-staging.js";

const apiRequire = createRequire(new URL("../../apps/api/package.json", import.meta.url));
const dbRequire = createRequire(new URL("../../packages/database/package.json", import.meta.url));
const { NestFactory } = apiRequire("@nestjs/core");
const { Client } = dbRequire("pg");

const route = "/api/v1/administration/organization-profile";
const provider = "https://synthetic-i3c.invalid";
const issuer = provider + "/auth/v1";
const subject = "synthetic-session-reader";
const email = "session-reader@synthetic.invalid";
const exactDenial = { 401: "Unauthorized", 403: "Forbidden", 503: "Service Unavailable" };
const proofNow = "floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint";
const issueSql = "SELECT hsf_issue_erp_session($1,$2,$3,$4,$5,$6,$7) AS allowed";
const revokeSql = "SELECT hsf_revoke_erp_session($1,$2,$3) AS allowed";
const activeSql = "SELECT hsf_erp_session_active($1,$2,$3,$4) AS allowed";
const mark = (text) => console.log("PASS SESSION " + text);
const observe = (text) => console.log("OBSERVATION SESSION " + text);
const sqlState = (expected) => (error) => error?.code === expected;
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

export async function runSessionMatrix(context) {
  const {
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
  } = context;
  const org = scope.organizationId;
  const runtime = new Client(clientConfig("runtime"));
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = "synthetic-db-session";
  const sessionKey = randomBytes(32);
  const trust = createSessionTrust(sessionKey);
  process.env.HSF_ALLOWED_GOOGLE_EMAILS = email;
  let app;
  let origin;

  function bearer(session, overrides = {}) {
    const body =
      encode({ alg: "RS256", kid }) +
      "." +
      encode({
        iss: issuer,
        aud: "authenticated",
        sub: subject,
        role: "authenticated",
        is_anonymous: false,
        exp: Math.floor(Date.now() / 1000) + 300,
        aal: "aal2",
        session_id: session,
        amr: [{ method: "oauth" }],
        ...overrides,
      });
    return (
      "Bearer " +
      body +
      "." +
      sign("RSA-SHA256", Buffer.from(body), privateKey).toString("base64url")
    );
  }

  async function request(status, authorization, action, options = {}) {
    await checkRuntime();
    const headers = { Authorization: authorization };
    if (action && !options.bearerOnly) {
      headers[sessionProofHeader] =
        options.proof ?? (await trust.sign(action, authorization, options.flow ?? randomUUID()));
    }
    const response = await fetch(origin + (action ? comSessionApiPaths[action] : route), {
      method: action ? "POST" : "GET",
      headers,
      signal: AbortSignal.timeout(6500),
    });
    assert.equal(response.status, status, (action ?? "profile") + " HTTP response");
    assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
    if (status === 204) {
      assert.equal(await response.text(), "");
    } else {
      const body = await response.json();
      if (status === 200) assert.equal(body.synthetic, true);
      else assert.deepEqual(body, { statusCode: status, message: exactDenial[status] });
    }
    return response.headers.get("x-correlation-id");
  }

  async function lookup(query, params, client = owner) {
    const {
      rows: [row],
    } = await client.query(query, params);
    return row;
  }
  async function useRuntime(query, params) {
    const key = await lookup(keyCheck, [], runtime);
    assert.deepEqual(key, {
      db: conf.db,
      usr: conf.users.runtime,
      host: "127.0.0.1",
      port: conf.port,
      cluster: conf.cluster,
    });
    return runtime.query(query, params);
  }
  async function dbProof(age = 0) {
    return (await lookup("SELECT (" + proofNow + " - $1::bigint)::text AS ms", [age])).ms;
  }
  function issueParams(session, proof, flow = randomUUID()) {
    return [randomUUID(), issuer, subject, session, org, flow, proof];
  }
  async function state(session) {
    return lookup(
      "SELECT issued_at::text, expires_at::text, last_activity_at::text, revoked_at::text, revocation_reason::text FROM erp_sessions WHERE provider_session_id=$1",
      [session],
    );
  }
  async function auditCount() {
    return (
      await lookup(
        "SELECT count(*)::int AS count FROM com_profile_audits WHERE actor_id=$1",
        [id(4)],
        auditor,
      )
    ).count;
  }
  async function fixture(
    session,
    idleOffset,
    absoluteOffset,
    identity = id(40),
    organization = org,
  ) {
    await change(
      `WITH t AS MATERIALIZED (SELECT clock_timestamp() AS at)
       INSERT INTO erp_sessions (id,issuer,provider_session_id,external_identity_id,organization_id,authentication_flow_id,
          issued_at,expires_at,last_activity_at)
       SELECT $1,$2,$3,$4,$5,$6,at + $7 * interval '1 milliseconds' - interval '8 hours',
          at + $7 * interval '1 milliseconds',at + $8 * interval '1 milliseconds' - interval '30 minutes'
       FROM t`,
      [
        randomUUID(),
        issuer,
        session,
        identity,
        organization,
        randomUUID(),
        absoluteOffset,
        idleOffset,
      ],
    );
  }
  async function remaining(session, boundary) {
    const expr = boundary === "idle" ? "last_activity_at + interval '30 minutes'" : "expires_at";
    return Number(
      (
        await lookup(
          "SELECT extract(epoch FROM (" +
            expr +
            " - clock_timestamp())) * 1000 AS ms FROM erp_sessions WHERE provider_session_id=$1",
          [session],
        )
      ).ms,
    );
  }
  async function block(query, params, action, release, finish = "ROLLBACK") {
    await change("BEGIN");
    let task;
    let ending = "ROLLBACK";
    try {
      await change(query, params);
      task = action();
      // Keep early failures handled until the connection holding the lock is released.
      void task.catch(() => {});
      const begin = performance.now();
      let waiting = false;
      while (performance.now() - begin < 1000) {
        waiting = (
          await lookup(
            "SELECT EXISTS (SELECT 1 FROM pg_stat_activity AS worker WHERE pg_backend_pid()=ANY(pg_blocking_pids(worker.pid))) AS waiting",
          )
        ).waiting;
        if (waiting) break;
        await delay(10);
      }
      assert.ok(waiting, "Expected a PostgreSQL lock wait");
      if (release) await release();
      ending = finish;
    } finally {
      // The lock holder is already target-checked, including if its transaction aborted.
      await owner.query(ending);
    }
    return task;
  }

  try {
    await runtime.connect();
    await useRuntime("SELECT 1");
    await change(
      "INSERT INTO external_identities (id,issuer,subject,organization_id,user_id) VALUES ($1,$2,$3,$4,$5)",
      [id(40), issuer, subject, org, id(4)],
    );
    await change(
      "UPDATE com_profile_releases SET state='TEST_APPROVED', activated_at=clock_timestamp(),activated_by_id=$1",
      [id(5)],
    );
    const module = createLocalComApiModule(
      {
        supabaseOrigin: provider,
        supabasePublishableKey: "sb_publishable_synthetic",
        scope,
        store: actualStore,
        sessionKey,
      },
      (input) => {
        const path = new URL(input).pathname;
        if (path === "/auth/v1/.well-known/jwks.json") {
          return Promise.resolve(
            Response.json({
              keys: [{ ...publicKey.export({ format: "jwk" }), kid, alg: "RS256" }],
            }),
          );
        }
        assert.equal(path, "/auth/v1/user");
        return Promise.resolve(
          Response.json({
            id: subject,
            email,
            email_confirmed_at: "2026-11-25T00:00:00Z",
            app_metadata: { provider: "google" },
            identities: [
              {
                user_id: subject,
                provider: "google",
                identity_data: { email, email_verified: true },
              },
            ],
          }),
        );
      },
    );
    app = await NestFactory.create(module, { logger: false, abortOnError: false });
    app.setGlobalPrefix("api/v1");
    await app.listen(0, "127.0.0.1");
    origin = await app.getUrl();

    const schema = await owner.query(
      `SELECT p.proname, oidvectortypes(p.proargtypes) AS args,
      p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) AS owner,
      has_function_privilege($1,p.oid,'EXECUTE') AS runtime,
      has_function_privilege($2,p.oid,'EXECUTE') AS auditor,
      EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) AS a
        WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace AND n.nspname='public'
      WHERE p.proname LIKE 'hsf%erp%' ORDER BY p.proname`,
      [conf.users.runtime, conf.users.auditor],
    );
    const allowed = new Map([
      ["hsf_erp_session_active", "text, text, uuid, uuid"],
      ["hsf_issue_erp_session", "uuid, text, text, uuid, uuid, uuid, bigint"],
      ["hsf_record_erp_session_activity", "text, text, uuid, uuid, bigint"],
      ["hsf_revoke_erp_session", "text, text, uuid"],
    ]);
    assert.equal(schema.rowCount, 7);
    for (const row of schema.rows) {
      assert.equal(row.owner, conf.users.owner);
      assert.deepEqual(row.proconfig, ["search_path=pg_catalog, pg_temp"]);
      assert.equal(row.prosecdef, row.proname !== "hsf_guard_erp_session");
      assert.equal(row.runtime, allowed.has(row.proname));
      if (row.runtime) assert.equal(row.args, allowed.get(row.proname));
      assert.equal(row.auditor || row.public, false);
    }
    assert.equal(
      (
        await lookup(
          "SELECT count(*)::int AS n FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname=$1)",
          [conf.users.runtime],
        )
      ).n,
      0,
    );
    mark(
      "function signatures, owners, definer search paths, PUBLIC and inherited execution privileges",
    );

    const tables = await owner.query(`SELECT
      (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid='public.erp_sessions'::regclass) AS owner,
      (SELECT array_agg(conname::text ORDER BY conname) FROM pg_constraint WHERE conrelid='public.erp_sessions'::regclass) AS constraints,
      (SELECT count(*)::int FROM pg_index WHERE indrelid='public.erp_sessions'::regclass) AS indexes,
      (SELECT array_agg(tgname::text ORDER BY tgname) FROM pg_trigger WHERE NOT tgisinternal
       AND (tgrelid='public.erp_sessions'::regclass OR tgname='erp_sessions_account_withdrawal')) AS triggers`);
    assert.deepEqual(tables.rows[0], {
      owner: conf.users.owner,
      constraints: [
        "erp_session_times_check",
        "erp_sessions_identity_scope_fkey",
        "erp_sessions_pkey",
      ],
      indexes: 4,
      triggers: [
        "erp_session_protect_row",
        "erp_session_protect_table",
        "erp_sessions_account_withdrawal",
      ],
    });
    mark("catalog session table owner, composite FK, time check, four indexes and guards");

    for (const [name, sql] of [
      ["registry SELECT", "SELECT * FROM erp_sessions"],
      ["registry INSERT", "INSERT INTO erp_sessions DEFAULT VALUES"],
      ["registry UPDATE", "UPDATE erp_sessions SET revoked_at=NULL"],
      ["registry DELETE", "DELETE FROM erp_sessions"],
      ["registry TRUNCATE", "TRUNCATE erp_sessions"],
      ["identity mutation", "UPDATE external_identities SET revoked_at=clock_timestamp()"],
      ["grant mutation", "UPDATE com_profile_grants SET status='INACTIVE'"],
      ["release mutation", "UPDATE com_profile_releases SET state='DISABLED'"],
      ["internal helper execution", "SELECT hsf_eligible_erp_identity(NULL,NULL,NULL)"],
      ["audit mutation", "UPDATE com_profile_audits SET reason=reason"],
    ]) {
      await assert.rejects(useRuntime(sql), sqlState("42501"));
      mark("runtime denied " + name + " (42501)");
    }
    await assert.rejects(
      auditor.query(activeSql, [issuer, subject, randomUUID(), org]),
      sqlState("42501"),
    );
    await assert.rejects(auditor.query("SELECT * FROM erp_sessions"), sqlState("42501"));
    await auditCount();
    mark("audit reader can read audit and cannot read registry or execute session function");

    await assert.rejects(fixture(randomUUID(), 30000, 3600000, id(40), id(11)), sqlState("23503"));
    mark("composite identity rejects mismatched organization");
    const primary = randomUUID();
    const token = bearer(primary);
    const flow = randomUUID();
    await request(403, token, "issue", { bearerOnly: true });
    await request(401, bearer(primary, { aal: "aal1" }), "issue");
    const audits = await auditCount();
    await request(204, token, "issue", { flow });
    assert.equal(await auditCount(), audits + 1);
    assert.equal((await lookup(activeSql, [issuer, subject, primary, org])).allowed, true);
    assert.equal(
      (await lookup(activeSql, [issuer, "wrong-synthetic-subject", primary, org])).allowed,
      false,
    );
    assert.equal(
      (
        await lookup(
          "SELECT expires_at-issued_at=interval '8 hours' AND last_activity_at=issued_at AS ok FROM erp_sessions WHERE provider_session_id=$1",
          [primary],
        )
      ).ok,
      true,
    );
    mark("signed MFA and server proof issue one scoped session with 8h expiry and committed audit");
    await request(403, token, "issue");
    await request(403, bearer(randomUUID()), "issue", { flow });
    mark("provider session and authentication flow have independent uniqueness");
    await assert.rejects(
      change(
        "UPDATE erp_sessions SET issued_at=issued_at-interval '1 second' WHERE provider_session_id=$1",
        [primary],
      ),
      sqlState("P0001"),
    );
    await assert.rejects(
      change(
        "UPDATE erp_sessions SET expires_at=expires_at+interval '1 hour' WHERE provider_session_id=$1",
        [primary],
      ),
      sqlState("P0001"),
    );
    await assert.rejects(fixture(randomUUID(), 30 * 60 * 1000 + 100, 100), sqlState("23514"));
    await assert.rejects(
      change(
        `INSERT INTO erp_sessions (id,issuer,provider_session_id,external_identity_id,organization_id,authentication_flow_id,
      issued_at,expires_at,last_activity_at) VALUES ($1,$2,$3,$4,$5,$6,'infinity','infinity','infinity')`,
        [randomUUID(), issuer, randomUUID(), id(40), org, randomUUID()],
      ),
      sqlState("23514"),
    );
    mark("issued and expiry fields immutable and invalid or infinite times rejected");
    await assert.rejects(
      change("DELETE FROM erp_sessions WHERE provider_session_id=$1", [primary]),
      sqlState("P0001"),
    );
    await assert.rejects(change("TRUNCATE erp_sessions"), sqlState("P0001"));
    mark("owner deletion and truncation blocked by replay guards");

    const initial = await state(primary);
    const readAudit = await request(200, token);
    assert.deepEqual(
      await lookup(
        "SELECT decision FROM com_profile_audits WHERE correlation_id=$1",
        [readAudit],
        auditor,
      ),
      { decision: "ALLOW" },
    );
    await request(200, bearer(primary, { exp: Math.floor(Date.now() / 1000) + 600 }));
    assert.deepEqual(await state(primary), initial);
    mark(
      "committed protected audit visible at response and refresh or GET leaves all session times unchanged",
    );
    await request(403, token, "activity", { bearerOnly: true });
    const activityProof = await trust.sign("activity", token);
    await request(204, token, "activity", { proof: activityProof });
    const advanced = await state(primary);
    assert.equal(advanced.expires_at, initial.expires_at);
    assert.equal(advanced.issued_at, initial.issued_at);
    assert.ok(advanced.last_activity_at > initial.last_activity_at);
    await request(403, token, "activity", { proof: activityProof });
    await assert.rejects(
      change("UPDATE erp_sessions SET last_activity_at=issued_at WHERE provider_session_id=$1", [
        primary,
      ]),
      sqlState("P0001"),
    );
    const staleProof = await createSessionTrust(sessionKey, () => Date.now() - 16_000).sign(
      "activity",
      token,
    );
    await request(403, token, "activity", { proof: staleProof });
    assert.deepEqual(await state(primary), advanced);
    mark(
      "explicit activity advances idle only, rejects monotonic regression, stale proof, replay and bearer-only action",
    );

    for (const boundary of ["idle", "absolute"]) {
      const sid = randomUUID();
      const auth = bearer(sid);
      await fixture(
        sid,
        boundary === "idle" ? 850 : 60_000,
        boundary === "absolute" ? 850 : 3_600_000,
      );
      const before = await remaining(sid, boundary);
      await request(200, auth);
      const until = await remaining(sid, boundary);
      assert.ok(before > 0 && until > 0);
      const saved = await state(sid);
      await block(
        "SELECT id FROM erp_sessions WHERE provider_session_id=$1 FOR UPDATE",
        [sid],
        () => request(403, auth, "activity"),
        async () => delay(Math.max(0, await remaining(sid, boundary)) + 25),
      );
      const after = await remaining(sid, boundary);
      assert.ok(after < 0);
      await request(403, auth);
      await request(403, auth, "activity");
      await request(403, auth, "issue");
      assert.deepEqual(await state(sid), saved);
      observe(
        boundary +
          " remaining after allowed read " +
          Math.round(until) +
          " ms; after lock release " +
          Math.round(after) +
          " ms",
      );
      mark(
        boundary +
          " deadline measured on both sides; post-lock activity, expired read and replacement denied",
      );
    }

    const agedIdentity = randomUUID();
    const eligibility = issueParams(agedIdentity, await dbProof(14_000));
    const resultEl = await block(
      "SELECT id FROM users WHERE id=$1 FOR UPDATE",
      [id(4)],
      () => useRuntime(issueSql, eligibility),
      async () => delay(15_025 - (Number(await dbProof()) - Number(eligibility.at(-1)))),
    );
    assert.equal(resultEl.rows[0].allowed, false);
    assert.equal(await state(agedIdentity), undefined);
    observe(
      "eligibility wait proof age after release " +
        (Number(await dbProof()) - Number(eligibility.at(-1))) +
        " ms",
    );
    mark(
      "issuance proof expires during real eligibility row-lock wait without a committed session",
    );

    const httpWait = randomUUID();
    const httpToken = bearer(httpWait);
    const httpSignedAt = Date.now() - 14_000;
    const httpProof = await createSessionTrust(sessionKey, () => httpSignedAt).sign(
      "issue",
      httpToken,
    );
    const beforeWaitAudit = await auditCount();
    await block(
      "SELECT id FROM users WHERE id=$1 FOR UPDATE",
      [id(4)],
      () => request(403, httpToken, "issue", { proof: httpProof }),
      async () => delay(Math.max(0, 15_025 - (Date.now() - httpSignedAt))),
    );
    assert.equal(await state(httpWait), undefined);
    assert.equal(await auditCount(), beforeWaitAudit);
    mark("compiled HTTP accepts fresh proof at entry but declines issuance after database wait");

    for (const key of ["provider session", "authentication flow"]) {
      const sid = randomUUID();
      const flow = randomUUID();
      const candidate = issueParams(sid, await dbProof(14_000), flow);
      const holder = issueParams(
        key === "provider session" ? sid : randomUUID(),
        await dbProof(),
        key === "authentication flow" ? flow : randomUUID(),
      );
      const result = await block(
        issueSql,
        holder,
        () => useRuntime(issueSql, candidate),
        async () => delay(15_025 - (Number(await dbProof()) - Number(candidate.at(-1)))),
      );
      assert.equal(result.rows[0].allowed, false);
      assert.equal(await state(sid), undefined);
      observe(
        key +
          " uniqueness wait proof age after release " +
          (Number(await dbProof()) - Number(candidate.at(-1))) +
          " ms",
      );
      mark("issuance proof expires waiting on " + key + " uniqueness after blocker rolls back");
    }
    const contested = randomUUID();
    const first = issueParams(contested, await dbProof());
    const second = issueParams(contested, await dbProof());
    const losing = await block(
      issueSql,
      first,
      () => useRuntime(issueSql, second),
      undefined,
      "COMMIT",
    );
    assert.equal(losing.rows[0].allowed, false);
    assert.ok(await state(contested));
    mark("competing issuance commits only one session");

    const grantSession = randomUUID();
    await request(204, bearer(grantSession), "issue");
    await change(
      "UPDATE com_profile_grants SET valid_to=clock_timestamp()+interval '800 milliseconds'",
    );
    const originalGrant = await state(grantSession);
    await block(
      "SELECT id FROM erp_sessions WHERE provider_session_id=$1 FOR UPDATE",
      [grantSession],
      () => request(403, bearer(grantSession), "activity"),
      async () =>
        delay(
          Number(
            (
              await lookup(
                "SELECT greatest(0,extract(epoch FROM (valid_to-clock_timestamp()))*1000)+25 AS ms FROM com_profile_grants",
              )
            ).ms,
          ),
        ),
    );
    assert.deepEqual(await state(grantSession), originalGrant);
    await change("UPDATE com_profile_grants SET valid_to=NULL");
    mark("grant expires during actual registry lock wait, activity rolls back");

    const deferred =
      "CREATE FUNCTION synthetic_reject_session_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic audit commit failure'; END $$; CREATE CONSTRAINT TRIGGER synthetic_reject_session_audit AFTER INSERT ON com_profile_audits DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.decision = 'ALLOW') EXECUTE FUNCTION synthetic_reject_session_audit()";
    for (const failure of ["insert", "commit"]) {
      const deniedId = randomUUID();
      const record = await state(primary);
      const count = await auditCount();
      await change(
        failure === "insert"
          ? "REVOKE INSERT ON com_profile_audits FROM " + conf.users.runtime
          : deferred,
      );
      try {
        await request(503, bearer(deniedId), "issue");
        await request(503, token, "activity");
        await request(503, token);
        assert.equal(await state(deniedId), undefined);
        assert.deepEqual(await state(primary), record);
        assert.equal(await auditCount(), count);
      } finally {
        await change(
          failure === "insert"
            ? "GRANT INSERT ON com_profile_audits TO " + conf.users.runtime
            : "DROP TRIGGER synthetic_reject_session_audit ON com_profile_audits; DROP FUNCTION synthetic_reject_session_audit()",
        );
      }
      mark(
        "audit " +
          failure +
          " failure rolls back issuance and activity and withholds protected data",
      );
    }
    await change(
      "REVOKE EXECUTE ON FUNCTION hsf_erp_session_active(text,text,uuid,uuid) FROM " +
        conf.users.runtime,
    );
    try {
      await request(503, token);
    } finally {
      await change(
        "GRANT EXECUTE ON FUNCTION hsf_erp_session_active(text,text,uuid,uuid) TO " +
          conf.users.runtime,
      );
    }
    mark("real session lookup failure denies protected access");

    const retryLogout =
      "CREATE FUNCTION synthetic_reject_session_revoke() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic logout commit failure'; END $$; CREATE CONSTRAINT TRIGGER synthetic_reject_session_revoke AFTER UPDATE ON erp_sessions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.revoked_at IS NOT NULL) EXECUTE FUNCTION synthetic_reject_session_revoke()";
    await change(retryLogout);
    try {
      await request(503, token, "logout");
      assert.equal((await state(primary)).revoked_at, null);
    } finally {
      await change(
        "DROP TRIGGER synthetic_reject_session_revoke ON erp_sessions; DROP FUNCTION synthetic_reject_session_revoke()",
      );
    }
    mark("deferred logout commit failure is retryable with original session intact");
    await change(
      "UPDATE com_profile_grants SET status='INACTIVE',revoked_at=clock_timestamp(),revoked_by_id=$1",
      [id(5)],
    );
    await request(204, token, "logout");
    assert.equal((await state(primary)).revocation_reason, "LOGOUT");
    await request(204, token, "logout");
    await change(
      "UPDATE com_profile_grants SET status='ACTIVE',revoked_at=NULL,revoked_by_id=NULL",
    );
    await request(403, token);
    await request(403, bearer(primary, { exp: Math.floor(Date.now() / 1000) + 600 }));
    await request(403, token, "issue");
    await assert.rejects(
      change(
        "UPDATE erp_sessions SET revoked_at=NULL,revocation_reason=NULL WHERE provider_session_id=$1",
        [primary],
      ),
      sqlState("P0001"),
    );
    mark(
      "logout commits before HTTP success, repeats after permission withdrawal, denies stale and refreshed bearers and prevents reopening",
    );

    const racing = randomUUID();
    await request(204, bearer(racing), "issue");
    const loggedOut = await state(racing);
    await block(
      revokeSql,
      [issuer, subject, racing],
      () => request(503, bearer(racing), "activity"),
      undefined,
      "COMMIT",
    );
    assert.equal((await state(racing)).last_activity_at, loggedOut.last_activity_at);
    await request(403, bearer(racing));
    mark("real activity racing with logout loses and commits no activity");

    const serial = randomUUID();
    await request(204, bearer(serial), "issue");
    await useRuntime("BEGIN ISOLATION LEVEL REPEATABLE READ");
    try {
      await useRuntime(activeSql, [issuer, subject, serial, org]);
      await change(revokeSql, [issuer, subject, serial]);
      await assert.rejects(
        useRuntime("SELECT hsf_record_erp_session_activity($1,$2,$3,$4,$5)", [
          issuer,
          subject,
          serial,
          org,
          await dbProof(),
        ]),
        sqlState("40001"),
      );
    } finally {
      // The same checked client remains connected but the transaction is aborted.
      await runtime.query("ROLLBACK");
    }
    mark("actual PostgreSQL serialization failure 40001 on revoked session update");

    const accounts = [randomUUID(), randomUUID()];
    for (const sid of accounts) await request(204, bearer(sid), "issue");
    const originalAccount = await state(accounts[0]);
    await block(
      "UPDATE users SET status='SUSPENDED' WHERE id=$1",
      [id(4)],
      () => request(503, bearer(accounts[0]), "activity"),
      undefined,
      "COMMIT",
    );
    assert.equal((await state(accounts[0])).last_activity_at, originalAccount.last_activity_at);
    for (const sid of accounts) {
      assert.equal((await state(sid)).revocation_reason, "ACCOUNT_WITHDRAWAL");
      await request(403, bearer(sid));
    }
    await change("UPDATE users SET status='ACTIVE' WHERE id=$1", [id(4)]);
    for (const sid of accounts) {
      await request(403, bearer(sid));
      await request(403, bearer(sid), "issue");
    }
    mark("real account withdrawal race and multi-session revocation survive account reactivation");
  } finally {
    await app?.close();
    await runtime.end();
    delete process.env.HSF_ALLOWED_GOOGLE_EMAILS;
  }
}
