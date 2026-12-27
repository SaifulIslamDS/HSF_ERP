/**
 * Verifies the Netlify API package contract for the hosted pilot.
 *
 * The backend project publishes `apps/api/public` and serves the NestJS entry
 * from `apps/api/netlify/server/index.mjs` with an explicit `includedFiles`
 * list. This check proves the compiled pilot path is inside that list, that
 * every relative import in the graph resolves to an included file, and that
 * every bare dependency is declared by the API package and resolvable.
 *
 * Run after `pnpm --filter @hsf/api build`.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const api = join(root, "apps/api");
const entry = join(api, "netlify/server/index.mjs");
let passed = 0;
const ok = (text) => {
  passed += 1;
  console.log("PASS " + text);
};

const config = readFileSync(join(api, "netlify.toml"), "utf8");
const list = /includedFiles\s*=\s*\[([\s\S]*?)\]/.exec(config);
assert.ok(list, "includedFiles is declared");
const patterns = [...list[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
ok("includedFiles declares " + patterns.length + " entries");

function covered(path) {
  const normalized = path.replaceAll("\\", "/");
  return patterns.some((pattern) => {
    if (pattern.endsWith("/**")) return normalized.startsWith(pattern.slice(0, -2));
    return normalized === pattern;
  });
}

const required = [
  "apps/api/package.json",
  "apps/api/dist/modules/health/health.module.js",
  "apps/api/dist/hosted/module.js",
  "apps/api/dist/modules/administration/local-com-staging.js",
  "apps/api/dist/modules/administration/organization-profile.module.js",
  "apps/api/dist/modules/auth/jwks-verifier.js",
  "packages/auth/dist/es256.js",
  "packages/auth/dist/hosted-environment.js",
  "packages/database/dist/com-profile-access.js",
  "packages/database/dist/com-flow-store.js",
  "packages/database/dist/postgres-tls.js",
];
for (const path of required) {
  assert.ok(existsSync(join(root, path)), "missing " + path);
  assert.ok(covered(path), path + " is outside includedFiles");
}
ok("every compiled pilot artifact exists and is inside includedFiles");

// Walk relative imports from the Netlify entry and the hosted module.
const seen = new Set();
const pending = [entry, join(api, "dist/hosted/module.js")];
const bare = new Set();
while (pending.length > 0) {
  const file = pending.pop();
  if (seen.has(file)) continue;
  seen.add(file);
  assert.ok(existsSync(file) && statSync(file).isFile(), "unresolved file " + file);
  const source = readFileSync(file, "utf8");
  for (const match of source.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
    const specifier = match[1];
    if (specifier.startsWith(".")) {
      const target = join(file, "..", specifier);
      assert.ok(existsSync(target), "unresolved relative import " + specifier + " in " + file);
      assert.ok(
        covered(relative(root, target)),
        relative(root, target) + " is imported but not included",
      );
      pending.push(target);
    } else if (!specifier.startsWith("node:")) {
      bare.add(specifier);
    }
  }
}
ok("relative import graph of " + seen.size + " files stays inside includedFiles");

const manifest = JSON.parse(readFileSync(join(api, "package.json"), "utf8"));
const apiRequire = createRequire(join(api, "package.json"));
const packageName = (specifier) =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

function packageManifest(dependency) {
  const direct = join(api, "node_modules", dependency, "package.json");
  if (existsSync(direct))
    return {
      directory: join(api, "node_modules", dependency),
      json: JSON.parse(readFileSync(direct, "utf8")),
    };
  const resolved = apiRequire.resolve(dependency + "/package.json");
  return { directory: join(resolved, ".."), json: JSON.parse(readFileSync(resolved, "utf8")) };
}

for (const specifier of bare) {
  const dependency = packageName(specifier);
  assert.ok(
    manifest.dependencies?.[dependency] || manifest.devDependencies?.[dependency],
    dependency + " is imported but not declared by @hsf/api",
  );
  const { directory, json } = packageManifest(dependency);
  const subpath = specifier === dependency ? "." : "." + specifier.slice(dependency.length);
  const entry = json.exports?.[subpath];
  const target =
    typeof entry === "string"
      ? entry
      : (entry?.import ?? entry?.default ?? json.main ?? "index.js");
  assert.ok(
    target && existsSync(join(directory, target)),
    specifier + " has no resolvable ESM entry (" + target + ")",
  );
}
ok(
  "all " +
    bare.size +
    " bare imports are declared with resolvable entries: " +
    [...bare].sort().join(", "),
);

// The pilot needs these specifically at runtime.
for (const dependency of ["@hsf/auth", "@hsf/database", "@prisma/adapter-pg", "pg"]) {
  assert.ok(manifest.dependencies?.[dependency], dependency + " must be a runtime dependency");
  assert.ok(
    existsSync(join(api, "node_modules", dependency, "package.json")),
    dependency + " is not installed for the API package",
  );
}
const databaseManifest = JSON.parse(
  readFileSync(join(root, "packages/database/package.json"), "utf8"),
);
assert.ok(
  databaseManifest.dependencies?.["@prisma/client"],
  "@prisma/client must stay a dependency of the package that owns the generated client",
);
assert.ok(
  existsSync(join(root, "packages/database/node_modules/@prisma/client/package.json")),
  "@prisma/client is not installed for the database package",
);
ok("Prisma, pg and both workspace packages are declared and installed for their owners");

const netlifyConfig = readFileSync(join(api, "netlify.toml"), "utf8");
assert.match(netlifyConfig, /path = "\/api\/v1\/health"/);
assert.match(netlifyConfig, /command = "corepack pnpm exec turbo run build --filter=@hsf\/api"/);
ok("the backend keeps its health route and package-specific build command");

console.log(`SUMMARY ${passed} PASS / 0 FAIL`);
