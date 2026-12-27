import "server-only";

export const AUTH_MFA_STAGES = ["factors", "enroll", "verify"] as const;
export type AuthMfaStage = (typeof AUTH_MFA_STAGES)[number];

export const AUTH_MFA_CLASSIFICATIONS = [
  "totp_enroll_disabled",
  "totp_verify_disabled",
  "insufficient_aal",
  "factor_conflict",
  "session_missing",
  "verification_failed",
  "rate_limited",
  "provider_forbidden",
  "provider_error",
] as const;
export type AuthMfaFailureClassification = (typeof AUTH_MFA_CLASSIFICATIONS)[number];

const stageAllowlist = new Set<string>(AUTH_MFA_STAGES);
const classificationAllowlist = new Set<string>(AUTH_MFA_CLASSIFICATIONS);

export function logAuthMfaFailure(
  stage: AuthMfaStage,
  classification: AuthMfaFailureClassification,
): void {
  console.error(
    JSON.stringify({
      diagnostic: "AUTH_MFA",
      stage: stageAllowlist.has(stage) ? stage : "factors",
      classification: classificationAllowlist.has(classification)
        ? classification
        : "provider_error",
    }),
  );
}
