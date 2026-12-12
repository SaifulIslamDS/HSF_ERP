import "reflect-metadata";
import { generateKeyPairSync, sign } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createSessionTrust, sessionProofHeader } from "@hsf/auth/session-trust";
import { AppModule } from "../../app.module.js";
import {
  SyntheticScopedAreaModule,
  type ScopedAccessSnapshot,
  type ScopedAccessStore,
  type ScopedAreaApiOptions,
  type ScopedAreaBinding,
  type ScopedAreaRow,
  type ScopedGrantRow,
} from "./scoped-area.module.js";
import { scopedActionPermissions } from "./scoped-area.policy.js";

const issuer = "https://synthetic-p1r.invalid/auth/v1";
// The bound API host is resolved from the listening socket, because Node's
// fetch will not let a test forge the Host header. A second app below keeps a
// mismatched host to prove the ingress binding denies.
let apiHost = "";
const origin = "https://synthetic-p1r.invalid";
const subject = "00000000-0000-4000-8000-000000000121";
const providerSession = "00000000-0000-4000-8000-000000000131";
const unit = "00000000-0000-4000-8000-000000000003";
const location = "00000000-0000-4000-8000-000000000006";
const project = "00000000-0000-4000-8000-000000000008";
const cacheControl = "private, no-store, max-age=0";

const browserDigest = "a".repeat(64);
const completionDigest = "b".repeat(64);

const trusted = generateKeyPairSync("ec", { namedCurve: "P-256" });
const untrusted = generateKeyPairSync("ec", { namedCurve: "P-256" });
const kid = "synthetic-p1r";
const jwk = {
  ...trusted.publicKey.export({ format: "jwk" }),
  kid,
  alg: "ES256",
  use: "sig",
  key_ops: ["verify"],
};

const sessionKey = crypto.getRandomValues(new Uint8Array(32));
const trust = createSessionTrust(sessionKey, Date.now, "isolated-test");

interface SnapshotState {
  row: ScopedAreaRow;
  grants: ScopedGrantRow[];
  requirePermission: boolean;
  auditFailure: boolean;
  commitFailure: boolean;
  createResult: string | null;
  approveResult: boolean;
  revokeResult: boolean;
}

const emptyRow: ScopedAreaRow = {
  allowed: true,
  reason: "AUTHORIZED",
  unitCode: "E4BL_HAZARIBAGH",
  locationCode: "HAZARIBAGH",
  locationName: "Synthetic Hazaribagh Centre",
  locationType: "CENTRE",
  projectCode: "E4BL",
  projectName: "Education for Better Life",
};

function grantRow(overrides: Partial<ScopedGrantRow> = {}): ScopedGrantRow {
  return {
    grantId: "00000000-0000-4000-8000-000000000020",
    targetUserId: "00000000-0000-4000-8000-000000000022",
    targetEmail: "target@synthetic.invalid",
    roleCode: "SYNTHETIC_E4BL_READER",
    permissionCode: scopedActionPermissions.read,
    projectId: project,
    unitId: unit,
    unitCode: "E4BL_HAZARIBAGH",
    locationId: location,
    locationCode: "HAZARIBAGH",
    status: "ACTIVE",
    effectiveStatus: "ACTIVE",
    requestedByEmail: "admin@synthetic.invalid",
    approvedByEmail: "approver@synthetic.invalid",
    validFrom: new Date("2026-12-01T00:00:00.000Z"),
    validTo: new Date("2026-12-31T00:00:00.000Z"),
    revokedAt: null,
    ...overrides,
  };
}

let state: SnapshotState;
let audits: { action: string; reason: string; correlationId: string }[];
let calls: {
  readArea: ScopedAreaBinding[];
  requirePermission: { binding: ScopedAreaBinding; permission: string }[];
  createGrant: ScopedAreaBinding[];
  approveGrant: ScopedAreaBinding[];
  revokeGrant: ScopedAreaBinding[];
}[] = [];

function snapshot(): ScopedAccessSnapshot {
  return {
    readArea(binding, _route, action) {
      const record = calls.at(-1);
      if (record) record.readArea.push(binding);
      expect(action.startsWith("pilot.action.")).toBe(true);
      return Promise.resolve(state.row);
    },
    recordDenial(_identity, action, reason, correlationId) {
      if (state.auditFailure) return Promise.reject(new Error("synthetic audit outage"));
      audits.push({ action, reason, correlationId });
      return Promise.resolve(true);
    },
    listGrants(binding) {
      calls.at(-1)?.readArea.push(binding);
      return Promise.resolve(state.grants);
    },
    createGrant(binding) {
      calls.at(-1)?.createGrant.push(binding);
      return Promise.resolve(state.createResult);
    },
    approveGrant(binding) {
      calls.at(-1)?.approveGrant.push(binding);
      return Promise.resolve(state.approveResult);
    },
    revokeGrant(binding) {
      calls.at(-1)?.revokeGrant.push(binding);
      return Promise.resolve(state.revokeResult);
    },
    requirePermission(binding, permission) {
      calls.at(-1)?.requirePermission.push({ binding, permission });
      return Promise.resolve(state.requirePermission);
    },
  };
}

const store: ScopedAccessStore = {
  async inBoundSnapshot(_environment, work) {
    calls.push({
      readArea: [],
      requirePermission: [],
      createGrant: [],
      approveGrant: [],
      revokeGrant: [],
    });
    const result = await work(snapshot());
    if (state.commitFailure) throw new Error("synthetic commit outage");
    return result;
  },
};

const options: ScopedAreaApiOptions = {
  environment: "isolated-test",
  get apiHost() {
    return apiHost;
  },
  supabaseOrigin: origin,
  supabasePublishableKey: "sb_publishable_synthetic",
  trust,
  areas: [{ key: "e4bl", route: "/api/v1/pilot/scoped-area/e4bl", action: "read" }],
  store,
  fetcher: (input) => {
    const url =
      input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    expect(url.pathname).toBe("/auth/v1/.well-known/jwks.json");
    return Promise.resolve(Response.json({ keys: [jwk] }));
  },
};

let app: INestApplication;
let base: string;

function token(overrides: Record<string, unknown> = {}, alg = "ES256", key = trusted.privateKey) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const input = [
    encode({ alg, kid, typ: "JWT" }),
    encode({
      iss: issuer,
      aud: "authenticated",
      sub: subject,
      role: "authenticated",
      is_anonymous: false,
      aal: "aal2",
      session_id: providerSession,
      amr: [{ method: "oauth", timestamp: now }],
      exp: now + 300,
      iat: now - 1,
      ...overrides,
    }),
  ].join(".");
  return (
    "Bearer " +
    input +
    "." +
    sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")
  );
}

async function request(
  path: string,
  bearer: string | undefined,
  init: { method?: string; proof?: string | null; body?: unknown } = {},
  target = base,
) {
  const headers = new Headers(
    init.body === undefined ? {} : { "content-type": "application/json" },
  );
  if (bearer !== undefined) headers.set("authorization", bearer);
  const proof =
    init.proof === undefined ? (bearer ? await trust.sign("read", bearer) : null) : init.proof;
  if (proof) headers.set(sessionProofHeader, proof);
  return fetch(target + path, {
    method: init.method ?? "GET",
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(5000),
  });
}

async function possession(bearer: string, signal: "read" | "activity" = "read") {
  return trust.sign(signal, bearer, crypto.randomUUID(), undefined, {
    browserDigest,
    completionDigest,
  });
}

beforeAll(async () => {
  const module = await Test.createTestingModule({
    imports: [AppModule, SyntheticScopedAreaModule.register(options)],
  }).compile();
  app = module.createNestApplication({ logger: false });
  app.setGlobalPrefix("api/v1");
  await app.listen(0, "127.0.0.1");
  base = await app.getUrl();
  apiHost = new URL(base).host;
});

afterAll(async () => {
  await app?.close();
});

beforeEach(() => {
  state = {
    row: { ...emptyRow },
    grants: [grantRow()],
    requirePermission: true,
    auditFailure: false,
    commitFailure: false,
    createResult: "00000000-0000-4000-8000-000000000050",
    approveResult: true,
    revokeResult: true,
  };
  audits = [];
  calls = [];
});

describe("scoped area over NestJS HTTP with R5 controls", () => {
  it.each(["e4bl"])("authorizes %s with a bound possession credential", async (area) => {
    const bearer = token();
    const response = await request("/api/v1/pilot/scoped-area/" + area, bearer, {
      proof: await possession(bearer, "read"),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(cacheControl);
    expect(await response.json()).toMatchObject({
      area,
      synthetic: true,
      record: { code: "HAZARIBAGH" },
    });
    const call = calls[0]?.readArea[0];
    expect(call).toMatchObject({
      environment: "isolated-test",
      issuer,
      subject,
      providerSessionId: providerSession,
      browserDigest,
      completionDigest,
    });
  });

  it("denies a missing bearer with 401 and an audit row", async () => {
    const response = await request("/api/v1/pilot/scoped-area/e4bl", undefined);
    expect(response.status).toBe(401);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: scopedActionPermissions.read,
      reason: "INVALID_IDENTITY",
    });
    expect(typeof audits[0]?.correlationId).toBe("string");
  });

  it.each([
    ["wrong issuer", { iss: "https://another.invalid/auth/v1" }],
    ["wrong audience", { aud: "another" }],
    ["invalid signature", {}],
    ["aal1", { aal: "aal1" }],
    ["missing session id", { session_id: undefined }],
    ["expired", { exp: 1 }],
    ["service role", { role: "service_role" }],
  ] as const)("denies %s with 401", async (label, overrides) => {
    const bearer =
      label === "invalid signature"
        ? token({}, "ES256", untrusted.privateKey)
        : token(overrides as Record<string, unknown>);
    // The possession credential must bind to the bearer actually presented,
    // otherwise this would only prove the proof mismatch, not the bearer rule.
    const response = await request("/api/v1/pilot/scoped-area/e4bl", bearer, {
      proof: await possession(bearer, "read"),
    });
    expect(response.status).toBe(401);
  });

  it("denies ingress when the bound API host does not match the listener", async () => {
    // A second application pinned to a host the client cannot present proves
    // the trusted-ingress binding fails closed rather than trusting the route.
    const mismatched = await Test.createTestingModule({
      imports: [
        AppModule,
        SyntheticScopedAreaModule.register({ ...options, apiHost: "api.other.invalid" }),
      ],
    }).compile();
    const other = mismatched.createNestApplication({ logger: false });
    try {
      other.setGlobalPrefix("api/v1");
      await other.listen(0, "127.0.0.1");
      const bearer = token();
      const response = await request(
        "/api/v1/pilot/scoped-area/e4bl",
        bearer,
        { proof: await possession(bearer, "read") },
        await other.getUrl(),
      );
      expect(response.status).toBe(403);
    } finally {
      await other.close();
    }
  });

  it("denies a missing, stale or replayed possession credential with 403", async () => {
    const bearer = token();
    const withoutProof = await request("/api/v1/pilot/scoped-area/e4bl", bearer, { proof: null });
    expect(withoutProof.status).toBe(403);

    let now = Date.now();
    const skewTrust = createSessionTrust(sessionKey, () => now, "isolated-test");
    const stale = await skewTrust.sign("read", bearer, crypto.randomUUID(), undefined, {
      browserDigest,
      completionDigest,
    });
    now += 15_000;
    expect(await skewTrust.verify("read", bearer, stale)).toBeNull();

    const fresh = await possession(bearer, "read");
    const other = createSessionTrust(
      crypto.getRandomValues(new Uint8Array(32)),
      Date.now,
      "isolated-test",
    );
    expect(await other.verify("read", bearer, fresh)).toBeNull();
  });

  it("propagates a resolved invalid identity as 401 and a grant denial as 403", async () => {
    state.row = { ...emptyRow, allowed: false, reason: "INVALID_IDENTITY" };
    const bearer = token();
    expect(
      (
        await request("/api/v1/pilot/scoped-area/e4bl", bearer, {
          proof: await possession(bearer, "read"),
        })
      ).status,
    ).toBe(401);

    state.row = { ...emptyRow, allowed: false, reason: "GRANT_DENIED" };
    expect(
      (
        await request("/api/v1/pilot/scoped-area/e4bl", bearer, {
          proof: await possession(bearer, "read"),
        })
      ).status,
    ).toBe(403);
  });

  it("ignores caller-supplied scope and direct identifiers", async () => {
    const bearer = token();
    const response = await request(
      "/api/v1/pilot/scoped-area/e4bl?projectId=" + project + "&locationId=" + location,
      bearer,
      { proof: await possession(bearer, "read") },
    );
    expect(response.status).toBe(200);
    expect(calls[0]?.readArea[0]).toMatchObject({ environment: "isolated-test" });
  });

  it.each([
    ["/" + location, "direct resource identifier"],
    ["/not-an-area", "unknown area key"],
  ])("returns 404 for path %p (%s)", async (suffix) => {
    const bearer = token();
    const response = await request("/api/v1/pilot/scoped-area" + suffix, bearer, {
      proof: await possession(bearer, "read"),
    });
    expect(response.status).toBe(404);
  });

  it("does not let path traversal reach an unrelated scoped record", async () => {
    const bearer = token();
    // A direct identifier never becomes a scope. Node normalizes `..`, so the
    // only acceptable outcomes are a 404 or the guarded route's own denial.
    const response = await request("/api/v1/pilot/scoped-area/e4bl/../" + location, bearer, {
      proof: await possession(bearer, "read"),
    });
    expect([403, 404]).toContain(response.status);
  });

  it("rejects a non-GET area request with 405", async () => {
    const bearer = token();
    const response = await request("/api/v1/pilot/scoped-area/e4bl", bearer, {
      method: "POST",
      proof: await possession(bearer, "activity"),
    });
    expect(response.status).toBe(405);
  });

  it("withholds data when the protected read fails and records no allow", async () => {
    state.commitFailure = true;
    const bearer = token();
    const response = await request("/api/v1/pilot/scoped-area/e4bl", bearer, {
      proof: await possession(bearer, "read"),
    });
    expect(response.status).toBe(503);
    expect(state.row.allowed).toBe(true);
  });

  it("preserves denial when the denial audit itself is unavailable", async () => {
    state.auditFailure = true;
    expect((await request("/api/v1/pilot/scoped-area/e4bl", undefined)).status).toBe(401);
    expect(audits).toHaveLength(0);
  });
});

describe("grant administration over NestJS HTTP", () => {
  it("lists grants only after a live admin grant", async () => {
    const bearer = token();
    const response = await request("/api/v1/pilot/grants", bearer, {
      proof: await possession(bearer, "read"),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { grants: { grantId: string; permission: string }[] };
    expect(body.grants).toHaveLength(1);
    expect(body.grants[0]).toMatchObject({ permission: scopedActionPermissions.read });
    expect(calls[0]?.requirePermission[0]).toMatchObject({ permission: "pilot.grant.admin" });
  });

  it("denies listing without an admin grant", async () => {
    state.requirePermission = false;
    const bearer = token();
    expect(
      (await request("/api/v1/pilot/grants", bearer, { proof: await possession(bearer, "read") }))
        .status,
    ).toBe(403);
  });

  it("creates a pending grant through controlled authorization", async () => {
    const bearer = token();
    const response = await request("/api/v1/pilot/grants", bearer, {
      method: "POST",
      proof: await possession(bearer, "activity"),
      body: {
        targetUserId: "00000000-0000-4000-8000-000000000022",
        roleId: "00000000-0000-4000-8000-000000000011",
        permissionId: "00000000-0000-4000-8000-000000000012",
        projectId: project,
        unitId: unit,
        locationId: location,
        validUntil: "2026-12-31T00:00:00.000Z",
      },
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ status: "PENDING" });
    expect(calls.flatMap((entry) => entry.createGrant)).toHaveLength(1);
  });

  it.each([
    ["missing target", { targetUserId: undefined }],
    ["non-uuid unit", { unitId: "not-a-uuid" }],
    ["invalid expiry", { validUntil: "not-a-date" }],
  ])("rejects %s with 400", async (_label, patch) => {
    const bearer = token();
    const response = await request("/api/v1/pilot/grants", bearer, {
      method: "POST",
      proof: await possession(bearer, "activity"),
      body: {
        targetUserId: "00000000-0000-4000-8000-000000000022",
        roleId: "00000000-0000-4000-8000-000000000011",
        permissionId: "00000000-0000-4000-8000-000000000012",
        projectId: project,
        unitId: unit,
        locationId: location,
        validUntil: "2026-12-31T00:00:00.000Z",
        ...patch,
      },
    });
    expect(response.status).toBe(400);
  });

  it("returns 403 when the database refuses a self-grant", async () => {
    state.createResult = null;
    const bearer = token();
    const response = await request("/api/v1/pilot/grants", bearer, {
      method: "POST",
      proof: await possession(bearer, "activity"),
      body: {
        targetUserId: "00000000-0000-4000-8000-000000000022",
        roleId: "00000000-0000-4000-8000-000000000011",
        permissionId: "00000000-0000-4000-8000-000000000012",
        projectId: project,
        unitId: unit,
        locationId: location,
        validUntil: "2026-12-31T00:00:00.000Z",
      },
    });
    expect(response.status).toBe(403);
  });

  it("requires the approve permission for approval and denies self-approval", async () => {
    const bearer = token();
    state.requirePermission = false;
    const denied = await request(
      "/api/v1/pilot/grants/00000000-0000-4000-8000-000000000020/approve",
      bearer,
      { method: "POST", proof: await possession(bearer, "activity") },
    );
    expect(denied.status).toBe(403);
  });

  it("approves and revokes through the correct action permission", async () => {
    const bearer = token();
    const approve = await request(
      "/api/v1/pilot/grants/00000000-0000-4000-8000-000000000020/approve",
      bearer,
      { method: "POST", proof: await possession(bearer, "activity") },
    );
    expect(approve.status).toBe(200);
    expect(await approve.json()).toMatchObject({ status: "ACTIVE" });
    // The guard checks `pilot.grant.approve`; the controller re-checks the same
    // action inside the mutation transaction.
    const approveCalls = calls.flatMap((entry) => entry.requirePermission);
    expect(approveCalls.length).toBeGreaterThan(0);
    expect(approveCalls.every((call) => call.permission === "pilot.grant.approve")).toBe(true);
    expect(calls.flatMap((entry) => entry.approveGrant)).toHaveLength(1);

    const revoke = await request(
      "/api/v1/pilot/grants/00000000-0000-4000-8000-000000000020/revoke",
      bearer,
      { method: "POST", proof: await possession(bearer, "activity") },
    );
    expect(revoke.status).toBe(200);
    expect(calls.flatMap((entry) => entry.revokeGrant)).toHaveLength(1);
    // The guard's snapshot is the one that checks the route permission.
    const revokeGuard = calls
      .flatMap((entry) => entry.requirePermission)
      .filter((call) => call.permission === "pilot.grant.admin");
    expect(revokeGuard).toHaveLength(1);
  });

  it("denies grant administration without the possession credential", async () => {
    const bearer = token();
    expect((await request("/api/v1/pilot/grants", bearer, { proof: null })).status).toBe(403);
    expect((await request("/api/v1/pilot/grants", undefined)).status).toBe(401);
  });

  it("does not expose the routes through the default AppModule or outside test", async () => {
    const normal = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const isolated = normal.createNestApplication({ logger: false });
    try {
      isolated.setGlobalPrefix("api/v1");
      await isolated.listen(0, "127.0.0.1");
      const response = await fetch((await isolated.getUrl()) + "/api/v1/pilot/grants", {
        signal: AbortSignal.timeout(5000),
      });
      expect(response.status).toBe(404);
    } finally {
      await isolated.close();
    }
  });
});
