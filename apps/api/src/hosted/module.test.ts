import { afterEach, expect, it, vi } from "vitest";
import { createHostedComModule } from "./module.js";

const proofKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function environment(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "production",
    HSF_ERP_INSTITUTIONAL_AUTH: "enabled",
    HSF_COM_ENVIRONMENT: "pilot",
    HSF_COM_WEB_ORIGIN: "https://erp.hsfbd.org",
    HSF_COM_API_ORIGIN: "https://hsferp-api.netlify.app",
    HSF_SUPABASE_ORIGIN: "https://abcdefghijklmnop.supabase.co",
    HSF_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_example",
    HSF_COM_SESSION_PROOF_KEY: proofKey,
    HSF_ALLOWED_GOOGLE_EMAILS: "reader@gmail.com",
    HSF_COM_ORGANIZATION_ID: "11111111-1111-4111-8111-111111111111",
    HSF_COM_UNIT_ID: "22222222-2222-4222-8222-222222222222",
    HSF_COM_LOCATION_ID: "33333333-3333-4333-8333-333333333333",
    HSF_COM_API_DATABASE_URL:
      "postgresql://hsf_com_pilot_api.pphowjtlaoojobpnnjit:unused@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres?sslmode=verify-full",
  };
}

afterEach(() => vi.unstubAllEnvs());

it("keeps the ordinary runtime health-only", () => {
  expect(createHostedComModule({ NODE_ENV: "production" })).toBeNull();
});

it("requires the complete configuration and database target", () => {
  expect(() => createHostedComModule({ ...environment(), HSF_COM_API_DATABASE_URL: "" })).toThrow(
    /database is not configured/,
  );
  expect(() =>
    createHostedComModule({ ...environment(), HSF_ALLOWED_GOOGLE_EMAILS: "not-an-address" }),
  ).toThrow();
});

it("refuses the pilot outside the production runtime", () => {
  vi.stubEnv("NODE_ENV", "test");
  expect(() => createHostedComModule(environment())).toThrow(/production runtime/);
});

it("rejects insecure or conflicting database TLS configuration", () => {
  vi.stubEnv("NODE_ENV", "production");
  for (const query of [
    "sslmode=require",
    "sslmode=disable",
    "",
    "sslmode=verify-full&sslrootcert=x",
  ]) {
    const url =
      "postgresql://hsf_com_pilot_api.pphowjtlaoojobpnnjit:unused@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres" +
      (query ? "?" + query : "");
    expect(() =>
      createHostedComModule({ ...environment(), HSF_COM_API_DATABASE_URL: url }),
    ).toThrow(/TLS configuration is invalid/);
  }
});

it("registers the accepted COM surface for the validated pilot", () => {
  vi.stubEnv("NODE_ENV", "production");
  const module = createHostedComModule(environment());
  expect(module).not.toBeNull();
  const controllers = (module?.controllers ?? []).map((entry) => entry.name);
  expect(controllers).toContain("OrganizationProfileController");
  expect(controllers).toContain("OrganizationProfileSessionController");
});
