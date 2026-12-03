import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { createComEnrollmentRosterReader, createComFlowStore } from "./com-flow-store.js";
import { createComProfileStore } from "./com-profile-access.js";
import { type Prisma, PrismaClient } from "./generated/client.js";
import { createErpSessionRegistry } from "./erp-session-registry.js";

describe("COM flow timestamp binding", () => {
  const callback = {
    environment: "alpha",
    phase: "callback",
    id: "synthetic",
    callback: "https://web.com-test.invalid/auth/com/callback",
    browserDigest: "a".repeat(64),
    context: "b".repeat(64),
    identity: null,
    expiresAt: Date.parse("2026-11-26T12:00:02.517Z"),
  } as const;

  it("binds UTC milliseconds in both phases through the installed Prisma driver", async () => {
    const pool = new Pool({ host: "127.0.0.1", port: 1 });
    const connect = vi.spyOn(pool, "connect").mockImplementation(() => {
      throw new Error("The test pool must not connect");
    });
    const query = vi
      .fn<(config: { text: string }, values: readonly unknown[]) => Promise<unknown>>()
      .mockResolvedValue({
        fields: [{ name: "ok", dataTypeID: 16 }],
        rows: [[true]],
        rowCount: 1,
      });
    Object.defineProperty(pool, "query", { value: query });
    const database = new PrismaClient({ adapter: new PrismaPg(pool) });
    try {
      await database.$queryRaw`SELECT ${new Date(callback.expiresAt)}::timestamptz`;
      const [original, originalValues] = query.mock.lastCall ?? [];
      expect(original?.text).toContain("$1::timestamptz");
      expect(originalValues).toEqual(["2026-11-26 12:00:02.517"]);

      const store = createComFlowStore(database, callback.environment);
      for (const flow of [
        callback,
        {
          ...callback,
          phase: "mfa",
          identity: {
            issuer: "https://provider.com-test.invalid",
            subject: "00000000-0000-4000-8000-000000000001",
            providerSessionId: "00000000-0000-4000-8000-000000000002",
          },
        } as const,
      ]) {
        await expect(store.create(flow)).resolves.toBe(true);
        const [statement, values] = query.mock.lastCall ?? [];
        expect(statement?.text).toContain("$7::timestamptz");
        expect(values?.[2]).toBe(flow.phase);
        expect(values?.[6]).toBe("2026-11-26T12:00:02.517Z");
      }
      expect(connect).not.toHaveBeenCalled();
    } finally {
      await database.$disconnect();
      await pool.end();
    }
  });

  it.each([NaN, Infinity, -Infinity, 1.5, 8_640_000_000_000_001])(
    "rejects invalid expiry %s before querying",
    async (expiresAt) => {
      const query = vi.fn();
      const database = { $queryRaw: query } as unknown as Pick<PrismaClient, "$queryRaw">;
      const store = createComFlowStore(database, callback.environment);
      await expect(store.create({ ...callback, expiresAt })).resolves.toBe(false);
      expect(query).not.toHaveBeenCalled();
    },
  );
});

describe("COM persistence environment", () => {
  it("checks the database binding before opening a protected snapshot", async () => {
    const execute = vi.fn().mockResolvedValue(1);
    const query = vi.fn().mockResolvedValue([{ ok: false }]);
    const transaction = (work: (client: unknown) => Promise<unknown>) =>
      work({ $executeRaw: execute, $queryRaw: query });
    const database = { $transaction: transaction } as unknown as Pick<PrismaClient, "$transaction">;
    const store = createComProfileStore(
      database,
      {
        organizationId: "synthetic",
        unitId: "synthetic",
        locationId: "synthetic",
      },
      "alpha",
    );
    const protectedWork = vi.fn(() => Promise.resolve("synthetic"));
    await expect(store.inSnapshot(protectedWork)).rejects.toThrow(
      "COM database environment unavailable",
    );
    expect(protectedWork).not.toHaveBeenCalled();
    expect(query.mock.calls[0]?.[1]).toBe("alpha");
    query.mockResolvedValueOnce([{ ok: true }]);
    await expect(store.inSnapshot(protectedWork)).resolves.toBe("synthetic");
  });

  it("passes the full flow binding and confines the roster reader to its role", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce([{ ok: true }])
      .mockResolvedValueOnce([
        { expiresMs: 2_000_000_000_000n, issuer: null, subject: null, providerSessionId: null },
      ])
      .mockResolvedValueOnce([{ roster: null }]);
    const database = { $queryRaw: query } as unknown as Pick<PrismaClient, "$queryRaw">;
    const store = createComFlowStore(database, "alpha");
    const row = {
      environment: "alpha",
      phase: "callback",
      id: "synthetic",
      callback: "https://web.com-test.invalid/auth/com/callback",
      browserDigest: "a".repeat(64),
      context: "b".repeat(64),
      identity: null,
      expiresAt: 2_000_000_000_000,
    } as const;
    await expect(store.create(row)).resolves.toBe(true);
    await expect(store.consume({ ...row, environment: "beta" })).rejects.toThrow(
      "flow environment mismatch",
    );
    await expect(store.consume(row)).resolves.toEqual(row);
    expect(query.mock.calls[1]?.slice(1)).toEqual([
      "alpha",
      row.id,
      row.phase,
      row.callback,
      row.context,
      row.browserDigest,
    ]);
    await expect(createComEnrollmentRosterReader(database, "alpha", "web")()).resolves.toBeNull();
    expect(query.mock.calls[2]?.slice(1)).toEqual(["alpha", "web"]);
  });

  it("uses the scoped issuance and final-check SQL without falling back to legacy", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce([{ ok: true }])
      .mockResolvedValueOnce([{ expiry: 2_000_028_800_000n }])
      .mockResolvedValueOnce([{ state: 2 }]);
    const transaction = { $queryRaw: query } as unknown as Prisma.TransactionClient;
    const registry = createErpSessionRegistry(transaction, "alpha");
    const binding = { issuer: "issuer", subject: "subject", providerSessionId: "session" };
    const flow = {
      expiresAt: 2_000_000_004_000,
      providerSessionId: "session",
      browserDigest: "digest",
      completionDigest: "completion",
    };
    const signedAt = 2_000_000_000_000;
    await expect(registry.issue(binding, "org", "flow", signedAt)).resolves.toBe(false);
    await expect(
      registry.issueForFlow(binding, "org", "flow", signedAt, {
        ...flow,
        providerSessionId: "wrong",
      }),
    ).resolves.toBe(false);
    expect(query).not.toHaveBeenCalled();
    await expect(registry.issueForFlow(binding, "org", "flow", signedAt, flow)).resolves.toBe(true);
    await expect(registry.checkFlowIssue(binding, "flow", signedAt, flow)).resolves.toBe(
      2_000_028_800_000,
    );
    expect(query.mock.calls[0]?.[0]).toEqual(
      expect.arrayContaining([expect.stringContaining("hsf_issue_com_erp_session")]),
    );
    expect(query.mock.calls[0]?.slice(-4)).toEqual([
      BigInt(signedAt),
      BigInt(flow.expiresAt),
      flow.browserDigest,
      flow.completionDigest,
    ]);
    expect(query.mock.calls[1]?.[0]).toEqual(
      expect.arrayContaining([expect.stringContaining("hsf_com_issued_until")]),
    );
    expect(query.mock.calls[1]?.slice(1)).toEqual([
      "alpha",
      "flow",
      binding.issuer,
      binding.subject,
      binding.providerSessionId,
      BigInt(signedAt),
      BigInt(flow.expiresAt),
      flow.browserDigest,
      flow.completionDigest,
    ]);
    await expect(registry.isActive(binding, "org")).resolves.toBe(false);
    await expect(registry.recordActivity(binding, "org", signedAt)).resolves.toBe(false);
    await expect(registry.useCompletion(binding, "org", flow)).resolves.toBe("first");
  });
});
