import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { NextRequest, type NextResponse } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { comEnvironment, type ComFlow, type ComFlowStore } from "@hsf/auth/com-integration";
import {
  comSessionApiPaths,
  createSessionTrust,
  sessionExpiryHeader,
  sessionProofHeader,
} from "@hsf/auth/session-trust";
import { createLocalComWebHandler } from "./local-com-staging.server";
import { renderErpEntry } from "./erp-entry";

vi.mock("server-only", () => ({}));
afterEach(() => vi.unstubAllEnvs());

it("uses the institutional Google-only entry without exposing a promotional or registration route", () => {
  const html = renderErpEntry("sign-in");
  expect(html).toContain('name="viewport"');
  expect(html).toContain('lang="en"');
  expect(html).toContain('src="/branding/hsf-mark.png"');
  expect(html).toContain("Human Safety Foundation");
  expect(html).toContain("Sign in with Google");
  expect(html).toContain("Authorized personnel only");
  expect(html).not.toMatch(/password|register|programme|<iframe/i);
  expect(renderErpEntry("mfa")).toContain('for="code"');
  expect(renderErpEntry("denied")).toContain("contact your HSF access administrator");
  expect(renderErpEntry("unavailable")).toContain("temporarily unavailable");
});

it("completes a bound Google PKCE and MFA flow across independent web handlers exactly once", async () => {
  const email = "reader@example.invalid";
  vi.stubEnv("HSF_ALLOWED_GOOGLE_EMAILS", email);
  const origins = {
    environment: "alpha",
    webOrigin: "https://web-alpha.com-test.invalid",
    apiOrigin: "https://api-alpha.com-test.invalid",
    supabaseOrigin: "https://supabase.com-test.invalid",
  };
  const sessionKey = randomBytes(32);
  const publishableKey = "sb_publishable_synthetic";
  let roster: string | null = email;
  let outage = false;
  let rejectedProvider = false;
  let expiryOffset = 0;
  let deadline = 0;
  const rows = new Map<string, { flow: ComFlow; used: boolean }>();
  const rowKey = ({ phase, id }: Pick<ComFlow, "phase" | "id">) => phase + ":" + id;
  const store: ComFlowStore = {
    create(flow) {
      if (outage) return Promise.reject(new Error("synthetic store unavailable"));
      if (rows.has(rowKey(flow))) return Promise.resolve(false);
      if (flow.phase === "callback") deadline = flow.expiresAt + expiryOffset;
      else {
        const original = rows.get("callback:" + flow.id);
        expect(original?.used).toBe(true);
        expect(flow.expiresAt).toBe(original?.flow.expiresAt);
        expect(flow.browserDigest).toBe(original?.flow.browserDigest);
      }
      rows.set(rowKey(flow), {
        flow: { ...flow, expiresAt: deadline },
        used: false,
      });
      return Promise.resolve(true);
    },
    consume(key) {
      if (outage) return Promise.reject(new Error("synthetic store unavailable"));
      const row = rows.get(rowKey(key));
      if (
        !row ||
        row.used ||
        row.flow.expiresAt <= Date.now() ||
        row.flow.phase !== key.phase ||
        row.flow.environment !== key.environment ||
        row.flow.context !== key.context ||
        row.flow.callback !== key.callback ||
        row.flow.browserDigest !== key.browserDigest
      )
        return Promise.resolve(null);
      row.used = true;
      return Promise.resolve(row.flow);
    },
  };

  const subject = randomUUID(),
    session = randomUUID(),
    factor = randomUUID(),
    challenge = randomUUID();
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = { ...pair.publicKey.export({ format: "jwk" }), kid: "synthetic", alg: "ES256" };
  const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString("base64url");
  const user = {
    id: subject,
    email,
    role: "authenticated",
    email_confirmed_at: "2026-11-25T00:00:00Z",
    app_metadata: { provider: "google" },
    identities: [
      { user_id: subject, provider: "google", identity_data: { email, email_verified: true } },
    ],
    factors: [{ id: factor, factor_type: "totp", status: "verified" }],
  };
  function providerSession(aal: "aal1" | "aal2", signedAt?: number) {
    const exp = Math.floor(Date.now() / 1000) + 300;
    const data =
      encode({ kid: jwk.kid, alg: "ES256" }) +
      "." +
      encode({
        iss: origins.supabaseOrigin + "/auth/v1",
        aud: "authenticated",
        role: "authenticated",
        sub: subject,
        session_id: session,
        is_anonymous: false,
        exp,
        iat: signedAt ?? exp - 300,
        aal,
        amr: [{ method: "oauth" }],
      });
    return {
      access_token:
        data +
        "." +
        sign("sha256", Buffer.from(data), {
          key: pair.privateKey,
          dsaEncoding: "ieee-p1363",
        }).toString("base64url"),
      refresh_token: "synthetic-" + aal,
      token_type: "bearer",
      expires_in: 300,
      expires_at: exp,
      user,
    };
  }
  const initial = providerSession("aal1"),
    verified = providerSession("aal2");
  let refreshed: ReturnType<typeof providerSession> | undefined;
  let refreshCalls = 0;
  let activityCalls = 0;
  let committedCompletion: { browserDigest: string; completionDigest: string } | undefined;
  const trust = createSessionTrust(sessionKey, Date.now, comEnvironment(origins));
  let tokenExchanges = 0,
    mfaVerifications = 0,
    issues = 0;
  let pkce = "";
  let alreadyAal2 = false;
  let lateAt: "exchange" | "mfa" | "api" | undefined;
  const actualNow = Date.now;
  function crossDeadline() {
    vi.spyOn(Date, "now").mockReturnValue(deadline);
  }
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    expect(request.redirect).toBe("error");
    if (url.origin === origins.supabaseOrigin) {
      expect(request.headers.get("apikey")).toBe(publishableKey);
      switch (url.pathname) {
        case "/auth/v1/token": {
          if (url.searchParams.get("grant_type") === "refresh_token") {
            refreshCalls++;
            refreshed = providerSession("aal2", Math.floor(actualNow() / 1000));
            return Response.json(refreshed);
          }
          const body = (await request.json()) as { code_verifier?: string };
          expect(
            createHash("sha256")
              .update(body.code_verifier ?? "")
              .digest("base64url"),
          ).toBe(pkce);
          tokenExchanges++;
          if (lateAt === "exchange") crossDeadline();
          return Response.json(alreadyAal2 ? verified : initial);
        }
        case "/auth/v1/.well-known/jwks.json":
          return Response.json({ keys: [jwk] });
        case "/auth/v1/user":
          return Response.json(
            rejectedProvider ? { ...user, app_metadata: { provider: "email" } } : user,
          );
        case "/auth/v1/factors/" + factor + "/challenge":
          return Response.json({ id: challenge, type: "totp" });
        case "/auth/v1/factors/" + factor + "/verify":
          mfaVerifications++;
          if (lateAt === "mfa") crossDeadline();
          return Response.json(verified);
        case "/auth/v1/logout":
          return new Response(null, { status: 204 });
      }
    }
    if (url.origin === origins.apiOrigin) {
      const bearer = request.headers.get("authorization") ?? "";
      const proof = request.headers.get(sessionProofHeader);
      expect(
        [verified.access_token, refreshed?.access_token].map((token) => "Bearer " + token),
      ).toContain(bearer);
      if (url.pathname === comSessionApiPaths.issue) {
        const signed = await trust.verify("issue", bearer, proof);
        const final = rows.get("mfa:" + signed?.id);
        expect(signed?.flow).toMatchObject({
          expiresAt: deadline,
          providerSessionId: session,
          browserDigest: final?.flow.browserDigest,
        });
        expect(signed?.flow?.completionDigest).toMatch(/^[0-9a-f]{64}$/);
        if (!signed?.flow) throw new Error("Missing issue proof");
        committedCompletion = {
          browserDigest: signed.flow.browserDigest,
          completionDigest: signed.flow.completionDigest,
        };
        expect(final?.used).toBe(true);
        issues++;
        if (lateAt === "api") crossDeadline();
        return new Response(null, {
          status: 204,
          headers: { [sessionExpiryHeader]: String(actualNow() + 28_800_000) },
        });
      }
      if (url.pathname === comSessionApiPaths.logout) {
        expect(await trust.verify("logout", bearer, proof)).toBeTruthy();
        committedCompletion = undefined;
        return new Response(null, { status: 204 });
      }
      const action =
        url.pathname === comSessionApiPaths.refresh
          ? "refresh"
          : url.pathname === comSessionApiPaths.activity
            ? "activity"
            : "read";
      const presented = (await trust.verify(action, bearer, proof))?.completion;
      if (
        !presented ||
        presented.browserDigest !== committedCompletion?.browserDigest ||
        presented.completionDigest !== committedCompletion?.completionDigest
      ) {
        return new Response(null, { status: 403 });
      }
      if (action === "activity") activityCalls++;
      if (action !== "read") return new Response(null, { status: 204 });
      return Response.json(
        {
          synthetic: true,
          name: "Synthetic organization",
          unit: "COM",
          location: "Head Office",
        },
        { headers: { "cache-control": "private, no-store, max-age=0" } },
      );
    }
    throw new Error("Unexpected synthetic provider request");
  };

  const config = {
    ...origins,
    supabasePublishableKey: publishableKey,
    sessionKey,
    integration: {
      environment: origins.environment,
      flowStore: store,
      readEnrollmentRoster: () => Promise.resolve(roster),
    },
  };
  const first = createLocalComWebHandler(config, fetcher);
  const second = createLocalComWebHandler(config, fetcher);
  const other = createLocalComWebHandler(
    {
      ...config,
      webOrigin: "https://web-beta.com-test.invalid",
      apiOrigin: "https://api-beta.com-test.invalid",
      integration: { ...config.integration, environment: "beta" },
    },
    fetcher,
  );
  const jar = new Map<string, string>();
  function input(path: string, method = "GET", cookies = jar, origin = origins.webOrigin) {
    const headers = new Headers({
      cookie: [...cookies].map(([name, value]) => name + "=" + value).join("; "),
    });
    if (method === "POST") headers.set("origin", origin);
    return new NextRequest(new URL(path, origins.webOrigin), {
      method,
      headers,
      ...(method === "POST" && path.endsWith("/mfa")
        ? { body: new URLSearchParams({ code: "341277" }) }
        : {}),
    });
  }
  function keep(response: NextResponse) {
    for (const cookie of response.cookies.getAll()) {
      expect(cookie.secure).toBe(true);
      expect(cookie.httpOnly).toBe(true);
      if (cookie.maxAge === 0 || !cookie.value) jar.delete(cookie.name);
      else jar.set(cookie.name, cookie.value);
    }
  }
  async function start() {
    const response = await first(input("/auth/com/start", "POST"));
    expect(response.status).toBe(303);
    keep(response);
    const url = new URL(response.headers.get("location") ?? "");
    expect(url.searchParams.get("provider")).toBe("google");
    pkce = url.searchParams.get("code_challenge") ?? "";
    const callback = new URL(url.searchParams.get("redirect_to") ?? "");
    callback.searchParams.set("code", "synthetic-code");
    return callback.toString();
  }

  expect(await (await first(input("/"))).text()).toContain("Sign in with Google");
  expect((await first(input("/auth/com/start", "POST", jar, "https://wrong.invalid"))).status).toBe(
    403,
  );
  expect((await first(input("/dashboard"))).status).toBe(401);
  roster = "different@example.invalid";
  expect((await first(input("/"))).status).toBe(503);
  roster = email;

  expiryOffset = -300_001;
  const expired = await start();
  expect((await second(input(expired))).status).toBe(401);
  expiryOffset = 0;
  const callback = await start();
  expect((await first(input(callback.replace("/callback", "/unknown")))).status).toBe(404);
  expect((await first(input(callback, "GET", new Map()))).status).toBe(400);
  expect((await other(input(callback))).status).toBe(404);
  outage = true;
  expect((await second(input(callback))).status).toBe(503);
  outage = false;
  const callbacks = await Promise.all([second(input(callback)), first(input(callback))]);
  expect(callbacks.map((response) => response.status).sort()).toEqual([303, 401]);
  expect(tokenExchanges).toBe(1);
  const pending = callbacks.find((response) => response.status === 303)!;
  expect(pending.headers.get("location")).toBe(origins.webOrigin + "/auth/com/mfa");
  keep(pending);
  expect((await second(input("/dashboard"))).status).toBe(401);
  expect(await (await first(input("/auth/com/mfa"))).text()).toContain("Authenticator code");
  const otherBrowser = new Map(jar);
  const browserKey = [...otherBrowser.keys()].find((key) =>
    key.startsWith("__Host-hsf-com-browser"),
  );
  expect(browserKey).toBeTruthy();
  otherBrowser.set(browserKey!, randomUUID());
  expect((await second(input("/auth/com/mfa", "POST", otherBrowser))).status).toBe(401);
  const completions = await Promise.all([
    first(input("/auth/com/mfa", "POST")),
    second(input("/auth/com/mfa", "POST")),
  ]);
  expect(completions.map((response) => response.status).sort()).toEqual([303, 401]);
  const accepted = completions.find((response) => response.status === 303)!;
  expect(accepted.headers.get("location")).toBe(origins.webOrigin + "/dashboard");
  keep(accepted);
  expect(mfaVerifications).toBe(1);
  expect(issues).toBe(1);
  const protectedPage = await second(input("/dashboard"));
  expect(protectedPage.status).toBe(200);
  expect(await protectedPage.text()).toContain("Synthetic organization");
  const delivered = accepted.cookies
    .getAll()
    .find(({ name }) => name.startsWith("__Host-hsf-erp-completion"));
  expect(delivered).toMatchObject({ secure: true, httpOnly: true, path: "/", sameSite: "lax" });
  expect(delivered?.domain).toBeUndefined();
  expect(delivered?.expires).toBeInstanceOf(Date);
  expect(delivered?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
  if (!delivered) throw new Error("No ERP completion cookie");
  expect(accepted.headers.get("location")).not.toContain(delivered.value);
  expect((await second(input("/auth/com/activity", "POST"))).status).toBe(303);
  expect(activityCalls).toBe(1);
  const providerOnly = new Map(jar);
  providerOnly.delete(delivered.name);
  expect((await second(input("/auth/com/activity", "POST", providerOnly))).status).toBe(401);
  const wrongContext = new Map(jar);
  wrongContext.set(browserKey!, randomUUID());
  expect((await second(input("/dashboard", "GET", wrongContext))).status).toBe(403);
  const malformed = new Map(jar);
  malformed.set(delivered.name, "bad");
  expect((await second(input("/dashboard", "GET", malformed))).status).toBe(401);
  const modified = new Map(jar);
  modified.set(delivered.name, randomBytes(32).toString("base64url"));
  expect((await second(input("/dashboard", "GET", modified))).status).toBe(403);

  vi.spyOn(Date, "now").mockReturnValue(actualNow() + 235_000);
  expect((await second(input("/dashboard", "GET", providerOnly))).status).toBe(401);
  expect(refreshCalls).toBe(0);
  const refreshedPage = await second(input("/dashboard"));
  expect(refreshedPage.status).toBe(200);
  expect(refreshCalls).toBe(1);
  expect(refreshedPage.cookies.get(delivered.name)).toBeUndefined();
  vi.restoreAllMocks();

  const restoreClock = () => vi.restoreAllMocks();
  expiryOffset = -290_000;
  alreadyAal2 = true;
  const lateCallback = await start();
  lateAt = "exchange";
  expect((await second(input(lateCallback))).status).toBe(401);
  expect(Date.now()).toBe(deadline);
  restoreClock();
  expect(Date.now).toBe(actualNow);
  expect(issues).toBe(1);
  const pendingResponse = await start();
  lateAt = "api";
  const delayed = await second(input(pendingResponse));
  expect(delayed.status).toBe(401);
  expect(delayed.headers.get("location")).toBeNull();
  expect(delayed.cookies.getAll()).toHaveLength(0);
  restoreClock();
  expect(issues).toBe(2);
  expect((await first(input("/dashboard", "GET", providerOnly))).status).toBe(401);

  lateAt = undefined;
  alreadyAal2 = false;
  const totpCallback = await second(input(await start()));
  expect(totpCallback.status).toBe(303);
  keep(totpCallback);
  lateAt = "mfa";
  expect((await second(input("/auth/com/mfa", "POST"))).status).toBe(401);
  restoreClock();
  expect(issues).toBe(2);

  lateAt = undefined;
  alreadyAal2 = true;
  const direct = await second(input(await start()));
  expect(direct.status).toBe(303);
  expect(direct.headers.get("location")).toBe(origins.webOrigin + "/dashboard");
  expect(issues).toBe(3);
  keep(direct);
  const signedOut = await first(input("/auth/com/logout", "POST"));
  expect(signedOut.status).toBe(303);
  expect(signedOut.headers.get("location")).toBe(origins.webOrigin + "/sign-in");
  expect(signedOut.cookies.get(delivered.name)?.maxAge).toBe(0);
  keep(signedOut);
  expect((await second(input("/dashboard"))).status).toBe(401);

  rejectedProvider = true;
  expect((await first(input(await start()))).status).toBe(401);
  vi.stubEnv("NODE_ENV", "production");
  expect((await first(input("/"))).status).toBe(404);
  expect(() => createLocalComWebHandler(config, fetcher)).toThrow();
});
