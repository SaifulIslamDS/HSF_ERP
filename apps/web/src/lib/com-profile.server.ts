import "server-only";
import {
  admitsGoogleUser,
  hasOAuthAuthentication,
  parseGoogleEmailAllowlist,
} from "@hsf/auth/google-admission";
import {
  providerSession,
  sessionProofHeader,
  uuid,
  type CompletionEvidence,
} from "@hsf/auth/session-trust";
import { synchronizedGoogleRoster, type ReadEnrollmentRoster } from "@hsf/auth/com-integration";
import type { createEs256Verifier } from "@hsf/auth/es256";
import {
  combineChunks,
  createServerClient,
  stringFromBase64URL,
  type CookieMethodsServer,
} from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { classifyProviderStartError, logAuthStartFailure } from "./auth-start-diagnostics.server";
import type {
  AuthMfaEnrollReason,
  AuthMfaFailureClassification,
  AuthMfaRejectionDetails,
} from "./auth-mfa-diagnostics.server";

export const comProfilePath = "/administration/organization-profile";
export const comCallbackPath = "/auth/com/callback";
export const comSessionCookie = "hsf-erp-com-session";
const apiProfilePath = "/api/v1/administration/organization-profile";
const noStore = "private, no-store, max-age=0";
const authHeaders = { "Cache-Control": noStore, "Referrer-Policy": "no-referrer" };
const pkceFlowParameter = "sb_flow_id";

export interface ComStagingConfig {
  readonly webOrigin: string;
  readonly apiOrigin: string;
  readonly supabaseOrigin: string;
  readonly supabasePublishableKey: string;
  readonly environmentTrust?: {
    readonly verify: ReturnType<typeof createEs256Verifier>;
    readonly readEnrollmentRoster: ReadEnrollmentRoster;
    readonly signRead: (bearer: string, completion: CompletionEvidence) => Promise<string>;
    readonly authorizeRefresh: (token: string, completion: CompletionEvidence) => Promise<boolean>;
    readonly cookieName: string;
  };
}

interface ComSessionProvider {
  beginGoogle(callback: string): Promise<string | null>;
  exchangeCode(code: string, flowId: string): Promise<boolean>;
  verifiedAccessToken(completion?: CompletionEvidence): Promise<string | null>;
  signOut(): Promise<boolean>;
}

export type ComProfileResult =
  | { state: "allowed"; name: string; unit: string; location: string; synthetic: boolean }
  | { state: "signed-out" | "denied" | "unavailable" };

function httpsOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" || (value !== url.origin && value !== url.origin + "/")) {
    throw new Error("COM staging configuration requires explicit HTTPS origins");
  }
  return url.origin;
}

function redirectTo(location: string): Response {
  return new Response(null, {
    status: 303,
    headers: { ...authHeaders, Location: location },
  });
}

function reject(status: number): Response {
  return new Response(null, { status, headers: authHeaders });
}

type MfaFailure = {
  readonly classification: AuthMfaFailureClassification;
  readonly unavailable: boolean;
  readonly details?: AuthMfaRejectionDetails;
};

const totpQrPrefix = "data:image/svg+xml;utf-8,";
const maxTotpQrLength = 1_048_576;

function parseSvgAttributes(source: string): Map<string, string> | null {
  const attributes = new Map<string, string>();
  const pattern = /([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let consumed = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    if (source.slice(consumed, match.index).trim() !== "") return null;
    const name = match[1];
    if (!name || attributes.has(name)) return null;
    attributes.set(name, match[2] ?? match[3] ?? "");
    consumed = pattern.lastIndex;
  }
  if (source.slice(consumed).trim() !== "") return null;
  return attributes;
}

function unsafeSvgContent(value: string): boolean {
  return (
    /<!DOCTYPE|<!ENTITY|<!\[CDATA\[/i.test(value) ||
    /<\s*(?:script|foreignObject|iframe|object|embed|image|use|a|style|animate|set)\b/i.test(
      value,
    ) ||
    /(?:^|\s)on[a-z]+\s*=/i.test(value) ||
    /(?:^|[\s:])href\s*=/i.test(value) ||
    /javascript:|data:|url\s*\(|expression\s*\(/i.test(value)
  );
}

function validateQrSvgPayload(payload: string): "valid" | "invalid" | "unsafe" {
  if (!payload || payload.includes("\0")) return "invalid";
  let text = payload.trim();
  if (text.startsWith("<?")) {
    const end = text.indexOf("?>");
    if (end < 0) return "invalid";
    const declaration = text.slice(2, end).trim();
    if (
      !/^xml\s+version\s*=\s*["']1\.0["'](?:\s+encoding\s*=\s*["']utf-8["'])?$/i.test(declaration)
    ) {
      return unsafeSvgContent(declaration) ? "unsafe" : "invalid";
    }
    text = text.slice(end + 2).trimStart();
  }
  while (text.startsWith("<!--")) {
    const end = text.indexOf("-->");
    if (end < 0) return "invalid";
    const comment = text.slice(4, end);
    if (/[<>]/.test(comment) || comment.includes("--")) return "invalid";
    text = text.slice(end + 3).trimStart();
  }
  const rootMatch = /^<svg\b([^>]*)>/.exec(text);
  if (!rootMatch) return unsafeSvgContent(text) ? "unsafe" : "invalid";
  if ((rootMatch[1] ?? "").includes("<")) return "invalid";
  const rootAttributes = parseSvgAttributes(rootMatch[1] ?? "");
  if (!rootAttributes) return "invalid";
  const rootAllowed = new Set([
    "width",
    "height",
    "viewBox",
    "xmlns",
    "xmlns:xlink",
    "version",
    "preserveAspectRatio",
  ]);
  for (const [name, value] of rootAttributes) {
    if (!rootAllowed.has(name)) return unsafeSvgContent(name + "=" + value) ? "unsafe" : "invalid";
    if (name === "xmlns" && value !== "http://www.w3.org/2000/svg") return "unsafe";
    if (name === "xmlns:xlink" && value !== "http://www.w3.org/1999/xlink") return "unsafe";
    if (name === "width" || name === "height") {
      if (!/^\d+(?:\.\d+)?(?:px)?$/.test(value)) return "invalid";
      const size = Number.parseFloat(value);
      if (!Number.isFinite(size) || size <= 0 || size > 4096) return "invalid";
    } else if (name === "viewBox") {
      if (!/^\s*-?\d+(?:\.\d+)?(?:\s+-?\d+(?:\.\d+)?){3}\s*$/.test(value)) return "invalid";
    } else if (name === "version") {
      if (!/^\d+(?:\.\d+)?$/.test(value)) return "invalid";
    } else if (name === "preserveAspectRatio") {
      if (!/^[a-zA-Z0-9\s-]+$/.test(value)) return "invalid";
    }
  }
  if (rootAttributes.get("xmlns") !== "http://www.w3.org/2000/svg") return "invalid";
  const afterRoot = text.slice(rootMatch[0].length);
  const closing = afterRoot.lastIndexOf("</svg>");
  if (closing < 0 || afterRoot.slice(closing + 6).trim() !== "") {
    return unsafeSvgContent(afterRoot) ? "unsafe" : "invalid";
  }
  const body = afterRoot.slice(0, closing);
  const rectAllowed = new Set(["x", "y", "width", "height", "style", "fill", "stroke"]);
  const styleToken = /^(?:fill\s*:\s*(?:black|white|none)|stroke\s*:\s*none)$/i;
  let cursor = 0;
  while (cursor < body.length) {
    while (cursor < body.length && /\s/.test(body[cursor] ?? "")) cursor += 1;
    if (cursor >= body.length) break;
    if (!/<rect(?:\s|\/)/.test(body.slice(cursor, cursor + 6))) {
      return unsafeSvgContent(body.slice(cursor)) ? "unsafe" : "invalid";
    }
    const openEnd = body.indexOf(">", cursor);
    if (openEnd < 0) return "invalid";
    const tag = body.slice(cursor, openEnd + 1);
    const inner = tag.slice(5, -1);
    if (!inner.trimEnd().endsWith("/")) return "invalid";
    const attrText = inner.trimEnd().slice(0, -1).trim();
    if (attrText.includes("<")) return "invalid";
    const attributes = parseSvgAttributes(attrText);
    if (!attributes) return "invalid";
    for (const [name, value] of attributes) {
      if (!rectAllowed.has(name))
        return unsafeSvgContent(name + "=" + value) ? "unsafe" : "invalid";
      if (name === "style") {
        const tokens = value
          .split(";")
          .map((token) => token.trim())
          .filter(Boolean);
        if (tokens.length === 0 || tokens.some((token) => !styleToken.test(token))) {
          return unsafeSvgContent(value) ? "unsafe" : "invalid";
        }
      } else if (name === "fill" || name === "stroke") {
        if (!/^(?:black|white|none)$/i.test(value)) return "unsafe";
      } else {
        if (!/^\d+(?:\.\d+)?(?:px)?$/.test(value)) return "invalid";
        const numeric = Number.parseFloat(value);
        if (!Number.isFinite(numeric) || numeric < 0 || numeric > 4096) return "invalid";
      }
    }
    cursor = openEnd + 1;
  }
  return "valid";
}

function enrollmentValidationFailure(
  classification: AuthMfaFailureClassification,
  reason: AuthMfaEnrollReason,
  details: AuthMfaRejectionDetails,
): { ok: false; failure: MfaFailure } {
  return {
    ok: false,
    failure: {
      classification,
      unavailable: true,
      details: { ...details, reason },
    },
  };
}

export function validateTotpEnrollmentResponse(
  data: unknown,
):
  | { ok: true; factorId: string; qrCode: string; secret: string }
  | { ok: false; failure: MfaFailure } {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return enrollmentValidationFailure("enroll_response_invalid", "response_not_object", {
      factorIdPresent: false,
      factorIdValid: false,
      factorTypeTotp: false,
      totpPresent: false,
      qrCodePresent: false,
      qrCodeFormatValid: false,
      qrCodeSvgValid: false,
      qrCodeSafe: false,
      qrCodeSizeValid: false,
      secretPresent: false,
      secretFormatValid: false,
    });
  }
  const record = data as Record<string, unknown>;
  const factorId = typeof record.id === "string" ? record.id : "";
  const totp =
    record.totp !== null && typeof record.totp === "object" && !Array.isArray(record.totp)
      ? (record.totp as Record<string, unknown>)
      : null;
  const qrCode = typeof totp?.qr_code === "string" ? totp.qr_code : "";
  const secret = typeof totp?.secret === "string" ? totp.secret.trim() : "";
  const qrCodeFormatValid = qrCode.startsWith(totpQrPrefix);
  const qrCodeSizeValid = qrCode.length > 0 && qrCode.length <= maxTotpQrLength;
  const qrSvgStatus =
    qrCodeFormatValid && qrCodeSizeValid
      ? validateQrSvgPayload(qrCode.slice(totpQrPrefix.length))
      : ("invalid" as const);
  const secretFormatValid =
    secret.length >= 16 && secret.length <= 128 && /^[A-Z2-7]+=*$/i.test(secret);
  const details: AuthMfaRejectionDetails = {
    factorIdPresent: factorId.length > 0,
    factorIdValid: uuid.test(factorId),
    factorTypeTotp: record.type === "totp",
    totpPresent: totp !== null,
    qrCodePresent: qrCode.length > 0,
    qrCodeFormatValid,
    qrCodeSizeValid,
    qrCodeSvgValid: qrSvgStatus === "valid",
    qrCodeSafe: qrSvgStatus === "valid",
    secretPresent: secret.length > 0,
    secretFormatValid,
  };
  if (!details.factorIdPresent) {
    return enrollmentValidationFailure("enroll_factor_id_missing", "factor_id_missing", details);
  }
  if (!details.factorIdValid) {
    return enrollmentValidationFailure("enroll_factor_id_invalid", "factor_id_invalid", details);
  }
  if (!details.factorTypeTotp) {
    return enrollmentValidationFailure(
      "enroll_factor_type_invalid",
      "factor_type_not_totp",
      details,
    );
  }
  if (!details.totpPresent) {
    return enrollmentValidationFailure("enroll_totp_missing", "totp_missing", details);
  }
  if (!details.qrCodePresent) {
    return enrollmentValidationFailure("enroll_qr_code_missing", "qr_code_missing", details);
  }
  if (!qrCodeFormatValid) {
    return enrollmentValidationFailure(
      "enroll_qr_code_format_invalid",
      "qr_code_format_invalid",
      details,
    );
  }
  if (!qrCodeSizeValid) {
    return enrollmentValidationFailure("enroll_qr_code_too_large", "qr_code_too_large", details);
  }
  if (qrSvgStatus === "unsafe") {
    return enrollmentValidationFailure("enroll_qr_code_unsafe", "qr_code_unsafe", details);
  }
  if (qrSvgStatus !== "valid") {
    return enrollmentValidationFailure(
      "enroll_qr_code_svg_invalid",
      "qr_code_svg_invalid",
      details,
    );
  }
  if (!details.secretPresent) {
    return enrollmentValidationFailure("enroll_secret_missing", "secret_missing", details);
  }
  if (!secretFormatValid) {
    return enrollmentValidationFailure("enroll_secret_invalid", "secret_invalid", details);
  }
  return { ok: true, factorId, qrCode, secret };
}

function mfaErrorDetails(error: unknown) {
  if (error === null || typeof error !== "object" || Array.isArray(error)) {
    return { code: undefined, status: undefined, name: undefined };
  }
  const record = error as Record<string, unknown>;
  return {
    code:
      typeof record.code === "string"
        ? record.code
        : typeof record.error_code === "string"
          ? record.error_code
          : undefined,
    status: typeof record.status === "number" ? record.status : undefined,
    name: typeof record.name === "string" ? record.name : undefined,
  };
}

function classifyMfaFailure(error: unknown, stage: "factors" | "enroll" | "verify"): MfaFailure {
  const { code, status, name } = mfaErrorDetails(error);
  if (code === "mfa_totp_enroll_not_enabled") {
    return { classification: "totp_enroll_disabled", unavailable: true };
  }
  if (code === "mfa_totp_verify_not_enabled") {
    return { classification: "totp_verify_disabled", unavailable: true };
  }
  if (code === "insufficient_aal") {
    return { classification: "insufficient_aal", unavailable: true };
  }
  if (code === "mfa_factor_name_conflict" || code === "too_many_enrolled_mfa_factors") {
    return { classification: "factor_conflict", unavailable: true };
  }
  if (
    name === "AuthSessionMissingError" ||
    code === "session_not_found" ||
    code === "session_expired" ||
    code === "bad_jwt"
  ) {
    return { classification: "session_missing", unavailable: false };
  }
  if (
    code === "mfa_verification_failed" ||
    code === "mfa_verification_rejected" ||
    code === "mfa_challenge_expired" ||
    code === "mfa_ip_address_mismatch" ||
    code === "mfa_factor_not_found" ||
    code === "webauthn_challenge_expired"
  ) {
    return { classification: "verification_failed", unavailable: false };
  }
  if (code === "over_request_rate_limit" || status === 429) {
    return { classification: "rate_limited", unavailable: true };
  }
  if (status === 403) return { classification: "provider_forbidden", unavailable: true };
  if (status === undefined || status === 0 || status >= 500) {
    return { classification: "provider_error", unavailable: true };
  }
  if (stage === "verify" && (status === 400 || status === 401 || status === 422)) {
    return { classification: "verification_failed", unavailable: false };
  }
  return { classification: "provider_error", unavailable: true };
}

type TotpFactorState =
  | {
      readonly state: "ok";
      readonly verifiedIds: string[];
      readonly unverifiedIds: string[];
    }
  | { readonly state: "failed"; readonly failure: MfaFailure };

type TotpEnrollmentStart =
  | {
      readonly state: "enrolled";
      readonly factorId: string;
      readonly qrCode: string;
      readonly secret: string;
    }
  | { readonly state: "existing" }
  | { readonly state: "pending"; readonly factorId: string }
  | { readonly state: "failed"; readonly failure: MfaFailure };

type TotpRestartResult =
  | { readonly state: "restarted" }
  | { readonly state: "existing" }
  | { readonly state: "failed"; readonly failure: MfaFailure };

type VerifiedComSession = {
  readonly providerSessionId: string;
  readonly assurance: "aal1" | "aal2";
  readonly issuer: string;
  readonly subject: string;
  readonly expiresAt?: number;
  readonly token: string;
};

type MfaCompletion = {
  readonly session: VerifiedComSession | null;
  readonly failure: MfaFailure | null;
};

export function createComAccess(
  config: ComStagingConfig,
  provider: ComSessionProvider,
  fetcher: typeof fetch = fetch,
) {
  const web = httpsOrigin(config.webOrigin);
  const api = httpsOrigin(config.apiOrigin);
  const supabase = httpsOrigin(config.supabaseOrigin);
  const sameOriginPost = (request: Request) =>
    request.method === "POST" &&
    new URL(request.url).origin === web &&
    request.headers.get("origin") === web;

  return {
    async startGoogle(request: Request): Promise<Response> {
      if (!sameOriginPost(request)) {
        logAuthStartFailure("AUTH_START_CALLBACK_VALIDATION", "request_origin_rejected");
        return reject(403);
      }
      try {
        const next = await provider.beginGoogle(web + comCallbackPath);
        if (!next) {
          logAuthStartFailure("AUTH_START_PROVIDER_URL", "provider_url_unavailable");
          return reject(503);
        }
        let url: URL;
        try {
          url = new URL(next);
        } catch {
          logAuthStartFailure("AUTH_START_PROVIDER_URL", "provider_url_invalid");
          return reject(503);
        }
        if (
          url.origin !== supabase ||
          url.pathname !== "/auth/v1/authorize" ||
          url.username ||
          url.password
        ) {
          logAuthStartFailure("AUTH_START_PROVIDER_URL", "provider_url_invalid");
          return reject(503);
        }
        return redirectTo(url.href);
      } catch (error) {
        logAuthStartFailure("AUTH_START_PROVIDER_URL", classifyProviderStartError(error));
        return reject(503);
      }
    },

    async completeGoogle(request: Request): Promise<Response> {
      const url = new URL(request.url);
      const codes = url.searchParams.getAll("code");
      const code = codes[0];
      const flows = url.searchParams.getAll(pkceFlowParameter);
      const flowId = flows[0];
      if (
        request.method !== "GET" ||
        url.origin !== web ||
        url.pathname !== comCallbackPath ||
        url.searchParams.has("error") ||
        codes.length !== 1 ||
        !code ||
        code.length > 1024 ||
        flows.length !== 1 ||
        !flowId ||
        !/^[A-Za-z0-9_-]{8,64}$/.test(flowId)
      ) {
        return reject(400);
      }
      try {
        if (await provider.exchangeCode(code, flowId)) return redirectTo(web + comProfilePath);
      } catch {
        return reject(503);
      }
      return reject(401);
    },

    async logout(request: Request): Promise<Response> {
      if (!sameOriginPost(request)) return reject(403);
      try {
        if (await provider.signOut()) return redirectTo(web + comProfilePath);
      } catch {
        return reject(503);
      }
      return reject(503);
    },

    async loadProfile(completion?: CompletionEvidence): Promise<ComProfileResult> {
      try {
        if (config.environmentTrust && !completion) return { state: "signed-out" };
        const token = await provider.verifiedAccessToken(completion);
        if (!token) return { state: "signed-out" };

        const bearer = "Bearer " + token;
        const headers = new Headers({ Authorization: bearer, Accept: "application/json" });
        if (config.environmentTrust && completion) {
          headers.set(
            sessionProofHeader,
            await config.environmentTrust.signRead(bearer, completion),
          );
        }
        const response = await fetcher(api + apiProfilePath, {
          headers,
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.timeout(5000),
        });
        if (response.status === 401) return { state: "signed-out" };
        if (response.status === 403) return { state: "denied" };
        if (
          response.status !== 200 ||
          response.headers.get("cache-control") !== noStore ||
          !response.headers.get("content-type")?.startsWith("application/json")
        ) {
          return { state: "unavailable" };
        }

        const body: unknown = await response.json();
        if (
          !body ||
          typeof body !== "object" ||
          !("synthetic" in body) ||
          typeof body.synthetic !== "boolean" ||
          !("name" in body) ||
          typeof body.name !== "string" ||
          !("unit" in body) ||
          typeof body.unit !== "string" ||
          !("location" in body) ||
          typeof body.location !== "string"
        ) {
          return { state: "unavailable" };
        }
        return {
          state: "allowed",
          name: body.name,
          unit: body.unit,
          location: body.location,
          synthetic: body.synthetic,
        };
      } catch {
        return { state: "unavailable" };
      }
    },
  };
}

export function createSupabaseComAccess(
  config: ComStagingConfig,
  cookies: Required<Pick<CookieMethodsServer, "getAll" | "setAll">>,
  fetcher: typeof fetch = fetch,
) {
  const origin = httpsOrigin(config.supabaseOrigin);
  if (!config.supabasePublishableKey.startsWith("sb_publishable_")) {
    throw new Error("COM staging requires a Supabase publishable key");
  }
  const trust = config.environmentTrust;
  function providerTokens(value: unknown) {
    return value &&
      typeof value === "object" &&
      "access_token" in value &&
      typeof value.access_token === "string" &&
      value.access_token.length <= 16_384 &&
      "refresh_token" in value &&
      typeof value.refresh_token === "string" &&
      value.refresh_token.length > 0 &&
      value.refresh_token.length <= 2048
      ? { access_token: value.access_token, refresh_token: value.refresh_token }
      : null;
  }

  const { auth } = createServerClient(origin, config.supabasePublishableKey, {
    auth: { experimental: { appendPkceFlowIdToRedirects: true } },
    global: {
      fetch: (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (
          trust &&
          url.pathname === "/auth/v1/token" &&
          url.searchParams.getAll("grant_type").includes("refresh_token")
        ) {
          return Promise.resolve(
            Response.json({ message: "ERP refresh authorization required" }, { status: 403 }),
          );
        }
        return fetcher(input, {
          ...init,
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(5000),
        });
      },
    },
    cookieOptions: {
      name: config.environmentTrust?.cookieName ?? comSessionCookie,
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
    },
    cookies: { ...cookies, encode: "tokens-only" },
  });

  async function legacyClaims(token: string) {
    const verified = await auth.getClaims(token);
    const claims = verified.data?.claims;
    if (
      verified.error ||
      verified.data?.header.alg !== "RS256" ||
      claims?.iss !== origin + "/auth/v1" ||
      claims.aud !== "authenticated" ||
      claims.role !== "authenticated" ||
      claims.is_anonymous !== false ||
      typeof claims.sub !== "string" ||
      !claims.sub ||
      claims.sub !== claims.sub.trim() ||
      !hasOAuthAuthentication(claims.amr)
    ) {
      return null;
    }
    const session = providerSession(claims);
    return session ? { ...session, issuer: claims.iss, subject: claims.sub } : null;
  }

  async function verifiedSession(token: string, admit: boolean) {
    const trust = config.environmentTrust;
    const session = trust ? await trust.verify("Bearer " + token) : await legacyClaims(token);
    if (!session) return null;
    if (admit) {
      const approved = trust
        ? await synchronizedGoogleRoster(
            process.env.HSF_ALLOWED_GOOGLE_EMAILS,
            trust.readEnrollmentRoster,
          )
        : parseGoogleEmailAllowlist(process.env.HSF_ALLOWED_GOOGLE_EMAILS);
      if (!approved) return null;
      const { data, error } = await auth.getUser(token);
      if (error || !admitsGoogleUser(data.user, session.subject, approved)) return null;
    }
    return { ...session, token };
  }

  async function readProviderTokens() {
    if (trust) {
      const stored = new Map(
        ((await cookies.getAll()) ?? []).map(({ name, value }) => [name, value]),
      );
      const cookie = await combineChunks(trust.cookieName, (key) => stored.get(key) ?? null);
      if (!cookie?.startsWith("base64-") || cookie.length > 32_768) return null;
      try {
        // Read the token only. Identity and expiry come from the verified JWT.
        return providerTokens(JSON.parse(stringFromBase64URL(cookie.slice(7))));
      } catch {
        return null;
      }
    }
    return null;
  }

  async function currentSession(admit = true) {
    if (trust) {
      const tokens = await readProviderTokens();
      return tokens ? verifiedSession(tokens.access_token, admit) : null;
    }
    const { data, error } = await auth.getSession();
    return error || !data.session ? null : verifiedSession(data.session.access_token, admit);
  }

  async function listTotpFactors(): Promise<TotpFactorState> {
    const { data, error } = await auth.mfa.listFactors();
    if (error || !data) {
      return { state: "failed", failure: classifyMfaFailure(error, "factors") };
    }
    const all = data.all ?? [];
    const totp = all.filter((factor) => factor.factor_type === "totp");
    return {
      state: "ok",
      verifiedIds: totp.filter((factor) => factor.status === "verified").map((factor) => factor.id),
      unverifiedIds: totp
        .filter((factor) => factor.status === "unverified")
        .map((factor) => factor.id),
    };
  }

  async function beginTotpEnrollment(): Promise<TotpEnrollmentStart> {
    const factors = await listTotpFactors();
    if (factors.state === "failed") return factors;
    if (factors.verifiedIds.length > 0) return { state: "existing" };
    const pending = factors.unverifiedIds[0];
    if (pending) return { state: "pending", factorId: pending };
    const { data, error } = await auth.mfa.enroll({
      factorType: "totp",
      issuer: "HSF ERP",
    });
    if (error || !data) {
      return { state: "failed", failure: classifyMfaFailure(error, "enroll") };
    }
    const validated = validateTotpEnrollmentResponse(data);
    if (!validated.ok) {
      return { state: "failed", failure: validated.failure };
    }
    const after = await listTotpFactors();
    if (after.state === "failed") {
      await auth.mfa.unenroll({ factorId: validated.factorId });
      return {
        state: "failed",
        failure: {
          ...after.failure,
          details: {
            ...(after.failure.details ?? {}),
            reason: "post_enroll_factor_refresh_failed",
          },
        },
      };
    }
    if (after.verifiedIds.length > 0) {
      // A concurrent verification completed. Never expose a new factor to an
      // already verified account and never remove the verified factor.
      await auth.mfa.unenroll({ factorId: validated.factorId });
      return { state: "existing" };
    }
    return { state: "enrolled", ...validated };
  }

  async function restartTotpEnrollment(factorId: string | null): Promise<TotpRestartResult> {
    const factors = await listTotpFactors();
    if (factors.state === "failed") return factors;
    if (factors.verifiedIds.length > 0) return { state: "existing" };
    const targets = factorId
      ? factors.unverifiedIds.filter((candidate) => candidate === factorId)
      : factors.unverifiedIds;
    for (const target of targets) {
      const fresh = await listTotpFactors();
      if (fresh.state === "failed") return fresh;
      if (fresh.verifiedIds.length > 0) return { state: "existing" };
      if (!fresh.unverifiedIds.includes(target)) continue;
      const { error } = await auth.mfa.unenroll({ factorId: target });
      if (error && mfaErrorDetails(error).code !== "mfa_factor_not_found") {
        return { state: "failed", failure: classifyMfaFailure(error, "enroll") };
      }
    }
    return { state: "restarted" };
  }

  async function completeMfa(factorId: string, code: string): Promise<MfaCompletion> {
    try {
      const { data, error } = await auth.mfa.challengeAndVerify({ factorId, code });
      if (error || !data) {
        return { session: null, failure: classifyMfaFailure(error, "verify") };
      }
      const session = await verifiedSession(data.access_token, true);
      return {
        session,
        failure: session ? null : { classification: "verification_failed", unavailable: false },
      };
    } catch (error) {
      return { session: null, failure: classifyMfaFailure(error, "verify") };
    }
  }

  let exchanged: Awaited<ReturnType<typeof verifiedSession>> = null;
  const access = createComAccess(
    config,
    {
      async beginGoogle(callback) {
        const { data, error } = await auth.signInWithOAuth({
          provider: "google",
          options: { redirectTo: callback, skipBrowserRedirect: true },
        });
        return error ? null : data.url;
      },
      async exchangeCode(code, flowId) {
        const { data, error } = await auth.exchangeCodeForSession(code, { flowId });
        if (error || !data.session) return false;
        exchanged = await verifiedSession(data.session.access_token, true);
        if (exchanged) return true;
        await auth.signOut({ scope: "local" });
        return false;
      },
      async verifiedAccessToken(completion) {
        const session = await currentSession();
        if (session?.assurance !== "aal2") return null;
        if (
          !trust ||
          !("expiresAt" in session) ||
          typeof session.expiresAt !== "number" ||
          session.expiresAt - Date.now() >= 90_000
        )
          return session.token;
        if (!completion || !(await trust.authorizeRefresh(session.token, completion))) return null;
        const stored = await readProviderTokens();
        if (!stored || stored.access_token !== session.token) return null;
        const refresh = await fetcher(origin + "/auth/v1/token?grant_type=refresh_token", {
          method: "POST",
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.timeout(5000),
          headers: { apikey: config.supabasePublishableKey, "Content-Type": "application/json" },
          body: JSON.stringify({ refresh_token: stored.refresh_token }),
        });
        if (!refresh.ok) return null;
        const rotated = providerTokens(await refresh.json());
        if (!rotated) return null;
        const fresh = await verifiedSession(rotated.access_token, true);
        if (
          fresh?.assurance !== "aal2" ||
          fresh.issuer !== session.issuer ||
          fresh.subject !== session.subject ||
          fresh.providerSessionId !== session.providerSessionId
        )
          return null;
        const { error } = await auth.setSession(rotated);
        return error ? null : fresh.token;
      },
      async signOut() {
        const { error } = await auth.signOut({ scope: "local" });
        return !error;
      },
    },
    fetcher,
  );
  return {
    ...access,
    currentSession,
    exchangedSession: () => exchanged,
    listTotpFactors,
    beginTotpEnrollment,
    restartTotpEnrollment,
    completeMfa,
  };
}

export async function withNextComRequest(
  config: ComStagingConfig,
  request: NextRequest,
  handle: (access: ReturnType<typeof createSupabaseComAccess>) => Promise<Response>,
  fetcher: typeof fetch = fetch,
): Promise<NextResponse> {
  type CookieWrite = Parameters<NonNullable<CookieMethodsServer["setAll"]>>[0][number];
  const jar = new Map(request.cookies.getAll().map(({ name, value }) => [name, value]));
  const writes = new Map<string, CookieWrite>();
  const sdkHeaders = new Headers();
  const access = createSupabaseComAccess(
    config,
    {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll(batch, headers) {
        for (const cookie of batch) {
          writes.set(cookie.name, cookie);
          if (cookie.options.maxAge === 0) jar.delete(cookie.name);
          else jar.set(cookie.name, cookie.value);
        }
        for (const [name, value] of Object.entries(headers)) sdkHeaders.set(name, value);
      },
    },
    fetcher,
  );
  const handled = await handle(access);
  const response = new NextResponse(handled.body, {
    status: handled.status,
    headers: handled.headers,
  });
  for (const { name, value, options } of writes.values())
    response.cookies.set(name, value, options);
  for (const name of ["Expires", "Pragma"]) {
    const value = sdkHeaders.get(name);
    if (value !== null) response.headers.set(name, value);
  }
  response.headers.set("Cache-Control", noStore);
  response.headers.set(
    "Referrer-Policy",
    handled.headers.get("Referrer-Policy") === "same-origin"
      ? "same-origin"
      : authHeaders["Referrer-Policy"],
  );
  return response;
}
