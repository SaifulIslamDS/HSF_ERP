import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import type { ComFlow } from "@hsf/auth/com-integration";
import { createLocalComWebHandler } from "./local-com-staging.server";

vi.mock("server-only", () => ({}));
afterEach(() => vi.unstubAllEnvs());

const email = "reader@gmail.com";
const origins = {
  webOrigin: "https://erp.hsfbd.org",
  apiOrigin: "https://hsferp-api.netlify.app",
  supabaseOrigin: "https://abcdefghijklmnop.supabase.co",
};

function config(overrides: { webOrigin?: string } = {}) {
  return {
    ...origins,
    ...overrides,
    supabasePublishableKey: "sb_publishable_synthetic",
    sessionKey: randomBytes(32),
    runtime: "hosted" as const,
    destinationPath: "/auth/com/profile",
    integration: {
      environment: "pilot",
      flowStore: {
        create: (flow: ComFlow) => Promise.resolve(flow.expiresAt <= 0),
        consume: () => Promise.resolve(null),
      },
      readEnrollmentRoster: () => Promise.resolve(email),
    },
  };
}

it("composes the hosted pilot only under the production runtime", () => {
  vi.stubEnv("NODE_ENV", "test");
  expect(() => createLocalComWebHandler(config(), fetch)).toThrow(/production runtime/);
  vi.stubEnv("NODE_ENV", "production");
  expect(() => createLocalComWebHandler(config(), fetch)).not.toThrow();
});

it("accepts only the exact approved origin and denies anonymous reads", async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("HSF_ALLOWED_GOOGLE_EMAILS", email);
  const handler = createLocalComWebHandler(config(), fetch);

  const anonymous = await handler(new NextRequest(new URL("/auth/com/profile", origins.webOrigin)));
  expect(anonymous.status).toBe(401);
  expect(anonymous.headers.get("cache-control")).toBe("private, no-store, max-age=0");

  const foreign = await handler(
    new NextRequest(new URL("/auth/com/profile", "https://other.example")),
  );
  expect(foreign.status).toBe(404);

  const unreleased = await handler(
    new NextRequest(new URL("/auth/com/administration", origins.webOrigin)),
  );
  expect(unreleased.status).toBe(404);
});
