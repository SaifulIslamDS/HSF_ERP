import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { proxy } from "./proxy";
import {
  PREVIEW_ACCESS_COOKIE,
  PREVIEW_NO_STORE,
  createPreviewSessionToken,
} from "./lib/preview-access";

afterEach(() => vi.unstubAllEnvs());

const pilot = {
  HSF_ERP_INSTITUTIONAL_AUTH: "enabled",
  HSF_COM_WEB_ORIGIN: "https://erp.hsfbd.org",
  HSF_COM_API_ORIGIN: "https://hsferp-api.netlify.app",
  HSF_SUPABASE_ORIGIN: "https://abcdefghijklmnop.supabase.co",
  HSF_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_example",
  HSF_COM_SESSION_PROOF_KEY: "A".repeat(43),
  HSF_ALLOWED_GOOGLE_EMAILS: "reader@gmail.com",
};

const previewConfig = {
  HSF_ERP_ACCESS_PIN: "654321",
  HSF_ERP_ACCESS_SECRET: "7Jx4dQ9Yp2Vn8Lc5Rk3Wm6Ts1Hz0AfEeXbCuPqZo",
};

const completionCookie = "__Host-hsf-erp-completion-0123456789abcdef";

function request(
  pathname: string,
  options: { cookies?: Record<string, string>; method?: string } = {},
) {
  const headers = new Headers();
  const cookies = Object.entries(options.cookies ?? {})
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
  if (cookies) headers.set("cookie", cookies);
  return new NextRequest(new URL(pathname, "https://erp.hsfbd.org"), {
    method: options.method ?? "GET",
    headers,
  });
}

function withPilot() {
  for (const [name, value] of Object.entries(pilot)) vi.stubEnv(name, value);
}

function expectRedirect(response: Response, path: string) {
  expect(response.status).toBe(307);
  expect(response.headers.get("location")).toBe("https://erp.hsfbd.org" + path);
  expect(response.headers.get("cache-control")).toBe(PREVIEW_NO_STORE);
}

function expectNext(response: Response, noStore = true) {
  expect(response.headers.get("location")).toBeNull();
  expect(response.headers.get("x-middleware-next")).toBe("1");
  if (noStore) expect(response.headers.get("cache-control")).toBe(PREVIEW_NO_STORE);
}

describe("production Google-only entry", () => {
  it("redirects the root and legacy access routes to sign-in", () => {
    vi.stubEnv("NODE_ENV", "production");
    withPilot();
    vi.stubEnv("HSF_ERP_ACCESS_GATE_ENABLED", "true");
    for (const [name, value] of Object.entries(previewConfig)) vi.stubEnv(name, value);

    expectRedirect(proxy(request("/")), "/sign-in");
    expectRedirect(proxy(request("/access")), "/sign-in");
    expectRedirect(proxy(request("/access?returnTo=%2Ffinance%2Fworkbench")), "/sign-in");
    const hostile = proxy(request("/access?returnTo=https%3A%2F%2Fattacker.example%2F"));
    expectRedirect(hostile, "/sign-in");
    expect(hostile.headers.get("location")).not.toContain("attacker");

    // A valid legacy preview PIN session never grants production access.
    const { token } = createPreviewSessionToken();
    const previewOnly = { [PREVIEW_ACCESS_COOKIE]: token };
    for (const path of ["/", "/dashboard", "/finance/workbench", "/development/blueprint"]) {
      expectRedirect(proxy(request(path, { cookies: previewOnly })), "/sign-in");
    }
    expectRedirect(proxy(request("/access", { cookies: previewOnly })), "/sign-in");
  });

  it("removes the production PIN verification and logout endpoints", () => {
    vi.stubEnv("NODE_ENV", "production");
    withPilot();

    for (const path of ["/api/access/verify", "/api/access/logout"]) {
      const response = proxy(request(path, { method: "POST" }));
      expect(response.status).toBe(404);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("cache-control")).toBe(PREVIEW_NO_STORE);
    }
  });

  it("keeps the approved Google sign-in page and OAuth routes reachable", () => {
    vi.stubEnv("NODE_ENV", "production");
    withPilot();

    for (const pathname of [
      "/sign-in",
      "/auth/com/start",
      "/auth/com/callback",
      "/auth/com/mfa",
      "/auth/com/activity",
      "/auth/com/logout",
      "/auth/com/profile",
    ]) {
      expectNext(proxy(request(pathname)));
    }
    expectNext(proxy(request("/api/health")), false);
  });

  it("sends signed-out protected requests to Google sign-in without redirect loops", () => {
    vi.stubEnv("NODE_ENV", "production");
    withPilot();

    for (const pathname of [
      "/dashboard",
      "/finance/workbench",
      "/development/blueprint",
      "/field-gateway/dashboard",
      "/requisitions/field-requisitions",
    ]) {
      expectRedirect(proxy(request(pathname)), "/sign-in");
    }
    const signIn = proxy(request("/sign-in"));
    expectNext(signIn);
    expect(signIn.headers.get("location")).toBeNull();

    const api = proxy(request("/api/preview-test-missing"));
    expect(api.status).toBe(401);
    expect(api.headers.get("cache-control")).toBe(PREVIEW_NO_STORE);
  });

  it("preserves authorized routing for verified institutional sessions", () => {
    vi.stubEnv("NODE_ENV", "production");
    withPilot();
    const cookies = { [completionCookie]: "A".repeat(43) };

    expectRedirect(proxy(request("/", { cookies })), "/dashboard");
    expectNext(proxy(request("/dashboard", { cookies })));
    expectNext(proxy(request("/finance/workbench", { cookies })));

    // A malformed credential is not treated as an institutional session.
    expectRedirect(
      proxy(request("/dashboard", { cookies: { [completionCookie]: "short" } })),
      "/sign-in",
    );
  });

  it("fails closed when institutional configuration is missing", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("HSF_ERP_INSTITUTIONAL_AUTH", "");
    vi.stubEnv("HSF_ERP_ACCESS_GATE_ENABLED", "true");
    for (const [name, value] of Object.entries(previewConfig)) vi.stubEnv(name, value);
    const cookies = { [completionCookie]: "A".repeat(43) };

    expectRedirect(proxy(request("/")), "/sign-in");
    expectRedirect(proxy(request("/dashboard", { cookies })), "/sign-in");
    expectRedirect(proxy(request("/finance/workbench", { cookies })), "/sign-in");
    expectNext(proxy(request("/sign-in")));

    const api = proxy(request("/api/preview-test-missing"));
    expect(api.status).toBe(503);
    expect(api.headers.get("cache-control")).toBe(PREVIEW_NO_STORE);
  });
});

describe("isolated non-production preview gate", () => {
  function enablePreview() {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("HSF_ERP_ACCESS_GATE_ENABLED", "true");
    for (const [name, value] of Object.entries(previewConfig)) vi.stubEnv(name, value);
  }

  it("keeps the preview PIN for non-production development and preview contexts", () => {
    enablePreview();

    const access = proxy(request("/dashboard"));
    expectRedirect(access, "/access?returnTo=%2Fdashboard");
    expectNext(proxy(request("/access")));
    expect(proxy(request("/api/preview-test-missing")).status).toBe(401);

    const { token } = createPreviewSessionToken();
    const session = { [PREVIEW_ACCESS_COOKIE]: token };
    expectNext(proxy(request("/dashboard", { cookies: session })));
    const returnTo = proxy(
      request("/access?returnTo=%2Ffinance%2Fworkbench", { cookies: session }),
    );
    expect(returnTo.status).toBe(307);
    expect(returnTo.headers.get("location")).toBe("https://erp.hsfbd.org/finance/workbench");
  });

  it("releases only the institutional routes when the pilot is configured outside production", () => {
    enablePreview();
    withPilot();

    for (const pathname of [
      "/auth/com/start",
      "/auth/com/callback",
      "/auth/com/profile",
      "/auth/com/logout",
      "/sign-in",
      "/dashboard",
    ]) {
      const response = proxy(request(pathname));
      expect(response.headers.get("location"), pathname).toBeNull();
      expect(response.headers.get("x-middleware-next"), pathname).toBe("1");
    }

    for (const pathname of ["/finance/workbench", "/development/blueprint"]) {
      expect(proxy(request(pathname)).headers.get("location"), pathname).toContain("/access");
    }
    expectNext(proxy(request("/access")));
    expect(proxy(request("/api/preview-test-missing")).status).toBe(401);
  });
});
