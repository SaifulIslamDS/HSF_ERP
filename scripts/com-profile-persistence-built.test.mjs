import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { createComProfileStore } from "../packages/database/dist/com-profile-access.js";

const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
require("reflect-metadata");
const { NestFactory } = require("@nestjs/core");
const { AppModule } = await import("../apps/api/dist/app.module.js");
const { SyntheticOrganizationProfileModule } =
  await import("../apps/api/dist/modules/administration/organization-profile.module.js");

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
    await work((path, headers) =>
      fetch(origin + path, { headers, signal: AbortSignal.timeout(5000) }),
    );
  } finally {
    await app.close();
  }
}

test("compiled ordinary NestJS leaves the profile unavailable without a database", async () => {
  process.env.NODE_ENV = "production";
  delete process.env.DATABASE_URL;
  assert.throws(
    () => SyntheticOrganizationProfileModule.register({}),
    /requires the test environment/,
  );
  await serve(AppModule, async (request) => {
    const health = await request("/api/v1/health");
    assert.equal(health.status, 200);
    await health.body.cancel();
    const profile = await request(route);
    assert.equal(profile.status, 404);
    await profile.body.cancel();
  });
});

test("compiled profile guard uses the compiled Prisma store with synthetic transactions", async () => {
  process.env.NODE_ENV = "test";
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const kid = "synthetic-built-key";
  const token = [
    encode({ alg: "RS256", kid }),
    encode({
      iss: issuer,
      aud: audience,
      sub: "synthetic-subject",
      role: audience,
      is_anonymous: false,
      exp: Math.floor(Date.now() / 1000) + 60,
    }),
  ].join(".");
  const signedToken =
    token + "." + sign("RSA-SHA256", Buffer.from(token), privateKey).toString("base64url");
  const headers = { Authorization: "Bearer " + signedToken };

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
  const database = {
    async $transaction(work) {
      const staged = [];
      const result = await work({
        externalIdentity: {
          findUnique: async () => ({
            revokedAt,
            user: {
              id: actor,
              organizationId: org,
              status: "ACTIVE",
              organization: active,
              comProfileGrants: [grant],
            },
          }),
        },
        comProfileRelease: {
          findUnique: async () => ({
            state: "TEST_APPROVED",
            unitId: unit,
            locationId: location,
            activatedAt: new Date(0),
            activatedById: actor,
          }),
        },
        $executeRaw: async (query, ...values) => {
          if (query[0].includes("INSERT")) staged.push(values);
          return 1;
        },
      });
      if (failCommit) throw new Error("synthetic commit failure");
      audits.push(...staged);
      return result;
    },
  };
  const module = SyntheticOrganizationProfileModule.register({
    scope,
    store: createComProfileStore(database, scope),
    trust: {
      issuer,
      audience,
      keys: [{ ...publicKey.export({ format: "jwk" }), kid, alg: "RS256" }],
    },
  });

  await serve(module, async (request) => {
    const allowed = await request(route, headers);
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get("cache-control"), "private, no-store, max-age=0");
    assert.equal((await allowed.json()).synthetic, true);
    assert.deepEqual(audits[0].slice(2), [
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
    assert.deepEqual(audits[1].slice(2), [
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
    assert.equal(audits.length, 2);
  });
});
