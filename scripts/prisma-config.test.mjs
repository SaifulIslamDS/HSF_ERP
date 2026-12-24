/**
 * Credential-free Prisma Client generation.
 *
 * `prisma generate` must not require DATABASE_URL because the Netlify backend
 * build supplies only runtime database variables. Database-dependent commands
 * must still fail closed when the datasource configuration is absent.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const database = fileURLToPath(new URL("../packages/database/", import.meta.url));
const require = createRequire(join(database, "package.json"));
const prisma = require.resolve("prisma/build/index.js");

function withoutDatabaseConfiguration() {
  const env = { ...process.env };
  delete env.DATABASE_URL;
  delete env.HSF_COM_API_DATABASE_URL;
  delete env.HSF_COM_WEB_DATABASE_URL;
  delete env.HSF_COM_MIGRATION_DATABASE_URL;
  env.DOTENV_CONFIG_PATH = join(database, ".env.prisma-config-test-absent");
  env.CHECKPOINT_DISABLE = "1";
  env.PRISMA_HIDE_UPDATE_MESSAGE = "1";
  return env;
}

function runPrisma(...args) {
  assert.ok(existsSync(prisma), "Prisma CLI is not installed");
  return spawnSync(process.execPath, [prisma, ...args], {
    cwd: database,
    env: withoutDatabaseConfiguration(),
    encoding: "utf8",
    timeout: 60_000,
  });
}

test("prisma generate succeeds without DATABASE_URL", () => {
  const result = runPrisma("generate");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /Generated Prisma Client/);
  assert.ok(existsSync(join(database, "src/generated/client.ts")));
});

test("prisma migrate status still requires DATABASE_URL", () => {
  const result = runPrisma("migrate", "status");
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /datasource\.url property is required/i);
});

test("prisma db pull still requires DATABASE_URL", () => {
  const result = runPrisma("db", "pull", "--print");
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /datasource\.url property is required/i);
});
