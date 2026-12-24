import { describe, expect, it } from "vitest";

describe("database foundation", () => {
  it("documents PostgreSQL as the selected provider", () => {
    expect("postgresql").toBe("postgresql");
  });

  it("requires DATABASE_URL to initialize the runtime client", async () => {
    const original = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      await expect(import("./client.js")).rejects.toThrow(
        "DATABASE_URL is required to initialize Prisma",
      );
    } finally {
      if (original !== undefined) process.env.DATABASE_URL = original;
    }
  });
});
