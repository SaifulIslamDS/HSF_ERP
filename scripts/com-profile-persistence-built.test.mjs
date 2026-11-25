import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { createComProfileStore } from "../packages/database/dist/com-profile-access.js";
import {
  comSessionApiPaths,
  createSessionTrust,
  sessionProofHeader,
} from "../packages/auth/dist/session-trust.js";

const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
require("reflect-metadata");
const { NestFactory } = require("@nestjs/core");
const { AppModule } = await import("../apps/api/dist/app.module.js");
const { SyntheticOrganizationProfileModule } =
  await import("../apps/api/dist/modules/administration/organization-profile.module.js");
const { createLocalComApiModule } =
  await import("../apps/api/dist/modules/administration/local-com-staging.js");

const route = "/api/v1/administration/organization-profile";
const issuer = "https://synthetic-built.invalid/auth/v1";
const audience = "authenticated";
const org = "00000000-0000-4000-8000-000000000001";
const unit = "00000000-0000-4000-8000-000000000002";
const location = "00000000-0000-4000-8000-000000000003";
const actor = "00000000-0000-4000-8000-000000000004";
const scope = { organizationId: org, unitId: unit, locationId: location };
const permission = "administration.organization.view";

async function serve(module, work) {
  const app = await NestFactory.create(module, { logger: false, abortOnError: false });
  try {
    app.setGlobalPrefix("api/v1");
    await app.listen(0, "127.0.0.1");
    const origin = await app.getUrl();
    await work((path, headers, method = "GET") =>
      fetch(origin + path, { method, headers, signal: AbortSignal.timeout(5000) }),
    );
  } finally {
    await app.close();
  }
}

test("compiled ordinary NestJS leaves the profile unavailable without a database", async () => {
  process.env.NODE_ENV = "production";
  delete process.env.DATABASE_URL;
  process.env.HSF_ALLOWED_GOOGLE_EMAILS = "ordinary-fixture@example.invalid";
  assert.throws(
    () => SyntheticOrganizationProfileModule.register({}),
    /requires the test environment/,
  );
  assert.throws(() => createLocalComApiModule({}, fetch), /requires the test environment/);
  await serve(AppModule, async (request) => {
    const health = await request("/api/v1/health");
    assert.equal(health.status, 200);
    await health.body.cancel();
    const profile = await request(route);
    assert.equal(profile.status, 404);
    await profile.body.cancel();
    for (const path of Object.values(comSessionApiPaths)) {
      const response = await request(path, {}, "POST");
      assert.equal(response.status, 404);
      await response.body.cancel();
    }
  });
  delete process.env.HSF_ALLOWED_GOOGLE_EMAILS;
});

test("compiled local Google admission and profile guard use the compiled Prisma store", async (t) => {
  process.env.NODE_ENV = "test";
  const activeKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const rotatedKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const subject = "synthetic-subject";
  const email = "built-reader@example.invalid";
  process.env.HSF_ALLOWED_GOOGLE_EMAILS = email;
  t.after(() => delete process.env.HSF_ALLOWED_GOOGLE_EMAILS);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const providerSessionId = randomUUID();
  const sessionKey = randomBytes(32);
  const trust = createSessionTrust(sessionKey);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const kid = "synthetic-built-key";
  function bearer(claimOverrides = {}, signingKey = activeKey.privateKey, keyId = kid) {
    const token = [
      encode({ alg: "RS256", kid: keyId }),
      encode({
        iss: issuer,
        aud: audience,
        sub: subject,
        role: audience,
        is_anonymous: false,
        aal: "aal2",
        session_id: providerSessionId,
        exp: Math.floor(now / 1000) + 120,
        amr: [{ method: "oauth", timestamp: Math.floor(now / 1000) }],
        ...claimOverrides,
      }),
    ].join(".");
    return {
      Authorization:
        "Bearer " +
        token +
        "." +
        sign("RSA-SHA256", Buffer.from(token), signingKey).toString("base64url"),
    };
  }
  const headers = bearer();
  let keys = [{ ...activeKey.publicKey.export({ format: "jwk" }), kid, alg: "RS256" }];
  let jwksRequests = 0;
  let keyUnavailable = false;
  let userUnavailable = false;
  const googleUser = {
    id: subject,
    email,
    email_confirmed_at: "2026-11-24T00:00:00Z",
    app_metadata: { provider: "google" },
    identities: [
      { user_id: subject, provider: "google", identity_data: { email, email_verified: true } },
    ],
  };
  let providerUser = googleUser;
  async function mockProvider(input, init) {
    const request = new Request(input, init);
    assert.equal(request.redirect, "error");
    assert.equal(request.cache, "no-store");
    assert.equal(request.headers.get("apikey"), "sb_publishable_synthetic");
    if (request.url === issuer + "/.well-known/jwks.json") {
      jwksRequests++;
      return keyUnavailable ? new Response(null, { status: 503 }) : Response.json({ keys });
    }
    assert.equal(request.url, issuer + "/user");
    assert.ok(request.headers.get("authorization")?.startsWith("Bearer "));
    return userUnavailable ? new Response(null, { status: 503 }) : Response.json(providerUser);
  }

  const active = { status: "ACTIVE" };
  const valid = { validFrom: new Date(0), validTo: null };
  const grant = {
    ...scope,
    ...active,
    ...valid,
    revokedAt: null,
    userRole: valid,
    scope: { ...active, unit: active, location: active },
    role: { ...active, permissions: [{ permission: { code: permission } }] },
  };
  const audits = [];
  let revokedAt = null;
  let failCommit = false;
  let isLinked = true;
  let isActive = true;
  let releaseApproved = true;
  let sessionsAvailable = true;
  let failAuditInsert = false;
  let afterIssuanceWait;
  let afterActivityLock;
  let rows = new Map();
  const idle = 30 * 60_000;
  const absolute = 8 * 60 * 60_000;
  const database = {
    async $transaction(work) {
      const staged = [];
      const snapshot = new Map([...rows].map(([key, row]) => [key, { ...row }]));
      const result = await work({
        externalIdentity: {
          findUnique: async ({ where }) =>
            isLinked &&
            where.issuer_subject.issuer === issuer &&
            where.issuer_subject.subject === subject
              ? {
                  revokedAt,
                  user: {
                    id: actor,
                    organizationId: org,
                    status: isActive ? "ACTIVE" : "SUSPENDED",
                    organization: active,
                    comProfileGrants: [grant],
                  },
                }
              : null,
        },
        comProfileRelease: {
          findUnique: async () => ({
            state: releaseApproved ? "TEST_APPROVED" : "DISABLED",
            unitId: unit,
            locationId: location,
            activatedAt: new Date(0),
            activatedById: actor,
          }),
        },
        $executeRaw: async (query, ...values) => {
          if (query[0].includes("INSERT")) {
            if (failAuditInsert) throw new Error("synthetic audit insert failure");
            staged.push(values);
          }
          return 1;
        },
        $queryRaw: async (query, ...values) => {
          if (!sessionsAvailable) throw new Error("synthetic session-store outage");
          const operation = query[0];
          if (operation.includes("hsf_issue_erp_session")) {
            const [, issuedBy, person, id, organization, flow, proofAt] = values;
            const fresh = () => Number(proofAt) > now - 15_000 && Number(proofAt) <= now + 1000;
            const wasFresh = fresh();
            afterIssuanceWait?.();
            const permitted =
              wasFresh &&
              fresh() &&
              issuedBy === issuer &&
              person === subject &&
              organization === org &&
              !snapshot.has(id) &&
              ![...snapshot.values()].some((row) => row.flow === flow);
            if (permitted)
              snapshot.set(id, {
                flow,
                expires: now + absolute,
                activity: now,
                proof: 0,
                revoked: false,
              });
            return [{ ok: permitted }];
          }
          const [issuedBy, person, id, organization, proofAt] = values;
          const row = issuedBy === issuer && person === subject ? snapshot.get(id) : undefined;
          if (operation.includes("hsf_revoke_erp_session")) {
            if (row) row.revoked = true;
            return [{ ok: !!row }];
          }
          if (operation.includes("hsf_record_erp_session_activity")) {
            afterActivityLock?.();
            if (
              !row ||
              organization !== org ||
              row.revoked ||
              now >= row.expires ||
              now >= row.activity + idle ||
              Number(proofAt) <= row.proof ||
              Number(proofAt) > now + 1000 ||
              Number(proofAt) <= now - 15_000
            ) {
              return [{ ok: false }];
            }
            row.activity = now;
            row.proof = Number(proofAt);
            return [{ ok: true }];
          }
          assert.ok(operation.includes("hsf_erp_session_active"));
          return [
            {
              ok:
                !!row &&
                organization === org &&
                !row.revoked &&
                now < row.expires &&
                now < row.activity + idle,
            },
          ];
        },
      });
      if (failCommit) throw new Error("synthetic commit failure");
      rows = snapshot;
      audits.push(...staged);
      return result;
    },
  };
  const module = createLocalComApiModule(
    {
      scope,
      store: createComProfileStore(database, scope),
      supabaseOrigin: "https://synthetic-built.invalid",
      supabasePublishableKey: "sb_publishable_synthetic",
      sessionKey,
    },
    mockProvider,
  );

  await serve(module, async (request) => {
    async function change(action, credential = headers, flow = randomUUID(), proof) {
      const signed = proof ?? (await trust.sign(action, credential.Authorization, flow));
      const response = await request(
        comSessionApiPaths[action],
        { ...credential, [sessionProofHeader]: signed },
        "POST",
      );
      assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
      await response.body?.cancel();
      return response.status;
    }
    const unauthorizedIssue = await request(comSessionApiPaths.issue, headers, "POST");
    assert.equal(unauthorizedIssue.status, 403);
    await unauthorizedIssue.body?.cancel();
    const noSession = await request(route, headers);
    assert.equal(noSession.status, 403);
    await noSession.body?.cancel();
    audits.length = 0;
    const flow = randomUUID();
    assert.equal(await change("issue", bearer({ aal: "aal1" })), 401);
    assert.equal(await change("issue", bearer({ aal: "invalid" })), 401);
    assert.equal(await change("issue", bearer({ aal: undefined })), 401);
    assert.equal(await change("issue", bearer({ session_id: undefined })), 401);
    assert.equal(await change("issue", bearer({ session_id: "invalid" })), 401);
    assert.equal(await change("issue", bearer({ sub: "wrong-subject" })), 401);
    assert.equal(
      await change("issue", bearer({ iss: "https://wrong-project.invalid/auth/v1" })),
      401,
    );
    const beforeIssuanceWait = now;
    afterIssuanceWait = () => (now += 15_000);
    assert.equal(await change("issue", headers, flow), 403);
    afterIssuanceWait = undefined;
    now = beforeIssuanceWait;
    assert.equal(rows.size, 0);
    assert.equal(audits.length, 0);
    failAuditInsert = true;
    assert.equal(await change("issue", headers, flow), 503);
    failAuditInsert = false;
    failCommit = true;
    assert.equal(await change("issue", headers, flow), 503);
    failCommit = false;
    assert.equal(rows.size, 0);
    assert.equal(audits.length, 0);
    assert.equal(await change("issue", headers, flow), 204);
    assert.equal(audits.length, 1);
    assert.equal(await change("issue", headers, flow), 403);
    assert.equal(await change("issue"), 403);
    assert.equal(await change("issue", bearer({ session_id: randomUUID() }), flow), 403);
    const allowed = await request(route, headers);
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get("cache-control"), "private, no-store, max-age=0");
    assert.equal((await allowed.json()).synthetic, true);
    assert.deepEqual(audits[1].slice(2), [
      permission,
      "ALLOW",
      "AUTHORIZED",
      allowed.headers.get("x-correlation-id"),
      actor,
      org,
      unit,
      location,
    ]);

    revokedAt = new Date();
    const denied = await request(route, headers);
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).message, "Forbidden");
    assert.deepEqual(audits[2].slice(2), [
      permission,
      "DENY",
      "ACCESS_DENIED",
      denied.headers.get("x-correlation-id"),
      actor,
      org,
      null,
      null,
    ]);

    revokedAt = null;
    failCommit = true;
    const unavailable = await request(route, headers);
    assert.equal(unavailable.status, 503);
    assert.deepEqual(await unavailable.json(), { statusCode: 503, message: "Service Unavailable" });
    assert.equal(audits.length, 3);
    failCommit = false;

    async function expectStatus(expected, supplied = headers) {
      const response = await request(route, supplied);
      assert.equal(response.status, expected);
      assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
      const body = await response.json();
      assert.equal(Object.hasOwn(body, "name"), expected === 200);
      assert.equal(JSON.stringify(body).includes(email), false);
    }

    await expectStatus(401, { "x-email": email, "x-role": "admin" });
    await expectStatus(401, bearer({ iss: "https://wrong-project.invalid/auth/v1" }));
    await expectStatus(401, bearer({ aud: "malicious-audience" }));
    await expectStatus(401, bearer({ aud: ["authenticated", "another-audience"] }));
    await expectStatus(401, bearer({ amr: [{ method: "password" }] }));
    await expectStatus(401, bearer({}, rotatedKey.privateKey));
    await expectStatus(401, bearer({}, activeKey.privateKey, "unknown-key"));
    await expectStatus(401, bearer({}, activeKey.privateKey, "another-unknown-key"));
    assert.equal(jwksRequests, 1);

    providerUser = { ...googleUser, app_metadata: { provider: "email" } };
    await expectStatus(401);
    providerUser = {
      ...googleUser,
      identities: [
        { ...googleUser.identities[0], identity_data: { email, email_verified: false } },
      ],
    };
    await expectStatus(401);
    providerUser = googleUser;
    userUnavailable = true;
    await expectStatus(503);
    userUnavailable = false;
    for (const value of ["other@example.invalid", email + ",", ""]) {
      process.env.HSF_ALLOWED_GOOGLE_EMAILS = value;
      await expectStatus(401);
    }
    delete process.env.HSF_ALLOWED_GOOGLE_EMAILS;
    await expectStatus(401);
    process.env.HSF_ALLOWED_GOOGLE_EMAILS = email;
    await expectStatus(200);

    isLinked = false;
    await expectStatus(403);
    isLinked = true;
    isActive = false;
    await expectStatus(403);
    isActive = true;
    grant.revokedAt = new Date();
    await expectStatus(403);
    grant.revokedAt = null;
    releaseApproved = false;
    await expectStatus(403);
    releaseApproved = true;

    now += 15_001;
    const rotatedKid = "synthetic-rotated-key";
    keys = [{ ...rotatedKey.publicKey.export({ format: "jwk" }), kid: rotatedKid, alg: "RS256" }];
    await expectStatus(401);
    await expectStatus(200, bearer({}, rotatedKey.privateKey, rotatedKid));
    assert.equal(jwksRequests, 2);
    now += 15_001;
    keyUnavailable = true;
    await expectStatus(503, bearer({}, rotatedKey.privateKey, rotatedKid));
    await expectStatus(503, bearer({}, rotatedKey.privateKey, rotatedKid));
    assert.equal(jwksRequests, 3);

    keyUnavailable = false;
    now += 5001;
    const credential = (id = providerSessionId) =>
      bearer({ session_id: id }, rotatedKey.privateKey, rotatedKid);
    await expectStatus(401, bearer({ aal: "aal1" }, rotatedKey.privateKey, rotatedKid));
    await expectStatus(403, credential(randomUUID()));
    const blocked = await request(comSessionApiPaths.activity, credential(), "POST");
    assert.equal(blocked.status, 403);
    await blocked.body?.cancel();
    const activity = await trust.sign("activity", credential().Authorization);
    assert.equal(await change("logout", credential(), randomUUID(), activity), 403);
    const originalExpiry = rows.get(providerSessionId).expires;
    failAuditInsert = true;
    assert.equal(await change("activity", credential()), 503);
    await expectStatus(503, credential());
    failAuditInsert = false;
    const beforeActivity = rows.get(providerSessionId).activity;
    failCommit = true;
    assert.equal(await change("activity", credential()), 503);
    assert.equal(rows.get(providerSessionId).activity, beforeActivity);
    failCommit = false;
    const sameToken = credential();
    const proof = await trust.sign("activity", sameToken.Authorization);
    assert.equal(await change("activity", sameToken, randomUUID(), proof), 204);
    assert.equal(await change("activity", sameToken, randomUUID(), proof), 403);
    assert.equal(rows.get(providerSessionId).expires, originalExpiry);
    now = rows.get(providerSessionId).activity + idle - 1;
    await expectStatus(200, credential());
    now++;
    await expectStatus(403, credential());
    assert.equal(await change("activity", credential()), 403);
    assert.equal(await change("issue", credential()), 403);

    const waiting = randomUUID();
    assert.equal(await change("issue", credential(waiting)), 204);
    now += idle - 1;
    afterActivityLock = () => now++;
    assert.equal(await change("activity", credential(waiting)), 403);
    const proofWait = randomUUID();
    afterActivityLock = undefined;
    assert.equal(await change("issue", credential(proofWait)), 204);
    afterActivityLock = () => (now += 15_000);
    assert.equal(await change("activity", credential(proofWait)), 403);
    afterActivityLock = undefined;
    const expiringGrant = randomUUID();
    assert.equal(await change("issue", credential(expiringGrant)), 204);
    const activityBeforeGrantExpiry = rows.get(expiringGrant).activity;
    grant.validTo = new Date(now + 1);
    afterActivityLock = () => now++;
    assert.equal(await change("activity", credential(expiringGrant)), 403);
    assert.equal(rows.get(expiringGrant).activity, activityBeforeGrantExpiry);
    afterActivityLock = undefined;
    grant.validTo = null;

    const fullDay = randomUUID();
    assert.equal(await change("issue", credential(fullDay)), 204);
    const deadline = rows.get(fullDay).expires;
    while (now + idle - 1 < deadline - 1) {
      now += idle - 1;
      assert.equal(await change("activity", credential(fullDay)), 204);
    }
    now = deadline - 1;
    await expectStatus(200, credential(fullDay));
    now++;
    await expectStatus(403, credential(fullDay));
    assert.equal(await change("activity", credential(fullDay)), 403);

    const ending = randomUUID();
    const another = randomUUID();
    const oldBearer = credential(ending);
    assert.equal(await change("issue", oldBearer), 204);
    assert.equal(await change("issue", credential(another)), 204);
    failCommit = true;
    assert.equal(await change("logout", credential(ending)), 503);
    failCommit = false;
    await expectStatus(200, credential(ending));
    // Logout is independent of profile release and the provider user endpoint.
    releaseApproved = false;
    grant.revokedAt = new Date();
    userUnavailable = true;
    assert.equal(await change("logout", credential(ending)), 204);
    assert.equal(await change("logout", credential(ending)), 204);
    userUnavailable = false;
    grant.revokedAt = null;
    releaseApproved = true;
    await expectStatus(403, oldBearer);
    now += 1001;
    const refreshedBearer = credential(ending);
    assert.equal(refreshedBearer.Authorization === oldBearer.Authorization, false);
    await expectStatus(403, refreshedBearer);
    assert.equal(await change("activity", credential(ending)), 403);
    assert.equal(await change("issue", credential(ending)), 403);
    const racing = randomUUID();
    assert.equal(await change("issue", credential(racing)), 204);
    // Model logout committing after a concurrent activity snapshot began.
    afterActivityLock = () => {
      rows.get(racing).revoked = true;
      throw Object.assign(new Error("synthetic concurrent update"), { code: "40001" });
    };
    assert.equal(await change("activity", credential(racing)), 503);
    afterActivityLock = undefined;
    await expectStatus(403, credential(racing));
    sessionsAvailable = false;
    await expectStatus(503, credential(another));
    sessionsAvailable = true;
    const onOtherDevice = randomUUID();
    assert.equal(await change("issue", credential(onOtherDevice)), 204);
    // Model the coordinated PostgreSQL account update/trigger commit.
    isActive = false;
    for (const row of rows.values()) row.revoked = true;
    await expectStatus(403, credential(another));
    await expectStatus(403, credential(onOtherDevice));
    isActive = true;
    await expectStatus(403, credential(another));
    await expectStatus(403, credential(onOtherDevice));
  });
});
