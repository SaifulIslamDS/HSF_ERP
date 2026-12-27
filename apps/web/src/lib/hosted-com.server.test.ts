import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import type { ComFlow } from "@hsf/auth/com-integration";
import { createLocalComWebHandler } from "./local-com-staging.server";

vi.mock("server-only", () => ({}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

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

function hostedEnvironment(databaseUrl: string) {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("HSF_ERP_INSTITUTIONAL_AUTH", "enabled");
  vi.stubEnv("HSF_COM_ENVIRONMENT", "pilot");
  vi.stubEnv("HSF_COM_WEB_ORIGIN", "https://erp.hsfbd.org");
  vi.stubEnv("HSF_COM_API_ORIGIN", "https://hsferp-api.netlify.app");
  vi.stubEnv("HSF_SUPABASE_ORIGIN", origins.supabaseOrigin);
  vi.stubEnv("HSF_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_synthetic");
  vi.stubEnv("HSF_COM_SESSION_PROOF_KEY", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
  vi.stubEnv("HSF_ALLOWED_GOOGLE_EMAILS", email);
  vi.stubEnv("HSF_COM_ORGANIZATION_ID", "11111111-1111-4111-8111-111111111111");
  vi.stubEnv("HSF_COM_UNIT_ID", "22222222-2222-4222-8222-222222222222");
  vi.stubEnv("HSF_COM_LOCATION_ID", "33333333-3333-4333-8333-333333333333");
  vi.stubEnv("HSF_COM_WEB_DATABASE_URL", databaseUrl);
}

const hostedDatabase =
  "postgresql://hsf_com_pilot_web.pphowjtlaoojobpnnjit:unused-secret@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres";

it("rejects insecure database TLS configuration in the hosted web composition", async () => {
  for (const query of ["?sslmode=require", "?sslmode=disable", ""]) {
    hostedEnvironment(hostedDatabase + query);
    vi.resetModules();
    const { hostedComHandler } = await import("./hosted-com.server");
    expect(() => hostedComHandler()).toThrow(/TLS configuration is invalid/);
  }
});

it("builds verified TLS options without exposing configuration in diagnostics", async () => {
  const infos: string[] = [];
  vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => {
    infos.push(args.map(String).join(" "));
  });
  hostedEnvironment(hostedDatabase + "?sslmode=verify-full&application_name=hsf_web");
  vi.resetModules();
  const { hostedComHandler } = await import("./hosted-com.server");
  expect(hostedComHandler()).not.toBeNull();
  const ready = infos
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .find((entry) => entry.diagnostic === "AUTH_START_DB_TLS_READY");
  expect(ready).toEqual({
    diagnostic: "AUTH_START_DB_TLS_READY",
    classification: "ok",
    caLoaded: true,
    rejectUnauthorized: true,
    hostnameVerification: true,
  });
  const allLogs = infos.join("\n");
  expect(allLogs).not.toContain("unused-secret");
  expect(allLogs).not.toContain("pooler.supabase.com");
  expect(allLogs).not.toContain("BEGIN CERTIFICATE");
  expect(allLogs).not.toContain("postgresql://");
});
