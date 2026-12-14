/**
 * Targeted regression for the two-stage Google enrollment correction.
 *
 * Creates a disposable loopback PostgreSQL 17.12 cluster, applies only the
 * hash-pinned correction delta and the minimal roster schema, then exercises
 * the pre-creation hook with synthetic payloads and the post-creation identity
 * guard with synthetic auth tables. No hosted connection is made.
 *
 * Usage: HSF_PG_BIN=<17.12 bin> node scripts/hosted/verify-enrollment-correction.mjs
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const packageDir = join(root, "infrastructure/hosted-migration/dist");
const bin = process.env.HSF_PG_BIN;
if (!bin) throw new Error("Set HSF_PG_BIN to a verified PostgreSQL 17.12 bin directory");
const exe = (name) => join(bin, name + (process.platform === "win32" ? ".exe" : ""));
assert.match(execFileSync(exe("postgres"), ["--version"], { encoding: "utf8" }), /\b17\.12\b/);

const manifest = JSON.parse(readFileSync(join(packageDir, "manifest.json"), "utf8"));
const correction = manifest.scripts.find((script) => script.phase === "correction");
assert.ok(correction, "manifest has a correction script");
const correctionFile = join(packageDir, correction.file);
assert.equal(
  createHash("sha256").update(readFileSync(correctionFile, "utf8"), "utf8").digest("hex"),
  correction.sha256,
  "hash drift " + correction.file,
);

const work = mkdtempSync(join(tmpdir(), "hsf-enrollment-"));
const data = join(work, "data");
const port = 55437;
let server;
let logFd;
let passed = 0;
let failed = 0;
const ok = (text) => {
  passed += 1;
  console.log("PASS " + text);
};
const no = (text) => {
  failed += 1;
  console.log("FAIL " + text);
};
const review = (condition, text) => (condition ? ok(text) : no(text));

function psql(args) {
  return execFileSync(
    exe("psql"),
    ["-h", "127.0.0.1", "-p", String(port), "-U", "postgres", "-d", "probe", "-X", "-q", ...args],
    { encoding: "utf8", timeout: 60000 },
  ).trim();
}
const query = (sql) => psql(["-A", "-F", "|", "-t", "-c", sql]);

const email = "reader@gmail.com";
const authUser = "11111111-1111-4111-8111-111111111111";
const user = (overrides = {}) => ({
  id: authUser,
  aud: "authenticated",
  role: "authenticated",
  email,
  phone: "",
  app_metadata: { provider: "google", providers: ["google"] },
  user_metadata: {},
  identities: [],
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  is_anonymous: false,
  ...overrides,
});
const event = (overrides = {}) => ({
  metadata: {
    uuid: "22222222-2222-4222-8222-222222222222",
    time: "2026-01-01T00:00:00Z",
    name: "before-user-created",
    ip_address: "127.0.0.1",
  },
  user: user(overrides),
});
const call = (payload) =>
  query(
    `select hsf_auth_private.com_before_user_created('${JSON.stringify(payload)}'::jsonb)::text`,
  );
const allowed = (result) => result.startsWith("{}");
const denied = (result) =>
  result.includes('"http_code": 403') || result.includes('"http_code":403');

try {
  writeFileSync(join(work, "pw"), "unused\n", "ascii");
  execFileSync(
    exe("initdb"),
    [
      "-D",
      data,
      "-U",
      "postgres",
      "--auth=trust",
      "--encoding=UTF8",
      "--locale=C",
      "--no-instructions",
    ],
    { stdio: "pipe", timeout: 120000 },
  );
  logFd = openSync(join(work, "server.log"), "a");
  server = spawn(exe("postgres"), ["-D", data, "-p", String(port), "-h", "127.0.0.1"], {
    stdio: ["ignore", logFd, logFd],
    windowsHide: true,
  });
  closeSync(logFd);
  let ready = false;
  for (let i = 0; i < 100 && !ready; i += 1) {
    try {
      execFileSync(exe("pg_isready"), ["-h", "127.0.0.1", "-p", String(port), "-U", "postgres"], {
        stdio: "pipe",
      });
      ready = true;
    } catch {
      await new Promise((wait) => setTimeout(wait, 200));
    }
  }
  if (!ready) throw new Error("server did not start");
  execFileSync(exe("createdb"), ["-h", "127.0.0.1", "-p", port, "-U", "postgres", "probe"]);
  psql([
    "-c",
    `create role supabase_auth_admin nologin;
     create role anon nologin; create role authenticated nologin; create role service_role nologin;
     create schema hsf_auth_private;
     create table hsf_auth_private.com_roster_control (
       singleton boolean primary key default true check (singleton),
       enabled boolean not null default false);
     create table hsf_auth_private.com_google_roster (
       email varchar(254) primary key check (email = lower(email) and email <> ''));
     insert into hsf_auth_private.com_roster_control(singleton) values (true);`,
  ]);
  psql(["-f", correctionFile]);
  psql([
    "-c",
    `insert into hsf_auth_private.com_google_roster(email) values ('${email}');
     update hsf_auth_private.com_roster_control set enabled = true;`,
  ]);
  ok("minimal roster schema and hash-pinned correction applied");

  review(allowed(call(event())), "empty identities with Google and roster email is allowed");
  review(
    denied(call(event({ app_metadata: { provider: "github", providers: ["github"] } }))),
    "non-Google provider is denied",
  );
  review(
    denied(call(event({ app_metadata: { provider: "google", providers: ["google", "github"] } }))),
    "mixed provider list is denied",
  );
  review(denied(call(event({ email: "other@gmail.com" }))), "non-roster email is denied");
  review(denied(call(event({ is_anonymous: true }))), "anonymous user is denied");
  review(
    denied(
      call(
        event({
          app_metadata: { provider: "github", providers: ["github"] },
          user_metadata: { provider: "google", email },
        }),
      ),
    ),
    "user_metadata cannot spoof the provider",
  );
  review(denied(call(event({ email: "reader@gmail" }))), "malformed email is denied");
  review(
    allowed(call(event({ email: "Reader@Gmail.com" }))),
    "case-normalized roster email is allowed",
  );
  psql(["-c", "update hsf_auth_private.com_roster_control set enabled = false"]);
  review(denied(call(event())), "closed roster control denies");
  psql(["-c", "update hsf_auth_private.com_roster_control set enabled = true"]);

  psql([
    "-c",
    `create schema auth;
     create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
     create table auth.identities (user_id uuid, provider text, identity_data jsonb);
     insert into auth.users values ('${authUser}', '${email}', clock_timestamp());
     insert into auth.identities values ('${authUser}', 'google',
       jsonb_build_object('sub','google-sub-123','email','${email}','email_verified',true));
     insert into auth.users values ('33333333-3333-4333-8333-333333333333', 'unverified@gmail.com', clock_timestamp());
     insert into auth.identities values ('33333333-3333-4333-8333-333333333333', 'google',
       jsonb_build_object('sub','google-sub-unverified','email','unverified@gmail.com','email_verified',false));
     insert into auth.users values ('44444444-4444-4444-8444-444444444444', 'github@gmail.com', clock_timestamp());
     insert into auth.identities values ('44444444-4444-4444-8444-444444444444', 'github',
       jsonb_build_object('sub','github-sub','email','github@gmail.com','email_verified',true));`,
  ]);
  const subject = (id, address) =>
    query(
      `select coalesce((select i.identity_data->>'sub'
        from auth.identities i join auth.users u on u.id = i.user_id
        where u.id = '${id}' and i.provider = 'google'
          and lower(i.identity_data->>'email') = lower('${address}')
          and (i.identity_data->>'email_verified')::boolean is true
          and u.email_confirmed_at is not null
        limit 1), '')`,
    );
  review(subject(authUser, email) === "google-sub-123", "post-creation Google subject is verified");
  review(
    subject("33333333-3333-4333-8333-333333333333", "unverified@gmail.com") === "",
    "unverified email is rejected after creation",
  );
  review(
    subject("44444444-4444-4444-8444-444444444444", "github@gmail.com") === "",
    "non-Google identity is rejected after creation",
  );
} catch (error) {
  no("targeted check aborted: " + (error?.message ?? error));
} finally {
  if (server) {
    server.kill();
    await new Promise((done) => server.once("exit", done));
  }
  rmSync(work, { recursive: true, force: true });
  console.log(`SUMMARY ${passed} PASS / ${failed} FAIL`);
  process.exit(failed === 0 ? 0 : 1);
}
