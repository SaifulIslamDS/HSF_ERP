import "server-only";

export const AUTH_MFA_STAGES = [
  "origin",
  "request",
  "flow",
  "session",
  "factors",
  "factor",
  "enroll",
  "verify",
  "issue",
  "config",
  "unexpected",
] as const;
export type AuthMfaStage = (typeof AUTH_MFA_STAGES)[number];

export const AUTH_MFA_CLASSIFICATIONS = [
  "origin_missing",
  "origin_null",
  "origin_cross_origin",
  "origin_invalid",
  "method_not_post",
  "request_origin_mismatch",
  "request_invalid",
  "pending_flow_cookie_missing",
  "pending_flow_cookie_invalid",
  "browser_cookie_missing",
  "browser_cookie_invalid",
  "pending_flow_invalid",
  "pending_flow_expired",
  "session_missing",
  "insufficient_aal",
  "session_mismatch",
  "factor_not_allowed",
  "enroll_response_invalid",
  "enroll_factor_id_missing",
  "enroll_factor_id_invalid",
  "enroll_factor_type_invalid",
  "enroll_totp_missing",
  "enroll_qr_code_missing",
  "enroll_qr_code_format_invalid",
  "enroll_qr_code_svg_invalid",
  "enroll_qr_code_unsafe",
  "enroll_qr_code_too_large",
  "enroll_secret_missing",
  "enroll_secret_invalid",
  "totp_enroll_disabled",
  "totp_verify_disabled",
  "factor_conflict",
  "verification_failed",
  "rate_limited",
  "provider_forbidden",
  "provider_error",
  "session_issue_rejected",
  "session_issue_unavailable",
  "institutional_auth_disabled",
  "configuration_invalid",
] as const;
export type AuthMfaFailureClassification = (typeof AUTH_MFA_CLASSIFICATIONS)[number];

export const AUTH_MFA_ENROLL_REASONS = [
  "response_not_object",
  "factor_id_missing",
  "factor_id_invalid",
  "factor_type_not_totp",
  "totp_missing",
  "qr_code_missing",
  "qr_code_format_invalid",
  "qr_code_svg_invalid",
  "qr_code_unsafe",
  "qr_code_too_large",
  "secret_missing",
  "secret_invalid",
  "post_enroll_factor_refresh_failed",
] as const;
export type AuthMfaEnrollReason = (typeof AUTH_MFA_ENROLL_REASONS)[number];

export const AUTH_MFA_ORIGIN_STATES = [
  "same_origin",
  "missing",
  "null",
  "cross_origin",
  "invalid",
] as const;
export type AuthMfaOriginState = (typeof AUTH_MFA_ORIGIN_STATES)[number];

export const AUTH_MFA_SEC_FETCH_SITES = [
  "same-origin",
  "same-site",
  "cross-site",
  "none",
  "missing",
  "other",
] as const;
export type AuthMfaSecFetchSite = (typeof AUTH_MFA_SEC_FETCH_SITES)[number];

export const AUTH_MFA_CSRF_RESULTS = ["origin_passed", "origin_rejected"] as const;
export type AuthMfaCsrfResult = (typeof AUTH_MFA_CSRF_RESULTS)[number];

export const AUTH_MFA_PENDING_FLOW_STATES = [
  "not_checked",
  "missing_cookie",
  "invalid_cookie",
  "missing_browser",
  "invalid_browser",
  "not_found",
  "expired",
  "identity_mismatch",
  "valid",
] as const;
export type AuthMfaPendingFlowState = (typeof AUTH_MFA_PENDING_FLOW_STATES)[number];

export const AUTH_MFA_SESSION_AALS = ["aal1", "aal2", "unknown"] as const;
export type AuthMfaSessionAal = (typeof AUTH_MFA_SESSION_AALS)[number];

export const AUTH_MFA_REFERRER_POLICIES = ["no-referrer", "same-origin"] as const;
export type AuthMfaReferrerPolicy = (typeof AUTH_MFA_REFERRER_POLICIES)[number];

export type AuthMfaRejectionDetails = Readonly<{
  originState?: AuthMfaOriginState;
  originPresent?: boolean;
  originNull?: boolean;
  expectedOriginMatches?: boolean;
  secFetchSite?: AuthMfaSecFetchSite;
  methodPost?: boolean;
  csrfResult?: AuthMfaCsrfResult;
  pendingFlow?: AuthMfaPendingFlowState;
  sessionPresent?: boolean;
  sessionAal?: AuthMfaSessionAal;
  responseReferrerPolicy?: AuthMfaReferrerPolicy;
  reason?: AuthMfaEnrollReason;
  factorIdPresent?: boolean;
  factorIdValid?: boolean;
  factorTypeTotp?: boolean;
  totpPresent?: boolean;
  qrCodePresent?: boolean;
  qrCodeFormatValid?: boolean;
  qrCodeSvgValid?: boolean;
  qrCodeSafe?: boolean;
  qrCodeSizeValid?: boolean;
  secretPresent?: boolean;
  secretFormatValid?: boolean;
}>;

const stageAllowlist = new Set<string>(AUTH_MFA_STAGES);
const classificationAllowlist = new Set<string>(AUTH_MFA_CLASSIFICATIONS);
const enrollReasonAllowlist = new Set<string>(AUTH_MFA_ENROLL_REASONS);
const originAllowlist = new Set<string>(AUTH_MFA_ORIGIN_STATES);
const secFetchSiteAllowlist = new Set<string>(AUTH_MFA_SEC_FETCH_SITES);
const csrfAllowlist = new Set<string>(AUTH_MFA_CSRF_RESULTS);
const pendingFlowAllowlist = new Set<string>(AUTH_MFA_PENDING_FLOW_STATES);
const sessionAalAllowlist = new Set<string>(AUTH_MFA_SESSION_AALS);
const referrerPolicyAllowlist = new Set<string>(AUTH_MFA_REFERRER_POLICIES);

function safeStage(stage: AuthMfaStage): AuthMfaStage {
  return stageAllowlist.has(stage) ? stage : "factors";
}

function safeClassification(
  classification: AuthMfaFailureClassification,
): AuthMfaFailureClassification {
  return classificationAllowlist.has(classification) ? classification : "provider_error";
}

export function logAuthMfaFailure(
  stage: AuthMfaStage,
  classification: AuthMfaFailureClassification,
): void {
  console.error(
    JSON.stringify({
      diagnostic: "AUTH_MFA",
      stage: safeStage(stage),
      classification: safeClassification(classification),
    }),
  );
}

export function logAuthMfaRejection(
  stage: AuthMfaStage,
  classification: AuthMfaFailureClassification,
  details: AuthMfaRejectionDetails,
): void {
  const entry: Record<string, unknown> = {
    diagnostic: "AUTH_MFA",
    stage: safeStage(stage),
    classification: safeClassification(classification),
  };
  if (details.originState && originAllowlist.has(details.originState)) {
    entry.originState = details.originState;
  }
  if (typeof details.originPresent === "boolean") entry.originPresent = details.originPresent;
  if (typeof details.originNull === "boolean") entry.originNull = details.originNull;
  if (typeof details.expectedOriginMatches === "boolean") {
    entry.expectedOriginMatches = details.expectedOriginMatches;
  }
  if (details.secFetchSite && secFetchSiteAllowlist.has(details.secFetchSite)) {
    entry.secFetchSite = details.secFetchSite;
  }
  if (typeof details.methodPost === "boolean") entry.methodPost = details.methodPost;
  if (details.csrfResult && csrfAllowlist.has(details.csrfResult)) {
    entry.csrfResult = details.csrfResult;
  }
  if (details.pendingFlow && pendingFlowAllowlist.has(details.pendingFlow)) {
    entry.pendingFlow = details.pendingFlow;
  }
  if (typeof details.sessionPresent === "boolean") {
    entry.sessionPresent = details.sessionPresent;
  }
  if (details.sessionAal && sessionAalAllowlist.has(details.sessionAal)) {
    entry.sessionAal = details.sessionAal;
  }
  if (
    details.responseReferrerPolicy &&
    referrerPolicyAllowlist.has(details.responseReferrerPolicy)
  ) {
    entry.responseReferrerPolicy = details.responseReferrerPolicy;
  }
  if (details.reason && enrollReasonAllowlist.has(details.reason)) {
    entry.reason = details.reason;
  }
  for (const key of [
    "factorIdPresent",
    "factorIdValid",
    "factorTypeTotp",
    "totpPresent",
    "qrCodePresent",
    "qrCodeFormatValid",
    "qrCodeSvgValid",
    "qrCodeSafe",
    "qrCodeSizeValid",
    "secretPresent",
    "secretFormatValid",
  ] as const) {
    if (typeof details[key] === "boolean") entry[key] = details[key];
  }
  console.error(JSON.stringify(entry));
}
