import "server-only";

export const AUTH_START_DIAGNOSTICS = [
  "AUTH_START_CONFIG",
  "AUTH_START_DB_CONNECT",
  "AUTH_START_DB_TLS",
  "AUTH_START_DB_TLS_READY",
  "AUTH_START_DB_PERMISSION",
  "AUTH_START_ROSTER_READ",
  "AUTH_START_ROSTER_PARSE",
  "AUTH_START_ROSTER_MISMATCH",
  "AUTH_START_PROVIDER_URL",
  "AUTH_START_CALLBACK_VALIDATION",
  "AUTH_START_FLOW_CREATE",
  "AUTH_START_SUCCESS",
  "AUTH_START_UNKNOWN",
] as const;

export type AuthStartDiagnostic = (typeof AUTH_START_DIAGNOSTICS)[number];

export const AUTH_START_CLASSIFICATIONS = [
  "ok",
  "institutional_auth_disabled",
  "database_url_missing",
  "required_variable_missing",
  "origin_invalid",
  "origins_not_distinct",
  "publishable_key_invalid",
  "proof_key_invalid",
  "roster_invalid",
  "release_environment_invalid",
  "scope_invalid",
  "environment_invalid",
  "identity_trust_invalid",
  "runtime_configuration_invalid",
  "tls_certificate_untrusted",
  "tls_certificate_expired",
  "tls_hostname_mismatch",
  "tls_handshake_failed",
  "database_unreachable",
  "database_timeout",
  "connection_closed",
  "too_many_connections",
  "database_not_found",
  "connection_string_invalid",
  "authentication_failed",
  "access_denied",
  "insufficient_privilege",
  "database_object_unavailable",
  "local_allowlist_invalid",
  "database_roster_invalid",
  "empty_or_unavailable",
  "set_mismatch",
  "provider_url_unavailable",
  "provider_url_invalid",
  "provider_url_error",
  "provider_redirect_missing",
  "provider_redirect_parse_failed",
  "provider_redirect_invalid",
  "callback_destination_mismatch",
  "callback_query_invalid",
  "flow_id_invalid",
  "request_origin_rejected",
  "flow_rejected",
  "flow_store_error",
  "environment_binding_rejected",
  "flow_expired",
  "query_failed",
  "unclassified",
] as const;

export type AuthStartClassification = (typeof AUTH_START_CLASSIFICATIONS)[number];

export type AuthStartFailure = {
  readonly diagnostic: AuthStartDiagnostic;
  readonly classification: AuthStartClassification;
};

const diagnosticAllowlist = new Set<string>(AUTH_START_DIAGNOSTICS);
const classificationAllowlist = new Set<string>(AUTH_START_CLASSIFICATIONS);

function safeDiagnostic(value: AuthStartDiagnostic): AuthStartDiagnostic {
  return diagnosticAllowlist.has(value) ? value : "AUTH_START_UNKNOWN";
}

function safeClassification(value: AuthStartClassification): AuthStartClassification {
  return classificationAllowlist.has(value) ? value : "unclassified";
}

export function logAuthStartFailure(
  diagnostic: AuthStartDiagnostic,
  classification: AuthStartClassification,
): void {
  console.error(
    JSON.stringify({
      diagnostic: safeDiagnostic(diagnostic),
      classification: safeClassification(classification),
    }),
  );
}

export function logAuthStartSuccess(): void {
  console.info(
    JSON.stringify({
      diagnostic: "AUTH_START_SUCCESS",
      classification: "ok",
    }),
  );
}

export type AuthStartDatabaseTlsState = {
  readonly caLoaded: boolean;
  readonly rejectUnauthorized: boolean;
  readonly hostnameVerification: boolean;
};

export function logAuthStartDatabaseTls(state: AuthStartDatabaseTlsState): void {
  console.info(
    JSON.stringify({
      diagnostic: "AUTH_START_DB_TLS_READY",
      classification: "ok",
      caLoaded: state.caLoaded === true,
      rejectUnauthorized: state.rejectUnauthorized === true,
      hostnameVerification: state.hostnameVerification === true,
    }),
  );
}

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : undefined;
}

function readString(record: UnknownRecord | undefined, key: string): string | undefined {
  const value = record?.[key];
  return typeof value === "string" ? value : undefined;
}

function internalMessage(error: unknown): string {
  if (error instanceof Error && typeof error.message === "string") return error.message;
  return readString(asRecord(error), "message") ?? "";
}

function findAdapterCause(error: unknown): UnknownRecord | undefined {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth += 1) {
    if (seen.has(current)) return undefined;
    seen.add(current);
    const record = asRecord(current);
    if (!record) return undefined;
    if (typeof record.kind === "string") return record;
    const meta = asRecord(record.meta);
    const driver = asRecord(meta?.driverAdapterError);
    if (driver) {
      const cause = asRecord(driver.cause);
      if (cause) return cause;
      if (typeof driver.kind === "string") return driver;
    }
    current = record.cause;
  }
  return undefined;
}

function classifyTlsReason(reason: string | undefined): AuthStartClassification {
  const text = (reason ?? "").toLowerCase();
  if (text.includes("hostname") || text.includes("altname")) return "tls_hostname_mismatch";
  if (text.includes("expired") || text.includes("not yet valid")) return "tls_certificate_expired";
  if (
    text.includes("self") ||
    text.includes("issuer") ||
    text.includes("verify") ||
    text.includes("untrusted") ||
    text.includes("certificate") ||
    text.includes("cert")
  ) {
    return "tls_certificate_untrusted";
  }
  return "tls_handshake_failed";
}

const tlsErrorCodes = new Set([
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "CERT_UNTRUSTED",
  "INVALID_CA",
  "CERT_SIGNATURE_FAILURE",
  "CERT_REJECTED",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "HOSTNAME_MISMATCH",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "ERR_TLS_CERT_ALTNAME_FORMAT",
]);

function classifyTlsCode(code: string): AuthStartClassification {
  if (code === "CERT_HAS_EXPIRED" || code === "CERT_NOT_YET_VALID") {
    return "tls_certificate_expired";
  }
  if (code === "HOSTNAME_MISMATCH" || code.startsWith("ERR_TLS_CERT_ALTNAME")) {
    return "tls_hostname_mismatch";
  }
  return "tls_certificate_untrusted";
}

function classifyPostgresCode(code: string | undefined): AuthStartFailure | undefined {
  if (!code) return undefined;
  if (code === "28P01") {
    return { diagnostic: "AUTH_START_DB_PERMISSION", classification: "authentication_failed" };
  }
  if (code === "28000") {
    return { diagnostic: "AUTH_START_DB_PERMISSION", classification: "access_denied" };
  }
  if (code === "42501") {
    return { diagnostic: "AUTH_START_DB_PERMISSION", classification: "insufficient_privilege" };
  }
  if (code === "42P01" || code === "42883" || code === "3F000") {
    return {
      diagnostic: "AUTH_START_DB_PERMISSION",
      classification: "database_object_unavailable",
    };
  }
  if (code === "53300") {
    return { diagnostic: "AUTH_START_DB_CONNECT", classification: "too_many_connections" };
  }
  if (code === "3D000") {
    return { diagnostic: "AUTH_START_DB_CONNECT", classification: "database_not_found" };
  }
  if (code.startsWith("08")) {
    return { diagnostic: "AUTH_START_DB_CONNECT", classification: "connection_closed" };
  }
  return undefined;
}

function classifyDirectCode(code: string): AuthStartFailure | undefined {
  if (tlsErrorCodes.has(code)) {
    return { diagnostic: "AUTH_START_DB_TLS", classification: classifyTlsCode(code) };
  }
  if (code.startsWith("ERR_SSL") || code.startsWith("ERR_TLS")) {
    return { diagnostic: "AUTH_START_DB_TLS", classification: "tls_handshake_failed" };
  }
  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "ECONNREFUSED") {
    return { diagnostic: "AUTH_START_DB_CONNECT", classification: "database_unreachable" };
  }
  if (code === "ETIMEDOUT") {
    return { diagnostic: "AUTH_START_DB_CONNECT", classification: "database_timeout" };
  }
  if (code === "ECONNRESET") {
    return { diagnostic: "AUTH_START_DB_CONNECT", classification: "connection_closed" };
  }
  if (code === "P1000") {
    return { diagnostic: "AUTH_START_DB_PERMISSION", classification: "authentication_failed" };
  }
  if (code === "P1001") {
    return { diagnostic: "AUTH_START_DB_CONNECT", classification: "database_unreachable" };
  }
  if (code === "P1002") {
    return { diagnostic: "AUTH_START_DB_CONNECT", classification: "database_timeout" };
  }
  if (code === "P1003") {
    return { diagnostic: "AUTH_START_DB_CONNECT", classification: "database_not_found" };
  }
  if (code === "P1011") {
    return { diagnostic: "AUTH_START_DB_TLS", classification: "tls_handshake_failed" };
  }
  if (code === "P1017") {
    return { diagnostic: "AUTH_START_DB_CONNECT", classification: "connection_closed" };
  }
  return classifyPostgresCode(code);
}

export function classifyDatabaseFailure(error: unknown): AuthStartFailure | undefined {
  const cause = findAdapterCause(error);
  if (cause) {
    const kind = readString(cause, "kind");
    if (kind === "TlsConnectionError") {
      return {
        diagnostic: "AUTH_START_DB_TLS",
        classification: classifyTlsReason(readString(cause, "reason")),
      };
    }
    if (kind === "DatabaseNotReachable") {
      return { diagnostic: "AUTH_START_DB_CONNECT", classification: "database_unreachable" };
    }
    if (kind === "SocketTimeout") {
      return { diagnostic: "AUTH_START_DB_CONNECT", classification: "database_timeout" };
    }
    if (kind === "ConnectionClosed") {
      return { diagnostic: "AUTH_START_DB_CONNECT", classification: "connection_closed" };
    }
    if (kind === "TooManyConnections") {
      return { diagnostic: "AUTH_START_DB_CONNECT", classification: "too_many_connections" };
    }
    if (kind === "DatabaseDoesNotExist") {
      return { diagnostic: "AUTH_START_DB_CONNECT", classification: "database_not_found" };
    }
    if (kind === "AuthenticationFailed") {
      return { diagnostic: "AUTH_START_DB_PERMISSION", classification: "authentication_failed" };
    }
    if (kind === "DatabaseAccessDenied") {
      return { diagnostic: "AUTH_START_DB_PERMISSION", classification: "access_denied" };
    }
    if (kind === "postgres") {
      const mapped = classifyPostgresCode(readString(cause, "code"));
      if (mapped) return mapped;
    }
  }

  const top = asRecord(error);
  const topCode = readString(top, "code");
  if (topCode) {
    const mapped = classifyDirectCode(topCode);
    if (mapped) return mapped;
  }

  const text = internalMessage(error).toLowerCase();
  if (text.includes("invalid connection string") || text.includes("invalid url")) {
    return { diagnostic: "AUTH_START_DB_CONNECT", classification: "connection_string_invalid" };
  }
  if (
    text.includes("self-signed certificate") ||
    text.includes("unable to verify") ||
    text.includes("certificate")
  ) {
    return { diagnostic: "AUTH_START_DB_TLS", classification: classifyTlsReason(text) };
  }
  if (text.includes("password authentication failed")) {
    return { diagnostic: "AUTH_START_DB_PERMISSION", classification: "authentication_failed" };
  }
  if (text.includes("permission denied") || text.includes("insufficient privilege")) {
    return { diagnostic: "AUTH_START_DB_PERMISSION", classification: "insufficient_privilege" };
  }
  return undefined;
}

const rosterReasons = new Set(["LOCAL_PARSE", "DATABASE_PARSE", "ROSTER_READ", "ROSTER_MISMATCH"]);

function classifyRosterSyncError(error: unknown): AuthStartFailure | undefined {
  const record = asRecord(error);
  if (!record || record.name !== "GoogleRosterSyncError") return undefined;
  const reason = readString(record, "reason");
  if (!reason || !rosterReasons.has(reason)) return undefined;
  if (reason === "LOCAL_PARSE") {
    return { diagnostic: "AUTH_START_ROSTER_PARSE", classification: "local_allowlist_invalid" };
  }
  if (reason === "DATABASE_PARSE") {
    return { diagnostic: "AUTH_START_ROSTER_PARSE", classification: "database_roster_invalid" };
  }
  if (reason === "ROSTER_READ") {
    return { diagnostic: "AUTH_START_ROSTER_READ", classification: "empty_or_unavailable" };
  }
  return { diagnostic: "AUTH_START_ROSTER_MISMATCH", classification: "set_mismatch" };
}

export function classifyRosterStageFailure(error: unknown): AuthStartFailure {
  const database = classifyDatabaseFailure(error);
  if (database) return database;
  return (
    classifyRosterSyncError(error) ?? {
      diagnostic: "AUTH_START_ROSTER_READ",
      classification: "query_failed",
    }
  );
}

export function classifyUnexpectedStartFailure(error: unknown): AuthStartFailure {
  return (
    classifyDatabaseFailure(error) ??
    classifyRosterSyncError(error) ?? {
      diagnostic: "AUTH_START_UNKNOWN",
      classification: "unclassified",
    }
  );
}

export function classifyFlowStoreFailure(error: unknown): AuthStartFailure {
  const database = classifyDatabaseFailure(error);
  if (database) return database;
  const text = internalMessage(error).toLowerCase();
  let classification: AuthStartClassification = "flow_store_error";
  if (text.includes("com flow environment unavailable")) {
    classification = "environment_binding_rejected";
  } else if (text.includes("flow expired")) {
    classification = "flow_expired";
  }
  return { diagnostic: "AUTH_START_FLOW_CREATE", classification };
}

export function classifyProviderStartError(error: unknown): AuthStartClassification {
  const text = internalMessage(error).toLowerCase();
  if (text.includes("invalid url")) return "provider_url_invalid";
  return "provider_url_error";
}

export function classifyAuthStartConfigError(error: unknown): AuthStartClassification {
  const text = internalMessage(error).toLowerCase();
  if (text.includes("database is not configured")) return "database_url_missing";
  if (text.includes("publishable key")) return "publishable_key_invalid";
  if (text.includes("proof key")) return "proof_key_invalid";
  if (text.includes("roster is invalid")) return "roster_invalid";
  if (text.includes("release environment")) return "release_environment_invalid";
  if (text.includes("scope is invalid")) return "scope_invalid";
  if (text.includes("https origin")) return "origin_invalid";
  if (text.includes("origins must be distinct") || text.includes("three distinct origins")) {
    return "origins_not_distinct";
  }
  if (text.includes("invalid com environment")) return "environment_invalid";
  if (text.includes("identity trust configuration")) return "identity_trust_invalid";
  if (text.includes("configuration is incomplete")) return "required_variable_missing";
  return "runtime_configuration_invalid";
}

export type StartCallbackValidation =
  | { readonly ok: true; readonly flowId: string }
  | { readonly ok: false; readonly classification: AuthStartClassification };

export function validateStartCallbackLocation(
  location: string | null,
  callback: string,
): StartCallbackValidation {
  if (!location) return { ok: false, classification: "provider_redirect_missing" };
  let supplied: string[];
  try {
    supplied = new URL(location).searchParams.getAll("redirect_to");
  } catch {
    return { ok: false, classification: "provider_redirect_parse_failed" };
  }
  if (supplied.length !== 1 || !supplied[0]) {
    return { ok: false, classification: "provider_redirect_invalid" };
  }
  let destination: URL;
  try {
    destination = new URL(supplied[0]);
  } catch {
    return { ok: false, classification: "provider_redirect_parse_failed" };
  }
  const ids = destination.searchParams.getAll("sb_flow_id");
  const id = ids[0];
  if (destination.origin + destination.pathname !== callback) {
    return { ok: false, classification: "callback_destination_mismatch" };
  }
  if (
    destination.username ||
    destination.password ||
    destination.hash ||
    destination.searchParams.size !== 1 ||
    ids.length !== 1
  ) {
    return { ok: false, classification: "callback_query_invalid" };
  }
  if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
    return { ok: false, classification: "flow_id_invalid" };
  }
  return { ok: true, flowId: id };
}
