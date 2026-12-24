import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomInt } from "node:crypto";
import { once } from "node:events";
import { access } from "node:fs/promises";
import { createServer } from "node:net";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL("../apps/web/", import.meta.url));
const noStore = "private, no-store, max-age=0";
const modulePath = "/requisitions/field-requisitions";
const unknownApi = "/api/preview-test-missing";
const pin = String(randomInt(100000, 1000000));
const wrongPin = pin === "100000" ? "100001" : "100000";
const previewSecret = randomBytes(48).toString("hex");
const completionCookie = "__Host-hsf-erp-completion-0123456789abcdef";
const completionValue = "A".repeat(43);
let server;
let origin;

const pilot = {
  HSF_ERP_INSTITUTIONAL_AUTH: "enabled",
  HSF_COM_ENVIRONMENT: "pilot",
  HSF_COM_RELEASE_ENVIRONMENT: "STAGING",
  HSF_COM_WEB_ORIGIN: "https://erp.hsfbd.org",
  HSF_COM_API_ORIGIN: "https://hsferp-api.netlify.app",
  HSF_SUPABASE_ORIGIN: "https://abcdefghijklmnop.supabase.co",
  HSF_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_example",
  HSF_COM_SESSION_PROOF_KEY: "A".repeat(43),
  HSF_ALLOWED_GOOGLE_EMAILS: "reader@gmail.com",
  HSF_COM_ORGANIZATION_ID: "11111111-1111-4111-8111-111111111111",
  HSF_COM_UNIT_ID: "22222222-2222-4222-8222-222222222222",
  HSF_COM_LOCATION_ID: "33333333-3333-4333-8333-333333333333",
};

const withoutPilot = Object.fromEntries(Object.keys(pilot).map((name) => [name, ""]));

function previewToken() {
  const expiresAt = Date.now() + 60 * 60 * 1000;
  const payload = `v1.${expiresAt}`;
  const signingKey = `${previewSecret}:hsf-erp-preview:${pin}`;
  const signature = createHmac("sha256", signingKey).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

async function availablePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve, reject) =>
    probe.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

function request(pathname, options = {}) {
  return fetch(new URL(pathname, origin), {
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
    ...options,
  });
}

function destination(response) {
  return new URL(response.headers.get("location"), origin);
}

function assertNoStorage(response, status, label) {
  assert.equal(response.status, status, label);
  assert.equal(response.headers.get("cache-control"), noStore, label);
}

function assertNoRedirectToLegacyGate(response, label) {
  const location = destination(response);
  assert.equal(location.href, origin + "/sign-in", label);
  assert.ok(!location.pathname.startsWith("/access"), label);
}

async function startPreview(overrides = {}) {
  await access(new URL("../apps/web/.next/BUILD_ID", import.meta.url));
  const port = await availablePort();
  origin = "http://127.0.0.1:" + port;
  const env = {
    ...process.env,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    // The legacy preview configuration is deliberately present to prove that
    // production never honours it.
    HSF_ERP_ACCESS_GATE_ENABLED: "true",
    HSF_ERP_ACCESS_PIN: pin,
    HSF_ERP_ACCESS_SECRET: previewSecret,
    HSF_ERP_PUBLIC_URL: origin,
    HSF_ERP_BLUEPRINT_REFERENCE: "",
    HSF_DEMO_MODE: "",
    HSF_COM_WEB_DATABASE_URL: "",
    HSF_COM_API_DATABASE_URL: "",
    HSF_ERP_ACCESS_SESSION_HOURS: "",
    HSF_ERP_ACCESS_IDLE_MINUTES: "",
    DATABASE_URL: "postgresql://placeholder:placeholder@127.0.0.1:5432/placeholder",
    ...withoutPilot,
    ...overrides,
  };

  server = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)],
    { cwd: web, env, stdio: "ignore", windowsHide: true },
  );
  let spawnError;
  server.once("error", (error) => {
    spawnError = error;
  });
  const deadline = Date.now() + 30000;
  while (!spawnError && server.exitCode === null && Date.now() < deadline) {
    const health = await request("/api/health", { signal: AbortSignal.timeout(1000) }).catch(
      () => null,
    );
    if (health?.ok) {
      await health.body?.cancel();
      return;
    }
    await delay(200);
  }
  throw new Error("The built Next.js app did not start on loopback.", { cause: spawnError });
}

async function stopPreview() {
  if (!server?.pid || server.exitCode !== null || server.signalCode !== null) return;
  const exited = once(server, "exit", { signal: AbortSignal.timeout(5000) });
  server.kill("SIGKILL");
  await exited;
}

before(() => startPreview());
after(stopPreview);

test("production root and legacy access routes redirect directly to Google sign-in", async () => {
  for (const page of [
    "/",
    "/dashboard",
    modulePath,
    "/finance/workbench",
    "/development/blueprint",
    "/field-gateway/dashboard",
  ]) {
    const response = await request(page);
    assertNoStorage(response, 307, page);
    assertNoRedirectToLegacyGate(response, page);
  }

  for (const path of [
    "/access",
    "/access?returnTo=%2F",
    "/access?returnTo=%2Ffinance%2Fworkbench",
    "/access?returnTo=https%3A%2F%2Fattacker.example%2F",
  ]) {
    const response = await request(path);
    assertNoStorage(response, 307, path);
    assertNoRedirectToLegacyGate(response, path);
  }

  const flight = await request("/dashboard", { headers: { RSC: "1" } });
  assertNoStorage(flight, 307, "anonymous dashboard Flight");
  assertNoRedirectToLegacyGate(flight, "anonymous dashboard Flight");
});

test("the approved Google-only sign-in page renders and fails closed when unconfigured", async () => {
  const login = await request("/sign-in");
  assertNoStorage(login, 200, "sign-in HTML");
  const html = await login.text();
  assert.match(html, /Human Safety Foundation/);
  assert.match(html, /Authorized personnel only/);
  assert.match(html, /Sign in with Google/);
  assert.match(html, /Institutional sign-in is not configured in this environment\./);
  assert.match(html, /<button[^>]*disabled[^>]*>Sign in with Google<\/button>/);
  assert.doesNotMatch(html, /Enter the 6-digit PIN|Access HSF ERP|\/api\/access\/verify/);

  const action = html.match(/<form[^>]*action="([^"]+)"/)?.[1];
  assert.equal(action, "/auth/com/start");

  // Following the production redirects terminates at sign-in without looping.
  const root = await request("/");
  const followed = await request(destination(root).pathname);
  assertNoStorage(followed, 200, "followed sign-in");
  assert.match(await followed.text(), /Sign in with Google/);
});

test("production PIN verification and logout endpoints are unavailable", async () => {
  for (const [value, expected] of [
    [pin, 404],
    [wrongPin, 404],
    ["invalid format", 404],
  ]) {
    const response = await request("/api/access/verify", {
      method: "POST",
      body: new URLSearchParams({ pin: value, returnTo: "/dashboard" }),
    });
    assertNoStorage(response, expected, "production PIN verification");
    assert.equal(response.headers.has("set-cookie"), false);
    assert.equal(response.headers.get("location"), null);
  }

  const logout = await request("/api/access/logout", {
    method: "POST",
    headers: { Cookie: `hsf_erp_preview_access=${previewToken()}` },
  });
  assertNoStorage(logout, 404, "production preview logout");
  assert.equal(logout.headers.has("set-cookie"), false);
});

test("a valid legacy preview PIN cookie never authorizes production access", async () => {
  const cookie = `hsf_erp_preview_access=${previewToken()}`;
  for (const page of ["/", "/dashboard", modulePath, "/finance/workbench", "/access"]) {
    const response = await request(page, { headers: { Cookie: cookie } });
    assertNoStorage(response, 307, page);
    assertNoRedirectToLegacyGate(response, page);
  }

  const api = await request(unknownApi, { headers: { Cookie: cookie } });
  assertNoStorage(api, 503, "preview cookie API");
  assert.deepEqual(await api.json(), { error: "HSF ERP sign-in is unavailable." });

  for (const path of ["/auth/com/start", "/auth/com/profile"]) {
    const response = await request(path, {
      method: path.endsWith("/start") ? "POST" : "GET",
      headers: { Cookie: cookie, Origin: origin },
    });
    assertNoStorage(response, 404, "unregistered production auth route");
    assert.equal(response.headers.has("set-cookie"), false);
  }
});

test("OAuth routes remain unregistered without approved configuration", async () => {
  const callback = await request("/auth/com/callback?code=synthetic-probe");
  assertNoStorage(callback, 404, "unregistered COM callback");
  assert.equal(callback.headers.has("set-cookie"), false);

  for (const action of ["start", "mfa", "activity", "logout"]) {
    const response = await request("/auth/com/" + action, {
      method: "POST",
      headers: { Origin: origin },
    });
    assert.ok([404, 405].includes(response.status), "unregistered COM action");
    assert.equal(response.headers.has("set-cookie"), false);
    await response.body?.cancel();
  }
});

test("public branding and health remain available", async () => {
  const login = await request("/sign-in");
  const assetPath = (await login.text()).match(/\/_next\/static\/[^"'<> ]+\.(?:js|css)/)?.[0];
  assert.ok(assetPath, "a built hashed asset is referenced in the sign-in page");
  const staticAsset = await request(assetPath);
  assert.equal(staticAsset.status, 200);
  await staticAsset.body?.cancel();

  const branding = await request("/branding/hsf-mark.png");
  assert.equal(branding.status, 200);
  await branding.body?.cancel();

  const health = await request("/api/health");
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, "ok");
});

test("configured production sign-in renders Google-only, routes verified sessions, and protects unreleased modules", async () => {
  await stopPreview();
  await startPreview(pilot);

  const login = await request("/sign-in");
  assertNoStorage(login, 200, "configured sign-in HTML");
  const html = await login.text();
  assert.match(html, /Sign in with Google/);
  assert.match(html, /Authorized personnel only/);
  assert.doesNotMatch(html, /not configured in this environment/);
  assert.doesNotMatch(html, /<button[^>]*disabled[^>]*>Sign in with Google<\/button>/);

  const root = await request("/");
  assertNoStorage(root, 307, "signed-out root");
  assertNoRedirectToLegacyGate(root, "signed-out root");
  const access = await request("/access?returnTo=%2Fdashboard");
  assertNoStorage(access, 307, "legacy access");
  assertNoRedirectToLegacyGate(access, "legacy access");

  const previewOnly = { Cookie: `hsf_erp_preview_access=${previewToken()}` };
  const previewDashboard = await request("/dashboard", { headers: previewOnly });
  assertNoStorage(previewDashboard, 307, "preview cookie dashboard");
  assertNoRedirectToLegacyGate(previewDashboard, "preview cookie dashboard");

  const signedIn = { Cookie: `${completionCookie}=${completionValue}` };
  const signedInRoot = await request("/", { headers: signedIn });
  assertNoStorage(signedInRoot, 307, "verified root");
  assert.equal(destination(signedInRoot).href, origin + "/dashboard");

  const dashboard = await request("/dashboard", { headers: signedIn });
  assert.ok([307, 308].includes(dashboard.status), "dashboard redirects to profile");
  assert.ok(
    (dashboard.headers.get("location") ?? "").endsWith("/auth/com/profile"),
    "dashboard destination is the released profile route",
  );

  // The hosted handler has no database configuration in this test and must
  // fail closed rather than exposing data.
  const profile = await request("/auth/com/profile", { headers: signedIn });
  assertNoStorage(profile, 503, "profile fails closed without database configuration");

  for (const page of [
    modulePath,
    "/finance/workbench",
    "/finance/workbench/requisitions",
    "/finance/workbench/requisitions/00000000-0000-4000-8000-000000000001",
    "/finance/workbench/cashbook",
    "/development/blueprint",
    "/development/blueprint/finance/dashboard",
    "/field-gateway/dashboard",
    "/finance/dashboard",
  ]) {
    const response = await request(page, { headers: signedIn });
    assert.equal(response.status, 404, page + " remains unreleased");
    assert.ok(response.headers.get("content-type")?.startsWith("text/html"), page + " HTML");
    assert.doesNotMatch(
      await response.text(),
      /All information displayed is synthetic|Synthetic Unauthorized Identity/,
    );
  }

  const api = await request(unknownApi);
  assert.equal(api.status, 401, "signed-out API denial");
  assert.equal(api.headers.get("cache-control"), noStore);
  assert.deepEqual(await api.json(), { error: "HSF ERP sign-in is required." });
});
