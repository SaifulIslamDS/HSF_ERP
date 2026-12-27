import { expect, it, vi } from "vitest";
import {
  logAuthMfaFailure,
  type AuthMfaFailureClassification,
} from "./auth-mfa-diagnostics.server";

vi.mock("server-only", () => ({}));

it("logs only allowlisted MFA stage and classification identifiers", () => {
  const errors: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  });
  logAuthMfaFailure("enroll", "totp_enroll_disabled");
  logAuthMfaFailure(
    "not-a-stage" as never,
    "secret-message" as unknown as AuthMfaFailureClassification,
  );
  expect(JSON.parse(errors[0] ?? "")).toEqual({
    diagnostic: "AUTH_MFA",
    stage: "enroll",
    classification: "totp_enroll_disabled",
  });
  expect(JSON.parse(errors[1] ?? "")).toEqual({
    diagnostic: "AUTH_MFA",
    stage: "factors",
    classification: "provider_error",
  });
  expect(errors.join("\n")).not.toContain("secret-message");
  for (const line of errors) {
    const parsed = JSON.parse(line) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(["classification", "diagnostic", "stage"]);
  }
  vi.restoreAllMocks();
});
