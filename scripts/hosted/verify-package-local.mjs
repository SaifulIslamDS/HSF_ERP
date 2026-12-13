/**
 * Local dress rehearsal of the hosted migration package.
 *
 * Creates a throwaway loopback PostgreSQL 17.12 cluster that imitates the
 * Supabase platform in the two ways that matter for this migration:
 *   * the `anon`, `authenticated` and `service_role` PostgREST roles exist;
 *   * an `ensure_rls` event trigger enables row level security on every new
 *     public table, exactly as the restored backup shows on the hosted project.
 *
 * It then applies the manifest scripts in their reviewed order, asserts the
 * pilot boundary, applies the rollback script and asserts the audit survives.
 * No hosted connection is made.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  openSync,
  closeSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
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
const organization = "11111111-1111-4111-8111-111111111111";
const unit = "22222222-2222-4222-8222-222222222222";
const location = "33333333-3333-4333-8333-333333333333";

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

const work = mkdtempSync(join(tmpdir(), "hsf-package-"));
const data = join(work, "cluster");
const password = "X" + createHash("sha256").update(work).digest("hex").slice(0, 24);
const owner = "owner_check";
let server;

function psql(port, args, user = owner) {
  return execFileSync(
    exe("psql"),
    ["-h", "127.0.0.1", "-p", String(port), "-U", user, "-d", "check", "-X", "-q", ...args],
    { encoding: "utf8", env: { ...process.env, PGPASSWORD: password, PGSSLMODE: "disable" } },
  ).trim();
}
const query = (port, sql) => psql(port, ["-t", "-A", "-v", "ON_ERROR_STOP=1", "-c", sql]);

async function main() {
  const port = await new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const value = probe.address().port;
      probe.close(() => done(value));
    });
  });

  writeFileSync(join(work, "pw"), password + "\n", "ascii");
  execFileSync(
    exe("initdb"),
    [
      "-D",
      data,
      "--username=" + owner,
      "--pwfile=" + join(work, "pw"),
      "--auth=scram-sha-256",
      "--encoding=UTF8",
      "--locale=C",
      "--no-instructions",
    ],
    { stdio: "pipe" },
  );
  writeFileSync(join(data, "pg_hba.conf"), "host all all 127.0.0.1/32 scram-sha-256\n", "ascii");
  writeFileSync(
    join(data, "postgresql.conf"),
    `listen_addresses='127.0.0.1'\nport=${port}\ncluster_name='package_check'\ntimezone='UTC'\nssl=off\nlogging_collector=off\n`,
    "ascii",
  );
  const logFd = openSync(join(work, "postgres.log"), "a");
  server = spawn(exe("postgres"), ["-D", data], {
    stdio: ["ignore", logFd, logFd],
    windowsHide: true,
  });
  closeSync(logFd);

  let ready = false;
  for (let i = 0; i < 150 && !ready; i += 1) {
    try {
      execFileSync(
        exe("pg_isready"),
        ["-h", "127.0.0.1", "-p", String(port), "-U", owner, "-d", "postgres"],
        { stdio: "pipe" },
      );
      ready = true;
    } catch {
      await new Promise((wait) => setTimeout(wait, 200));
    }
  }
  assert.ok(ready, "disposable server did not start");
  execFileSync(exe("createdb"), ["-h", "127.0.0.1", "-p", String(port), "-U", owner, "check"], {
    env: { ...process.env, PGPASSWORD: password, PGSSLMODE: "disable" },
  });
  ok("fresh PostgreSQL 17.12 cluster ready on loopback");

  // Supabase platform shims.
  psql(port, [
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    `create role anon nologin; create role authenticated nologin; create role service_role nologin;
     create function public.rls_auto_enable() returns event_trigger language plpgsql as $$
     declare cmd record;
     begin
       for cmd in select * from pg_event_trigger_ddl_commands() where command_tag = 'CREATE TABLE' loop
         execute format('alter table if exists %s enable row level security', cmd.object_identity);
       end loop;
     end $$;
     create event trigger ensure_rls on ddl_command_end when tag in ('CREATE TABLE')
       execute function public.rls_auto_enable();`,
  ]);
  ok("platform shims installed: PostgREST roles and force-RLS event trigger");

  // Simulate the hosted default ACLs reported by preflight: client roles receive
  // table, sequence and function privileges on new objects.
  psql(port, [
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    `alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
     alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
     alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
     alter default privileges grant all on tables to anon, authenticated, service_role;
     alter default privileges grant all on sequences to anon, authenticated, service_role;
     alter default privileges grant all on functions to anon, authenticated, service_role;`,
  ]);
  ok("hosted-style client default ACLs installed");

  const lockdown = manifest.scripts.find((script) => script.phase === "pre");
  assert.ok(lockdown, "manifest has a client-role default-privilege lockdown");
  const lockdownFile = join(packageDir, lockdown.file);
  assert.equal(
    createHash("sha256").update(readFileSync(lockdownFile, "utf8"), "utf8").digest("hex"),
    lockdown.sha256,
    "hash drift " + lockdown.file,
  );
  psql(port, ["-v", "ON_ERROR_STOP=1", "-f", lockdownFile]);
  ok("applied " + lockdown.file);
  review(
    query(
      port,
      "select count(*) from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a join pg_roles r on r.oid = a.grantee where r.rolname in ('anon','authenticated','service_role')",
    ) === "0",
    "no client-role default ACL grants remain",
  );
  review(
    query(
      port,
      "select count(*) from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a where a.grantee = 0",
    ) === "0",
    "no PUBLIC default ACL grants remain",
  );

  // Reviewed order. Provisioning runs after the approved master data exists.
  const order = manifest.scripts.filter(
    (script) =>
      script.phase === "baseline" ||
      (script.phase === "pilot" && script.file !== "07-runtime-provisioning.sql"),
  );
  for (const script of order) {
    const file = join(packageDir, script.file);
    const digest = createHash("sha256").update(readFileSync(file, "utf8"), "utf8").digest("hex");
    assert.equal(digest, script.sha256, "hash drift " + script.file);
    const args = [
      "-v",
      "ON_ERROR_STOP=1",
      "-v",
      `hsf_org=${organization}`,
      "-v",
      `hsf_unit=${unit}`,
      "-v",
      `hsf_location=${location}`,
      "-f",
      file,
    ];
    if (script.singleTransaction) args.unshift("-1");
    psql(port, args);
    ok("applied " + script.file);
  }

  review(
    query(port, "select count(*) from information_schema.tables where table_schema='public'") ===
      "0"
      ? false
      : true,
    "baseline created the public schema objects",
  );

  review(
    query(
      port,
      `select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ('public','hsf_auth_private') and c.relkind in ('r','p')
          and (has_table_privilege('anon', c.oid, 'SELECT')
            or has_table_privilege('authenticated', c.oid, 'SELECT')
            or has_table_privilege('service_role', c.oid, 'SELECT'))`,
    ) === "0",
    "no client role can select any core ERP table",
  );
  review(
    query(
      port,
      `select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public','hsf_auth_private') and p.proname <> 'rls_auto_enable'
          and (has_function_privilege('anon', p.oid, 'EXECUTE')
            or has_function_privilege('authenticated', p.oid, 'EXECUTE')
            or has_function_privilege('service_role', p.oid, 'EXECUTE'))`,
    ) === "0",
    "no client role can execute any core ERP function",
  );
  review(
    query(
      port,
      `select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ('public','hsf_auth_private') and c.relkind = 'S'
          and (has_sequence_privilege('anon', c.oid, 'USAGE')
            or has_sequence_privilege('authenticated', c.oid, 'USAGE')
            or has_sequence_privilege('service_role', c.oid, 'USAGE'))`,
    ) === "0",
    "no client role can use any core ERP sequence",
  );

  // Approved institutional master data is an owner precondition. The hash-pinned
  // master script is exercised here with clearly synthetic stand-ins.
  const master = manifest.scripts.find((script) => script.phase === "master");
  assert.ok(master, "manifest has a master-data script");
  const masterFile = join(packageDir, master.file);
  assert.equal(
    createHash("sha256").update(readFileSync(masterFile, "utf8"), "utf8").digest("hex"),
    master.sha256,
    "hash drift " + master.file,
  );
  psql(port, [
    "-v",
    "ON_ERROR_STOP=1",
    "-v",
    `hsf_org=${organization}`,
    "-v",
    `hsf_unit=${unit}`,
    "-v",
    `hsf_location=${location}`,
    "-v",
    "hsf_org_legal_name=Synthetic rehearsal organization",
    "-v",
    "hsf_org_short_name=CHECK",
    "-v",
    "hsf_unit_code=COM",
    "-v",
    "hsf_location_code=HEAD_OFFICE",
    "-v",
    "hsf_location_name=Synthetic Head Office",
    "-v",
    "hsf_location_type=OFFICE",
    "-f",
    masterFile,
  ]);
  ok("applied " + master.file + " with synthetic values");
  review(
    query(
      port,
      `select count(*) from operational_unit_locations
        where organization_id='${organization}' and unit_id='${unit}'
          and location_id='${location}' and status='ACTIVE'`,
    ) === "1",
    "approved scope is active and mapped before provisioning",
  );

  const provisioning = manifest.scripts.find(
    (script) => script.file === "07-runtime-provisioning.sql",
  );
  psql(port, [
    "-v",
    "ON_ERROR_STOP=1",
    "-v",
    `hsf_org=${organization}`,
    "-v",
    `hsf_unit=${unit}`,
    "-v",
    `hsf_location=${location}`,
    "-f",
    join(packageDir, provisioning.file),
  ]);
  ok("applied " + provisioning.file);
  const releases = query(
    port,
    "select state::text || '|' || coalesce(activated_at::text,'null')::text from com_profile_releases where environment='STAGING'",
  );
  review(
    releases === "DISABLED|null",
    "release is seeded DISABLED with no activation: " + releases,
  );
  review(
    query(
      port,
      "select count(*) from com_environment_bindings where environment='pilot' and api_role='hsf_com_pilot_api' and web_role='hsf_com_pilot_web'",
    ) === "1",
    "exactly one environment binding names both restricted logins",
  );
  review(
    query(port, "select enabled::text from hsf_auth_private.com_roster_control where singleton") ===
      "false",
    "enrollment starts closed",
  );
  review(
    query(port, "select count(*) from hsf_auth_private.com_google_roster") === "0",
    "hosted roster starts empty",
  );
  review(
    query(
      port,
      "select count(*) from pg_roles where rolname in ('hsf_com_pilot_api','hsf_com_pilot_web') and rolcanlogin and not rolbypassrls and not rolinherit",
    ) === "2",
    "both restricted logins are LOGIN, NOINHERIT and NOBYPASSRLS",
  );
  review(
    query(
      port,
      "select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and c.relrowsecurity",
    ) === "0",
    "provisioning disabled the platform-forced RLS on every public table",
  );
  review(
    query(
      port,
      "select (has_table_privilege('anon','users','SELECT') or has_table_privilege('authenticated','users','SELECT') or has_table_privilege('service_role','com_profile_audits','INSERT'))::text",
    ) === "false",
    "no client role holds table access in the public schema",
  );
  review(
    query(
      port,
      "select has_column_privilege('hsf_com_pilot_api','com_profile_releases','state','SELECT')::text",
    ) === "true",
    "API login can read the release row it re-checks",
  );
  review(
    query(
      port,
      "select has_table_privilege('hsf_com_pilot_api','com_profile_audits','SELECT')::text",
    ) === "false",
    "API login still cannot read the authorization audit",
  );

  // Effective privilege through SET ROLE on the real restricted logins.
  let denied = false;
  try {
    psql(port, [
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      "set role hsf_com_pilot_api; select count(*) from com_profile_audits",
    ]);
  } catch {
    denied = true;
  }
  review(denied, "API login is denied a direct audit read under SET ROLE");

  let webDenied = false;
  try {
    psql(port, [
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      "set role hsf_com_pilot_web; select count(*) from com_profile_grants",
    ]);
  } catch {
    webDenied = true;
  }
  review(webDenied, "web login is denied a direct grant read under SET ROLE");

  // Audit must survive rollback. The row is written by the restricted API login
  // so the platform environment trigger can stamp it.
  psql(port, [
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    `alter role hsf_com_pilot_api password '${password}'`,
  ]);
  psql(
    port,
    [
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      `insert into com_profile_audits (id,"timestamp",action,decision,reason,correlation_id,actor_id,organization_id,unit_id,location_id)
       values (gen_random_uuid(), clock_timestamp(), 'administration.organization.view','DENY','INVALID_IDENTITY',gen_random_uuid(),null,null,null,null)`,
    ],
    "hsf_com_pilot_api",
  );
  ok("restricted API login appended one authorization audit row");
  psql(port, ["-v", "ON_ERROR_STOP=1", "-c", "alter role hsf_com_pilot_api password null"]);

  const rollback = join(packageDir, "90-rollback-pilot.sql");
  psql(port, ["-v", "ON_ERROR_STOP=1", "-f", rollback]);
  ok("rollback script applied");

  review(
    query(port, "select count(*) from com_profile_releases") === "0",
    "rollback removed the pilot release row",
  );
  review(
    query(port, "select count(*) from com_environment_bindings") === "0",
    "rollback removed the environment binding",
  );
  review(
    query(
      port,
      "select count(*) from pg_roles where rolname in ('hsf_com_pilot_api','hsf_com_pilot_web')",
    ) === "0",
    "rollback dropped both restricted logins",
  );
  review(
    query(port, "select count(*) from com_profile_audits") === "1",
    "rollback preserved the authorization audit row",
  );
  review(
    query(port, "select enabled::text from hsf_auth_private.com_roster_control where singleton") ===
      "false",
    "rollback keeps enrollment closed",
  );
}

try {
  await main();
} catch (error) {
  no("rehearsal aborted: " + (error?.stdout?.toString?.() ?? error?.message ?? error));
} finally {
  if (server) {
    server.kill();
    await new Promise((done) => server.once("exit", done));
  }
  if (existsSync(work)) rmSync(work, { recursive: true, force: true });
  console.log(`SUMMARY ${passed} PASS / ${failed} FAIL`);
  process.exit(failed === 0 ? 0 : 1);
}
