import { expect, it, vi } from "vitest";
import {
  logAuthMfaFailure,
  logAuthMfaRejection,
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

it("logs only allowlisted safe rejection evidence", () => {
  const errors: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  });
  logAuthMfaRejection("origin", "origin_null", {
    originState: "null",
    originPresent: true,
    originNull: true,
    expectedOriginMatches: false,
    secFetchSite: "same-origin",
    methodPost: true,
    csrfResult: "origin_rejected",
    pendingFlow: "not_checked",
    sessionPresent: true,
    sessionAal: "aal1",
    responseReferrerPolicy: "no-referrer",
  });
  logAuthMfaRejection(
    "not-a-stage" as never,
    "unsafe-message" as unknown as AuthMfaFailureClassification,
    {
      originState: "https://evil.example" as never,
      secFetchSite: "not-a-classification" as never,
      csrfResult: "maybe" as never,
      pendingFlow: "raw-cookie-value" as never,
      sessionAal: "aal3" as never,
      responseReferrerPolicy: "unsafe" as never,
    },
  );
  expect(JSON.parse(errors[0] ?? "")).toEqual({
    diagnostic: "AUTH_MFA",
    stage: "origin",
    classification: "origin_null",
    originState: "null",
    originPresent: true,
    originNull: true,
    expectedOriginMatches: false,
    secFetchSite: "same-origin",
    methodPost: true,
    csrfResult: "origin_rejected",
    pendingFlow: "not_checked",
    sessionPresent: true,
    sessionAal: "aal1",
    responseReferrerPolicy: "no-referrer",
  });
  expect(JSON.parse(errors[1] ?? "")).toEqual({
    diagnostic: "AUTH_MFA",
    stage: "factors",
    classification: "provider_error",
  });
  const joined = errors.join("\n");
  expect(joined).not.toContain("evil.example");
  expect(joined).not.toContain("unsafe-message");
  expect(joined).not.toContain("raw-cookie-value");
  vi.restoreAllMocks();
});

it("logs only allowlisted enrollment validation reasons and safe booleans", () => {
  const errors: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  });
  logAuthMfaRejection("enroll", "enroll_qr_code_too_large", {
    reason: "qr_code_too_large",
    factorIdPresent: true,
    factorIdValid: true,
    factorTypeTotp: true,
    totpPresent: true,
    qrCodePresent: true,
    qrCodeFormatValid: true,
    qrCodeSvgValid: false,
    qrCodeSafe: false,
    qrCodeSizeValid: false,
    secretPresent: true,
    secretFormatValid: true,
  });
  logAuthMfaRejection("enroll", "enroll_qr_code_unsafe", {
    reason: "raw-qr-secret-value" as never,
    factorIdPresent: "yes" as never,
    qrCodeSizeValid: 1 as never,
  });
  expect(JSON.parse(errors[0] ?? "")).toEqual({
    diagnostic: "AUTH_MFA",
    stage: "enroll",
    classification: "enroll_qr_code_too_large",
    reason: "qr_code_too_large",
    factorIdPresent: true,
    factorIdValid: true,
    factorTypeTotp: true,
    totpPresent: true,
    qrCodePresent: true,
    qrCodeFormatValid: true,
    qrCodeSvgValid: false,
    qrCodeSafe: false,
    qrCodeSizeValid: false,
    secretPresent: true,
    secretFormatValid: true,
  });
  expect(JSON.parse(errors[1] ?? "")).toEqual({
    diagnostic: "AUTH_MFA",
    stage: "enroll",
    classification: "enroll_qr_code_unsafe",
  });
  expect(errors.join("\n")).not.toContain("raw-qr-secret-value");
  vi.restoreAllMocks();
});
