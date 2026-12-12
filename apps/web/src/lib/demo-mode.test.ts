import { describe, expect, it } from "vitest";
import { isDemoModeConfigured } from "./demo-mode";

const base = {
  NODE_ENV: "test",
  HSF_DEMO_MODE: "local-synthetic",
  HSF_DEMO_API_URL: "http://127.0.0.1:4600",
  HSF_DEMO_BRIDGE_SECRET: "x".repeat(32),
};

describe("local synthetic demo mode guard", () => {
  it("is disabled when no demo configuration exists", () => {
    expect(isDemoModeConfigured({ NODE_ENV: "test" })).toBe(false);
  });

  it("is rejected unconditionally in production even with a complete configuration", () => {
    expect(isDemoModeConfigured({ ...base, NODE_ENV: "production" })).toBe(false);
    expect(
      isDemoModeConfigured({
        ...base,
        NODE_ENV: "production",
        HSF_DEMO_MODE: "local-synthetic",
        HSF_DEMO_API_URL: "http://127.0.0.1:4600",
        HSF_DEMO_BRIDGE_SECRET: "y".repeat(64),
      }),
    ).toBe(false);
  });

  it("requires a development or test composition", () => {
    expect(isDemoModeConfigured({ ...base, NODE_ENV: undefined })).toBe(false);
    expect(isDemoModeConfigured({ ...base, NODE_ENV: "development" })).toBe(true);
  });

  it("requires the exact explicit mode", () => {
    expect(isDemoModeConfigured({ ...base, HSF_DEMO_MODE: "synthetic" })).toBe(false);
    expect(isDemoModeConfigured({ ...base, HSF_DEMO_MODE: "production" })).toBe(false);
    expect(isDemoModeConfigured({ ...base, HSF_DEMO_MODE: "" })).toBe(false);
  });

  it("requires a 256-bit bridge secret", () => {
    expect(isDemoModeConfigured({ ...base, HSF_DEMO_BRIDGE_SECRET: "short" })).toBe(false);
  });

  it("requires an explicit loopback HTTP API URL", () => {
    expect(isDemoModeConfigured({ ...base, HSF_DEMO_API_URL: "https://127.0.0.1:4600" })).toBe(
      false,
    );
    expect(isDemoModeConfigured({ ...base, HSF_DEMO_API_URL: "http://localhost:4600" })).toBe(
      false,
    );
    expect(isDemoModeConfigured({ ...base, HSF_DEMO_API_URL: "http://192.168.1.20:4600" })).toBe(
      false,
    );
    expect(isDemoModeConfigured({ ...base, HSF_DEMO_API_URL: "http://127.0.0.1" })).toBe(false);
    expect(isDemoModeConfigured({ ...base, HSF_DEMO_API_URL: "http://127.0.0.1:4600/path" })).toBe(
      false,
    );
  });

  it("is enabled only for the complete loopback composition", () => {
    expect(isDemoModeConfigured(base)).toBe(true);
  });
});
