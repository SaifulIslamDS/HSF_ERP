import { generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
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
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const email = "mfa-reader@example.invalid";
const origins = {
  environment: "alpha",
  webOrigin: "https://web-alpha.com-test.invalid",
  apiOrigin: "https://api-alpha.com-test.invalid",
  supabaseOrigin: "https://supabase.com-test.invalid",
};
const apiPath = "/api/v1/administration/organization-profile";

function scenario(
  enrollError?: { status: number; code: string; message: string },
  verifyError?: { status: number; code: string; message: string },
) {
  const sessionKey = randomBytes(32);
  const publishableKey = "sb_publishable_synthetic";
  const subject = randomUUID();
  const sessionId = randomUUID();
  const challengeId = randomUUID();
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = { ...pair.publicKey.export({ format: "jwk" }), kid: "synthetic", alg: "ES256" };
  const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString("base64url");
  let factors: Array<{ id: string; factor_type: string; status: string }> = [];
  let enrollFailure = enrollError;
  const verifyFailure = verifyError;
  let issued = 0;
  let profileReads = 0;
  let allowEnroll = true;
  let enrollAttempts = 0;
  let raceVerifiedId: string | null = null;
  let verifyAssurance: "aal1" | "aal2" = "aal2";
  const unenrolls: string[] = [];
  const user = {
    id: subject,
    email,
    role: "authenticated",
    email_confirmed_at: "2026-12-27T00:00:00Z",
    app_metadata: { provider: "google" },
    identities: [
      { user_id: subject, provider: "google", identity_data: { email, email_verified: true } },
    ],
    get factors() {
      return factors;
    },
  };
  function providerSession(aal: "aal1" | "aal2") {
    const exp = Math.floor(Date.now() / 1000) + 300;
    const data =
      encode({ kid: jwk.kid, alg: "ES256" }) +
      "." +
      encode({
        iss: origins.supabaseOrigin + "/auth/v1",
        aud: "authenticated",
        role: "authenticated",
        sub: subject,
        session_id: sessionId,
        is_anonymous: false,
        exp,
        iat: exp - 300,
        aal,
        amr: aal === "aal2" ? [{ method: "oauth" }, { method: "totp" }] : [{ method: "oauth" }],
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
  const initial = providerSession("aal1");
  const verified = providerSession("aal2");
  let expectedToken = initial.access_token;
  let newFactorId: string = randomUUID();
  const rows = new Map<string, { flow: ComFlow; used: boolean }>();
  const rowKey = ({ phase, id }: Pick<ComFlow, "phase" | "id">) => phase + ":" + id;
  const store: ComFlowStore = {
    create(flow) {
      if (rows.has(rowKey(flow))) return Promise.resolve(false);
      rows.set(rowKey(flow), { flow, used: false });
      return Promise.resolve(true);
    },
    consume(key) {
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
      ) {
        return Promise.resolve(null);
      }
      row.used = true;
      return Promise.resolve(row.flow);
    },
  };
  const trust = createSessionTrust(sessionKey, Date.now, comEnvironment(origins));
  const qrSvg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>';
  const totpSecret = "JBSWY3DPEHPK3PXP";
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    expect(request.redirect).toBe("error");
    if (url.origin === origins.supabaseOrigin) {
      expect(request.headers.get("apikey")).toBe(publishableKey);
      if (url.pathname === "/auth/v1/token") {
        return Response.json(initial);
      }
      if (url.pathname === "/auth/v1/.well-known/jwks.json") {
        return Response.json({ keys: [jwk] });
      }
      if (url.pathname === "/auth/v1/user") {
        return Response.json(user);
      }
      if (url.pathname === "/auth/v1/factors" && request.method === "POST") {
        enrollAttempts++;
        if (!allowEnroll) {
          return Response.json(
            { error_code: enrollFailure?.code, message: enrollFailure?.message },
            { status: enrollFailure?.status ?? 403 },
          );
        }
        const body = (await request.json()) as Record<string, unknown>;
        expect(body.factor_type).toBe("totp");
        expect(body.issuer).toBe("HSF ERP");
        newFactorId = randomUUID();
        factors = [
          ...(raceVerifiedId
            ? [{ id: raceVerifiedId, factor_type: "totp", status: "verified" }]
            : []),
          { id: newFactorId, factor_type: "totp", status: "unverified" },
        ];
        return Response.json({
          id: newFactorId,
          type: "totp",
          friendly_name: "HSF ERP",
          totp: {
            qr_code: qrSvg,
            secret: totpSecret,
            uri: "otpauth://totp/HSF%20ERP:reader?secret=" + totpSecret,
          },
        });
      }
      if (url.pathname.startsWith("/auth/v1/factors/") && request.method === "DELETE") {
        const id = url.pathname.split("/").at(-1) ?? "";
        unenrolls.push(id);
        factors = factors.filter((factor) => factor.id !== id);
        return Response.json({ id });
      }
      if (url.pathname === "/auth/v1/factors/" + newFactorId + "/challenge") {
        return Response.json({ id: challengeId, type: "totp", expires_at: 1_900_000_000 });
      }
      if (url.pathname === "/auth/v1/factors/" + newFactorId + "/verify") {
        if (verifyFailure) {
          return Response.json(
            { error_code: verifyFailure.code, message: verifyFailure.message },
            { status: verifyFailure.status },
          );
        }
        const body = (await request.json()) as { challenge_id?: string; code?: string };
        expect(body.challenge_id).toBe(challengeId);
        expect(body.code).toBe("341277");
        factors = factors.map((factor) =>
          factor.id === newFactorId ? { ...factor, status: "verified" } : factor,
        );
        if (verifyAssurance === "aal1") return Response.json(providerSession("aal1"));
        expectedToken = verified.access_token;
        return Response.json(verified);
      }
      if (url.pathname === "/auth/v1/logout") return new Response(null, { status: 204 });
    }
    if (url.origin === origins.apiOrigin) {
      const bearer = request.headers.get("authorization") ?? "";
      const proof = request.headers.get(sessionProofHeader) ?? "";
      if (url.pathname === comSessionApiPaths.issue) {
        expect(bearer).toBe("Bearer " + verified.access_token);
        const signed = await trust.verify("issue", bearer, proof);
        expect(signed?.flow).toBeTruthy();
        issued++;
        return new Response(null, {
          status: 204,
          headers: { [sessionExpiryHeader]: String(Date.now() + 28_800_000) },
        });
      }
      if (url.pathname === apiPath) {
        expect(bearer).toBe("Bearer " + expectedToken);
        const signed = await trust.verify("read", bearer, proof);
        expect(signed?.completion).toBeTruthy();
        profileReads++;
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
    }
    throw new Error("Unexpected synthetic provider request " + url.pathname);
  };
  vi.stubEnv("HSF_ALLOWED_GOOGLE_EMAILS", email);
  const config = {
    ...origins,
    supabasePublishableKey: publishableKey,
    sessionKey,
    integration: {
      environment: origins.environment,
      flowStore: store,
      readEnrollmentRoster: () => Promise.resolve(email),
    },
  };
  const handler = createLocalComWebHandler(config, fetcher);
  const jar = new Map<string, string>();
  function input(
    path: string,
    method = "GET",
    cookies = jar,
    body?: URLSearchParams,
    origin: string | null = origins.webOrigin,
  ) {
    const headers = new Headers({
      cookie: [...cookies].map(([name, value]) => name + "=" + value).join("; "),
    });
    if (method === "POST" && origin !== null) headers.set("origin", origin);
    if (body) headers.set("content-type", "application/x-www-form-urlencoded");
    return new NextRequest(new URL(path, origins.webOrigin), {
      method,
      headers,
      ...(body ? { body } : {}),
    });
  }
  function keep(response: NextResponse) {
    for (const cookie of response.cookies.getAll()) {
      if (cookie.maxAge === 0 || cookie.value === "") jar.delete(cookie.name);
      else jar.set(cookie.name, cookie.value);
    }
  }
  async function startAndCallback() {
    const start = await handler(input("/auth/com/start", "POST"));
    expect(start.status).toBe(303);
    keep(start);
    const authorize = new URL(start.headers.get("location") ?? "");
    const callback = new URL(authorize.searchParams.get("redirect_to") ?? "");
    callback.searchParams.set("code", "synthetic-code");
    const response = await handler(input(callback.toString(), "GET"));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(origins.webOrigin + "/auth/com/mfa");
    keep(response);
    return response;
  }
  return {
    handler,
    input,
    keep,
    jar,
    startAndCallback,
    setAllowEnroll: (value: boolean) => {
      allowEnroll = value;
    },
    setRaceVerifiedId: (value: string | null) => {
      raceVerifiedId = value;
    },
    setVerifyAssurance: (value: "aal1" | "aal2") => {
      verifyAssurance = value;
    },
    setVerifiedFactor: (id: string, unverifiedId?: string) => {
      newFactorId = id;
      factors = [
        { id, factor_type: "totp", status: "verified" },
        ...(unverifiedId
          ? [{ id: unverifiedId, factor_type: "totp", status: "unverified" as const }]
          : []),
      ];
    },
    setEnrollFailure: (value?: { status: number; code: string; message: string }) => {
      enrollFailure = value;
    },
    enrollAttempts: () => enrollAttempts,
    factorId: () => newFactorId,
    unenrolls,
    issued: () => issued,
    profileReads: () => profileReads,
    verifiedToken: () => verified.access_token,
    initialToken: () => initial.access_token,
    totpSecret,
    qrSvg,
    fetcher,
  };
}

it("renders escaped QR and manual secret on the first-time enrollment page", () => {
  const html = renderErpEntry("mfa-enroll", {
    factorId: "11111111-1111-4111-8111-111111111111",
    qrCode: 'data:image/svg+xml;utf-8,<svg aria-label="qr"></svg>',
    secret: "JBSWY3DPEHPK3PXP",
  });
  expect(html).toContain("Set up your authenticator");
  expect(html).toContain(
    'src="data:image/svg+xml;utf-8,&lt;svg aria-label=&quot;qr&quot;&gt;&lt;/svg&gt;"',
  );
  expect(html).toContain("JBSWY3DPEHPK3PXP");
  expect(html).toContain('name="factorId"');
  expect(html).toContain('for="code"');
  expect(html).not.toContain('<svg aria-label="qr">');
});

it("enrolls TOTP on POST, preserves pending setup, restarts explicitly and requires AAL2", async () => {
  const test = scenario();
  await test.startAndCallback();

  expect((await test.handler(test.input("/dashboard"))).status).toBe(401);

  const setup = await test.handler(test.input("/auth/com/mfa"));
  expect(setup.status).toBe(200);
  expect(setup.headers.get("cache-control")).toBe("private, no-store, max-age=0");
  expect(setup.headers.get("referrer-policy")).toBe("same-origin");
  expect(setup.headers.get("content-security-policy")).toContain("img-src 'self';");
  const setupHtml = await setup.text();
  expect(setupHtml).toContain("Set up your authenticator");
  expect(setupHtml).toContain('name="action" value="start"');
  expect(setupHtml).not.toContain("data:image/svg+xml");
  expect(setupHtml).not.toContain(test.totpSecret);
  expect(test.enrollAttempts()).toBe(0);
  expect(test.unenrolls).toEqual([]);

  const repeatedGet = await test.handler(test.input("/auth/com/mfa"));
  expect(repeatedGet.status).toBe(200);
  expect(await repeatedGet.text()).toContain("Start authenticator setup");
  expect(test.enrollAttempts()).toBe(0);
  expect(test.unenrolls).toEqual([]);

  const crossSiteStart = await test.handler(
    test.input(
      "/auth/com/mfa",
      "POST",
      test.jar,
      new URLSearchParams({ action: "start" }),
      "https://evil.invalid",
    ),
  );
  expect(crossSiteStart.status).toBe(403);
  expect(test.enrollAttempts()).toBe(0);

  const start = await test.handler(
    test.input("/auth/com/mfa", "POST", test.jar, new URLSearchParams({ action: "start" })),
  );
  expect(start.status).toBe(200);
  expect(start.headers.get("location")).toBeNull();
  expect(start.headers.get("cache-control")).toBe("private, no-store, max-age=0");
  expect(start.headers.get("referrer-policy")).toBe("same-origin");
  expect(start.headers.get("content-security-policy")).toContain("img-src 'self' data:");
  const firstHtml = await start.text();
  expect(firstHtml).toContain("Set up your authenticator");
  expect(firstHtml).toContain(
    'src="data:image/svg+xml;utf-8,&lt;svg xmlns=&quot;http://www.w3.org/2000/svg&quot;&gt;',
  );
  expect(firstHtml).toContain(test.totpSecret);
  expect(firstHtml).toContain('name="factorId"');
  expect(test.enrollAttempts()).toBe(1);
  expect(test.unenrolls).toEqual([]);
  const firstFactorId = test.factorId();

  const pendingPage = await test.handler(test.input("/auth/com/mfa"));
  expect(pendingPage.status).toBe(200);
  const pendingHtml = await pendingPage.text();
  expect(pendingHtml).toContain("Finish authenticator setup");
  expect(pendingHtml).toContain(firstFactorId);
  expect(pendingHtml).toContain("Start over");
  expect(test.enrollAttempts()).toBe(1);
  expect(test.unenrolls).toEqual([]);

  const duplicateStart = await test.handler(
    test.input("/auth/com/mfa", "POST", test.jar, new URLSearchParams({ action: "start" })),
  );
  expect(duplicateStart.status).toBe(200);
  expect(await duplicateStart.text()).toContain("Finish authenticator setup");
  expect(test.enrollAttempts()).toBe(1);
  expect(test.unenrolls).toEqual([]);
  expect(test.factorId()).toBe(firstFactorId);

  const crossSiteRestart = await test.handler(
    test.input(
      "/auth/com/mfa",
      "POST",
      test.jar,
      new URLSearchParams({ action: "restart", factorId: firstFactorId }),
      "https://evil.invalid",
    ),
  );
  expect(crossSiteRestart.status).toBe(403);
  expect(test.unenrolls).toEqual([]);

  const restart = await test.handler(
    test.input(
      "/auth/com/mfa",
      "POST",
      test.jar,
      new URLSearchParams({ action: "restart", factorId: firstFactorId }),
    ),
  );
  expect(restart.status).toBe(200);
  expect(await restart.text()).toContain("Start authenticator setup");
  expect(test.unenrolls).toEqual([firstFactorId]);
  expect(test.enrollAttempts()).toBe(1);

  const secondStart = await test.handler(
    test.input("/auth/com/mfa", "POST", test.jar, new URLSearchParams({ action: "start" })),
  );
  expect(secondStart.status).toBe(200);
  const secondHtml = await secondStart.text();
  expect(secondHtml).toContain(test.totpSecret);
  expect(test.enrollAttempts()).toBe(2);
  const factorId = test.factorId();
  expect(factorId).not.toBe(firstFactorId);
  expect(secondHtml).toContain(factorId);

  const encoded = new URLSearchParams({ action: "verify", factorId, code: "341277" });
  const crossSiteVerify = await test.handler(
    test.input("/auth/com/mfa", "POST", test.jar, encoded, "https://evil.invalid"),
  );
  expect(crossSiteVerify.status).toBe(403);
  expect(test.issued()).toBe(0);
  const verified = await test.handler(test.input("/auth/com/mfa", "POST", test.jar, encoded));
  expect(verified.status).toBe(303);
  expect(verified.headers.get("location")).toBe(origins.webOrigin + "/dashboard");
  expect(verified.headers.get("referrer-policy")).toBe("no-referrer");
  test.keep(verified);
  expect(test.issued()).toBe(1);

  const profile = await test.handler(test.input("/dashboard"));
  expect(profile.status).toBe(200);
  expect(await profile.text()).toContain("Synthetic organization");
  expect(test.profileReads()).toBe(1);
});

it("refuses new enrollment and never removes verified factors from an AAL1 session", async () => {
  const test = scenario();
  const verifiedFactorId = randomUUID();
  test.setVerifiedFactor(verifiedFactorId);
  await test.startAndCallback();
  const page = await test.handler(test.input("/auth/com/mfa"));
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("Verify your sign-in");

  const start = await test.handler(
    test.input("/auth/com/mfa", "POST", test.jar, new URLSearchParams({ action: "start" })),
  );
  expect(start.status).toBe(200);
  const startHtml = await start.text();
  expect(startHtml).toContain("Verify your sign-in");
  expect(startHtml).not.toContain("data:image/svg+xml");
  expect(test.enrollAttempts()).toBe(0);
  expect(test.unenrolls).toEqual([]);

  const restart = await test.handler(
    test.input(
      "/auth/com/mfa",
      "POST",
      test.jar,
      new URLSearchParams({ action: "restart", factorId: verifiedFactorId }),
    ),
  );
  expect(restart.status).toBe(200);
  expect(await restart.text()).toContain("Verify your sign-in");
  expect(test.enrollAttempts()).toBe(0);
  expect(test.unenrolls).toEqual([]);
});

it("requires an existing verified factor when a verified factor is present", async () => {
  const test = scenario();
  const verifiedFactorId = randomUUID();
  const staleUnverifiedId = randomUUID();
  test.setVerifiedFactor(verifiedFactorId, staleUnverifiedId);
  await test.startAndCallback();
  const page = await test.handler(test.input("/auth/com/mfa"));
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("Verify your sign-in");

  const rejected = await test.handler(
    test.input(
      "/auth/com/mfa",
      "POST",
      test.jar,
      new URLSearchParams({ action: "verify", factorId: staleUnverifiedId, code: "341277" }),
    ),
  );
  expect(rejected.status).toBe(401);
  expect(test.issued()).toBe(0);
  expect(test.unenrolls).toEqual([]);
});

it("rejects an AAL1 verification result before ERP session issuance", async () => {
  const test = scenario();
  test.setVerifyAssurance("aal1");
  await test.startAndCallback();
  const started = await test.handler(
    test.input("/auth/com/mfa", "POST", test.jar, new URLSearchParams({ action: "start" })),
  );
  expect(started.status).toBe(200);
  const factorId = test.factorId();
  const verified = await test.handler(
    test.input(
      "/auth/com/mfa",
      "POST",
      test.jar,
      new URLSearchParams({ action: "verify", factorId, code: "341277" }),
    ),
  );
  expect(verified.status).toBe(401);
  expect(test.issued()).toBe(0);
  expect((await test.handler(test.input("/dashboard"))).status).toBe(401);
});

it("never removes a verified factor while cleaning up a concurrent enrollment race", async () => {
  const test = scenario();
  const verifiedFactorId = randomUUID();
  test.setRaceVerifiedId(verifiedFactorId);
  await test.startAndCallback();
  const start = await test.handler(
    test.input("/auth/com/mfa", "POST", test.jar, new URLSearchParams({ action: "start" })),
  );
  expect(start.status).toBe(200);
  expect(await start.text()).toContain("Verify your sign-in");
  expect(test.enrollAttempts()).toBe(1);
  expect(test.unenrolls).toHaveLength(1);
  expect(test.unenrolls[0]).not.toBe(verifiedFactorId);
});

it("rejects and safely classifies missing, null, invalid and cross-origin MFA POSTs", async () => {
  const errors: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  });
  const test = scenario();
  await test.startAndCallback();
  const cases: Array<{ origin: string | null; expected: Record<string, unknown> }> = [
    {
      origin: "https://evil.invalid",
      expected: {
        classification: "origin_cross_origin",
        originState: "cross_origin",
        originPresent: true,
        originNull: false,
        expectedOriginMatches: false,
        csrfResult: "origin_rejected",
        pendingFlow: "not_checked",
      },
    },
    {
      origin: "null",
      expected: {
        classification: "origin_null",
        originState: "null",
        originPresent: true,
        originNull: true,
        expectedOriginMatches: false,
        csrfResult: "origin_rejected",
        pendingFlow: "not_checked",
      },
    },
    {
      origin: null,
      expected: {
        classification: "origin_missing",
        originState: "missing",
        originPresent: false,
        originNull: false,
        expectedOriginMatches: false,
        csrfResult: "origin_rejected",
        pendingFlow: "not_checked",
      },
    },
    {
      origin: "not-a-url",
      expected: {
        classification: "origin_invalid",
        originState: "invalid",
        originPresent: true,
        originNull: false,
        expectedOriginMatches: false,
        csrfResult: "origin_rejected",
        pendingFlow: "not_checked",
      },
    },
  ];
  for (const item of cases) {
    const response = await test.handler(
      test.input(
        "/auth/com/mfa",
        "POST",
        test.jar,
        new URLSearchParams({ action: "start" }),
        item.origin,
      ),
    );
    expect(response.status).toBe(403);
  }
  expect(errors).toHaveLength(cases.length);
  for (const [index, item] of cases.entries()) {
    const logged = JSON.parse(errors[index] ?? "") as Record<string, unknown>;
    expect(logged).toMatchObject({
      diagnostic: "AUTH_MFA",
      stage: "origin",
      methodPost: true,
      secFetchSite: "missing",
      responseReferrerPolicy: "no-referrer",
      ...item.expected,
    });
  }
  expect(test.enrollAttempts()).toBe(0);
  const joined = errors.join("\n");
  expect(joined).not.toContain("evil.invalid");
  expect(joined).not.toContain(email);
  expect(joined).not.toContain(test.initialToken());
  expect(joined).not.toContain(test.totpSecret);
  vi.restoreAllMocks();
});

it("logs missing pending-flow and unauthorized pre-enrollment rejection safely", async () => {
  const errors: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  });
  const test = scenario();
  await test.startAndCallback();
  const missingFlow = await test.handler(
    test.input("/auth/com/mfa", "POST", new Map(), new URLSearchParams({ action: "start" })),
  );
  expect(missingFlow.status).toBe(401);
  expect(JSON.parse(errors[0] ?? "")).toMatchObject({
    diagnostic: "AUTH_MFA",
    stage: "flow",
    classification: "pending_flow_cookie_missing",
    pendingFlow: "missing_cookie",
    csrfResult: "origin_passed",
  });
  const noSession = scenario();
  const denied = await noSession.handler(noSession.input("/auth/com/mfa"));
  expect(denied.status).toBe(401);
  expect(denied.headers.get("referrer-policy")).toBe("no-referrer");
  expect(JSON.parse(errors[1] ?? "")).toMatchObject({
    diagnostic: "AUTH_MFA",
    stage: "session",
    classification: "session_missing",
    sessionPresent: false,
    sessionAal: "unknown",
  });
  expect(errors.join("\n")).not.toContain(email);
  expect(errors.join("\n")).not.toContain(test.initialToken());
  vi.restoreAllMocks();
});

it("returns a safe unavailable state on 403 TOTP enrollment disabled and allows retry", async () => {
  const errors: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  });
  const test = scenario({
    status: 403,
    code: "mfa_totp_enroll_not_enabled",
    message: "hidden provider message",
  });
  test.setAllowEnroll(false);
  await test.startAndCallback();
  const setup = await test.handler(test.input("/auth/com/mfa"));
  expect(setup.status).toBe(200);
  expect(await setup.text()).toContain("Set up your authenticator");
  const blocked = await test.handler(
    test.input("/auth/com/mfa", "POST", test.jar, new URLSearchParams({ action: "start" })),
  );
  expect(blocked.status).toBe(503);
  const blockedHtml = await blocked.text();
  expect(blockedHtml).toContain("Sign-in is temporarily unavailable");
  expect(blockedHtml).not.toContain("Set up your authenticator");
  expect(blockedHtml).not.toContain(test.totpSecret);
  expect(blockedHtml).not.toContain("data:image/svg+xml");
  expect(errors).toHaveLength(1);
  expect(JSON.parse(errors[0] ?? "")).toEqual({
    diagnostic: "AUTH_MFA",
    stage: "enroll",
    classification: "totp_enroll_disabled",
    originState: "same_origin",
    originPresent: true,
    originNull: false,
    expectedOriginMatches: true,
    secFetchSite: "missing",
    methodPost: true,
    csrfResult: "origin_passed",
    pendingFlow: "valid",
    sessionPresent: true,
    sessionAal: "aal1",
    responseReferrerPolicy: "no-referrer",
  });
  expect(errors.join("\n")).not.toContain("hidden provider message");
  expect(errors.join("\n")).not.toContain(email);
  expect(errors.join("\n")).not.toContain(test.initialToken());

  test.setAllowEnroll(true);
  const recovered = await test.handler(
    test.input("/auth/com/mfa", "POST", test.jar, new URLSearchParams({ action: "start" })),
  );
  expect(recovered.status).toBe(200);
  const html = await recovered.text();
  expect(html).toContain("Set up your authenticator");
  expect(html).toContain(test.totpSecret);
  expect(html).toContain('name="factorId"');
});

it("classifies a 403 verify-disabled response without leaking provider details", async () => {
  const errors: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  });
  const test = scenario(undefined, {
    status: 403,
    code: "mfa_totp_verify_not_enabled",
    message: "hidden verify message",
  });
  await test.startAndCallback();
  const setup = await test.handler(test.input("/auth/com/mfa"));
  expect(setup.status).toBe(200);
  expect(await setup.text()).toContain("Set up your authenticator");
  const started = await test.handler(
    test.input("/auth/com/mfa", "POST", test.jar, new URLSearchParams({ action: "start" })),
  );
  expect(started.status).toBe(200);
  expect(await started.text()).toContain(test.totpSecret);
  const factorId = test.factorId();
  const rejected = await test.handler(
    test.input(
      "/auth/com/mfa",
      "POST",
      test.jar,
      new URLSearchParams({ action: "verify", factorId, code: "341277" }),
    ),
  );
  expect(rejected.status).toBe(503);
  expect(await rejected.text()).toContain("Sign-in is temporarily unavailable");
  expect(JSON.parse(errors.at(-1) ?? "")).toEqual({
    diagnostic: "AUTH_MFA",
    stage: "verify",
    classification: "totp_verify_disabled",
    originState: "same_origin",
    originPresent: true,
    originNull: false,
    expectedOriginMatches: true,
    secFetchSite: "missing",
    methodPost: true,
    csrfResult: "origin_passed",
    pendingFlow: "valid",
    sessionPresent: true,
    sessionAal: "aal1",
    responseReferrerPolicy: "no-referrer",
  });
  expect(errors.join("\n")).not.toContain("hidden verify message");
  expect(errors.join("\n")).not.toContain(email);
  expect(errors.join("\n")).not.toContain(test.totpSecret);
});
