import "server-only";
import {
  admitsGoogleUser,
  hasOAuthAuthentication,
  parseGoogleEmailAllowlist,
} from "@hsf/auth/google-admission";
import { providerSession, type CompletionEvidence } from "@hsf/auth/session-trust";
import { synchronizedGoogleRoster, type ReadEnrollmentRoster } from "@hsf/auth/com-integration";
import type { createEs256Verifier } from "@hsf/auth/es256";
import { sessionProofHeader } from "@hsf/auth/session-trust";
import {
  combineChunks,
  createServerClient,
  stringFromBase64URL,
  type CookieMethodsServer,
} from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { classifyProviderStartError, logAuthStartFailure } from "./auth-start-diagnostics.server";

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
    async findTotpFactor() {
      const { data, error } = await auth.mfa.listFactors();
      return error ? null : (data.totp.find((factor) => factor.status === "verified")?.id ?? null);
    },
    async completeMfa(factorId: string, code: string) {
      const { data, error } = await auth.mfa.challengeAndVerify({ factorId, code });
      return error || !data ? null : verifiedSession(data.access_token, true);
    },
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
  response.headers.set("Referrer-Policy", authHeaders["Referrer-Policy"]);
  return response;
}
