import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPreviewSessionToken,
  getPreviewIdleMinutes,
  getPreviewSessionHours,
  isPreviewGateConfigured,
  isPreviewGateEnabled,
  isPreviewSessionValid,
  isPreviewSigningSecretConfigured,
  isSubmittedPinValid,
  safeReturnTo,
} from "./preview-access";

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  vi.unstubAllEnvs();
  process.env = { ...ORIGINAL_ENV };
});

describe("preview duration configuration", () => {
  it.each([
    [undefined, 12, 30],
    ["", 12, 30],
    ["   \t", 12, 30],
    ["nonnumeric", 12, 30],
    ["Infinity", 12, 30],
    [" 8 ", 8, 8],
    ["8.9", 8, 8],
    ["0", 1, 1],
    ["1", 1, 1],
    ["24", 24, 24],
    ["25", 24, 25],
    ["1440", 24, 1440],
    ["1441", 24, 1440],
  ])("parses %j as %i session hours and %i idle minutes", (value, hours, minutes) => {
    if (value === undefined) {
      delete process.env.HSF_ERP_ACCESS_SESSION_HOURS;
      delete process.env.HSF_ERP_ACCESS_IDLE_MINUTES;
    } else {
      process.env.HSF_ERP_ACCESS_SESSION_HOURS = value;
      process.env.HSF_ERP_ACCESS_IDLE_MINUTES = value;
    }

    expect(getPreviewSessionHours()).toBe(hours);
    expect(getPreviewIdleMinutes()).toBe(minutes);
  });
});

describe("preview gate runtime scope", () => {
  it("is disabled unconditionally in production, even when explicitly enabled", () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.HSF_ERP_ACCESS_GATE_ENABLED = "true";
    process.env.HSF_ERP_ACCESS_PIN = "654321";
    expect(isPreviewGateEnabled()).toBe(false);

    delete process.env.HSF_ERP_ACCESS_GATE_ENABLED;
    expect(isPreviewGateEnabled()).toBe(false);
  });

  it("remains available in isolated non-production development and test contexts", () => {
    vi.stubEnv("NODE_ENV", "test");
    process.env.HSF_ERP_ACCESS_GATE_ENABLED = "true";
    expect(isPreviewGateEnabled()).toBe(true);

    vi.stubEnv("NODE_ENV", "development");
    delete process.env.HSF_ERP_ACCESS_GATE_ENABLED;
    process.env.HSF_ERP_ACCESS_PIN = "654321";
    expect(isPreviewGateEnabled()).toBe(true);
  });
});

describe("preview access security configuration", () => {
  it("rejects PIN-only configuration", () => {
    process.env.HSF_ERP_ACCESS_PIN = "654321";
    delete process.env.HSF_ERP_ACCESS_SECRET;
    delete process.env.AUTH_SECRET;
    expect(isPreviewSigningSecretConfigured()).toBe(false);
    expect(isPreviewGateConfigured()).toBe(false);
  });

  it("rejects placeholder secrets", () => {
    process.env.HSF_ERP_ACCESS_PIN = "654321";
    process.env.HSF_ERP_ACCESS_SECRET = "replace-with-a-long-random-secret-value";
    expect(isPreviewGateConfigured()).toBe(false);
  });

  it("accepts a six-digit PIN with an independent strong secret", () => {
    process.env.HSF_ERP_ACCESS_PIN = "654321";
    process.env.HSF_ERP_ACCESS_SECRET = "7Jx4dQ9Yp2Vn8Lc5Rk3Wm6Ts1Hz0AfEeXbCuPqZo";
    expect(isPreviewSigningSecretConfigured()).toBe(true);
    expect(isPreviewGateConfigured()).toBe(true);
    expect(isSubmittedPinValid("654321")).toBe(true);
  });

  it("permits only unambiguous internal return paths", () => {
    expect(safeReturnTo("/e4bl/dashboard?tab=attendance")).toBe("/e4bl/dashboard?tab=attendance");
    expect(safeReturnTo("//attacker.example")).toBe("/dashboard");
    expect(safeReturnTo("/\\attacker.example")).toBe("/dashboard");
    expect(safeReturnTo("/access?returnTo=/dashboard")).toBe("/dashboard");
    expect(safeReturnTo("/dashboard\nLocation: https://attacker.example")).toBe("/dashboard");
  });

  it("rotating the PIN invalidates an existing session", () => {
    process.env.HSF_ERP_ACCESS_PIN = "654321";
    process.env.HSF_ERP_ACCESS_SECRET = "7Jx4dQ9Yp2Vn8Lc5Rk3Wm6Ts1Hz0AfEeXbCuPqZo";
    const now = 1_800_000_000_000;
    const { token } = createPreviewSessionToken(now);
    expect(isPreviewSessionValid(token, now + 1000)).toBe(true);
    process.env.HSF_ERP_ACCESS_PIN = "123456";
    expect(isPreviewSessionValid(token, now + 1000)).toBe(false);
  });

  it("refuses an expired preview session", () => {
    process.env.HSF_ERP_ACCESS_PIN = "654321";
    process.env.HSF_ERP_ACCESS_SECRET = "7Jx4dQ9Yp2Vn8Lc5Rk3Wm6Ts1Hz0AfEeXbCuPqZo";
    process.env.HSF_ERP_ACCESS_SESSION_HOURS = "1";
    const now = 1_800_000_000_000;
    const { token } = createPreviewSessionToken(now);
    expect(isPreviewSessionValid(token, now + 3_600_000)).toBe(false);
  });

  it("creates a verifiable token only when configuration is secure", () => {
    process.env.HSF_ERP_ACCESS_PIN = "654321";
    process.env.HSF_ERP_ACCESS_SECRET = "7Jx4dQ9Yp2Vn8Lc5Rk3Wm6Ts1Hz0AfEeXbCuPqZo";
    const now = 1_800_000_000_000;
    const { token } = createPreviewSessionToken(now);
    expect(isPreviewSessionValid(token, now + 1000)).toBe(true);
  });
});
