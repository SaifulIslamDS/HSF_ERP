import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ComOrganizationProfile } from "../components/com-organization-profile";
import {
  comCallbackPath,
  comProfilePath,
  createComAccess,
  withNextComRequest,
} from "./com-profile.server";

vi.mock("server-only", () => ({}));

const config = {
  webOrigin: "https://web.com-test.invalid",
  apiOrigin: "https://api.com-test.invalid",
  supabaseOrigin: "https://auth.com-test.invalid",
  supabasePublishableKey: "sb_publishable_synthetic",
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

it("exercises the Supabase SSR SDK through mocked PKCE, JWKS, refresh and logout", async () => {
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
    created_at: "2026-11-23T00:00:00Z",
  };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  function issueSession(expiresAt: number, refreshToken: string) {
    const tokenBody = [
      encode({ alg: "RS256", kid: jwk.kid, typ: "JWT" }),
      encode({
        iss: config.supabaseOrigin + "/auth/v1",
        aud: "authenticated",
        sub: user.id,
        role: "authenticated",
        is_anonymous: false,
        exp: expiresAt,
      }),
    ].join(".");
    return {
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
  }
  const initial = issueSession(exp, "synthetic-refresh");
  const renewed = issueSession(exp + 3600, "synthetic-renewed-refresh");
  let expectedAccessToken = initial.access_token;
  let refreshes = 0;

  const jar = new Map<string, string>();
  const protectedWrites: boolean[] = [];

  const calls: string[] = [];
  let firstChallenge: string | null = null;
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
          expect(body.refresh_token === initial.refresh_token).toBe(true);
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
      case config.supabaseOrigin + "/auth/v1/logout":
        return new Response(null, { status: 204 });
      case config.apiOrigin + apiPath:
        expect(request.headers.get("authorization") === "Bearer " + expectedAccessToken).toBe(true);
        return Response.json(profile, { headers: { "Cache-Control": noStore } });
      default:
        throw new Error("Unexpected mock provider request");
    }
  };
  async function run(request: Request, handler: Parameters<typeof withNextComRequest>[2]) {
    const headers = new Headers(request.headers);
    headers.set("cookie", [...jar].map(([name, value]) => name + "=" + value).join("; "));
    const response = await withNextComRequest(
      config,
      new NextRequest(request, { headers }),
      handler,
      fetcher,
    );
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
  const started = await run(start, (access) => access.startGoogle(start));
  expect(started.status).toBe(303);
  const authorize = new URL(started.headers.get("location") ?? "");
  expect(authorize.searchParams.get("provider")).toBe("google");
  expect(authorize.searchParams.get("code_challenge_method")).toBe("s256");
  const returnTo = new URL(authorize.searchParams.get("redirect_to") ?? "");
  expect(returnTo.origin + returnTo.pathname).toBe(config.webOrigin + comCallbackPath);
  expect(returnTo.searchParams.get("sb_flow_id")).toMatch(/^[a-z0-9_-]{8,64}$/i);
  firstChallenge = authorize.searchParams.get("code_challenge");

  // The first callback must retain its own verifier after a second sign-in starts.
  const second = await run(start, (access) => access.startGoogle(start));
  const secondAuthorize = new URL(second.headers.get("location") ?? "");
  expect(secondAuthorize.searchParams.get("code_challenge")).not.toBe(firstChallenge);
  const unknownFlow = new URL(returnTo);
  unknownFlow.searchParams.set("sb_flow_id", "unknown-test-flow");
  unknownFlow.searchParams.set("code", "mock-code");
  const rejected = new Request(unknownFlow);
  expect((await run(rejected, (access) => access.completeGoogle(rejected))).status).toBe(401);
  expect(calls).not.toContain(config.supabaseOrigin + "/auth/v1/token");

  returnTo.searchParams.set("code", "mock-code");
  const callback = new Request(returnTo);
  const exchanged = await run(callback, (access) => access.completeGoogle(callback));
  expect(exchanged.status).toBe(303);
  expect(exchanged.headers.get("location")).toBe(config.webOrigin + comProfilePath);
  const page = new Request(config.webOrigin + comProfilePath);
  const read = () => run(page, async (access) => Response.json(await access.loadProfile()));
  expect(await (await read()).json()).toMatchObject({ state: "allowed" });
  expect(calls).toContain(config.supabaseOrigin + "/auth/v1/.well-known/jwks.json");
  const clock = vi.spyOn(Date, "now").mockReturnValue((exp + 1) * 1000);
  try {
    const refreshed = await read();
    expect(refreshed.cookies.getAll().length).toBeGreaterThan(0);
    expect(refreshed.headers.get("pragma")).toBe("no-cache");
    expect(await refreshed.json()).toMatchObject({ state: "allowed" });
    // The next request uses the persisted session without spending the refresh token again.
    expect(await (await read()).json()).toMatchObject({ state: "allowed" });
    expect(refreshes).toBe(1);
  } finally {
    clock.mockRestore();
  }
  expect(protectedWrites.length).toBeGreaterThan(0);
  expect(protectedWrites.every(Boolean)).toBe(true);
  const logout = action("/auth/com/logout");
  expect((await run(logout, (access) => access.logout(logout))).status).toBe(303);
  expect(calls).toContain(config.supabaseOrigin + "/auth/v1/logout");
  expect(await (await read()).json()).toEqual({ state: "signed-out" });
});
