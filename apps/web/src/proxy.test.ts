import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { proxy } from "./proxy";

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

function request(pathname: string) {
  return new NextRequest(new URL(pathname, "https://erp.hsfbd.org"));
}

it("keeps the preview PIN on the pilot routes until the pilot is configured", () => {
  vi.stubEnv("NODE_ENV", "production");
  expect(proxy(request("/auth/com/start")).headers.get("location")).toContain("/access");
  expect(proxy(request("/sign-in")).headers.get("location")).toContain("/access");
});

it("releases only the institutional routes from the preview PIN", () => {
  vi.stubEnv("NODE_ENV", "production");
  for (const [name, value] of Object.entries(pilot)) vi.stubEnv(name, value);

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
  // The PIN screen itself and the health probe always stay reachable.
  for (const pathname of ["/access", "/api/health"]) {
    expect(proxy(request(pathname)).headers.get("location"), pathname).toBeNull();
  }
});
