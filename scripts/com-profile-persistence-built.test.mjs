import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { createRequire } from "node:module";
import { request as httpRequest } from "node:http";
import { test } from "node:test";
import { createComProfileStore } from "../packages/database/dist/com-profile-access.js";
import { comEnvironment } from "../packages/auth/dist/com-integration.js";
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

test("compiled COM authorization isolates shared-issuer sessions, proofs and release decisions", async (t) => {
  process.env.NODE_ENV = "test";
  const email = "environment-reader@example.invalid";
  process.env.HSF_ALLOWED_GOOGLE_EMAILS = email;
  t.after(() => delete process.env.HSF_ALLOWED_GOOGLE_EMAILS);
  const issuer = "https://shared-provider.com-test.invalid/auth/v1";
  const subject = randomUUID();
  const providerSessionId = randomUUID();
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = {
    ...pair.publicKey.export({ format: "jwk" }),
    kid: "synthetic-environment",
    alg: "ES256",
  };
  const publishableKey = "sb_publishable_synthetic";
  function bearer(overrides = {}) {
    const body = [
      { kid: jwk.kid, alg: "ES256" },
      {
        iss: issuer,
        aud: audience,
        sub: subject,
        role: audience,
        is_anonymous: false,
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        amr: [{ method: "oauth" }],
        aal: "aal2",
        session_id: providerSessionId,
        ...overrides,
      },
    ]
      .map((value) => Buffer.from(JSON.stringify(value)).toString("base64url"))
      .join(".");
    return (
      "Bearer " +
      body +
      "." +
      sign("sha256", Buffer.from(body), {
        key: pair.privateKey,
        dsaEncoding: "ieee-p1363",
      }).toString("base64url")
    );
  }
  const sessionKey = randomBytes(32);
  const admitted = {
    id: subject,
    email,
    email_confirmed_at: "2026-11-25T00:00:00Z",
    app_metadata: { provider: "google" },
    identities: [
      { user_id: subject, provider: "google", identity_data: { email, email_verified: true } },
    ],
  };
  let providerUser = admitted;
  let roster = email;
  function environment(name) {
    const context = {
      environment: name,
      webOrigin: "https://web-" + name + ".com-test.invalid",
      apiOrigin: "https://api-" + name + ".com-test.invalid",
      supabaseOrigin: new URL(issuer).origin,
    };
    const trust = createSessionTrust(sessionKey, Date.now, comEnvironment(context));
    let active = false,
      committedCompletion,
      admitted = false,
      release = "test-approved",
      accountStatus = "active",
      grant = true,
      registryEligible = true,
      auditFails = false,
      deadlineAfterAudit = false,
      audits = 0,
      afterCommit;
    const flows = new Set();
    const store = {
      environment: name,
      inSnapshot: async (work) => {
        let next = active,
          issued,
          evidence,
          admittedNext = admitted,
          recorded = 0;
        const result = await work({
          findAccount: async () => ({
            id: actor,
            organizationId: org,
            organizationActive: true,
            status: accountStatus,
            assignments: [
              {
                ...scope,
                active: grant,
                roleActive: true,
                permissions: [permission],
                validFrom: 0,
                validUntil: null,
              },
            ],
          }),
          findRelease: async () => release,
          record: async () => {
            if (auditFails) throw new Error("Synthetic audit failure");
            recorded++;
          },
          sessions: {
            issue: async () => {
              assert.fail("Environment API must not invoke legacy issuance");
            },
            issueForFlow: async (binding, organizationId, id, signedAt, flow) => {
              if (active || flows.has(id)) return false;
              assert.equal(binding.providerSessionId, flow.providerSessionId);
              assert.equal(organizationId, org);
              assert.ok(signedAt < flow.expiresAt);
              issued = id;
              evidence = flow;
              next = true;
              return true;
            },
            checkFlowIssue: async () =>
              recorded === 1 && !deadlineAfterAudit ? Date.now() + 28_800_000 : null,
            isActive: async () =>
              assert.fail("Environment API must not invoke legacy read eligibility"),
            useCompletion: async (binding, _, completion) => {
              if (
                !active ||
                !registryEligible ||
                binding.providerSessionId !== providerSessionId ||
                completion.browserDigest !== committedCompletion?.browserDigest ||
                completion.completionDigest !== committedCompletion?.completionDigest
              )
                return null;
              const first = !admittedNext;
              admittedNext = true;
              return first ? "first" : "existing";
            },
            recordActivity: async (_, __, ___, completion) => active && !!completion,
            revoke: async () => {
              const previous = next;
              next = false;
              return previous;
            },
          },
        });
        active = next;
        admitted = admittedNext;
        audits += recorded;
        if (issued) {
          flows.add(issued);
          committedCompletion = evidence;
          afterCommit?.();
        }
        return result;
      },
    };
    const make = (candidateStore) =>
      createLocalComApiModule(
        {
          ...context,
          supabasePublishableKey: publishableKey,
          sessionKey,
          scope,
          store: candidateStore,
          integration: { ...context, readEnrollmentRoster: async () => roster },
        },
        async (url, init) => {
          assert.equal(new Headers(init.headers).get("apikey"), publishableKey);
          assert.equal(init.redirect, "error");
          if (url === issuer + "/.well-known/jwks.json") return Response.json({ keys: [jwk] });
          assert.equal(url, issuer + "/user");
          return Response.json(providerUser);
        },
      );
    assert.throws(() => make({ ...store, environment: "foreign" }), /database context mismatch/);
    return {
      module: make(store),
      trust,
      host: new URL(context.apiOrigin).host,
      setAuditFails: (value = true) => {
        auditFails = value;
      },
      failDeadlineAfterAudit: (value) => {
        deadlineAfterAudit = value;
      },
      auditCount: () => audits,
      afterCommit: (action) => {
        afterCommit = action;
      },
      setRelease: (state) => {
        release = state;
      },
      setStatus: (state) => {
        accountStatus = state;
      },
      setGrant: (value) => {
        grant = value;
      },
      setRegistryEligible: (value) => {
        registryEligible = value;
      },
    };
  }
  const first = environment("alpha"),
    second = environment("beta");
  const token = bearer();
  const completion = { browserDigest: "a".repeat(64), completionDigest: "b".repeat(64) };
  const flow = () => ({
    expiresAt: Date.now() + 30_000,
    providerSessionId,
    ...completion,
  });
  const headers = async (
    context,
    action,
    authorization = token,
    id,
    issuance,
    possession = completion,
  ) => ({
    host: context.host,
    authorization,
    [sessionProofHeader]: await context.trust.sign(
      action,
      authorization,
      id,
      action === "issue" ? (issuance ?? flow()) : undefined,
      ["read", "activity", "refresh"].includes(action) ? possession : undefined,
    ),
  });
  async function status(res, expected) {
    assert.equal(res.status, expected);
    assert.equal(res.headers.get("cache-control"), "private, no-store, max-age=0");
    const text = await res.text();
    assert.equal(text.includes("Synthetic COM Organization"), expected === 200);
  }
  await serve(first.module, async (a) =>
    serve(second.module, async (b) => {
      await status(await a(route, { host: first.host, authorization: token }), 403);
      await status(
        await a(
          comSessionApiPaths.issue,
          await headers(first, "issue", bearer({ aal: "aal1" })),
          "POST",
        ),
        401,
      );
      const expiry = Date.now() + 30_000;
      const proofId = randomUUID();
      const issuance = { ...flow(), expiresAt: expiry };
      const validHeaders = await headers(first, "issue", token, proofId, issuance);
      const missing = createSessionTrust(sessionKey);
      await status(
        await a(
          comSessionApiPaths.issue,
          {
            ...validHeaders,
            [sessionProofHeader]: await missing.sign("issue", token, proofId),
          },
          "POST",
        ),
        403,
      );
      await status(
        await a(
          comSessionApiPaths.issue,
          await headers(first, "issue", token, proofId, {
            ...issuance,
            providerSessionId: randomUUID(),
          }),
          "POST",
        ),
        403,
      );
      const beforeFailedIssues = first.auditCount();
      first.setAuditFails();
      await status(await a(comSessionApiPaths.issue, validHeaders, "POST"), 503);
      first.setAuditFails(false);
      first.failDeadlineAfterAudit(true);
      await status(await a(comSessionApiPaths.issue, validHeaders, "POST"), 403);
      first.failDeadlineAfterAudit(false);
      assert.equal(first.auditCount(), beforeFailedIssues);
      await status(await a(route, await headers(first, "read")), 403);
      const issuanceResult = await a(comSessionApiPaths.issue, validHeaders, "POST");
      assert.match(issuanceResult.headers.get("x-hsf-erp-expires-at"), /^[1-9][0-9]{12}$/);
      await status(issuanceResult, 204);
      await status(
        await a(
          route,
          await headers(first, "read", token, undefined, undefined, {
            ...completion,
            browserDigest: "c".repeat(64),
          }),
        ),
        403,
      );
      await status(
        await a(
          route,
          await headers(first, "read", token, undefined, undefined, {
            ...completion,
            completionDigest: "c".repeat(64),
          }),
        ),
        403,
      );
      await status(
        await a(comSessionApiPaths.activity, await headers(first, "activity"), "POST"),
        204,
      );
      await status(
        await a(comSessionApiPaths.refresh, await headers(first, "refresh"), "POST"),
        204,
      );
      await status(
        await a(route, await headers(first, "read", bearer({ session_id: randomUUID() }))),
        403,
      );
      first.setGrant(false);
      await status(await a(route, await headers(first, "read")), 403);
      first.setGrant(true);
      // The PostgreSQL registry retains its existing idle and absolute predicates.
      first.setRegistryEligible(false);
      await status(await a(route, await headers(first, "read")), 403);
      await status(
        await a(comSessionApiPaths.refresh, await headers(first, "refresh"), "POST"),
        403,
      );
      first.setRegistryEligible(true);
      await status(
        await a(comSessionApiPaths.issue, await headers(first, "issue", token, proofId), "POST"),
        403,
      );
      await status(await a(route, await headers(first, "read")), 200);
      await status(
        await b(route, {
          ...(await headers(first, "read")),
          host: second.host,
          "x-hsf-environment": "alpha",
        }),
        403,
      );
      await status(await b(route, await headers(second, "read")), 403);
      await status(await a(route, { ...(await headers(first, "read")), host: second.host }), 403);
      first.setRelease("disabled");
      await status(await a(route, await headers(first, "read")), 403);
      first.setRelease("test-approved");
      first.setStatus("suspended");
      await status(await a(route, await headers(first, "read")), 403);
      first.setStatus("inactive");
      await status(await a(route, await headers(first, "read")), 403);
      first.setStatus("active");
      providerUser = { ...admitted, app_metadata: { provider: "email" } };
      await status(await a(route, await headers(first, "read")), 401);
      providerUser = { ...admitted, email: "unapproved@example.invalid" };
      await status(await a(route, await headers(first, "read")), 401);
      providerUser = admitted;
      roster = "drifted@example.invalid";
      await status(await a(route, await headers(first, "read")), 503);
      roster = email;
      first.setAuditFails();
      await status(await a(route, await headers(first, "read")), 503);
      await status(await a(comSessionApiPaths.logout, await headers(first, "logout"), "POST"), 204);
      await status(await a(route, await headers(first, "read")), 403);

      const originalNow = Date.now;
      const late = { ...flow(), completionDigest: "d".repeat(64) };
      const lateProofId = randomUUID();
      first.setAuditFails(false);
      first.afterCommit(() => {
        Date.now = () => late.expiresAt;
      });
      const lateProof = await headers(first, "issue", token, lateProofId, late);
      try {
        const response = await a(comSessionApiPaths.issue, lateProof, "POST");
        assert.equal(response.headers.has("x-hsf-erp-expires-at"), false);
        await status(response, 403);
        const refreshed = bearer({
          iat: Math.floor(originalNow() / 1000),
          exp: Math.floor(originalNow() / 1000) + 600,
        });
        const missing = createSessionTrust(sessionKey);
        await status(
          await a(route, {
            host: first.host,
            authorization: refreshed,
            [sessionProofHeader]: await missing.sign("read", refreshed),
          }),
          403,
        );
        await status(await a(route, await headers(first, "read", refreshed)), 403);
        await status(await a(comSessionApiPaths.issue, lateProof, "POST"), 403);
      } finally {
        Date.now = originalNow;
        first.afterCommit(undefined);
      }
    }),
  );
});

async function serve(module, work) {
  const app = await NestFactory.create(module, { logger: false, abortOnError: false });
  try {
    app.setGlobalPrefix("api/v1");
    await app.listen(0, "127.0.0.1");
    const origin = await app.getUrl();
    await work((path, headers, method = "GET") => {
      if (!headers?.host)
        return fetch(origin + path, { method, headers, signal: AbortSignal.timeout(5000) });
      // Undici supplies its own Host. Inject the logical ingress host only on this loopback socket.
      return new Promise((resolve, reject) => {
        const outgoing = httpRequest(
          origin + path,
          { method, headers, signal: AbortSignal.timeout(5000) },
          (incoming) => {
            const parts = [];
            incoming.on("data", (part) => parts.push(part));
            incoming.once("error", reject);
            incoming.once("end", () =>
              resolve(
                new Response(incoming.statusCode === 204 ? null : Buffer.concat(parts), {
                  status: incoming.statusCode,
                  headers: incoming.headers,
                }),
              ),
            );
          },
        );
        outgoing.once("error", reject);
        outgoing.end();
      });
    });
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
        $executeRaw: async (query, ...values) => {
          if (query[0].includes("INSERT")) {
            if (failAuditInsert) throw new Error("synthetic audit insert failure");
            staged.push(values);
          }
          return 1;
        },
        $queryRaw: async (query, ...values) => {
          const operation = query[0];
          if (operation.includes(`FROM "com_profile_releases"`)) {
            const [environment, organizationId, requestedRoute] = values;
            assert.equal(environment, "ISOLATED_TEST");
            assert.equal(organizationId, org);
            assert.equal(requestedRoute, route);
            return [
              {
                state: releaseApproved ? "TEST_APPROVED" : "DISABLED",
                unit_id: unit,
                location_id: location,
                activated_at: new Date(0),
                activated_by_id: actor,
              },
            ];
          }
          if (!sessionsAvailable) throw new Error("synthetic session-store outage");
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
