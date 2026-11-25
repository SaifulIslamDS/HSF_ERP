import "reflect-metadata";
import { generateKeyPairSync, sign } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppModule } from "../../app.module.js";
import {
  SyntheticOrganizationProfileModule,
  type ProfileAuditEvent,
  type ProfileDecisionStore,
} from "./organization-profile.module.js";
import {
  organizationProfilePermission,
  type ProfileAccessSource,
  type ProfileAccount,
  type ProfileAssignment,
} from "./organization-profile.policy.js";

const issuer = "https://synthetic-g1.invalid/auth/v1";
const subject = "synthetic-subject";
const audience = "authenticated";
const route = "/api/v1/administration/organization-profile";
const scope = {
  organizationId: "synthetic-organization",
  unitId: "synthetic-com",
  locationId: "synthetic-head-office",
};
const cacheControl = "private, no-store, max-age=0";
const assignment: ProfileAssignment = {
  ...scope,
  active: true,
  roleActive: true,
  validFrom: 0,
  validUntil: null,
  permissions: [organizationProfilePermission],
};
const activeAccount: ProfileAccount = {
  id: "synthetic-local-actor",
  organizationId: scope.organizationId,
  status: "active",
  organizationActive: true,
  assignments: [assignment],
};

const trusted = generateKeyPairSync("rsa", { modulusLength: 2048 });
const untrusted = generateKeyPairSync("rsa", { modulusLength: 2048 });
const trust = {
  issuer,
  audience,
  keys: [{ ...trusted.publicKey.export({ format: "jwk" }), kid: "synthetic-key", alg: "RS256" }],
};

let account: ProfileAccount | null;
let release: Awaited<ReturnType<ProfileAccessSource["findRelease"]>>;
let events: ProfileAuditEvent[];
let auditFailure: boolean;
let lookupFailure: boolean;
let commitFailure: boolean;
let app: INestApplication;
let origin: string;

const options = {
  trust,
  scope,
  store: {
    async inSnapshot(work) {
      const snapshotAccount = account;
      const snapshotRelease = release;
      const staged: ProfileAuditEvent[] = [];
      const result = await work({
        findAccount(identity) {
          if (lookupFailure) return Promise.reject(new Error("synthetic lookup outage"));
          return Promise.resolve(
            identity.issuer === issuer && identity.subject === subject ? snapshotAccount : null,
          );
        },
        findRelease(requestedScope) {
          return Promise.resolve(
            requestedScope.organizationId === scope.organizationId &&
              requestedScope.unitId === scope.unitId &&
              requestedScope.locationId === scope.locationId
              ? snapshotRelease
              : null,
          );
        },
        record(event) {
          if (auditFailure) return Promise.reject(new Error("synthetic audit outage"));
          staged.push(event);
          return Promise.resolve();
        },
      });
      if (commitFailure) throw new Error("synthetic commit outage");
      events.push(...staged);
      return result;
    },
  } satisfies ProfileDecisionStore,
};

function token(
  overrides: Record<string, unknown> = {},
  alg = "RS256",
  key = trusted.privateKey,
  kid = "synthetic-key",
): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = [
    encode({ alg, kid, typ: "JWT" }),
    encode({
      iss: issuer,
      aud: audience,
      sub: subject,
      exp: Math.floor(Date.now() / 1000) + 600,
      role: "authenticated",
      is_anonymous: false,
      ...overrides,
    }),
  ].join(".");
  return (
    input +
    "." +
    (alg === "none" ? "" : sign("RSA-SHA256", Buffer.from(input), key).toString("base64url"))
  );
}

function request(jwt: string | null = token(), init: RequestInit = {}, url = route) {
  const headers = new Headers(init.headers);
  if (jwt !== null) headers.set("Authorization", "Bearer " + jwt);
  return fetch(origin + url, { ...init, headers, signal: AbortSignal.timeout(5000) });
}

function expectPrivate(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe(cacheControl);
}

function expectDecision(
  response: Response,
  decision: ProfileAuditEvent["decision"],
  reason: ProfileAuditEvent["reason"],
  known = false,
) {
  expect(events).toHaveLength(1);
  const stored = events[0];
  if (!stored) throw new Error("Expected an audit event");
  const { id, timestamp, ...fields } = stored;
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  expect(timestamp).toMatch(/Z$/);
  expect(fields).toEqual({
    action: organizationProfilePermission,
    decision,
    reason,
    correlationId: response.headers.get("x-correlation-id"),
    ...(known ? { actorId: account?.id, organizationId: account?.organizationId } : {}),
    ...(decision === "allow" ? { unitId: scope.unitId, locationId: scope.locationId } : {}),
  });
  expect(response.headers.get("x-correlation-id")).toMatch(/^[0-9a-f-]{36}$/);
}

beforeAll(async () => {
  const module = await Test.createTestingModule({
    imports: [AppModule, SyntheticOrganizationProfileModule.register(options)],
  }).compile();
  app = module.createNestApplication({ logger: false });
  app.setGlobalPrefix("api/v1");
  await app.listen(0, "127.0.0.1");
  origin = await app.getUrl();
});

afterAll(async () => {
  await app?.close();
});

beforeEach(() => {
  account = activeAccount;
  release = "test-approved";
  events = [];
  auditFailure = false;
  lookupFailure = false;
  commitFailure = false;
});

describe("COM organization profile over NestJS HTTP", () => {
  it.each([
    ["missing token", (): null => null],
    ["malformed token", (): string => "malformed"],
    ["unsigned token", () => token({}, "none")],
    ["invalid signature", () => token({}, "RS256", untrusted.privateKey)],
    ["untrusted key identifier", () => token({}, "RS256", trusted.privateKey, "unknown-key")],
    ["wrong issuer", () => token({ iss: "https://another-synthetic-issuer.invalid" })],
    ["wrong audience", () => token({ aud: "another-audience" })],
    ["expired", () => token({ exp: 1 })],
    ["missing expiry", () => token({ exp: undefined })],
    ["not yet valid", () => token({ nbf: Math.floor(Date.now() / 1000) + 600 })],
    ["unsupported algorithm", () => token({}, "RS512")],
    ["service identity", () => token({ role: "service_role" })],
    ["anonymous identity", () => token({ is_anonymous: true })],
    ["absent anonymous marker", () => token({ is_anonymous: undefined })],
    ["missing subject", () => token({ sub: undefined })],
  ] as const)("denies %s with an anonymous audit event", async (_, bearer) => {
    const response = await request(bearer());
    expectPrivate(response, 401);
    expect(await response.json()).toEqual({ statusCode: 401, message: "Unauthorized" });
    expectDecision(response, "deny", "invalid_identity");
  });

  it("denies an unknown subject even if the token has an email claim", async () => {
    const response = await request(
      token({ sub: "unknown-subject", email: "synthetic@example.invalid" }),
    );
    expectPrivate(response, 403);
    expectDecision(response, "deny", "access_denied");
  });

  it.each([
    ["suspended account", { status: "suspended" }],
    ["inactive account", { status: "inactive" }],
    ["inactive organization", { organizationActive: false }],
    ["malformed organization status", { organizationActive: "false" as unknown as boolean }],
    ["wrong account organization", { organizationId: "another-organization" }],
    ["missing role", { assignments: [] }],
  ] satisfies [string, Partial<ProfileAccount>][])("denies %s", async (_, change) => {
    account = { ...activeAccount, ...change };
    const response = await request();
    expectPrivate(response, 403);
    expect(await response.json()).toEqual({ statusCode: 403, message: "Forbidden" });
    expectDecision(response, "deny", "access_denied", true);
  });

  it.each([
    ["missing permission", { permissions: [] }],
    ["wrong assignment organization", { organizationId: "another-organization" }],
    ["wrong COM unit", { unitId: "another-unit" }],
    ["wrong location", { locationId: "another-location" }],
    ["inactive assignment", { active: false }],
    ["inactive role", { roleActive: false }],
    ["expired role", { validUntil: 1 }],
    ["future role", { validFrom: Number.MAX_SAFE_INTEGER }],
    ["malformed role status", { roleActive: "false" as unknown as boolean }],
    ["missing role start", { validFrom: null as unknown as number }],
    ["unbounded role expiry", { validUntil: Infinity }],
    [
      "permission substring",
      { permissions: ("other-" + organizationProfilePermission) as unknown as string[] },
    ],
  ] satisfies [string, Partial<ProfileAssignment>][])("denies %s", async (_, change) => {
    account = { ...activeAccount, assignments: [{ ...assignment, ...change }] };
    const response = await request();
    expectPrivate(response, 403);
    expectDecision(response, "deny", "access_denied", true);
  });

  it.each(["blueprint", "disabled", null] as const)("denies release state %s", async (state) => {
    release = state;
    const response = await request();
    expectPrivate(response, 403);
    expectDecision(response, "deny", "access_denied", true);
  });

  it("ignores caller-supplied grants in headers, query and token claims", async () => {
    account = { ...activeAccount, assignments: [] };
    const response = await request(
      token({ ...scope, permissions: [organizationProfilePermission] }),
      { headers: { "x-role": "SYS_ADMIN", "x-organization-id": scope.organizationId } },
      route + "?role=SYS_ADMIN&locationId=" + scope.locationId,
    );
    expectPrivate(response, 403);
    expectDecision(response, "deny", "access_denied", true);
  });

  it("does not combine a matching scope with a permission from another grant", async () => {
    account = {
      ...activeAccount,
      assignments: [
        { ...assignment, permissions: [] },
        { ...assignment, locationId: "another-location" },
      ],
    };
    const response = await request();
    expectPrivate(response, 403);
    expectDecision(response, "deny", "access_denied", true);
  });

  it("returns only the synthetic fields and records one privacy-safe allow event", async () => {
    const bearer = token({ email: "synthetic@example.invalid" });
    const response = await request(bearer);
    expectPrivate(response, 200);
    expect(await response.json()).toEqual({
      name: "Synthetic COM Organization",
      unit: "Synthetic COM",
      location: "Synthetic Head Office",
      synthetic: true,
    });
    expectDecision(response, "allow", "authorized", true);
    expect(JSON.stringify(events).includes(bearer)).toBe(false);
    expect(JSON.stringify(events)).not.toContain("synthetic@example.invalid");
  });

  it.each([
    [
      "grant revocation",
      () => {
        account = { ...activeAccount, assignments: [] };
      },
    ],
    [
      "account suspension",
      () => {
        account = { ...activeAccount, status: "suspended" };
      },
    ],
    [
      "release disablement",
      () => {
        release = "disabled";
      },
    ],
  ] as const)("denies the next request after %s with the same token", async (_, revoke) => {
    const bearer = token();
    expectPrivate(await request(bearer), 200);
    revoke();
    expectPrivate(await request(bearer), 403);
    expect(events.map(({ decision }) => decision)).toEqual(["allow", "deny"]);
  });

  it("fails closed if the required allow audit event cannot be recorded", async () => {
    auditFailure = true;
    const response = await request();
    expectPrivate(response, 503);
    expect(await response.json()).toEqual({ statusCode: 503, message: "Service Unavailable" });
    expect(events).toHaveLength(0);
  });

  it("preserves denial when the audit sink is unavailable", async () => {
    auditFailure = true;
    expectPrivate(await request(null), 401);
    release = "disabled";
    expectPrivate(await request(), 403);
    expect(events).toHaveLength(0);
  });

  it("returns a generic 503 on authorization lookup failure", async () => {
    lookupFailure = true;
    const response = await request();
    expectPrivate(response, 503);
    expect(await response.json()).toEqual({ statusCode: 503, message: "Service Unavailable" });
    expectDecision(response, "deny", "access_unavailable");
  });

  it("withholds profile data if an allow audit insert never commits", async () => {
    commitFailure = true;
    const response = await request();
    expectPrivate(response, 503);
    expect(await response.json()).toEqual({ statusCode: 503, message: "Service Unavailable" });
    expect(events).toHaveLength(0);
  });

  it("exposes no mutation, export, approval, configuration or unprefixed route", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect((await request(token(), { method })).status).toBe(404);
    }
    expectPrivate(await request(token(), { method: "HEAD" }), 405);
    for (const action of ["approve", "export", "configure"]) {
      expect((await request(token(), {}, route + "/" + action)).status).toBe(404);
    }
    expect((await request(token(), {}, route.replace("/api/v1", ""))).status).toBe(404);
    expect(events).toHaveLength(0);
  });
});

describe("fixture isolation", () => {
  it.each(["production", "development", undefined])(
    "cannot register with NODE_ENV=%s",
    (environment) => {
      vi.stubEnv("NODE_ENV", environment);
      try {
        expect(() => SyntheticOrganizationProfileModule.register(options)).toThrow(
          "Synthetic organization profile requires the test environment",
        );
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("does not expose the endpoint through the default AppModule", async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const normal = module.createNestApplication({ logger: false });
    try {
      normal.setGlobalPrefix("api/v1");
      await normal.listen(0, "127.0.0.1");
      const response = await fetch((await normal.getUrl()) + route, {
        signal: AbortSignal.timeout(5000),
      });
      expect(response.status).toBe(404);
    } finally {
      await normal.close();
    }
  });
});
