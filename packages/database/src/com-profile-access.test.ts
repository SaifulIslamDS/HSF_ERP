import { describe, expect, it, vi } from "vitest";
import { createComProfileStore } from "./com-profile-access.js";
import type { Prisma } from "./generated/client.js";

const scope = {
  organizationId: "synthetic-org",
  unitId: "synthetic-com",
  locationId: "synthetic-ho",
};
const identity = { issuer: "https://test.invalid/auth/v1", subject: "synthetic-subject" };
const permission = "administration.organization.view";
const active = { status: "ACTIVE" };
const date = (ms: number) => new Date(ms);

function fixture() {
  const grant = {
    ...scope,
    status: "ACTIVE",
    validFrom: date(100),
    validTo: date(500) as Date | null,
    revokedAt: null as Date | null,
    userRole: { validFrom: date(200), validTo: date(400) as Date | null },
    scope: {
      ...active,
      unit: { ...active, code: "COM" },
      location: { ...active, name: "Head Office" },
    },
    role: { ...active, permissions: [{ permission: { code: permission } }] },
  };

  const link = {
    revokedAt: null as Date | null,
    user: {
      id: "synthetic-user",
      organizationId: scope.organizationId,
      status: "ACTIVE",
      displayName: "Approved Reader",
      organization: { ...active },
      comProfileGrants: [grant],
    },
  };

  const release = {
    state: "TEST_APPROVED",
    unit_id: scope.unitId,
    location_id: scope.locationId,
    activated_at: date(1) as Date | null,
    activated_by_id: "synthetic-approver" as string | null,
  };

  const transaction = {
    externalIdentity: {
      findUnique: vi
        .fn<(query: Prisma.ExternalIdentityFindUniqueArgs) => Promise<typeof link | null>>()
        .mockResolvedValue(link),
    },
    $queryRaw: vi
      .fn<(query: TemplateStringsArray, ...params: unknown[]) => Promise<unknown[]>>()
      .mockResolvedValue([release]),
    $executeRaw: vi
      .fn<(query: TemplateStringsArray, ...params: unknown[]) => Promise<number>>()
      .mockResolvedValue(1),
  };

  const database = {
    $transaction: vi.fn(async (work: (client: typeof transaction) => Promise<unknown>) =>
      work(transaction),
    ),
  };
  const store = createComProfileStore(
    database as unknown as Parameters<typeof createComProfileStore>[0],
    scope,
  );
  return { store, database, transaction, link, grant, release };
}

describe("COM profile Prisma mapping with a fake transaction client", () => {
  it("opens a fresh bounded repeatable-read transaction and resolves only trusted identity attributes", async () => {
    const { store, database, transaction } = fixture();
    const withExtraClaim = { ...identity, email: "synthetic@example.invalid" };
    const account = await store.inSnapshot((source) => source.findAccount(withExtraClaim));

    expect(database.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "RepeatableRead",
      maxWait: 500,
      timeout: 2000,
    });
    expect(transaction.$executeRaw.mock.calls[0]?.[0].join("")).toContain(
      "SET LOCAL statement_timeout = '1500ms'",
    );
    expect(transaction.$executeRaw.mock.calls[1]?.[0].join("")).toContain(
      "SET LOCAL TIME ZONE 'UTC'",
    );
    const query = transaction.externalIdentity.findUnique.mock.calls[0]?.[0];
    expect(query?.where).toEqual({ issuer_subject: identity });
    expect(query?.select).toMatchObject({
      user: { select: { comProfileGrants: { where: scope } } },
    });
    expect(account).toEqual({
      id: "synthetic-user",
      organizationId: scope.organizationId,
      organizationActive: true,
      status: "active",
      displayName: "Approved Reader",
      unitLabel: "COM",
      locationLabel: "Head Office",
      assignments: [
        {
          ...scope,
          active: true,
          roleActive: true,
          validFrom: 200,
          validUntil: 400,
          permissions: [permission],
        },
      ],
    });
    await store.inSnapshot((source) => source.findAccount(identity));
    expect(database.$transaction).toHaveBeenCalledTimes(2);
  });

  it("returns no account for an unknown identity or absent link", async () => {
    const { store, transaction } = fixture();
    transaction.externalIdentity.findUnique.mockResolvedValue(null);
    expect(await store.inSnapshot((source) => source.findAccount(identity))).toBeNull();
  });

  it.each([
    ["revoked link", "ACTIVE", date(1), "inactive"],
    ["inactive user", "INACTIVE", null, "inactive"],
    ["suspended user", "SUSPENDED", null, "suspended"],
  ] as const)("marks %s ineligible", async (_label, userStatus, revokedAt, status) => {
    const { store, link } = fixture();
    link.revokedAt = revokedAt;
    link.user.status = userStatus;
    expect(await store.inSnapshot((source) => source.findAccount(identity))).toMatchObject({
      status,
    });
  });

  it.each(["grant", "unit", "location", "membership", "revocation"])(
    "marks an assignment inactive for an inactive %s",
    async (kind) => {
      const { store, grant } = fixture();
      if (kind === "grant") grant.status = "INACTIVE";
      if (kind === "unit") grant.scope.unit.status = "INACTIVE";
      if (kind === "location") grant.scope.location.status = "INACTIVE";
      if (kind === "membership") grant.scope.status = "INACTIVE";
      if (kind === "revocation") grant.revokedAt = date(1);
      const account = await store.inSnapshot((source) => source.findAccount(identity));
      expect(account?.assignments[0]?.active).toBe(false);
    },
  );

  it("maps inactive organization and role independently and preserves finite grant bounds", async () => {
    const { store, link, grant } = fixture();
    link.user.organization.status = "INACTIVE";
    grant.role.status = "INACTIVE";
    grant.userRole.validTo = null;
    const account = await store.inSnapshot((source) => source.findAccount(identity));
    expect(account?.organizationActive).toBe(false);
    expect(account?.assignments[0]).toMatchObject({
      roleActive: false,
      validFrom: 200,
      validUntil: 500,
    });
    grant.validTo = null;
    const open = await store.inSnapshot((source) => source.findAccount(identity));
    expect(open?.assignments[0]?.validUntil).toBeNull();
  });

  it("accepts only the exact isolated test release and ignores other requested scopes", async () => {
    const { store, transaction } = fixture();
    expect(await store.inSnapshot((source) => source.findRelease(scope))).toBe("test-approved");
    expect(
      await store.inSnapshot((source) => source.findRelease({ ...scope, unitId: "elsewhere" })),
    ).toBeNull();
    expect(transaction.$queryRaw).toHaveBeenCalledTimes(1);
    const [select, ...parameters] = transaction.$queryRaw.mock.calls[0] ?? [];
    expect(select?.join(" ")).toContain('FROM "com_profile_releases"');
    expect(parameters).toEqual([
      "ISOLATED_TEST",
      scope.organizationId,
      "/api/v1/administration/organization-profile",
    ]);
    transaction.$queryRaw.mockResolvedValue([]);
    expect(await store.inSnapshot((source) => source.findRelease(scope))).toBeNull();
  });

  it("accepts the hosted pilot release only when it is configured for that boundary", async () => {
    const { transaction } = fixture();
    const row = {
      state: "PILOT_APPROVED",
      unit_id: scope.unitId,
      location_id: scope.locationId,
      activated_at: date(1),
      activated_by_id: "synthetic-approver",
    };
    transaction.$queryRaw.mockImplementation((query: TemplateStringsArray) =>
      Promise.resolve(
        query.join(" ").includes("hsf_com_environment_matches") ? [{ ok: true }] : [row],
      ),
    );
    const hosted = createComProfileStore(
      { $transaction: (work: (client: unknown) => Promise<unknown>) => work(transaction) } as never,
      scope,
      "pilot",
      { environment: "STAGING", state: "PILOT_APPROVED" },
    );
    expect(await hosted.inSnapshot((source) => source.findRelease(scope))).toBe("pilot-approved");
    const release = transaction.$queryRaw.mock.calls.find(([query]) =>
      query.join(" ").includes('FROM "com_profile_releases"'),
    );
    expect(release?.[1]).toBe("STAGING");
  });

  it.each([
    { state: "DISABLED" },
    { unit_id: "wrong-unit" },
    { location_id: "wrong-location" },
    { activated_at: null },
    { activated_at: new Date("2100-01-01Z") },
    { activated_by_id: null },
  ])("denies an incomplete or inconsistent release (%o)", async (patch) => {
    const { store, release } = fixture();
    Object.assign(release, patch);
    expect(await store.inSnapshot((source) => source.findRelease(scope))).toBeNull();
  });

  it("writes only fixed audit fields via parameterized INSERT, with nulls for an unaffiliated denial", async () => {
    const { store, transaction } = fixture();
    const event = {
      id: "synthetic-event",
      timestamp: "2026-11-24T00:00:00.000Z",
      action: permission,
      decision: "deny" as const,
      reason: "invalid_identity" as const,
      correlationId: "synthetic-correlation",
      email: "synthetic@example.invalid",
    } as const;
    await store.inSnapshot((source) => source.record(event));
    const insert = transaction.$executeRaw.mock.calls[2];
    expect(insert?.[0].join(" ")).toContain('INSERT INTO "com_profile_audits"');
    expect(insert?.[0].join(" ")).not.toMatch(/RETURNING|email|token/i);
    expect(insert?.slice(1)).toEqual([
      event.id,
      event.timestamp,
      permission,
      "DENY",
      "INVALID_IDENTITY",
      event.correlationId,
      null,
      null,
      null,
      null,
    ]);
  });

  it("propagates an error from transaction finalization", async () => {
    const { store, database } = fixture();
    database.$transaction.mockRejectedValue(new Error("synthetic transaction failure"));
    await expect(store.inSnapshot(() => Promise.resolve(true))).rejects.toThrow(
      "synthetic transaction failure",
    );
  });
});
