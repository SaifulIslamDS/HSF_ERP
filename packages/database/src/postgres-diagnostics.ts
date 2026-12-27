import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { Client as PgClient } from "pg";
import { createComEnrollmentRosterReader } from "./com-flow-store.js";
import { PrismaClient } from "./generated/client.js";
import { createSupabasePostgresOptions } from "./postgres-tls.js";

export const HOSTED_WEB_DIAG_EXPECTED = {
  role: "hsf_com_pilot_web",
  username: "hsf_com_pilot_web.pphowjtlaoojobpnnjit",
  host: "aws-1-ap-southeast-1.pooler.supabase.com",
  port: 5432,
  database: "postgres",
  sslmode: "verify-full",
} as const;

export const HOSTED_WEB_DIAG_ENVIRONMENT = {
  enabled: "HSF_COM_WEB_DIAG_ENABLED",
  key: "HSF_COM_WEB_DIAG_HMAC_KEY",
  uriSignature: "HSF_COM_WEB_DIAG_EXPECTED_URI_SIGNATURE",
  effectiveSignature: "HSF_COM_WEB_DIAG_EXPECTED_SIGNATURE",
  passwordSignature: "HSF_COM_WEB_DIAG_EXPECTED_PASSWORD_SIGNATURE",
} as const;

type EffectiveConnection = {
  readonly trimmed: string;
  readonly raw: string;
  readonly options: ReturnType<typeof createSupabasePostgresOptions<{ max: number }>>;
  readonly params: {
    readonly user: string;
    readonly password: string;
    readonly host: string;
    readonly port: number;
    readonly database: string;
  };
  readonly sslModes: string[];
  readonly otherParameters: Array<[string, string]>;
};

type SafeConnectionSummary = {
  uriParsed: boolean;
  outerWhitespacePresent: boolean;
  quotedValuePresent: boolean;
  helperAccepted: boolean;
  effectiveParsed: boolean;
  tlsExplicit: boolean;
  tlsCaLoaded: boolean;
  tlsRejectUnauthorized: boolean;
  tlsHostnameVerificationPreserved: boolean;
  usernameMatches: boolean;
  hostMatches: boolean;
  portMatches: boolean;
  databaseMatches: boolean;
  sslmodeMatches: boolean;
  unexpectedParametersPresent: boolean;
  passwordDecoded: boolean;
};

export type HostedRuntimeDiagnosticInspection = SafeConnectionSummary & {
  hmacKeyLoaded: boolean;
  expectedUriSignatureLoaded: boolean;
  expectedEffectiveSignatureLoaded: boolean;
  expectedPasswordSignatureLoaded: boolean;
  exactUriSignatureMatches: boolean;
  effectiveSignatureMatches: boolean;
  passwordSignatureMatches: boolean;
  driverIsolationReady: boolean;
};

export type LocalConnectionDiagnostic = SafeConnectionSummary & {
  passwordMatchesPrompted: boolean;
};

export const DIAG_PRISMA_IDENTITY_SQL =
  "SELECT current_user::text AS current_user, current_database()::text AS current_database";

export type DriverComparisonResult = {
  diagnostic: "HSF_DB_DIAG_DRIVER";
  method: "explicit_fields" | "connection_string" | "prisma_adapter" | "hosted_roster_read";
  succeeded: boolean;
  authenticated: boolean | null;
  queryExecuted: boolean;
  loginRejected: boolean;
  queryFailed: boolean;
  wrappedByPrisma: boolean;
  failureStage: "configuration" | "connect" | "query";
  currentUserMatches: boolean | null;
  currentDatabaseMatches: boolean | null;
  rowPresent: boolean | null;
  classification: string;
  sqlstate?: string;
  causeKind?: string;
};

const TLS_ERROR_CODES = new Set([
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
const TLS_EXPIRED_CODES = new Set(["CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID"]);
const TLS_HOSTNAME_CODES = new Set([
  "HOSTNAME_MISMATCH",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "ERR_TLS_CERT_ALTNAME_FORMAT",
]);
const SAFE_SQLSTATES = new Set([
  "28P01",
  "28000",
  "42501",
  "3D000",
  "42P01",
  "42703",
  "42883",
  "3F000",
  "53300",
  "57P01",
  "08000",
  "08003",
  "08006",
  "08P01",
  "25006",
  "40001",
]);
const SAFE_CAUSE_KINDS = new Set([
  "AuthenticationFailed",
  "DatabaseAccessDenied",
  "TlsConnectionError",
  "DatabaseNotReachable",
  "SocketTimeout",
  "ConnectionClosed",
  "TooManyConnections",
  "DatabaseDoesNotExist",
  "ColumnNotFound",
  "TableDoesNotExist",
  "UnsupportedNativeDataType",
  "LengthMismatch",
  "ValueOutOfRange",
  "InvalidInputValue",
  "UniqueConstraintViolation",
  "NullConstraintViolation",
  "ForeignKeyConstraintViolation",
  "TransactionWriteConflict",
  "DatabaseAlreadyExists",
  "postgres",
]);
const POST_AUTH_CLASSIFICATIONS = new Set([
  "insufficient_privilege",
  "database_object_unavailable",
  "column_not_found",
  "table_not_found",
  "query_failed",
  "unsupported_column_type",
]);
const QUOTED_PATTERN = /^["'`]|["'`]$/;

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function readEffectiveConnection(connectionString: string): {
  url: URL | null;
  effective: EffectiveConnection | null;
  optionsAccepted: boolean;
  tlsExplicit: boolean;
  tlsCaLoaded: boolean;
  tlsRejectUnauthorized: boolean;
  tlsHostnameVerificationPreserved: boolean;
} {
  const raw = connectionString;
  const trimmed = connectionString.trim();
  const url = parseUrl(trimmed);
  let options: ReturnType<typeof createSupabasePostgresOptions<{ max: number }>> | null = null;
  let optionsAccepted = false;
  try {
    options = createSupabasePostgresOptions(trimmed, { max: 1 });
    optionsAccepted = true;
  } catch {
    options = null;
  }
  const tlsCaLoaded =
    options !== null && typeof options.ssl.ca === "string" && options.ssl.ca.length > 0;
  const tlsRejectUnauthorized = options !== null && options.ssl.rejectUnauthorized === true;
  const tlsHostnameVerificationPreserved =
    options !== null && !Object.hasOwn(options.ssl, "checkServerIdentity");
  const tlsExplicit = tlsCaLoaded && tlsRejectUnauthorized && tlsHostnameVerificationPreserved;

  if (!options || !url) {
    return {
      url,
      effective: null,
      optionsAccepted,
      tlsExplicit,
      tlsCaLoaded,
      tlsRejectUnauthorized,
      tlsHostnameVerificationPreserved,
    };
  }

  try {
    const client = new PgClient(options as unknown as ConstructorParameters<typeof PgClient>[0]);
    const parsed = (
      client as unknown as {
        connectionParameters: {
          user: string;
          password: string;
          host: string;
          port: number;
          database: string;
        };
      }
    ).connectionParameters;
    const sslModes = url.searchParams.getAll("sslmode");
    const otherParameters = [...url.searchParams.entries()]
      .filter(([key]) => key !== "sslmode")
      .sort((left, right) =>
        left[0] === right[0] ? left[1].localeCompare(right[1]) : left[0].localeCompare(right[0]),
      );
    return {
      url,
      effective: {
        raw,
        trimmed,
        options,
        params: {
          user: parsed.user,
          password: parsed.password,
          host: parsed.host,
          port: parsed.port,
          database: parsed.database,
        },
        sslModes,
        otherParameters,
      },
      optionsAccepted,
      tlsExplicit,
      tlsCaLoaded,
      tlsRejectUnauthorized,
      tlsHostnameVerificationPreserved,
    };
  } catch {
    return {
      url,
      effective: null,
      optionsAccepted,
      tlsExplicit,
      tlsCaLoaded,
      tlsRejectUnauthorized,
      tlsHostnameVerificationPreserved,
    };
  }
}

function safeSummary(connectionString: string): {
  summary: SafeConnectionSummary;
  effective: EffectiveConnection | null;
} {
  const raw = connectionString;
  const trimmed = connectionString.trim();
  const state = readEffectiveConnection(connectionString);
  const effective = state.effective;
  const url = state.url;
  const sslModes = url?.searchParams.getAll("sslmode") ?? [];
  const otherParameters =
    url === null ? [] : [...url.searchParams.entries()].filter(([key]) => key !== "sslmode");
  const passwordDecoded =
    effective !== null &&
    typeof effective.params.password === "string" &&
    effective.params.password.length > 0;
  const summary: SafeConnectionSummary = {
    uriParsed: url !== null,
    outerWhitespacePresent: raw !== trimmed,
    quotedValuePresent: raw.length > 0 && QUOTED_PATTERN.test(raw.trim()),
    helperAccepted: state.optionsAccepted,
    effectiveParsed: effective !== null,
    tlsExplicit: state.tlsExplicit,
    tlsCaLoaded: state.tlsCaLoaded,
    tlsRejectUnauthorized: state.tlsRejectUnauthorized,
    tlsHostnameVerificationPreserved: state.tlsHostnameVerificationPreserved,
    usernameMatches: effective?.params.user === HOSTED_WEB_DIAG_EXPECTED.username,
    hostMatches: effective?.params.host === HOSTED_WEB_DIAG_EXPECTED.host,
    portMatches: effective?.params.port === HOSTED_WEB_DIAG_EXPECTED.port,
    databaseMatches: effective?.params.database === HOSTED_WEB_DIAG_EXPECTED.database,
    sslmodeMatches: sslModes.length === 1 && sslModes[0] === HOSTED_WEB_DIAG_EXPECTED.sslmode,
    unexpectedParametersPresent: otherParameters.length > 0,
    passwordDecoded,
  };
  return { summary, effective };
}

function canonicalEffectiveConnection(effective: EffectiveConnection): string {
  const sslmode = effective.sslModes.length === 1 ? effective.sslModes[0] : null;
  return JSON.stringify({
    user: effective.params.user,
    password: effective.params.password,
    host: effective.params.host,
    port: effective.params.port,
    database: effective.params.database,
    sslmode,
    parameters: effective.otherParameters,
  });
}

function hmacSignature(key: Buffer, label: string, value: string): string {
  return createHmac("sha256", key).update(label).update("\n").update(value).digest("base64url");
}

function decodeBase64Url32(value: string | undefined): Buffer | null {
  const trimmed = value?.trim() ?? "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(trimmed)) return null;
  const decoded = Buffer.from(trimmed, "base64url");
  return decoded.length === 32 ? decoded : null;
}

function signatureMatches(expected: string | undefined, actual: string): boolean {
  const expectedBuffer = decodeBase64Url32(expected);
  const actualBuffer = decodeBase64Url32(actual);
  if (!expectedBuffer || !actualBuffer) return false;
  return timingSafeEqual(expectedBuffer, actualBuffer);
}

export function evaluateLocalHostedConnection(
  connectionString: string,
  expectedPassword: string,
): LocalConnectionDiagnostic {
  const { summary, effective } = safeSummary(connectionString);
  return {
    ...summary,
    passwordMatchesPrompted: effective !== null && effective.params.password === expectedPassword,
  };
}

export function createHostedDiagnosticVerificationMaterial(
  connectionString: string,
): Record<string, string> {
  const { effective } = safeSummary(connectionString);
  if (!effective) throw new Error("Diagnostic connection identity is unavailable");
  const key = randomBytes(32);
  return {
    [HOSTED_WEB_DIAG_ENVIRONMENT.enabled]: "enabled",
    [HOSTED_WEB_DIAG_ENVIRONMENT.key]: key.toString("base64url"),
    [HOSTED_WEB_DIAG_ENVIRONMENT.uriSignature]: hmacSignature(
      key,
      "hsf-com-web-runtime-uri-v1",
      effective.trimmed,
    ),
    [HOSTED_WEB_DIAG_ENVIRONMENT.effectiveSignature]: hmacSignature(
      key,
      "hsf-com-web-effective-connection-v1",
      canonicalEffectiveConnection(effective),
    ),
    [HOSTED_WEB_DIAG_ENVIRONMENT.passwordSignature]: hmacSignature(
      key,
      "hsf-com-web-effective-password-v1",
      effective.params.password,
    ),
  };
}

export function evaluateHostedDiagnosticSecrets(
  connectionString: string,
  values: Record<string, string | undefined>,
): HostedRuntimeDiagnosticInspection {
  const { summary, effective } = safeSummary(connectionString);
  const key = decodeBase64Url32(values[HOSTED_WEB_DIAG_ENVIRONMENT.key]);
  const expectedUriSignature = values[HOSTED_WEB_DIAG_ENVIRONMENT.uriSignature];
  const expectedEffectiveSignature = values[HOSTED_WEB_DIAG_ENVIRONMENT.effectiveSignature];
  const expectedPasswordSignature = values[HOSTED_WEB_DIAG_ENVIRONMENT.passwordSignature];
  const expectedUriSignatureLoaded = decodeBase64Url32(expectedUriSignature) !== null;
  const expectedEffectiveSignatureLoaded = decodeBase64Url32(expectedEffectiveSignature) !== null;
  const expectedPasswordSignatureLoaded = decodeBase64Url32(expectedPasswordSignature) !== null;
  const exactUriSignatureMatches =
    key !== null &&
    effective !== null &&
    signatureMatches(
      expectedUriSignature,
      hmacSignature(key, "hsf-com-web-runtime-uri-v1", effective.trimmed),
    );
  const effectiveSignatureMatches =
    key !== null &&
    effective !== null &&
    signatureMatches(
      expectedEffectiveSignature,
      hmacSignature(
        key,
        "hsf-com-web-effective-connection-v1",
        canonicalEffectiveConnection(effective),
      ),
    );
  const passwordSignatureMatches =
    key !== null &&
    effective !== null &&
    signatureMatches(
      expectedPasswordSignature,
      hmacSignature(key, "hsf-com-web-effective-password-v1", effective.params.password),
    );
  const driverIsolationReady =
    summary.helperAccepted &&
    summary.effectiveParsed &&
    summary.tlsExplicit &&
    summary.usernameMatches &&
    summary.hostMatches &&
    summary.portMatches &&
    summary.databaseMatches &&
    summary.sslmodeMatches &&
    !summary.unexpectedParametersPresent &&
    effectiveSignatureMatches &&
    passwordSignatureMatches;
  return {
    ...summary,
    hmacKeyLoaded: key !== null,
    expectedUriSignatureLoaded,
    expectedEffectiveSignatureLoaded,
    expectedPasswordSignatureLoaded,
    exactUriSignatureMatches,
    effectiveSignatureMatches,
    passwordSignatureMatches,
    driverIsolationReady,
  };
}

type SafeFailure = {
  classification: string;
  sqlstate?: string | undefined;
  causeKind?: string | undefined;
};

function readString(record: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = record?.[key];
  return typeof value === "string" ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function findAdapterCause(error: unknown): Record<string, unknown> | undefined {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null && current !== undefined; depth += 1) {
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

function classifySqlState(
  code: string | undefined,
): { classification: string; sqlstate?: string | undefined } | null {
  if (!code) return null;
  const allowed = SAFE_SQLSTATES.has(code) ? code : undefined;
  if (code === "28P01") return { classification: "authentication_failed", sqlstate: allowed };
  if (code === "28000") return { classification: "access_denied", sqlstate: allowed };
  if (code === "42501") return { classification: "insufficient_privilege", sqlstate: allowed };
  if (code === "42P01") return { classification: "table_not_found", sqlstate: allowed };
  if (code === "42703") return { classification: "column_not_found", sqlstate: allowed };
  if (code === "42883" || code === "3F000") {
    return { classification: "database_object_unavailable", sqlstate: allowed };
  }
  if (code === "3D000") return { classification: "database_not_found", sqlstate: allowed };
  if (code === "53300") return { classification: "too_many_connections", sqlstate: allowed };
  if (code.startsWith("08")) return { classification: "connection_closed", sqlstate: allowed };
  if (allowed) return { classification: "query_failed", sqlstate: allowed };
  return null;
}

function classifyTlsCode(code: string): string {
  if (TLS_EXPIRED_CODES.has(code)) return "tls_certificate_expired";
  if (TLS_HOSTNAME_CODES.has(code)) return "tls_hostname_mismatch";
  return "tls_certificate_untrusted";
}

function safeFailure(error: unknown): SafeFailure {
  const cause = findAdapterCause(error);
  if (cause) {
    const kind = readString(cause, "kind");
    const allowedCauseKind = kind && SAFE_CAUSE_KINDS.has(kind) ? kind : undefined;
    const causeCode = readString(cause, "originalCode") ?? readString(cause, "code");
    if (kind === "AuthenticationFailed") {
      return {
        classification: "authentication_failed",
        ...(allowedCauseKind ? { causeKind: allowedCauseKind } : {}),
      };
    }
    if (kind === "DatabaseAccessDenied") {
      return {
        classification: "access_denied",
        ...(allowedCauseKind ? { causeKind: allowedCauseKind } : {}),
      };
    }
    if (kind === "TlsConnectionError") {
      const text = (readString(cause, "reason") ?? "").toLowerCase();
      const classification =
        text.includes("hostname") || text.includes("altname")
          ? "tls_hostname_mismatch"
          : text.includes("expired") || text.includes("not yet valid")
            ? "tls_certificate_expired"
            : "tls_certificate_untrusted";
      return {
        classification,
        ...(allowedCauseKind ? { causeKind: allowedCauseKind } : {}),
      };
    }
    if (kind === "DatabaseNotReachable") return { classification: "database_unreachable" };
    if (kind === "SocketTimeout") return { classification: "database_timeout" };
    if (kind === "ConnectionClosed") return { classification: "connection_closed" };
    if (kind === "TooManyConnections") return { classification: "too_many_connections" };
    if (kind === "DatabaseDoesNotExist") return { classification: "database_not_found" };
    if (kind === "ColumnNotFound") {
      const mapped = classifySqlState(causeCode ?? "42703");
      return {
        classification: "column_not_found",
        ...(mapped?.sqlstate ? { sqlstate: mapped.sqlstate } : {}),
        ...(allowedCauseKind ? { causeKind: allowedCauseKind } : {}),
      };
    }
    if (kind === "TableDoesNotExist") {
      const mapped = classifySqlState(causeCode ?? "42P01");
      return {
        classification: "table_not_found",
        ...(mapped?.sqlstate ? { sqlstate: mapped.sqlstate } : {}),
        ...(allowedCauseKind ? { causeKind: allowedCauseKind } : {}),
      };
    }
    if (kind === "UnsupportedNativeDataType") {
      return {
        classification: "unsupported_column_type",
        ...(allowedCauseKind ? { causeKind: allowedCauseKind } : {}),
      };
    }
    if (
      kind === "LengthMismatch" ||
      kind === "ValueOutOfRange" ||
      kind === "InvalidInputValue" ||
      kind === "UniqueConstraintViolation" ||
      kind === "NullConstraintViolation" ||
      kind === "ForeignKeyConstraintViolation" ||
      kind === "TransactionWriteConflict" ||
      kind === "DatabaseAlreadyExists"
    ) {
      return {
        classification: "query_failed",
        ...(allowedCauseKind ? { causeKind: allowedCauseKind } : {}),
      };
    }
    if (kind === "postgres") {
      const mapped = classifySqlState(causeCode);
      return {
        ...(mapped ?? { classification: "query_failed" }),
        ...(allowedCauseKind ? { causeKind: allowedCauseKind } : {}),
      };
    }
    if (kind) return { classification: "adapter_error" };
  }
  const top = asRecord(error);
  const topCode = readString(top, "code");
  if (topCode) {
    if (TLS_ERROR_CODES.has(topCode)) {
      return { classification: classifyTlsCode(topCode) };
    }
    if (topCode.startsWith("ERR_SSL") || topCode.startsWith("ERR_TLS")) {
      return { classification: "tls_handshake_failed" };
    }
    if (topCode === "ENOTFOUND" || topCode === "EAI_AGAIN" || topCode === "ECONNREFUSED") {
      return { classification: "database_unreachable" };
    }
    if (topCode === "ETIMEDOUT") return { classification: "database_timeout" };
    if (topCode === "ECONNRESET") return { classification: "connection_closed" };
    if (topCode === "P1000") return { classification: "authentication_failed" };
    if (topCode === "P1001") return { classification: "database_unreachable" };
    if (topCode === "P1002") return { classification: "database_timeout" };
    if (topCode === "P1003") return { classification: "database_not_found" };
    if (topCode === "P1011") return { classification: "tls_handshake_failed" };
    if (topCode === "P1017") return { classification: "connection_closed" };
    const mapped = classifySqlState(topCode);
    if (mapped) return mapped;
  }
  const message =
    error instanceof Error && typeof error.message === "string"
      ? error.message.toLowerCase()
      : (readString(top, "message") ?? "").toLowerCase();
  if (message.includes("password authentication failed")) {
    return { classification: "authentication_failed" };
  }
  if (message.includes("permission denied") || message.includes("insufficient privilege")) {
    return { classification: "insufficient_privilege" };
  }
  if (
    message.includes("self-signed certificate") ||
    message.includes("unable to verify") ||
    message.includes("certificate")
  ) {
    return { classification: "tls_certificate_untrusted" };
  }
  if (message.includes("invalid connection string") || message.includes("invalid url")) {
    return { classification: "configuration_invalid" };
  }
  return { classification: "unclassified" };
}

function isLoginRejection(classification: string): boolean {
  return classification === "authentication_failed" || classification === "access_denied";
}

function isConnectionPhaseFailure(classification: string): boolean {
  return (
    classification.startsWith("tls_") ||
    classification === "database_unreachable" ||
    classification === "database_timeout" ||
    classification === "connection_closed" ||
    classification === "too_many_connections" ||
    classification === "database_not_found" ||
    classification === "configuration_invalid"
  );
}

export type PrismaDiagnosticFailure = SafeFailure & {
  loginRejected: boolean;
  queryFailed: boolean;
  connectionPhase: boolean;
  authenticated: boolean | null;
};

export function classifyPrismaDiagnosticFailure(error: unknown): PrismaDiagnosticFailure {
  const failure = safeFailure(error);
  const loginRejected = isLoginRejection(failure.classification);
  const connectionPhase = isConnectionPhaseFailure(failure.classification);
  const postAuthQueryFailure = POST_AUTH_CLASSIFICATIONS.has(failure.classification);
  return {
    ...failure,
    loginRejected,
    queryFailed: postAuthQueryFailure,
    connectionPhase,
    authenticated: loginRejected || connectionPhase ? false : postAuthQueryFailure ? true : null,
  };
}

async function runPgQuery(
  method: "explicit_fields" | "connection_string",
  config: ConstructorParameters<typeof PgClient>[0],
): Promise<DriverComparisonResult> {
  const client = new PgClient(config);
  let connected = false;
  try {
    await client.connect();
    connected = true;
    const result = await client.query(DIAG_PRISMA_IDENTITY_SQL);
    const row = result.rows[0] as
      { current_user?: unknown; current_database?: unknown } | undefined;
    return {
      diagnostic: "HSF_DB_DIAG_DRIVER",
      method,
      succeeded: true,
      authenticated: true,
      queryExecuted: true,
      loginRejected: false,
      queryFailed: false,
      wrappedByPrisma: false,
      failureStage: "query",
      currentUserMatches: row?.current_user === HOSTED_WEB_DIAG_EXPECTED.role,
      currentDatabaseMatches: row?.current_database === HOSTED_WEB_DIAG_EXPECTED.database,
      rowPresent: null,
      classification: "ok",
    };
  } catch (error) {
    const failure = safeFailure(error);
    const loginRejected = !connected && isLoginRejection(failure.classification);
    return {
      diagnostic: "HSF_DB_DIAG_DRIVER",
      method,
      succeeded: false,
      authenticated: connected,
      queryExecuted: false,
      loginRejected,
      queryFailed: connected,
      wrappedByPrisma: false,
      failureStage: connected ? "query" : "connect",
      currentUserMatches: null,
      currentDatabaseMatches: null,
      rowPresent: null,
      classification: failure.classification,
      ...(failure.sqlstate ? { sqlstate: failure.sqlstate } : {}),
      ...(failure.causeKind ? { causeKind: failure.causeKind } : {}),
    };
  } finally {
    if (connected) {
      await client.end().catch(() => undefined);
    }
  }
}

async function runPrismaQuery(prisma: PrismaClient): Promise<DriverComparisonResult> {
  try {
    const rows =
      await prisma.$queryRawUnsafe<Array<{ current_user?: unknown; current_database?: unknown }>>(
        DIAG_PRISMA_IDENTITY_SQL,
      );
    const row = rows[0];
    return {
      diagnostic: "HSF_DB_DIAG_DRIVER",
      method: "prisma_adapter",
      succeeded: true,
      authenticated: true,
      queryExecuted: true,
      loginRejected: false,
      queryFailed: false,
      wrappedByPrisma: true,
      failureStage: "query",
      currentUserMatches: row?.current_user === HOSTED_WEB_DIAG_EXPECTED.role,
      currentDatabaseMatches: row?.current_database === HOSTED_WEB_DIAG_EXPECTED.database,
      rowPresent: null,
      classification: "ok",
    };
  } catch (error) {
    const failure = classifyPrismaDiagnosticFailure(error);
    return {
      diagnostic: "HSF_DB_DIAG_DRIVER",
      method: "prisma_adapter",
      succeeded: false,
      authenticated: failure.authenticated,
      queryExecuted: false,
      loginRejected: failure.loginRejected,
      queryFailed: failure.queryFailed,
      wrappedByPrisma: true,
      failureStage: failure.connectionPhase ? "connect" : "query",
      currentUserMatches: null,
      currentDatabaseMatches: null,
      rowPresent: null,
      classification: failure.classification,
      ...(failure.sqlstate ? { sqlstate: failure.sqlstate } : {}),
      ...(failure.causeKind ? { causeKind: failure.causeKind } : {}),
    };
  }
}

async function runRosterRead(
  prisma: PrismaClient,
  environment: string,
  role: "web" | "api",
): Promise<DriverComparisonResult> {
  try {
    const readEnrollmentRoster = createComEnrollmentRosterReader(prisma, environment, role);
    const roster = await readEnrollmentRoster();
    return {
      diagnostic: "HSF_DB_DIAG_DRIVER",
      method: "hosted_roster_read",
      succeeded: true,
      authenticated: true,
      queryExecuted: true,
      loginRejected: false,
      queryFailed: false,
      wrappedByPrisma: true,
      failureStage: "query",
      currentUserMatches: null,
      currentDatabaseMatches: null,
      rowPresent: typeof roster === "string" && roster.length > 0,
      classification: "ok",
    };
  } catch (error) {
    const failure = classifyPrismaDiagnosticFailure(error);
    return {
      diagnostic: "HSF_DB_DIAG_DRIVER",
      method: "hosted_roster_read",
      succeeded: false,
      authenticated: failure.authenticated,
      queryExecuted: false,
      loginRejected: failure.loginRejected,
      queryFailed: failure.queryFailed,
      wrappedByPrisma: true,
      failureStage: failure.connectionPhase ? "connect" : "query",
      currentUserMatches: null,
      currentDatabaseMatches: null,
      rowPresent: null,
      classification: failure.classification,
      ...(failure.sqlstate ? { sqlstate: failure.sqlstate } : {}),
      ...(failure.causeKind ? { causeKind: failure.causeKind } : {}),
    };
  }
}

export async function runHostedDatabaseIsolation(
  connectionString: string,
  environment: string,
  role: "web" | "api" = "web",
): Promise<DriverComparisonResult[]> {
  const { effective } = safeSummary(connectionString);
  if (!effective) {
    return [
      {
        diagnostic: "HSF_DB_DIAG_DRIVER",
        method: "explicit_fields",
        succeeded: false,
        authenticated: false,
        queryExecuted: false,
        loginRejected: false,
        queryFailed: false,
        wrappedByPrisma: false,
        failureStage: "configuration",
        currentUserMatches: null,
        currentDatabaseMatches: null,
        rowPresent: null,
        classification: "configuration_invalid",
      },
    ];
  }
  const results: DriverComparisonResult[] = [];
  const explicitConfig = {
    host: effective.params.host,
    port: effective.params.port,
    user: effective.params.user,
    password: effective.params.password,
    database: effective.params.database,
    ssl: effective.options.ssl,
  } as unknown as ConstructorParameters<typeof PgClient>[0];
  results.push(await runPgQuery("explicit_fields", explicitConfig));
  results.push(
    await runPgQuery(
      "connection_string",
      effective.options as unknown as ConstructorParameters<typeof PgClient>[0],
    ),
  );
  const prisma = new PrismaClient({
    adapter: new PrismaPg(createSupabasePostgresOptions(effective.trimmed, { max: 3 })),
  });
  try {
    const prismaResult = await runPrismaQuery(prisma);
    results.push(prismaResult);
    if (!prismaResult.loginRejected && !isConnectionPhaseFailure(prismaResult.classification)) {
      results.push(await runRosterRead(prisma, environment, role));
    }
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
  return results;
}
