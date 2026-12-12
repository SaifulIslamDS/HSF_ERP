import { describe, expect, it, vi } from "vitest";
import { createScopedAccessStore, type BoundIdentity } from "./scoped-access.js";

const identity: BoundIdentity = {
  environment: "isolated-test",
  issuer: "https://synthetic.invalid/auth/v1",
  subject: "00000000-0000-4000-8000-000000000121",
  providerSessionId: "00000000-0000-4000-8000-000000000131",
  browserDigest: "a".repeat(64),
  completionDigest: "b".repeat(64),
  signedAt: 1_800_000_000_000,
};
const correlationId = "00000000-0000-4000-8000-000000000141";

function fixture(bindingOk = true) {
  const calls: { sql: string; params: unknown[] }[] = [];
  let rawIndex = 0;
  const responses: unknown[] = [];
  const queryRaw = vi.fn((template: TemplateStringsArray, ...params: unknown[]) => {
    const sql = template.join("?");
    calls.push({ sql, params });
    if (sql.includes("hsf_com_environment_matches")) return Promise.resolve([{ ok: bindingOk }]);
    const next = responses[rawIndex];
    rawIndex += 1;
    return Promise.resolve(next ?? []);
  });
  const statements: string[] = [];
  const executeRaw = vi.fn((template: TemplateStringsArray) => {
    statements.push(template.join("?"));
    return Promise.resolve(0);
  });
  const transaction = { $queryRaw: queryRaw, $executeRaw: executeRaw };
  const database = {
    $transaction: vi.fn((work: (client: typeof transaction) => Promise<unknown>) =>
      work(transaction),
    ),
  };
  const store = createScopedAccessStore(
    database as unknown as Parameters<typeof createScopedAccessStore>[0],
  );
  return { store, database, calls, statements, responses };
}

describe("P1-R function-only scoped store", () => {
  it("opens a bounded repeatable-read transaction and binds the environment first", async () => {
    const { store, database, calls, statements } = fixture();
    await store.inBoundSnapshot("isolated-test", () => Promise.resolve(true));
    expect(database.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "RepeatableRead",
      maxWait: 500,
      timeout: 2000,
    });
    expect(statements[0]).toContain("SET LOCAL statement_timeout = '1500ms'");
    expect(statements[1]).toContain("SET LOCAL TIME ZONE 'UTC'");
    expect(calls[0]?.sql).toContain("hsf_com_environment_matches");
    expect(calls[0]?.params).toEqual(["isolated-test"]);
  });

  it("fails closed before any work when the environment binding is rejected", async () => {
    const { store } = fixture(false);
    const work = vi.fn();
    await expect(store.inBoundSnapshot("isolated-test", work)).rejects.toThrow(
      "Scoped area environment unavailable",
    );
    expect(work).not.toHaveBeenCalled();
  });

  it("never uses a table delegate: only $queryRaw and $executeRaw exist", async () => {
    const { store } = fixture();
    await store.inBoundSnapshot("isolated-test", (snapshot) => {
      // The store surface exposes no model accessor at all.
      expect(Object.keys(snapshot).sort()).toEqual([
        "approveGrant",
        "createGrant",
        "listGrants",
        "readArea",
        "recordDenial",
        "requirePermission",
        "revokeGrant",
      ]);
      return Promise.resolve(true);
    });
  });

  it("maps snake_case SQL labels onto typed read rows", async () => {
    const { store, responses } = fixture();
    responses.push([
      {
        allowed: true,
        reason: "AUTHORIZED",
        unit_code: "E4BL_HAZARIBAGH",
        location_code: "HAZARIBAGH",
        location_name: "Synthetic Hazaribagh Centre",
        location_type: "CENTRE",
        project_code: "E4BL",
        project_name: "Education for Better Life",
      },
    ]);
    const row = await store.inBoundSnapshot("isolated-test", (snapshot) =>
      snapshot.readArea(
        identity,
        "/api/v1/pilot/scoped-area/e4bl",
        "pilot.action.read",
        correlationId,
      ),
    );
    expect(row).toEqual({
      allowed: true,
      reason: "AUTHORIZED",
      unitCode: "E4BL_HAZARIBAGH",
      locationCode: "HAZARIBAGH",
      locationName: "Synthetic Hazaribagh Centre",
      locationType: "CENTRE",
      projectCode: "E4BL",
      projectName: "Education for Better Life",
    });
  });

  it("returns null for an empty read result", async () => {
    const { store, responses } = fixture();
    responses.push([]);
    const row = await store.inBoundSnapshot("isolated-test", (snapshot) =>
      snapshot.readArea(
        identity,
        "/api/v1/pilot/scoped-area/e4bl",
        "pilot.action.read",
        correlationId,
      ),
    );
    expect(row).toBeNull();
  });

  it("binds the caller identity into every function call", async () => {
    const { store, calls } = fixture();
    await store.inBoundSnapshot("isolated-test", async (snapshot) => {
      await snapshot.readArea(identity, "/route", "pilot.action.read", correlationId);
      await snapshot.requirePermission(identity, "pilot.grant.admin");
      await snapshot.approveGrant(identity, correlationId, "00000000-0000-4000-8000-000000000020");
    });
    const read = calls.find((call) => call.sql.includes("hsf_scoped_area_read"));
    expect(read?.params).toEqual([
      "isolated-test",
      "/route",
      "pilot.action.read",
      correlationId,
      identity.issuer,
      identity.subject,
      identity.providerSessionId,
      identity.browserDigest,
      identity.completionDigest,
      BigInt(identity.signedAt),
    ]);
    const require = calls.find((call) => call.sql.includes("hsf_scoped_require"));
    expect(require?.params).toContain("pilot.grant.admin");
  });

  it("maps grant rows and their effective status", async () => {
    const { store, responses } = fixture();
    responses.push([
      {
        grant_id: "00000000-0000-4000-8000-000000000020",
        target_user_id: "00000000-0000-4000-8000-000000000022",
        target_email: "target@synthetic.invalid",
        role_code: "SYNTHETIC_READER",
        permission_code: "pilot.action.read",
        project_id: null,
        unit_id: "00000000-0000-4000-8000-000000000003",
        unit_code: "COM",
        location_id: "00000000-0000-4000-8000-000000000005",
        location_code: "HEAD_OFFICE",
        status: "ACTIVE",
        effective_status: "EXPIRED",
        requested_by_email: "admin@synthetic.invalid",
        approved_by_email: "approver@synthetic.invalid",
        valid_from: new Date("2026-12-01T00:00:00.000Z"),
        valid_to: new Date("2026-12-02T00:00:00.000Z"),
        revoked_at: null,
      },
    ]);
    const rows = await store.inBoundSnapshot("isolated-test", (snapshot) =>
      snapshot.listGrants(identity, correlationId),
    );
    expect(rows[0]).toMatchObject({
      grantId: "00000000-0000-4000-8000-000000000020",
      permissionCode: "pilot.action.read",
      effectiveStatus: "EXPIRED",
      projectId: null,
      approvedByEmail: "approver@synthetic.invalid",
    });
  });

  it("passes the expiry as an ISO timestamp and returns the created identifier", async () => {
    const { store, responses, calls } = fixture();
    responses.push([{ id: "00000000-0000-4000-8000-000000000050" }]);
    const id = await store.inBoundSnapshot("isolated-test", (snapshot) =>
      snapshot.createGrant(identity, correlationId, {
        targetUserId: "00000000-0000-4000-8000-000000000022",
        roleId: "00000000-0000-4000-8000-000000000011",
        permissionId: "00000000-0000-4000-8000-000000000010",
        projectId: "00000000-0000-4000-8000-000000000008",
        unitId: "00000000-0000-4000-8000-000000000003",
        locationId: "00000000-0000-4000-8000-000000000006",
        validUntil: new Date("2026-12-31T00:00:00.000Z"),
      }),
    );
    expect(id).toBe("00000000-0000-4000-8000-000000000050");
    const create = calls.find((call) => call.sql.includes("hsf_scoped_grant_create"));
    expect(create?.params).toContain("2026-12-31T00:00:00.000Z");
  });

  it("treats a null create result as a refused grant", async () => {
    const { store, responses } = fixture();
    responses.push([{ id: null }]);
    const id = await store.inBoundSnapshot("isolated-test", (snapshot) =>
      snapshot.createGrant(identity, correlationId, {
        targetUserId: "00000000-0000-4000-8000-000000000022",
        roleId: "00000000-0000-4000-8000-000000000011",
        permissionId: "00000000-0000-4000-8000-000000000010",
        projectId: null,
        unitId: "00000000-0000-4000-8000-000000000003",
        locationId: "00000000-0000-4000-8000-000000000006",
        validUntil: new Date("2026-12-31T00:00:00.000Z"),
      }),
    );
    expect(id).toBeNull();
  });

  it("propagates a transaction failure so the caller fails closed", async () => {
    const { store, database } = fixture();
    database.$transaction.mockRejectedValue(new Error("synthetic commit failure"));
    await expect(
      store.inBoundSnapshot("isolated-test", () => Promise.resolve(true)),
    ).rejects.toThrow("synthetic commit failure");
  });
});
