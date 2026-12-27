import { describe, expect, it } from "vitest";
import {
  DIAG_PRISMA_IDENTITY_SQL,
  HOSTED_WEB_DIAG_ENVIRONMENT,
  HOSTED_WEB_DIAG_EXPECTED,
  classifyPrismaDiagnosticFailure,
  createHostedDiagnosticVerificationMaterial,
  evaluateHostedDiagnosticSecrets,
  evaluateLocalHostedConnection,
} from "./postgres-diagnostics.js";

const secretPassword = "p/ss@100%\"'()*+,";

function uriFor(password = secretPassword, username: string = HOSTED_WEB_DIAG_EXPECTED.username) {
  return (
    "postgresql://" +
    username +
    ":" +
    encodeURIComponent(password) +
    "@" +
    HOSTED_WEB_DIAG_EXPECTED.host +
    ":" +
    HOSTED_WEB_DIAG_EXPECTED.port +
    "/" +
    HOSTED_WEB_DIAG_EXPECTED.database +
    "?sslmode=" +
    HOSTED_WEB_DIAG_EXPECTED.sslmode
  );
}

function safeStringified(value: unknown) {
  return JSON.stringify(value);
}

describe("temporary hosted database authentication diagnostics", () => {
  it("uses explicit text casts and calls current_database as a function", () => {
    expect(DIAG_PRISMA_IDENTITY_SQL).toBe(
      "SELECT current_user::text AS current_user, current_database()::text AS current_database",
    );
    expect(DIAG_PRISMA_IDENTITY_SQL).toContain("current_database()::text");
    expect(DIAG_PRISMA_IDENTITY_SQL).not.toContain("current_database::text");
  });

  it("classifies Prisma column, adapter, unsupported-type and auth failures safely", () => {
    const prismaError = (cause: Record<string, unknown>) => ({
      name: "PrismaClientKnownRequestError",
      code: "P2010",
      message: "Raw query failed with hidden text",
      meta: { driverAdapterError: { name: "DriverAdapterError", cause } },
    });

    const column = classifyPrismaDiagnosticFailure(
      prismaError({
        kind: "ColumnNotFound",
        originalCode: "42703",
        originalMessage: "column hidden_column does not exist",
        column: "hidden_column",
      }),
    );
    expect(column).toMatchObject({
      classification: "column_not_found",
      sqlstate: "42703",
      causeKind: "ColumnNotFound",
      loginRejected: false,
      queryFailed: true,
      connectionPhase: false,
      authenticated: true,
    });
    const columnText = safeStringified(column);
    expect(columnText).not.toContain("hidden_column");
    expect(columnText).not.toContain("Raw query failed");

    const unsupported = classifyPrismaDiagnosticFailure(
      prismaError({
        kind: "UnsupportedNativeDataType",
        originalCode: "N/A",
        originalMessage: "Unsupported column type hidden_type",
        type: "hidden_type",
      }),
    );
    expect(unsupported).toMatchObject({
      classification: "unsupported_column_type",
      causeKind: "UnsupportedNativeDataType",
      loginRejected: false,
      queryFailed: true,
      authenticated: true,
    });
    expect(safeStringified(unsupported)).not.toContain("hidden_type");

    const auth = classifyPrismaDiagnosticFailure(
      prismaError({
        kind: "AuthenticationFailed",
        originalMessage: "password authentication failed for hidden-user",
      }),
    );
    expect(auth).toMatchObject({
      classification: "authentication_failed",
      causeKind: "AuthenticationFailed",
      loginRejected: true,
      queryFailed: false,
      connectionPhase: false,
      authenticated: false,
    });
    expect(safeStringified(auth)).not.toContain("hidden-user");

    const unknownAdapter = classifyPrismaDiagnosticFailure(
      prismaError({
        kind: "SomeNewAdapterFailure",
        originalMessage: "hidden adapter message",
      }),
    );
    expect(unknownAdapter).toMatchObject({
      classification: "adapter_error",
      loginRejected: false,
      queryFailed: false,
      connectionPhase: false,
      authenticated: null,
    });
    expect(unknownAdapter.causeKind).toBeUndefined();
    expect(safeStringified(unknownAdapter)).not.toContain("SomeNewAdapterFailure");
    expect(safeStringified(unknownAdapter)).not.toContain("hidden adapter message");

    const sqlState = classifyPrismaDiagnosticFailure(
      prismaError({
        kind: "postgres",
        code: "42501",
        message: "permission denied for hidden_table",
      }),
    );
    expect(sqlState).toMatchObject({
      classification: "insufficient_privilege",
      sqlstate: "42501",
      causeKind: "postgres",
      queryFailed: true,
      authenticated: true,
    });

    const table = classifyPrismaDiagnosticFailure(
      prismaError({ kind: "TableDoesNotExist", originalCode: "42P01" }),
    );
    expect(table).toMatchObject({
      classification: "table_not_found",
      sqlstate: "42P01",
      causeKind: "TableDoesNotExist",
      queryFailed: true,
      authenticated: true,
    });
  });

  it("confirms local parsing and exact credential decoding without exposing values", () => {
    const summary = evaluateLocalHostedConnection(uriFor(), secretPassword);
    expect(summary).toEqual({
      uriParsed: true,
      outerWhitespacePresent: false,
      quotedValuePresent: false,
      helperAccepted: true,
      effectiveParsed: true,
      tlsExplicit: true,
      tlsCaLoaded: true,
      tlsRejectUnauthorized: true,
      tlsHostnameVerificationPreserved: true,
      usernameMatches: true,
      hostMatches: true,
      portMatches: true,
      databaseMatches: true,
      sslmodeMatches: true,
      unexpectedParametersPresent: false,
      passwordDecoded: true,
      passwordMatchesPrompted: true,
    });
    expect(
      evaluateLocalHostedConnection(uriFor(), secretPassword + "-wrong").passwordMatchesPrompted,
    ).toBe(false);
    const serialized = safeStringified(summary);
    expect(serialized).not.toContain(secretPassword);
    expect(serialized).not.toContain(encodeURIComponent(secretPassword));
    expect(serialized).not.toContain(HOSTED_WEB_DIAG_EXPECTED.host);
    for (const value of Object.values(summary)) expect(typeof value).toBe("boolean");
  });

  it("verifies the runtime URI and effective credentials with HMAC comparisons only", () => {
    const uri = uriFor();
    const material = createHostedDiagnosticVerificationMaterial(uri);
    expect(Object.keys(material).sort()).toEqual(
      [
        HOSTED_WEB_DIAG_ENVIRONMENT.enabled,
        HOSTED_WEB_DIAG_ENVIRONMENT.key,
        HOSTED_WEB_DIAG_ENVIRONMENT.uriSignature,
        HOSTED_WEB_DIAG_ENVIRONMENT.effectiveSignature,
        HOSTED_WEB_DIAG_ENVIRONMENT.passwordSignature,
      ].sort(),
    );
    const inspection = evaluateHostedDiagnosticSecrets(uri, material);
    expect(inspection).toMatchObject({
      helperAccepted: true,
      effectiveParsed: true,
      tlsExplicit: true,
      usernameMatches: true,
      hostMatches: true,
      portMatches: true,
      databaseMatches: true,
      sslmodeMatches: true,
      unexpectedParametersPresent: false,
      passwordDecoded: true,
      hmacKeyLoaded: true,
      expectedUriSignatureLoaded: true,
      expectedEffectiveSignatureLoaded: true,
      expectedPasswordSignatureLoaded: true,
      exactUriSignatureMatches: true,
      effectiveSignatureMatches: true,
      passwordSignatureMatches: true,
      driverIsolationReady: true,
    });
    for (const value of Object.values(inspection)) expect(typeof value).toBe("boolean");
    const serialized = safeStringified(inspection);
    expect(serialized).not.toContain(secretPassword);
    expect(serialized).not.toContain(encodeURIComponent(secretPassword));
    expect(serialized).not.toContain(material[HOSTED_WEB_DIAG_ENVIRONMENT.key]!);
    expect(serialized).not.toContain(material[HOSTED_WEB_DIAG_ENVIRONMENT.uriSignature]!);
    expect(serialized).not.toContain(material[HOSTED_WEB_DIAG_ENVIRONMENT.effectiveSignature]!);
    expect(serialized).not.toContain(material[HOSTED_WEB_DIAG_ENVIRONMENT.passwordSignature]!);
  });

  it("detects a changed effective password or wrong role without leaking either value", () => {
    const material = createHostedDiagnosticVerificationMaterial(uriFor());
    const wrongPassword = evaluateHostedDiagnosticSecrets(uriFor("different-password"), material);
    expect(wrongPassword.usernameMatches).toBe(true);
    expect(wrongPassword.hostMatches).toBe(true);
    expect(wrongPassword.passwordDecoded).toBe(true);
    expect(wrongPassword.passwordSignatureMatches).toBe(false);
    expect(wrongPassword.effectiveSignatureMatches).toBe(false);
    expect(wrongPassword.driverIsolationReady).toBe(false);
    expect(safeStringified(wrongPassword)).not.toContain("different-password");
    expect(safeStringified(wrongPassword)).not.toContain(secretPassword);

    const wrongRole = evaluateHostedDiagnosticSecrets(
      uriFor(secretPassword, "hsf_com_pilot_api.pphowjtlaoojobpnnjit"),
      material,
    );
    expect(wrongRole.usernameMatches).toBe(false);
    expect(wrongRole.hostMatches).toBe(true);
    expect(wrongRole.effectiveSignatureMatches).toBe(false);
    expect(wrongRole.driverIsolationReady).toBe(false);
    expect(safeStringified(wrongRole)).not.toContain("hsf_com_pilot_api");
  });

  it("separates raw URI differences from effective credential equivalence", () => {
    const material = createHostedDiagnosticVerificationMaterial(uriFor());
    const encoded = uriFor();
    const lowercaseEncoding = encoded.replace(
      encodeURIComponent(secretPassword),
      encodeURIComponent(secretPassword).toLowerCase(),
    );
    expect(lowercaseEncoding).not.toBe(encoded);
    const inspection = evaluateHostedDiagnosticSecrets(lowercaseEncoding, material);
    expect(inspection.effectiveSignatureMatches).toBe(true);
    expect(inspection.passwordSignatureMatches).toBe(true);
    expect(inspection.exactUriSignatureMatches).toBe(false);
    expect(inspection.driverIsolationReady).toBe(true);
  });

  it("fails closed when verification configuration is absent or malformed", () => {
    const empty = evaluateHostedDiagnosticSecrets(uriFor(), {});
    expect(empty.hmacKeyLoaded).toBe(false);
    expect(empty.expectedUriSignatureLoaded).toBe(false);
    expect(empty.effectiveSignatureMatches).toBe(false);
    expect(empty.driverIsolationReady).toBe(false);

    const malformed = evaluateHostedDiagnosticSecrets(uriFor(), {
      [HOSTED_WEB_DIAG_ENVIRONMENT.key]: "not-a-key",
      [HOSTED_WEB_DIAG_ENVIRONMENT.uriSignature]: "not-a-signature",
      [HOSTED_WEB_DIAG_ENVIRONMENT.effectiveSignature]: "not-a-signature",
      [HOSTED_WEB_DIAG_ENVIRONMENT.passwordSignature]: "not-a-signature",
    });
    expect(malformed.hmacKeyLoaded).toBe(false);
    expect(malformed.driverIsolationReady).toBe(false);
  });
});
