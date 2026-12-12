import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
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
let server;
let origin;
let session;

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

function submit(value, returnTo = "/dashboard") {
  return request("/api/access/verify", {
    method: "POST",
    body: new URLSearchParams({ pin: value, returnTo }),
  });
}

function assertNoStorage(response, status, label) {
  assert.equal(response.status, status, label);
  const cacheControl = response.headers.get("cache-control");
  assert.equal(cacheControl, noStore, label);
}

function destination(response) {
  return new URL(response.headers.get("location"), origin);
}

async function startPreview(idleMinutes = "") {
  await access(new URL("../apps/web/.next/BUILD_ID", import.meta.url));
  const port = await availablePort();
  origin = "http://127.0.0.1:" + port;
  const env = {
    ...process.env,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    HSF_ERP_ACCESS_GATE_ENABLED: "true",
    HSF_ERP_BLUEPRINT_REFERENCE: "true",
    HSF_DEMO_MODE: "local-synthetic",
    HSF_DEMO_API_URL: "http://127.0.0.1:" + port,
    HSF_DEMO_BRIDGE_SECRET: randomBytes(32).toString("hex"),
    HSF_ERP_ACCESS_PIN: pin,
    HSF_ERP_ACCESS_SECRET: randomBytes(48).toString("hex"),
    HSF_ERP_PUBLIC_URL: origin,
    HSF_ALLOWED_GOOGLE_EMAILS: "runtime-isolation@example.invalid",
    // Empty overrides also prevent a local dotenv file from supplying test settings.
    HSF_ERP_ACCESS_SESSION_HOURS: "",
    HSF_ERP_ACCESS_IDLE_MINUTES: idleMinutes,
    DATABASE_URL: "postgresql://placeholder:placeholder@127.0.0.1:5432/placeholder",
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

async function assertIdleFlight(page, cookie, minutes) {
  const flight = await request(page, { headers: { Cookie: cookie, RSC: "1" } });
  assertNoStorage(flight, 200, page + " Flight");
  assert.ok(flight.headers.get("content-type")?.startsWith("text/x-component"));
  const payload = await flight.text();
  assert.ok(
    new RegExp(`"enabled":true,"idleMinutes":${minutes}(?=[,}])`).test(payload),
    `Expected ${minutes}-minute enabled idle timer on ${page}`,
  );
}

test("anonymous page redirects, access screen, and API denials prohibit storage", async () => {
  for (const page of ["/", "/dashboard", modulePath]) {
    const response = await request(page);
    assertNoStorage(response, 307, page);
    assert.equal(destination(response).pathname, "/access");
    assert.equal(destination(response).searchParams.get("returnTo"), page);
  }
  const flight = await request("/dashboard", { headers: { RSC: "1" } });
  assertNoStorage(flight, 307, "anonymous dashboard Flight");
  assert.equal(destination(flight).pathname, "/access");
  const forbidden = await request(unknownApi);
  assertNoStorage(forbidden, 401, "anonymous API");
  assert.deepEqual(await forbidden.json(), { error: "HSF ERP preview access is required." });

  const accessPage = await request("/access");
  assertNoStorage(accessPage, 200, "access screen");
  const text = (await accessPage.text()).replaceAll(/<!--.*?-->/g, "");
  assert.ok(text.includes("after 30 minutes of inactivity"), "default idle time");
});

test("authentication responses prohibit storage and set secure cookie attributes", async () => {
  for (const [value, error] of [
    ["invalid format", "format"],
    [wrongPin, "invalid"],
  ]) {
    const response = await submit(value);
    assertNoStorage(response, 303, error);
    assert.equal(destination(response).searchParams.get("error"), error);
    assert.equal(response.headers.has("set-cookie"), false);
  }

  const returnTo = modulePath + "?qa=local";
  const response = await submit(pin, returnTo);
  assertNoStorage(response, 303, "accepted PIN");
  assert.equal(destination(response).origin, origin);
  assert.equal(destination(response).pathname + destination(response).search, returnTo);

  const cookie = response.headers.get("set-cookie") ?? "";
  for (const attribute of [
    /;\s*HttpOnly\b/i,
    /;\s*Secure\b/i,
    /;\s*SameSite=Lax\b/i,
    /;\s*Max-Age=43200\b/i,
  ]) {
    assert.ok(attribute.test(cookie), "expected preview cookie attribute " + attribute);
  }
  session = cookie.split(";")[0];
});

test("a preview PIN grants no ERP identity and HTML and Flight prohibit storage", async () => {
  assert.ok(session, "synthetic preview session is available");
  const headers = { Cookie: session };
  const dashboard = await request("/dashboard", { headers });
  assertNoStorage(dashboard, 307, "dashboard requires institutional sign-in");
  assert.equal(destination(dashboard).href, origin + "/sign-in");
  const login = await request("/sign-in", { headers });
  assertNoStorage(login, 200, "institutional sign-in HTML");
  assert.match(await login.text(), /Authorized personnel only/);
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
    const html = await request(page, { headers });
    assertNoStorage(html, 404, page + " HTML");
    assert.ok(html.headers.get("content-type")?.startsWith("text/html"));
    assert.doesNotMatch(
      await html.text(),
      /All information displayed is synthetic|Synthetic Unauthorized Identity/,
    );
  }
  for (const page of ["/dashboard", modulePath, "/sign-in"]) {
    await assertIdleFlight(page, session, 30);
  }
  for (const path of [
    unknownApi,
    "/api/v1/demo/credentials/requester",
    "/api/v1/finance/a2phc/dashboard",
  ]) {
    const api = await request(path, { headers });
    assertNoStorage(api, 404, path);
    assert.equal(api.headers.has("set-cookie"), false);
  }
});

test("public branding, hashed static assets, and health remain available", async () => {
  const accessPage = await request("/access");
  const assetPath = (await accessPage.text()).match(/\/_next\/static\/[^"'<> ]+\.(?:js|css)/)?.[0];
  assert.ok(assetPath, "a built hashed asset is referenced in the access page");
  const staticAsset = await request(assetPath);
  assert.equal(staticAsset.status, 200);
  const cache = staticAsset.headers.get("cache-control") ?? "";
  assert.match(cache, /(?:^|,\s*)public(?:,|$)/i);
  assert.match(cache, /(?:^|,\s*)immutable(?:,|$)/i);
  assert.match(cache, /(?:^|,\s*)max-age=[1-9]\d*(?:,|$)/i);
  await staticAsset.body?.cancel();

  const branding = await request("/branding/hsf-mark.png");
  assert.equal(branding.status, 200);
  assert.match(branding.headers.get("cache-control") ?? "", /(?:^|,\s*)public(?:,|$)/i);
  await branding.body?.cancel();

  const health = await request("/api/health");
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, "ok");
});

test("the normal web build leaves COM auth and functional profile wiring disabled", async () => {
  const callback = await request("/auth/com/callback?code=synthetic-probe", {
    headers: { Cookie: session },
  });
  assertNoStorage(callback, 404, "unregistered COM callback");
  assert.equal(callback.headers.has("set-cookie"), false);

  for (const action of ["start", "mfa", "activity", "logout"]) {
    const response = await request("/auth/com/" + action, {
      method: "POST",
      headers: { Cookie: session, Origin: origin },
    });
    assert.ok([404, 405].includes(response.status), "unregistered COM action");
    assert.equal(response.headers.has("set-cookie"), false);
    await response.body?.cancel();
  }

  const profile = await request("/administration/organization-profile", {
    headers: { Cookie: session },
  });
  assertNoStorage(profile, 404, "profile blueprint excluded in production");
  const html = await profile.text();
  assert.ok(!html.includes("All information displayed is synthetic"));
  assert.ok(!html.includes("Synthetic COM Head Office profile for integration testing."));
});

test("safe fallback, logout, and throttled sign-in prohibit storage", async () => {
  const external = await submit(pin, "https://outside.example/");
  assertNoStorage(external, 303, "unsafe return");
  assert.equal(destination(external).origin, origin);
  assert.equal(destination(external).pathname, "/dashboard");

  const logout = await request("/api/access/logout", {
    method: "POST",
    headers: { Cookie: session },
  });
  assertNoStorage(logout, 303, "logout");
  assert.equal(destination(logout).pathname, "/access");
  assert.ok(/;\s*Max-Age=0\b/i.test(logout.headers.get("set-cookie") ?? ""), "clears cookie");
  assertNoStorage(await request("/dashboard"), 307, "fresh dashboard after logout");

  for (const expected of ["invalid", "invalid", "invalid", "invalid", "rate"]) {
    const response = await submit(wrongPin);
    assertNoStorage(response, 303, "failed PIN");
    assert.equal(destination(response).searchParams.get("error"), expected);
    assert.equal(response.headers.has("set-cookie"), false);
  }
  const blocked = await submit(pin);
  assertNoStorage(blocked, 303, "correct PIN during lockout");
  assert.equal(destination(blocked).searchParams.get("error"), "rate");
  assert.equal(blocked.headers.has("set-cookie"), false);
});

test("a runtime-only idle override reaches both pages without rebuilding", async () => {
  await stopPreview();
  await startPreview("7");

  const response = await submit(pin);
  assertNoStorage(response, 303, "accepted PIN after restart");
  const cookie = response.headers.get("set-cookie");
  assert.ok(cookie, "preview cookie issued");
  for (const page of ["/dashboard", modulePath]) {
    await assertIdleFlight(page, cookie.split(";")[0], 7);
  }
});
