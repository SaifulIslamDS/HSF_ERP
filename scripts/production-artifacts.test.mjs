/**
 * Production artifact isolation: the ordinary build must not emit the
 * synthetic demonstration API, the pilot credential exchange or any fixture
 * machinery. Run after `pnpm build` (or at least `pnpm --filter @hsf/api build`).
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = join(root, "apps/api/dist");

function walk(directory) {
  const files = [];
  for (const entry of readdirSync(directory)) {
    const absolute = join(directory, entry);
    if (statSync(absolute).isDirectory()) files.push(...walk(absolute));
    else files.push(absolute);
  }
  return files;
}

test("ordinary API build excludes the synthetic demo and pilot entry points", () => {
  assert.ok(existsSync(dist), "apps/api/dist is missing; run the API build first");
  assert.equal(existsSync(join(dist, "demo")), false, "dist/demo must not be built");
  assert.equal(
    existsSync(join(dist, "modules/pilot")),
    false,
    "dist/modules/pilot must not be built",
  );
});

test("ordinary API build contains no demo credential or fixture machinery", () => {
  const forbidden = [
    "HSF_DEMO_BRIDGE_SECRET",
    "x-demo-bridge",
    "DemoCredentialsModule",
    "SyntheticFinanceModule",
  ];
  for (const file of walk(dist)) {
    if (!file.endsWith(".js") && !file.endsWith(".mjs")) continue;
    const text = readFileSync(file, "utf8");
    for (const marker of forbidden) {
      assert.equal(
        text.includes(marker),
        false,
        relative(root, file) + " must not reference " + marker,
      );
    }
  }
});

test("the Netlify entry keeps health and gates the pilot behind its validated switch", () => {
  const config = readFileSync(join(root, "apps/api/netlify.toml"), "utf8");
  assert.match(config, /includedFiles\s*=\s*\[/);
  assert.doesNotMatch(config, /demo/i);
  const entry = readFileSync(join(root, "apps/api/netlify/server/index.mjs"), "utf8");
  assert.match(entry, /health\.module\.js/);
  // The institutional pilot is composed only after its server contract validates;
  // an unresolved pilot bundle falls back to the accepted health-only server.
  assert.match(entry, /dist\/hosted\/module\.js/);
  assert.match(entry, /createHostedComModule/);
  assert.match(entry, /catch/);
  assert.doesNotMatch(entry, /demo/i);
});
