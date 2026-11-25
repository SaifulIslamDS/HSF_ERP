import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import {
  comSessionApiPaths,
  createSessionTrust,
  sessionProofHeader,
} from "@hsf/auth/session-trust";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComOrganizationProfile } from "../components/com-organization-profile";
import { comCallbackPath, comProfilePath, createComAccess } from "./com-profile.server";
import { createLocalComWebHandler } from "./local-com-staging.server";
import { createPreviewSessionToken, PREVIEW_ACCESS_COOKIE } from "./preview-access";

vi.mock("server-only", () => ({}));
afterEach(() => vi.unstubAllEnvs());

const config = {
  webOrigin: "https://web.com-test.invalid",
  apiOrigin: "https://api.com-test.invalid",
  supabaseOrigin: "https://auth.com-test.invalid",
  supabasePublishableKey: "sb_publishable_synthetic",
  sessionKey: randomBytes(32),
};
const noStore = "private, no-store, max-age=0";
const profile = {
  synthetic: true,
  name: "Synthetic organization",
  unit: "COM",
  location: "Head Office",
};
const apiPath = "/api/v1/administration/organization-profile";
const action = (path: string, origin = config.webOrigin) =>
  new Request(config.webOrigin + path, { method: "POST", headers: { Origin: origin } });

function mockProvider() {
  return {
    beginGoogle: vi.fn((): Promise<string | null> =>
      Promise.resolve(config.supabaseOrigin + "/auth/v1/authorize"),
    ),
    exchangeCode: vi.fn(() => Promise.resolve(true)),
    verifiedAccessToken: vi.fn((): Promise<string | null> =>
      Promise.resolve("synthetic-verified-token"),
    ),
    signOut: vi.fn(() => Promise.resolve(true)),
  };
}

describe("COM web boundary", () => {
  it("binds OAuth to the configured callback and rejects cross-origin POSTs", async () => {
    const provider = mockProvider();
    const access = createComAccess(config, provider);
    const blocked = await access.startGoogle(action("/auth/com/start", "https://other.invalid"));
    expect(blocked.status).toBe(403);
    expect(provider.beginGoogle).not.toHaveBeenCalled();
    const started = await access.startGoogle(action("/auth/com/start"));
    expect(started.status).toBe(303);
    expect(started.headers.get("cache-control")).toBe(noStore);
    expect(provider.beginGoogle).toHaveBeenCalledWith(config.webOrigin + comCallbackPath);
    provider.beginGoogle.mockResolvedValueOnce("https://other.invalid/auth/v1/authorize");
    expect((await access.startGoogle(action("/auth/com/start"))).status).toBe(503);
    expect((await access.logout(action("/auth/com/logout", "https://other.invalid"))).status).toBe(
      403,
    );
    expect(provider.signOut).not.toHaveBeenCalled();
  });

  it.each([
    "",
    "?code=one&code=two&sb_flow_id=mock_flow_id",
    "?error=access_denied&code=one&sb_flow_id=mock_flow_id",
    "?code=one",
    "?code=one&sb_flow_id=invalid!",
    "?code=one&sb_flow_id=mock_flow_id&sb_flow_id=another_flow",
  ])("rejects invalid callback input %s before exchange", async (query) => {
    const provider = mockProvider();
    const result = await createComAccess(config, provider).completeGoogle(
      new Request(config.webOrigin + comCallbackPath + query),
    );
    expect(result.status).toBe(400);
    expect(result.headers.get("cache-control")).toBe(noStore);
    expect(result.headers.get("referrer-policy")).toBe("no-referrer");
    expect(provider.exchangeCode).not.toHaveBeenCalled();
  });

  it("uses a fixed post-callback destination and rejects a failed exchange", async () => {
    const provider = mockProvider();
    const access = createComAccess(config, provider);
    const callback = new Request(
      config.webOrigin +
        comCallbackPath +
        "?code=one&sb_flow_id=mock_flow_id&next=https://other.invalid",
    );
    const result = await access.completeGoogle(callback);
    expect(result.headers.get("location")).toBe(config.webOrigin + comProfilePath);
    expect(provider.exchangeCode).toHaveBeenCalledWith("one", "mock_flow_id");
    provider.exchangeCode.mockResolvedValueOnce(false);
    const failed = await access.completeGoogle(callback);
    expect(failed.status).toBe(401);
    expect(failed.headers.has("location")).toBe(false);
  });

  it("never calls the profile API when the provider cannot verify a session", async () => {
    const provider = mockProvider();
    provider.verifiedAccessToken.mockResolvedValueOnce(null);
    const fetcher = vi.fn<typeof fetch>();
    const result = await createComAccess(config, provider, fetcher).loadProfile();
    expect(result).toEqual({ state: "signed-out" });
    expect(fetcher).not.toHaveBeenCalled();
    expect(renderToStaticMarkup(createElement(ComOrganizationProfile, { result }))).not.toContain(
      profile.name,
    );
  });

  it.each([
    [401, "signed-out"],
    [403, "denied"],
    [404, "unavailable"],
    [503, "unavailable"],
  ] as const)("does not render data for API status %i", async (status, state) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(profile, { status }));
    const result = await createComAccess(config, mockProvider(), fetcher).loadProfile();
    expect(result).toEqual({ state });
    expect(renderToStaticMarkup(createElement(ComOrganizationProfile, { result }))).not.toContain(
      profile.name,
    );
  });

  it("fails closed on a cacheable or non-synthetic API response", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(profile))
      .mockResolvedValueOnce(
        Response.json({ ...profile, synthetic: false }, { headers: { "Cache-Control": noStore } }),
      );
    const access = createComAccess(config, mockProvider(), fetcher);
    expect(await access.loadProfile()).toEqual({ state: "unavailable" });
    expect(await access.loadProfile()).toEqual({ state: "unavailable" });
  });

  it("calls only the fixed API route and renders the minimal response fields", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json(
          { ...profile, unapproved: "private fixture" },
          { headers: { "Cache-Control": noStore } },
        ),
      );
    const result = await createComAccess(config, mockProvider(), fetcher).loadProfile();
    expect(fetcher.mock.calls[0]?.[0]).toBe(config.apiOrigin + apiPath);
    const options = fetcher.mock.calls[0]?.[1];
    expect(options?.cache).toBe("no-store");
    expect(options?.redirect).toBe("error");
    expect(new Headers(options?.headers).has("x-role")).toBe(false);
    const html = renderToStaticMarkup(createElement(ComOrganizationProfile, { result }));
    expect(html).toContain(profile.name);
    expect(html).not.toContain("private fixture");
    expect(html).not.toContain("synthetic-verified-token");
  });
});

it("isolates local staging from production and rejects reused or hosted origins", () => {
  const fetcher = vi.fn<typeof fetch>();
  expect(() =>
    createLocalComWebHandler({ ...config, apiOrigin: config.webOrigin }, fetcher),
  ).toThrow();
  expect(() =>
    createLocalComWebHandler({ ...config, apiOrigin: "https://example.org" }, fetcher),
  ).toThrow();
  vi.stubEnv("NODE_ENV", "production");
  expect(() => createLocalComWebHandler(config, fetcher)).toThrow(/requires the test environment/);
  expect(fetcher).not.toHaveBeenCalled();
});

it("composes private staging preview, Google PKCE and MFA, explicit activity, refresh and durable logout", async () => {
  const email = "mock-reader@example.invalid";
  vi.stubEnv("HSF_ALLOWED_GOOGLE_EMAILS", email);
  vi.stubEnv("HSF_ERP_ACCESS_GATE_ENABLED", "true");
  vi.stubEnv("HSF_ERP_ACCESS_PIN", "584671");
  vi.stubEnv("HSF_ERP_ACCESS_SECRET", "synthetic-com-preview-signing-secret-only");
  const previewToken = createPreviewSessionToken().token;
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = {
    ...publicKey.export({ format: "jwk" }),
    kid: "com-ssr-test",
    alg: "RS256",
    use: "sig",
  };
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const user = {
    id: "synthetic-subject",
    aud: "authenticated",
    role: "authenticated",
    app_metadata: { provider: "google" },
    user_metadata: {},
    email,
    email_confirmed_at: "2026-11-23T00:00:00Z",
    identities: [
      {
        user_id: "synthetic-subject",
        provider: "google",
        identity_data: { email, email_verified: true },
      },
    ],
    created_at: "2026-11-23T00:00:00Z",
  };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  let sessionId = randomUUID();
  const signedTokens = new Set<string>();
  function issueSession(
    expiresAt: number,
    refreshToken: string,
    assurance = "aal2",
    sid = sessionId,
  ) {
    const tokenBody = [
      encode({ alg: "RS256", kid: jwk.kid, typ: "JWT" }),
      encode({
        iss: config.supabaseOrigin + "/auth/v1",
        aud: "authenticated",
        sub: user.id,
        role: "authenticated",
        is_anonymous: false,
        aal: assurance,
        session_id: sid,
        exp: expiresAt,
        amr: [{ method: "oauth", timestamp: exp - 3600 }],
      }),
    ].join(".");
    const session = {
      access_token:
        tokenBody +
        "." +
        sign("RSA-SHA256", Buffer.from(tokenBody), privateKey).toString("base64url"),
      refresh_token: refreshToken,
      token_type: "bearer",
      expires_in: 3600,
      expires_at: expiresAt,
      user,
    };
    signedTokens.add("Bearer " + session.access_token);
    return session;
  }
  let initial = issueSession(exp, "synthetic-pre-mfa", "aal1");
  const complete = issueSession(exp, "synthetic-refresh");
  const renewed = issueSession(exp + 3600, "synthetic-renewed-refresh");
  let expectedAccessToken = initial.access_token;
  let refreshes = 0;

  const jar = new Map<string, string>();
  const protectedWrites: boolean[] = [];

  const calls: string[] = [];
  let firstChallenge: string | null = null;
  let apiStatus = 200;
  let active = false;
  let erpLogoutFails = false;
  let providerLogoutFails = false;
  let mismatchMfaSession = false;
  const factorId = randomUUID();
  const challengeId = randomUUID();
  const trust = createSessionTrust(config.sessionKey);
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    calls.push(url.origin + url.pathname);
    expect(request.redirect).toBe("error");
    switch (url.origin + url.pathname) {
      case config.supabaseOrigin + "/auth/v1/token": {
        const body = (await request.json()) as {
          auth_code?: string;
          code_verifier?: string;
          refresh_token?: string;
        };
        if (url.searchParams.get("grant_type") === "refresh_token") {
          expect(body.refresh_token === complete.refresh_token).toBe(true);
          expectedAccessToken = renewed.access_token;
          refreshes++;
          return Response.json(renewed);
        }
        const challenge = createHash("sha256")
          .update(body.code_verifier ?? "")
          .digest("base64url");
        expect(body.auth_code === "mock-code" && challenge === firstChallenge).toBe(true);
        return Response.json(initial);
      }
      case config.supabaseOrigin + "/auth/v1/.well-known/jwks.json":
        return Response.json({ keys: [jwk] });
      case config.supabaseOrigin + "/auth/v1/user":
        expect(signedTokens.has(request.headers.get("authorization") ?? "")).toBe(true);
        return Response.json(user);
      case config.supabaseOrigin + "/auth/v1/factors/" + factorId + "/challenge":
        return Response.json({ id: challengeId, type: "totp" });
      case config.supabaseOrigin + "/auth/v1/factors/" + factorId + "/verify": {
        const body = (await request.json()) as { challenge_id?: string; code?: string };
        expect(body.challenge_id === challengeId && body.code === "341277").toBe(true);
        const verified = mismatchMfaSession
          ? issueSession(exp, "synthetic-mismatched-refresh", "aal2", randomUUID())
          : complete;
        return Response.json(verified);
      }
      case config.supabaseOrigin + "/auth/v1/logout":
        expect(active).toBe(false);
        if (providerLogoutFails) return Response.json({}, { status: 503 });
        return new Response(null, { status: 204 });
      case config.apiOrigin + comSessionApiPaths.issue:
      case config.apiOrigin + comSessionApiPaths.activity:
      case config.apiOrigin + comSessionApiPaths.logout: {
        const sessionAction =
          url.pathname === comSessionApiPaths.issue
            ? "issue"
            : url.pathname === comSessionApiPaths.activity
              ? "activity"
              : "logout";
        expect(request.method).toBe("POST");
        expect(request.headers.get("authorization") === "Bearer " + expectedAccessToken).toBe(true);
        expect(
          await trust.verify(
            sessionAction,
            "Bearer " + expectedAccessToken,
            request.headers.get(sessionProofHeader) ?? "",
          ),
        ).toBeTruthy();
        if (sessionAction === "issue") {
          if (apiStatus !== 200 || active) return new Response(null, { status: 403 });
          active = true;
        } else if (sessionAction === "logout") {
          if (erpLogoutFails) return new Response(null, { status: 503 });
          active = false;
        } else {
          expect(active).toBe(true);
        }
        return new Response(null, { status: 204 });
      }
      case config.apiOrigin + apiPath:
        expect(request.headers.get("authorization") === "Bearer " + expectedAccessToken).toBe(true);
        expect(active).toBe(true);
        return Response.json(profile, { status: apiStatus, headers: { "Cache-Control": noStore } });
      default:
        throw new Error("Unexpected mock provider request");
    }
  };
  const handler = createLocalComWebHandler(config, fetcher);
  async function run(request: Request, preview = true) {
    const headers = new Headers(request.headers);
    const cookies = [...jar];
    if (preview) cookies.push([PREVIEW_ACCESS_COOKIE, previewToken]);
    headers.set("cookie", cookies.map(([name, value]) => name + "=" + value).join("; "));
    const response = await handler(new NextRequest(request, { headers }));
    for (const { name, value, ...options } of response.cookies.getAll()) {
      protectedWrites.push(
        options.secure === true && options.httpOnly === true && options.sameSite === "lax",
      );
      if (options.maxAge === 0 || value === "") jar.delete(name);
      else jar.set(name, value);
    }
    expect(response.headers.get("cache-control")).toBe(noStore);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    return response;
  }
  const start = action("/auth/com/start");
  expect((await run(start, false)).status).toBe(401);
  vi.stubEnv("HSF_ALLOWED_GOOGLE_EMAILS", "");
  expect((await run(start)).status).toBe(503);
  vi.stubEnv("HSF_ALLOWED_GOOGLE_EMAILS", email + ",");
  expect((await run(start)).status).toBe(503);
  expect(calls).toHaveLength(0);
  vi.stubEnv("HSF_ALLOWED_GOOGLE_EMAILS", email);
  const started = await run(start);
  expect(started.status).toBe(303);
  const authorize = new URL(started.headers.get("location") ?? "");
  expect(authorize.searchParams.get("provider")).toBe("google");
  expect(authorize.searchParams.get("code_challenge_method")).toBe("s256");
  const returnTo = new URL(authorize.searchParams.get("redirect_to") ?? "");
  expect(returnTo.origin + returnTo.pathname).toBe(config.webOrigin + comCallbackPath);
  expect(returnTo.searchParams.get("sb_flow_id")).toMatch(/^[a-z0-9_-]{8,64}$/i);
  firstChallenge = authorize.searchParams.get("code_challenge");

  // The first callback must retain its own verifier after a second sign-in starts.
  const second = await run(start);
  const secondAuthorize = new URL(second.headers.get("location") ?? "");
  expect(secondAuthorize.searchParams.get("code_challenge")).not.toBe(firstChallenge);
  const unknownFlow = new URL(returnTo);
  unknownFlow.searchParams.set("sb_flow_id", "unknown-test-flow");
  unknownFlow.searchParams.set("code", "mock-code");
  const rejected = new Request(unknownFlow);
  expect((await run(rejected)).status).toBe(401);
  expect(calls).not.toContain(config.supabaseOrigin + "/auth/v1/token");

  returnTo.searchParams.set("code", "mock-code");
  const callback = new Request(returnTo);
  const missingPreview = await run(callback, false);
  expect(missingPreview.status).toBe(401);
  expect(missingPreview.headers.has("location")).toBe(false);
  const exchanged = await run(callback);
  expect(exchanged.status).toBe(202);
  expect((await run(callback)).status).toBe(401);
  const page = new Request(config.webOrigin + comProfilePath);
  const read = () => run(page);
  expect((await read()).status).toBe(401);
  expect(calls).not.toContain(config.apiOrigin + apiPath);
  expect(active).toBe(false);
  const mfa = (origin: string) =>
    new Request(config.webOrigin + "/auth/com/mfa", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ factorId, code: "341277" }),
    });
  expect((await run(mfa("https://other.invalid"))).status).toBe(403);
  mismatchMfaSession = true;
  expect((await run(mfa(config.webOrigin))).status).toBe(401);
  expect(active).toBe(false);
  mismatchMfaSession = false;
  expectedAccessToken = complete.access_token;
  const admitted = await run(mfa(config.webOrigin));
  expect(admitted.status).toBe(303);
  expect(admitted.headers.get("location")).toBe(config.webOrigin + comProfilePath);
  expect((await run(mfa(config.webOrigin))).status).toBe(401);
  expect(calls.filter((call) => call === config.apiOrigin + comSessionApiPaths.issue)).toHaveLength(
    1,
  );
  const html = await read();
  expect(html.status).toBe(200);
  const markup = await html.text();
  expect(markup).toContain(profile.name);
  expect(markup).not.toContain(email);
  expect(markup).not.toContain(initial.access_token);
  expect(markup).not.toContain(complete.access_token);
  expect(markup).not.toContain(sessionId);
  expect(calls).not.toContain(config.apiOrigin + comSessionApiPaths.activity);
  expect((await run(action("/auth/com/activity", "https://other.invalid"))).status).toBe(403);
  expect(calls).not.toContain(config.apiOrigin + comSessionApiPaths.activity);
  expect((await run(action("/auth/com/activity"))).status).toBe(303);
  expect(calls).toContain(config.supabaseOrigin + "/auth/v1/.well-known/jwks.json");
  const clock = vi.spyOn(Date, "now").mockReturnValue((exp + 1) * 1000);
  try {
    const refreshed = await read();
    expect(refreshed.cookies.getAll().length).toBeGreaterThan(0);
    expect(refreshed.headers.get("pragma")).toBe("no-cache");
    expect(refreshed.status).toBe(200);
    // The next request uses the persisted session without spending the refresh token again.
    expect((await read()).status).toBe(200);
    expect(refreshes).toBe(1);
  } finally {
    clock.mockRestore();
  }
  expect(protectedWrites.length).toBeGreaterThan(0);
  expect(protectedWrites.every(Boolean)).toBe(true);
  const logout = action("/auth/com/logout");
  erpLogoutFails = true;
  expect((await run(logout, false)).status).toBe(503);
  expect(calls).not.toContain(config.supabaseOrigin + "/auth/v1/logout");
  expect(active).toBe(true);
  erpLogoutFails = false;
  providerLogoutFails = true;
  expect((await run(logout, false)).status).toBe(303);
  expect(calls).toContain(config.supabaseOrigin + "/auth/v1/logout");
  expect((await read()).status).toBe(401);

  async function freshCallback() {
    sessionId = randomUUID();
    initial = issueSession(exp, "synthetic-refresh");
    expectedAccessToken = initial.access_token;
    const began = await run(start);
    const authorize = new URL(began.headers.get("location") ?? "");
    firstChallenge = authorize.searchParams.get("code_challenge");
    const callback = new URL(authorize.searchParams.get("redirect_to") ?? "");
    callback.searchParams.set("code", "mock-code");
    return run(new Request(callback));
  }

  vi.stubEnv("HSF_ALLOWED_GOOGLE_EMAILS", "other@example.invalid");
  const unapproved = await freshCallback();
  expect(unapproved.status).toBe(401);
  expect(unapproved.headers.has("set-cookie")).toBe(false);
  vi.stubEnv("HSF_ALLOWED_GOOGLE_EMAILS", email);
  apiStatus = 403;
  const unauthorized = await freshCallback();
  expect(unauthorized.status).toBe(403);
  expect(unauthorized.headers.has("set-cookie")).toBe(false);
  expect(unauthorized.headers.has("location")).toBe(false);
  apiStatus = 200;

  expect((await freshCallback()).status).toBe(303);
  vi.stubEnv("HSF_ALLOWED_GOOGLE_EMAILS", "other@example.invalid");
  const beforeRemoval = calls.filter((call) => call === config.apiOrigin + apiPath).length;
  expect((await read()).status).toBe(401);
  expect(calls.filter((call) => call === config.apiOrigin + apiPath)).toHaveLength(beforeRemoval);
});
