import { expect, it } from "vitest";
import { readHostedComEnvironment, type HostedEnvironment } from "./hosted-environment.js";

const proofKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const organizationId = "11111111-1111-4111-8111-111111111111";
const unitId = "22222222-2222-4222-8222-222222222222";
const locationId = "33333333-3333-4333-8333-333333333333";

function base(overrides: HostedEnvironment = {}): HostedEnvironment {
  return {
    HSF_ERP_INSTITUTIONAL_AUTH: "enabled",
    HSF_COM_ENVIRONMENT: "pilot",
    HSF_COM_WEB_ORIGIN: "https://erp.hsfbd.org",
    HSF_COM_API_ORIGIN: "https://hsferp-api.netlify.app",
    HSF_SUPABASE_ORIGIN: "https://abcdefghijklmnop.supabase.co",
    HSF_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_example",
    HSF_COM_SESSION_PROOF_KEY: proofKey,
    HSF_ALLOWED_GOOGLE_EMAILS: "reader.one@gmail.com,reader.two@gmail.com",
    HSF_COM_ORGANIZATION_ID: organizationId,
    HSF_COM_UNIT_ID: unitId,
    HSF_COM_LOCATION_ID: locationId,
    ...overrides,
  };
}

it("stays disabled unless the institutional pilot is explicitly enabled", () => {
  expect(readHostedComEnvironment({})).toBeNull();
  expect(readHostedComEnvironment(base({ HSF_ERP_INSTITUTIONAL_AUTH: "on" }))).toBeNull();
});

it("returns the complete validated pilot contract with its own release binding", () => {
  const config = readHostedComEnvironment(base());
  expect(config).not.toBeNull();
  expect(config?.webOrigin).toBe("https://erp.hsfbd.org");
  expect(config?.sessionKey).toHaveLength(32);
  expect(config?.organizationId).toBe(organizationId);
  expect(config?.releaseEnvironment).toBe("STAGING");
  expect(config?.releaseState).toBe("PILOT_APPROVED");
  expect(config?.environmentContext).toContain('"pilot"');
  expect(
    readHostedComEnvironment(base({ HSF_COM_RELEASE_ENVIRONMENT: "ISOLATED_TEST" }))?.releaseState,
  ).toBe("TEST_APPROVED");
});

it.each([
  ["a missing origin", { HSF_COM_API_ORIGIN: "" }],
  ["a non-HTTPS origin", { HSF_COM_WEB_ORIGIN: "http://erp.hsfbd.org" }],
  ["an origin with a path", { HSF_COM_WEB_ORIGIN: "https://erp.hsfbd.org/erp" }],
  ["a secret instead of a publishable key", { HSF_SUPABASE_PUBLISHABLE_KEY: "sb_secret_example" }],
  ["a short proof key", { HSF_COM_SESSION_PROOF_KEY: "AAAAAAAAAAAAAAAAAAAAAA" }],
  ["a padded proof key", { HSF_COM_SESSION_PROOF_KEY: proofKey + "=" }],
  ["an invalid roster", { HSF_ALLOWED_GOOGLE_EMAILS: "Reader One <reader.one@gmail.com>" }],
  ["a non-UUID scope", { HSF_COM_UNIT_ID: "com" }],
  ["an unknown release environment", { HSF_COM_RELEASE_ENVIRONMENT: "PREVIEW" }],
])("fails closed on %s", (_case, overrides) => {
  expect(() => readHostedComEnvironment(base(overrides))).toThrow();
});
