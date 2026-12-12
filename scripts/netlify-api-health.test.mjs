import assert from "node:assert/strict";
import { once } from "node:events";
import { Server } from "node:http";
import { test } from "node:test";

import { comSessionApiPaths } from "../packages/auth/dist/session-trust.js";

test("the Netlify Server entry exports an unbound health-only NestJS server", async (t) => {
  const { default: server } = await import("../apps/api/netlify/server/index.mjs");
  assert.ok(server instanceof Server);
  assert.equal(server.listening, false);

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(
    () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );

  const address = server.address();
  assert.equal(address.address, "127.0.0.1");
  const origin = "http://127.0.0.1:" + address.port;
  const response = await globalThis.fetch(origin + "/api/v1/health");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
  const { status, service, timestamp, version, ...extra } = await response.json();
  assert.equal(status, "ok");
  assert.equal(service, "hsf-api");
  assert.ok(Number.isFinite(Date.parse(timestamp)));
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(extra, {});

  for (const [method, path] of [
    ["GET", "/"],
    ["GET", "/api/v1"],
    ["POST", "/api/v1/health"],
    ["GET", "/api/v1/administration/organization-profile"],
    ...Object.values(comSessionApiPaths).map((path) => ["POST", path]),
  ]) {
    const unavailable = await globalThis.fetch(origin + path, { method });
    assert.equal(unavailable.status, 404, method + " " + path);
    await unavailable.body.cancel();
  }
});
