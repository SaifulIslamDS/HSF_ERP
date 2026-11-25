import "server-only";
import {
  admitsGoogleUser,
  hasOAuthAuthentication,
  parseGoogleEmailAllowlist,
} from "@hsf/auth/google-admission";
import { providerSession } from "@hsf/auth/session-trust";
import { createServerClient, type CookieMethodsServer } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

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
}

interface ComSessionProvider {
  beginGoogle(callback: string): Promise<string | null>;
  exchangeCode(code: string, flowId: string): Promise<boolean>;
  verifiedAccessToken(): Promise<string | null>;
  signOut(): Promise<boolean>;
}

export type ComProfileResult =
  | { state: "allowed"; name: string; unit: string; location: string }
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
      if (!sameOriginPost(request)) return reject(403);
      try {
        const next = await provider.beginGoogle(web + comCallbackPath);
        if (!next) return reject(503);
        const url = new URL(next);
        if (
          url.origin !== supabase ||
          url.pathname !== "/auth/v1/authorize" ||
          url.username ||
          url.password
        ) {
          return reject(503);
        }
        return redirectTo(url.href);
      } catch {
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

    async loadProfile(): Promise<ComProfileResult> {
      try {
        const token = await provider.verifiedAccessToken();
        if (!token) return { state: "signed-out" };

        const response = await fetcher(api + apiProfilePath, {
          headers: { Authorization: "Bearer " + token, Accept: "application/json" },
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
          body.synthetic !== true ||
          !("name" in body) ||
          typeof body.name !== "string" ||
          !("unit" in body) ||
          typeof body.unit !== "string" ||
          !("location" in body) ||
          typeof body.location !== "string"
        ) {
          return { state: "unavailable" };
        }
        return { state: "allowed", name: body.name, unit: body.unit, location: body.location };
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

  const { auth } = createServerClient(origin, config.supabasePublishableKey, {
    auth: { experimental: { appendPkceFlowIdToRedirects: true } },
    global: {
      fetch: (input, init) =>
        fetcher(input, {
          ...init,
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(5000),
        }),
    },
    cookieOptions: {
      name: comSessionCookie,
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
    },
    cookies: { ...cookies, encode: "tokens-only" },
  });

  async function verifiedSession(token: string, admit: boolean) {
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
    if (!session) return null;
    if (admit) {
      const approved = parseGoogleEmailAllowlist(process.env.HSF_ALLOWED_GOOGLE_EMAILS);
      if (!approved) return null;
      const { data, error } = await auth.getUser(token);
      if (error || !admitsGoogleUser(data.user, claims.sub, approved)) return null;
    }
    return { ...session, issuer: claims.iss, subject: claims.sub, token };
  }

  async function currentSession(admit = true) {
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
      async verifiedAccessToken() {
        const session = await currentSession();
        return session?.assurance === "aal2" ? session.token : null;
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
