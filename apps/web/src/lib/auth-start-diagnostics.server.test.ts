import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GoogleRosterSyncError, synchronizedGoogleRoster } from "@hsf/auth/com-integration";
import {
  classifyAuthStartConfigError,
  classifyDatabaseFailure,
  classifyFlowStoreFailure,
  classifyProviderStartError,
  classifyRosterStageFailure,
  classifyUnexpectedStartFailure,
  logAuthStartFailure,
  logAuthStartDatabaseTls,
  logAuthStartSuccess,
  validateStartCallbackLocation,
} from "./auth-start-diagnostics.server";
import { createComAccess } from "./com-profile.server";
import { createLocalComWebHandler } from "./local-com-staging.server";

vi.mock("server-only", () => ({}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const syntheticEmail = "reader.one@example.invalid";
const syntheticOther = "reader.two@example.invalid";
const canary = "CANARY-secret@example.invalid";
const webOrigin = "https://web.diag-test.invalid";
const apiOrigin = "https://api.diag-test.invalid";
const supabaseOrigin = "https://auth.diag-test.invalid";

function captureLogs() {
  const errors: string[] = [];
  const infos: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  });
  vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => {
    infos.push(args.map(String).join(" "));
  });
  return { errors, infos };
}

function parseLog(line: string) {
  return JSON.parse(line) as {
    diagnostic: string;
    classification: string;
    caLoaded?: boolean;
    rejectUnauthorized?: boolean;
    hostnameVerification?: boolean;
  };
}

function tlsError(reason = "self-signed certificate in certificate chain") {
  return Object.assign(new Error(`Raw query failed for ${canary}`), {
    name: "PrismaClientKnownRequestError",
    code: "P2010",
    meta: {
      driverAdapterError: {
        name: "DriverAdapterError",
        cause: { kind: "TlsConnectionError", reason: `${reason} ${canary}` },
      },
    },
  });
}

function unreachableError() {
  return Object.assign(new Error(`Can't reach database server ${canary}`), {
    name: "PrismaClientKnownRequestError",
    code: "P2010",
    meta: {
      driverAdapterError: {
        name: "DriverAdapterError",
        cause: { kind: "DatabaseNotReachable", host: `secret-host.${canary}`, port: 5432 },
      },
    },
  });
}

function expectSafeLogs(lines: string[], allowed: readonly string[]) {
  for (const line of lines) {
    expect(line).not.toContain(canary);
    expect(line).not.toContain("secret-host");
    expect(line).not.toContain("secret-user");
    expect(line).not.toContain(syntheticEmail);
    const parsed = parseLog(line);
    expect(Object.keys(parsed).sort()).toEqual(
      parsed.diagnostic === "AUTH_START_DB_TLS_READY"
        ? ["caLoaded", "classification", "diagnostic", "hostnameVerification", "rejectUnauthorized"]
        : ["classification", "diagnostic"],
    );
    expect(allowed).toContain(parsed.diagnostic);
  }
}

const allowedDiagnostics = [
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

describe("OAuth start diagnostics", () => {
  it("emits only allowlisted identifiers and classifications", () => {
    const { errors, infos } = captureLogs();
    logAuthStartFailure("AUTH_START_DB_TLS", "tls_certificate_untrusted");
    logAuthStartSuccess();
    expect(parseLog(errors[0] ?? "")).toEqual({
      diagnostic: "AUTH_START_DB_TLS",
      classification: "tls_certificate_untrusted",
    });
    expect(parseLog(infos[0] ?? "")).toEqual({
      diagnostic: "AUTH_START_SUCCESS",
      classification: "ok",
    });
    expectSafeLogs([...errors, ...infos], allowedDiagnostics);
  });

  it("emits boolean-only TLS readiness diagnostics without raw configuration", () => {
    const { infos } = captureLogs();
    logAuthStartDatabaseTls({
      caLoaded: true,
      rejectUnauthorized: true,
      hostnameVerification: true,
    });
    logAuthStartDatabaseTls({
      caLoaded: "CANARY-secret@example.invalid" as unknown as boolean,
      rejectUnauthorized: false,
      hostnameVerification: "https://secret-host.invalid" as unknown as boolean,
    });
    const lines = infos.map(parseLog);
    expect(lines[0]).toEqual({
      diagnostic: "AUTH_START_DB_TLS_READY",
      classification: "ok",
      caLoaded: true,
      rejectUnauthorized: true,
      hostnameVerification: true,
    });
    expect(lines[1]).toEqual({
      diagnostic: "AUTH_START_DB_TLS_READY",
      classification: "ok",
      caLoaded: false,
      rejectUnauthorized: false,
      hostnameVerification: false,
    });
    for (const line of infos) {
      expect(line).not.toContain(canary);
      expect(line).not.toContain("secret-host");
      expect(line).not.toContain("https://");
      expect(line).not.toContain("BEGIN CERTIFICATE");
      const parsed = JSON.parse(line) as Record<string, unknown>;
      expect(Object.keys(parsed).sort()).toEqual([
        "caLoaded",
        "classification",
        "diagnostic",
        "hostnameVerification",
        "rejectUnauthorized",
      ]);
      expect(typeof parsed.caLoaded).toBe("boolean");
      expect(typeof parsed.rejectUnauthorized).toBe("boolean");
      expect(typeof parsed.hostnameVerification).toBe("boolean");
    }
    expectSafeLogs(infos, allowedDiagnostics);
  });

  it("classifies database failures without exposing raw error data", () => {
    const { errors } = captureLogs();
    const cases = [
      [
        tlsError(),
        { diagnostic: "AUTH_START_DB_TLS", classification: "tls_certificate_untrusted" },
      ],
      [
        unreachableError(),
        { diagnostic: "AUTH_START_DB_CONNECT", classification: "database_unreachable" },
      ],
      [
        {
          meta: {
            driverAdapterError: {
              cause: { kind: "AuthenticationFailed", user: "secret-user" },
            },
          },
          message: canary,
        },
        { diagnostic: "AUTH_START_DB_PERMISSION", classification: "authentication_failed" },
      ],
      [
        {
          meta: {
            driverAdapterError: {
              cause: {
                kind: "postgres",
                code: "42501",
                message: `permission denied for ${canary}`,
              },
            },
          },
          message: canary,
        },
        { diagnostic: "AUTH_START_DB_PERMISSION", classification: "insufficient_privilege" },
      ],
      [
        Object.assign(new Error(`self-signed ${canary}`), { code: "SELF_SIGNED_CERT_IN_CHAIN" }),
        { diagnostic: "AUTH_START_DB_TLS", classification: "tls_certificate_untrusted" },
      ],
      [
        Object.assign(new Error(`hostname ${canary}`), { code: "ERR_TLS_CERT_ALTNAME_INVALID" }),
        { diagnostic: "AUTH_START_DB_TLS", classification: "tls_hostname_mismatch" },
      ],
    ] as const;

    for (const [error, expected] of cases) {
      const mapped = classifyDatabaseFailure(error);
      expect(mapped).toEqual(expected);
      logAuthStartFailure(mapped!.diagnostic, mapped!.classification);
    }
    expectSafeLogs(errors, allowedDiagnostics);
  });

  it("classifies roster synchronization reasons without exposing addresses", async () => {
    const failures = [
      [
        () => synchronizedGoogleRoster("not-an-email", () => Promise.resolve(syntheticEmail)),
        { diagnostic: "AUTH_START_ROSTER_PARSE", classification: "local_allowlist_invalid" },
      ],
      [
        () => synchronizedGoogleRoster(syntheticEmail, () => Promise.resolve("not-an-email")),
        { diagnostic: "AUTH_START_ROSTER_PARSE", classification: "database_roster_invalid" },
      ],
      [
        () => synchronizedGoogleRoster(syntheticEmail, () => Promise.resolve(null)),
        { diagnostic: "AUTH_START_ROSTER_READ", classification: "empty_or_unavailable" },
      ],
      [
        () => synchronizedGoogleRoster(syntheticEmail, () => Promise.resolve(syntheticOther)),
        { diagnostic: "AUTH_START_ROSTER_MISMATCH", classification: "set_mismatch" },
      ],
    ] as const;

    const { errors } = captureLogs();
    for (const [run, expected] of failures) {
      let caught: unknown;
      try {
        await run();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(GoogleRosterSyncError);
      expect(classifyRosterStageFailure(caught)).toEqual(expected);
      logAuthStartFailure(expected.diagnostic, expected.classification);
    }
    expect(classifyRosterStageFailure(new Error(`sensitive ${canary}`))).toEqual({
      diagnostic: "AUTH_START_ROSTER_READ",
      classification: "query_failed",
    });
    expectSafeLogs(errors, allowedDiagnostics);
    expect(errors.join("\n")).not.toContain(syntheticOther);
  });

  it("classifies flow, provider and configuration failures safely", () => {
    expect(
      classifyFlowStoreFailure(new Error(`COM flow environment unavailable ${canary}`)),
    ).toEqual({
      diagnostic: "AUTH_START_FLOW_CREATE",
      classification: "environment_binding_rejected",
    });
    expect(classifyFlowStoreFailure(new Error(`permission denied for ${canary}`))).toEqual({
      diagnostic: "AUTH_START_DB_PERMISSION",
      classification: "insufficient_privilege",
    });
    expect(classifyFlowStoreFailure(new Error(`flow expired ${canary}`))).toEqual({
      diagnostic: "AUTH_START_FLOW_CREATE",
      classification: "flow_expired",
    });
    expect(classifyFlowStoreFailure(new Error(`unexpected ${canary}`))).toEqual({
      diagnostic: "AUTH_START_FLOW_CREATE",
      classification: "flow_store_error",
    });
    expect(classifyFlowStoreFailure(tlsError())).toEqual({
      diagnostic: "AUTH_START_DB_TLS",
      classification: "tls_certificate_untrusted",
    });
    expect(classifyProviderStartError(new Error(`invalid url ${canary}`))).toBe(
      "provider_url_invalid",
    );
    expect(classifyProviderStartError(new Error(`unexpected ${canary}`))).toBe(
      "provider_url_error",
    );
    expect(classifyUnexpectedStartFailure(new Error(`unexpected ${canary}`))).toEqual({
      diagnostic: "AUTH_START_UNKNOWN",
      classification: "unclassified",
    });

    expect(
      classifyAuthStartConfigError(new Error("Institutional pilot database is not configured")),
    ).toBe("database_url_missing");
    expect(
      classifyAuthStartConfigError(new Error("Institutional pilot configuration is incomplete")),
    ).toBe("required_variable_missing");
    expect(
      classifyAuthStartConfigError(new Error(`COM requires an explicit HTTPS origin ${canary}`)),
    ).toBe("origin_invalid");
    expect(classifyAuthStartConfigError(new Error("COM origins must be distinct"))).toBe(
      "origins_not_distinct",
    );
    expect(
      classifyAuthStartConfigError(
        new Error(`Hosted COM web requires the production runtime ${canary}`),
      ),
    ).toBe("runtime_configuration_invalid");
  });

  it("validates OAuth callback locations with safe classifications", () => {
    const callback = "https://erp.hsfbd.org/auth/com/callback";
    const redirect = (destination: string) =>
      `https://auth.example.invalid/auth/v1/authorize?redirect_to=${encodeURIComponent(destination)}`;
    expect(validateStartCallbackLocation(null, callback)).toEqual({
      ok: false,
      classification: "provider_redirect_missing",
    });
    expect(validateStartCallbackLocation("not a url", callback)).toEqual({
      ok: false,
      classification: "provider_redirect_parse_failed",
    });
    expect(
      validateStartCallbackLocation(
        "https://auth.example.invalid/auth/v1/authorize?provider=google",
        callback,
      ),
    ).toEqual({ ok: false, classification: "provider_redirect_invalid" });
    expect(validateStartCallbackLocation(redirect("not-a-url"), callback)).toEqual({
      ok: false,
      classification: "provider_redirect_parse_failed",
    });
    expect(
      validateStartCallbackLocation(
        redirect("https://other.example/auth/com/callback?sb_flow_id=abcdefgh"),
        callback,
      ),
    ).toEqual({ ok: false, classification: "callback_destination_mismatch" });
    expect(
      validateStartCallbackLocation(redirect(callback + "?sb_flow_id=abcdefgh&extra=1"), callback),
    ).toEqual({ ok: false, classification: "callback_query_invalid" });
    expect(
      validateStartCallbackLocation(redirect(callback + "?sb_flow_id=bad!"), callback),
    ).toEqual({ ok: false, classification: "flow_id_invalid" });
    expect(
      validateStartCallbackLocation(redirect(callback + "?sb_flow_id=abcdefgh"), callback),
    ).toEqual({ ok: true, flowId: "abcdefgh" });
  });

  it("logs provider URL and origin failures from the web start boundary", async () => {
    const { errors } = captureLogs();
    const config = {
      webOrigin,
      apiOrigin,
      supabaseOrigin,
      supabasePublishableKey: "sb_publishable_synthetic",
    };
    const action = (origin = webOrigin) =>
      new Request(webOrigin + "/auth/com/start", {
        method: "POST",
        headers: { Origin: origin },
      });
    const provider = (begin: () => Promise<string | null>) => ({
      beginGoogle: begin,
      exchangeCode: () => Promise.resolve(false),
      verifiedAccessToken: () => Promise.resolve(null),
      signOut: () => Promise.resolve(false),
    });

    expect(
      (
        await createComAccess(
          config,
          provider(() => Promise.resolve(null)),
        ).startGoogle(action())
      ).status,
    ).toBe(503);
    expect(parseLog(errors.at(-1) ?? "")).toEqual({
      diagnostic: "AUTH_START_PROVIDER_URL",
      classification: "provider_url_unavailable",
    });

    expect(
      (
        await createComAccess(
          config,
          provider(() => Promise.resolve("https://other.invalid/auth/v1/authorize")),
        ).startGoogle(action())
      ).status,
    ).toBe(503);
    expect(parseLog(errors.at(-1) ?? "")).toEqual({
      diagnostic: "AUTH_START_PROVIDER_URL",
      classification: "provider_url_invalid",
    });

    expect(
      (
        await createComAccess(
          config,
          provider(() => Promise.reject(new Error(`provider exception ${canary}`))),
        ).startGoogle(action())
      ).status,
    ).toBe(503);
    expect(parseLog(errors.at(-1) ?? "")).toEqual({
      diagnostic: "AUTH_START_PROVIDER_URL",
      classification: "provider_url_error",
    });

    expect(
      (
        await createComAccess(
          config,
          provider(() => Promise.resolve(null)),
        ).startGoogle(action("https://other.invalid"))
      ).status,
    ).toBe(403);
    expect(parseLog(errors.at(-1) ?? "")).toEqual({
      diagnostic: "AUTH_START_CALLBACK_VALIDATION",
      classification: "request_origin_rejected",
    });
    expectSafeLogs(errors, allowedDiagnostics);
  });
});

describe("OAuth start handler diagnostics", () => {
  function handler(options: {
    readRoster: () => Promise<string | null>;
    createFlow: () => Promise<boolean>;
  }) {
    return createLocalComWebHandler(
      {
        webOrigin,
        apiOrigin,
        supabaseOrigin,
        supabasePublishableKey: "sb_publishable_synthetic",
        sessionKey: randomBytes(32),
        integration: {
          environment: "pilot",
          flowStore: {
            create: options.createFlow,
            consume: () => Promise.resolve(null),
          },
          readEnrollmentRoster: options.readRoster,
        },
      },
      fetch,
    );
  }

  function request() {
    return new NextRequest(new URL("/auth/com/start", webOrigin), {
      method: "POST",
      headers: { origin: webOrigin },
    });
  }

  it("logs every explicit 503 stage and preserves the generic unavailable screen", async () => {
    vi.stubEnv("HSF_ALLOWED_GOOGLE_EMAILS", syntheticEmail);

    for (const [options, expected] of [
      [
        {
          readRoster: () => Promise.reject(tlsError()),
          createFlow: () => Promise.resolve(false),
        },
        { diagnostic: "AUTH_START_DB_TLS", classification: "tls_certificate_untrusted" },
      ],
      [
        {
          readRoster: () => Promise.resolve(null),
          createFlow: () => Promise.resolve(false),
        },
        { diagnostic: "AUTH_START_ROSTER_READ", classification: "empty_or_unavailable" },
      ],
      [
        {
          readRoster: () => Promise.resolve(syntheticOther),
          createFlow: () => Promise.resolve(false),
        },
        { diagnostic: "AUTH_START_ROSTER_MISMATCH", classification: "set_mismatch" },
      ],
      [
        {
          readRoster: () => Promise.resolve(syntheticEmail),
          createFlow: () => Promise.resolve(false),
        },
        { diagnostic: "AUTH_START_FLOW_CREATE", classification: "flow_rejected" },
      ],
      [
        {
          readRoster: () => Promise.resolve(syntheticEmail),
          createFlow: () => Promise.reject(new Error(`boom ${canary}`)),
        },
        { diagnostic: "AUTH_START_FLOW_CREATE", classification: "flow_store_error" },
      ],
      [
        {
          readRoster: () => Promise.resolve(syntheticEmail),
          createFlow: () => Promise.reject(tlsError()),
        },
        { diagnostic: "AUTH_START_DB_TLS", classification: "tls_certificate_untrusted" },
      ],
    ] as const) {
      const { errors } = captureLogs();
      const response = await handler(options)(request());
      expect(response.status).toBe(503);
      expect(await response.text()).toContain("Sign-in is temporarily unavailable");
      expect(parseLog(errors.at(-1) ?? "")).toEqual(expected);
      expectSafeLogs(errors, allowedDiagnostics);
    }
  });

  it("logs AUTH_START_SUCCESS without exposing provider URLs or cookies", async () => {
    vi.stubEnv("HSF_ALLOWED_GOOGLE_EMAILS", syntheticEmail);
    const { errors, infos } = captureLogs();
    const response = await handler({
      readRoster: () => Promise.resolve(syntheticEmail),
      createFlow: () => Promise.resolve(true),
    })(request());
    expect(response.status).toBe(303);
    expect(errors).toHaveLength(0);
    expect(parseLog(infos.at(-1) ?? "")).toEqual({
      diagnostic: "AUTH_START_SUCCESS",
      classification: "ok",
    });
    expect(infos.join("\n")).not.toContain("https://");
    expect(infos.join("\n")).not.toContain("sb_publishable");
    expectSafeLogs(infos, allowedDiagnostics);
  });
});
