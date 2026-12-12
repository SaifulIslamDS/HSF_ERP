/**
 * Provision or verify the dedicated local synthetic finance demonstration
 * database. Synthetic data only; loopback only; no production credentials.
 *
 * Usage: node scripts/demo/provision-demo.mjs [--reset]
 *
 * Requires the verified PostgreSQL 17.12 binaries in HSF_PG_BIN (only for
 * version assertions here; the cluster is started by start-demo.ps1) and the
 * environment written by scripts/demo/start-demo.ps1.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const reset = process.argv.includes("--reset");
const demoDir = process.env.HSF_DEMO_DIR ?? join(root, ".local-demo");
mkdirSync(demoDir, { recursive: true });

const fixtures = await import(
  pathToFileURL(join(root, "packages/database/dist/demo-fixtures.js")).href
);
const {
  DEMO_ENVIRONMENT,
  DEMO_ISSUER,
  DEMO_ORGANIZATION_ID,
  DEMO_AREAS,
  DEMO_ACTORS,
  DEMO_PERMISSIONS,
  DEMO_ROLES,
} = fixtures;

const requireDatabase = createRequire(pathToFileURL(join(root, "packages/database/package.json")));
const { Client } = requireDatabase("pg");

const required = (name) => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(name + " is required");
  return value;
};
const identifier = (name) => {
  const value = required(name);
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(value)) throw new Error(name + " is not a safe identifier");
  return value;
};
const password = (name) => {
  const value = required(name);
  if (!/^[A-Za-z0-9_-]{32,}$/.test(value)) throw new Error(name + " must be a generated secret");
  return value;
};

const host = required("HSF_DEMO_DB_HOST");
if (host !== "127.0.0.1") throw new Error("The demonstration database must bind loopback");
const port = Number(required("HSF_DEMO_DB_PORT"));
const database = identifier("HSF_DEMO_DB_NAME");
const owner = identifier("HSF_DEMO_OWNER");
const ownerPassword = password("HSF_DEMO_OWNER_PASSWORD");
const apiUser = identifier("HSF_DEMO_API_USER");
const apiPassword = password("HSF_DEMO_API_PASSWORD");
const webUser = identifier("HSF_DEMO_WEB_USER");
const webPassword = password("HSF_DEMO_WEB_PASSWORD");
const schemaVersion = "finance-demo-4";

const REVIEWED = {
  "docs/codex/COM-PROFILE-MIGRATION-PROPOSAL.md":
    "fe2c1e6379f5b9f4df664bcb35a9c7a998fdc76e11ce71c0727cd84e38010a60",
  "docs/codex/ERP-SESSION-MIGRATION-PROPOSAL.md":
    "a44225a1515e7a0b6471c10431d673a60dd00ab969f6ba28c4203b9d04af7e96",
  "docs/codex/COM-ENVIRONMENT-AND-FLOW-MIGRATION-PROPOSAL.md":
    "bcd5bee21e24cdbcb070044855b604b46e73fbbc5b153c686da8a698f1e74342",
  "docs/codex/P1-R-SCOPED-GRANT-MIGRATION-PROPOSAL.md":
    "048b8c42ba478f18b4a9fe099dd324323e9f74b1832ca9e4e8f007f1a34176af",
  "docs/codex/FINANCE-MVP-MIGRATION-PROPOSAL.md":
    "ee02578354f5d575631465fc935a895f136da29a6aad85e64f319b586dcb3bcb",
  "docs/codex/FINANCE-DEMO-READ-PROPOSAL.md":
    "863940293520bc304e0700eba16abb1d1e563504d2c6668599f1c58f2e17928d",
};

function sqlFence(relative) {
  const text = readFileSync(join(root, relative), "utf8");
  const fence = [...text.matchAll(/^```sql\n([\s\S]*?)^```\s*$/gm)][0];
  if (!fence) throw new Error("Missing SQL fence in " + relative);
  return fence[1];
}

function reviewedSql(relative) {
  const sql = sqlFence(relative);
  const digest = createHash("sha256").update(sql, "utf8").digest("hex");
  if (digest !== REVIEWED[relative]) {
    throw new Error("Reviewed SQL drifted: " + relative + " = " + digest);
  }
  return sql;
}

function baselineSql() {
  const cached = join(demoDir, "bootstrap.sql.txt");
  if (existsSync(cached)) return readFileSync(cached, "utf8");
  const schema = join(demoDir, "baseline.prisma");
  const source = execFileSync(
    "git",
    ["show", "c8d610f7409bb876168d3ab784cba8fbdfdb42e0:packages/database/prisma/schema.prisma"],
    { encoding: "utf8", cwd: root },
  );
  writeFileSync(schema, source.endsWith("\n") ? source : source + "\n", "utf8");
  execFileSync(
    process.execPath,
    [
      join(root, "packages/database/node_modules/prisma/build/index.js"),
      "migrate",
      "diff",
      "--config",
      join(root, "packages/database/prisma.config.ts"),
      "--from-empty",
      "--to-schema",
      schema,
      "--script",
      "-o",
      cached,
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        DATABASE_URL: "postgresql://placeholder:placeholder@127.0.0.1:1/placeholder",
        CHECKPOINT_DISABLE: "1",
      },
      stdio: "pipe",
    },
  );
  return readFileSync(cached, "utf8");
}

async function cluster() {
  const client = new Client({
    host,
    port,
    database: "postgres",
    user: owner,
    password: ownerPassword,
    ssl: false,
  });
  client.on("error", () => {});
  await client.connect();
  return client;
}

async function open() {
  const client = new Client({
    host,
    port,
    database,
    user: owner,
    password: ownerPassword,
    ssl: false,
  });
  client.on("error", () => {});
  await client.connect();
  return client;
}

async function roleSql(admin, name, secret) {
  await admin.query(
    `DO $do$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${name}') THEN
         CREATE ROLE ${name} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${secret}';
       ELSE
         ALTER ROLE ${name} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${secret}';
       END IF;
     END $do$`,
  );
}

const markerText = "HSF ERP LOCAL SYNTHETIC DEMO CLUSTER";

function verifyClusterMarker() {
  const marker = join(demoDir, "CLUSTER-MARKER");
  if (!existsSync(marker)) throw new Error("Demo cluster marker is missing: " + marker);
  const text = readFileSync(marker, "utf8");
  if (!text.includes(markerText) || !text.includes("database=" + database)) {
    throw new Error("Refusing to reset an unidentified cluster: " + marker);
  }
}

async function verifyResetDatabase(admin) {
  const existing = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [database]);
  if (existing.rowCount === 0) return;
  const client = new Client({
    host,
    port,
    database,
    user: owner,
    password: ownerPassword,
    ssl: false,
  });
  client.on("error", () => {});
  await client.connect();
  try {
    const marker = await client.query("SELECT value FROM demo_meta WHERE key = 'marker'");
    if (marker.rows[0]?.value !== "HSF ERP LOCAL SYNTHETIC DEMO") {
      throw new Error("Refusing to reset an unidentified database: " + database);
    }
  } catch (error) {
    throw new Error(
      "Refusing to reset database " +
        database +
        ": " +
        (error instanceof Error ? error.message : String(error)),
    );
  } finally {
    await client.end();
  }
}

async function ensureDatabase(admin) {
  if (reset) {
    verifyClusterMarker();
    await verifyResetDatabase(admin);
  }
  const existing = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [database]);
  if (reset && existing.rowCount === 1) {
    // Guarded reset: the caller has already verified the cluster marker and the
    // demo_meta row, and this database name is the fixed demonstration name.
    await admin.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
      [database],
    );
    await admin.query(`DROP DATABASE ${database}`);
    await admin.query(`CREATE DATABASE ${database} OWNER ${owner}`);
    return "recreated";
  }
  if (existing.rowCount === 1) return "existing";
  await admin.query(`CREATE DATABASE ${database} OWNER ${owner}`);
  return "created";
}

async function main() {
  const admin = await cluster();
  try {
    await roleSql(admin, apiUser, apiPassword);
    await roleSql(admin, webUser, webPassword);
    const state = await ensureDatabase(admin);
    console.log("database " + database + " " + state);
  } finally {
    await admin.end();
  }

  const db = await open();
  try {
    let marker = null;
    try {
      marker = await db.query("SELECT value FROM demo_meta WHERE key = 'schema_version'");
    } catch {
      marker = null;
    }
    const version = marker?.rows?.[0]?.value ?? null;
    if (version !== schemaVersion) {
      if (version === null) {
        console.log("applying accepted baseline and reviewed deltas");
        await db.query(baselineSql());
        for (const file of Object.keys(REVIEWED)) await db.query(reviewedSql(file));
      } else if (["finance-demo-1", "finance-demo-2", "finance-demo-3"].includes(version)) {
        // Reviewed, non-destructive upgrade: the corrected finance script is
        // idempotent and preserves every existing synthetic record.
        console.log("applying reviewed finance correction delta (records preserved)");
        await db.query(reviewedSql("docs/codex/FINANCE-MVP-MIGRATION-PROPOSAL.md"));
        await db.query(reviewedSql("docs/codex/FINANCE-DEMO-READ-PROPOSAL.md"));
      } else {
        throw new Error(
          "Demo schema version " +
            version +
            " does not match " +
            schemaVersion +
            ". Run reset-demo.ps1.",
        );
      }
      await db.query(
        "INSERT INTO demo_meta(key,value) VALUES ('schema_version',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=clock_timestamp()",
        [schemaVersion],
      );
      await db.query(
        `INSERT INTO demo_meta(key,value) VALUES
           ('database',$1),('environment',$2),('marker','HSF ERP LOCAL SYNTHETIC DEMO')
         ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=clock_timestamp()`,
        [database, DEMO_ENVIRONMENT],
      );
      await db.query(
        "INSERT INTO demo_meta(key,value) VALUES ('read_model_sha256',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=clock_timestamp()",
        [REVIEWED["docs/codex/FINANCE-DEMO-READ-PROPOSAL.md"]],
      );
    } else {
      console.log("demo schema already present at " + version);
    }

    const binding = await db.query(
      "SELECT database, api_role, web_role FROM com_environment_bindings WHERE environment = $1 AND singleton",
      [DEMO_ENVIRONMENT],
    );
    if (binding.rowCount === 0) {
      await db.query(
        "INSERT INTO com_environment_bindings(singleton,environment,database,api_role,web_role) VALUES (true,$1,$2,$3,$4)",
        [DEMO_ENVIRONMENT, database, apiUser, webUser],
      );
    }

    await db.query(`
      REVOKE CONNECT, TEMP ON DATABASE ${database} FROM PUBLIC;
      GRANT CONNECT ON DATABASE ${database} TO ${apiUser}, ${webUser};
      REVOKE ALL ON SCHEMA public FROM PUBLIC;
      GRANT USAGE ON SCHEMA public TO ${apiUser}, ${webUser};
      GRANT INSERT ON com_profile_audits TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_com_environment_matches(text,text) TO ${apiUser}, ${webUser};
      GRANT EXECUTE ON FUNCTION hsf_com_api_enforced(text) TO ${apiUser}, ${webUser};
      GRANT EXECUTE ON FUNCTION hsf_issue_com_erp_session(text,uuid,text,text,uuid,uuid,uuid,bigint,bigint,text,text) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_com_issued_until(text,uuid,text,text,uuid,bigint,bigint,text,text) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_use_com_completion(text,text,text,uuid,uuid,text,text) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_record_com_activity(text,text,text,uuid,uuid,bigint,text,text) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_revoke_erp_session(text,text,uuid) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_create_com_flow(text,text,text,text,text,text,timestamptz,text,uuid,uuid) TO ${webUser};
      GRANT EXECUTE ON FUNCTION hsf_consume_com_flow(text,text,text,text,text,text) TO ${webUser};
      GRANT EXECUTE ON FUNCTION hsf_fin_create(text,uuid,text,text,uuid,text,text,bigint,text,uuid,uuid,uuid,uuid,text,text,numeric) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_fin_submit(text,uuid,text,text,uuid,text,text,bigint,text,uuid) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_fin_review(text,uuid,text,text,uuid,text,text,bigint,text,uuid) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_fin_approve(text,uuid,text,text,uuid,text,text,bigint,text,uuid) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_fin_pay(text,uuid,text,text,uuid,text,text,bigint,text,uuid) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_fin_expense(text,uuid,text,text,uuid,text,text,bigint,text,uuid,numeric,text) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_fin_verify(text,uuid,text,text,uuid,text,text,bigint,text,uuid) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_fin_post(text,uuid,text,text,uuid,text,text,bigint,text,uuid) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_fin_reverse(text,uuid,text,text,uuid,text,text,bigint,text,uuid,text) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_fin_requisition(text,text,text,uuid,text,text,bigint,uuid) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_fin_cashbook(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_fin_dashboard(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_fin_list(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_fin_detail(text,text,text,uuid,text,text,bigint,uuid) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_fin_history(text,text,text,uuid,text,text,bigint,uuid) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_fin_journal(text,text,text,uuid,text,text,bigint,uuid) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_fin_capabilities(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) TO ${apiUser};
      GRANT EXECUTE ON FUNCTION hsf_fin_cashbook_movements(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid) TO ${apiUser};
    `);

    await seed(db);

    const privilege = await db.query(
      "SELECT has_table_privilege($1,'fin_requisitions','SELECT') AS direct_read, has_function_privilege($1,'hsf_fin_list(text,text,text,uuid,text,text,bigint,uuid,uuid,uuid)','EXECUTE') AS list_call",
      [apiUser],
    );
    if (privilege.rows[0].direct_read !== false || privilege.rows[0].list_call !== true) {
      throw new Error("Finance runtime privilege check failed");
    }
    const counts = await db.query(
      `SELECT (SELECT count(*)::int FROM users) AS users,
              (SELECT count(*)::int FROM scoped_area_grants) AS grants,
              (SELECT count(*)::int FROM fin_releases) AS releases`,
    );
    console.log(
      "seeded " +
        counts.rows[0].users +
        " synthetic users, " +
        counts.rows[0].grants +
        " exact-scope grants, " +
        counts.rows[0].releases +
        " finance releases",
    );
    console.log("finance runtime has no direct table read");
  } finally {
    await db.end();
  }
}

async function seed(db) {
  const coordinator = DEMO_ACTORS.find((actor) => actor.key === "coordinator");
  const approver = DEMO_ACTORS.find((actor) => actor.key === "approver");
  if (!coordinator || !approver) throw new Error("Demo coordinator/approver fixtures missing");
  const locations = {
    com: {
      id: DEMO_AREAS.find((a) => a.key === "com").locationId,
      code: "HEAD_OFFICE",
      name: "Synthetic COM Head Office",
      type: "OFFICE",
    },
    e4bl: {
      id: DEMO_AREAS.find((a) => a.key === "e4bl").locationId,
      code: "HAZARIBAGH",
      name: "Synthetic Hazaribagh Centre",
      type: "CENTRE",
    },
    a2phc: {
      id: DEMO_AREAS.find((a) => a.key === "a2phc").locationId,
      code: "BOGURA",
      name: "Synthetic Bogura Camp",
      type: "CAMP",
    },
  };
  const units = {
    com: { id: DEMO_AREAS.find((a) => a.key === "com").unitId, code: "COM" },
    e4bl: { id: DEMO_AREAS.find((a) => a.key === "e4bl").unitId, code: "E4BL_HAZARIBAGH" },
    a2phc: { id: DEMO_AREAS.find((a) => a.key === "a2phc").unitId, code: "A2PHC_BOGURA" },
  };
  const projects = {
    e4bl: {
      id: DEMO_AREAS.find((a) => a.key === "e4bl").projectId,
      code: "E4BL",
      name: "Education for Better Life",
    },
    a2phc: {
      id: DEMO_AREAS.find((a) => a.key === "a2phc").projectId,
      code: "A2PHC",
      name: "Access to Primary Healthcare",
    },
  };

  await db.query("BEGIN");
  try {
    await db.query(
      "INSERT INTO organizations (id,legal_name,short_name,updated_at) VALUES ($1,'Synthetic HSF Demonstration','DEMO',now()) ON CONFLICT (id) DO NOTHING",
      [DEMO_ORGANIZATION_ID],
    );
    for (const project of Object.values(projects)) {
      await db.query(
        "INSERT INTO projects (id,organization_id,code,name,updated_at) VALUES ($1,$2,$3,$4,now()) ON CONFLICT (id) DO NOTHING",
        [project.id, DEMO_ORGANIZATION_ID, project.code, project.name],
      );
    }
    for (const [key, location] of Object.entries(locations)) {
      const projectId = key === "com" ? null : projects[key].id;
      await db.query(
        "INSERT INTO locations (id,organization_id,project_id,code,name,type,updated_at) VALUES ($1,$2,$3,$4,$5,$6,now()) ON CONFLICT (id) DO NOTHING",
        [location.id, DEMO_ORGANIZATION_ID, projectId, location.code, location.name, location.type],
      );
    }
    for (const [key, unit] of Object.entries(units)) {
      await db.query(
        "INSERT INTO operational_units (id,organization_id,code,status) VALUES ($1,$2,$3,'ACTIVE') ON CONFLICT (id) DO NOTHING",
        [unit.id, DEMO_ORGANIZATION_ID, unit.code],
      );
      await db.query(
        "INSERT INTO operational_unit_locations (organization_id,unit_id,location_id,status) VALUES ($1,$2,$3,'ACTIVE') ON CONFLICT DO NOTHING",
        [DEMO_ORGANIZATION_ID, unit.id, locations[key].id],
      );
    }
    for (const permission of Object.values(DEMO_PERMISSIONS)) {
      const action = permission.code.split(".").at(-1);
      await db.query(
        "INSERT INTO permissions (id,code,module,action) VALUES ($1,$2,'finance',$3) ON CONFLICT (id) DO NOTHING",
        [permission.id, permission.code, action],
      );
    }
    for (const role of DEMO_ROLES) {
      await db.query(
        "INSERT INTO roles (id,organization_id,code,name,updated_at) VALUES ($1,$2,$3,$4,now()) ON CONFLICT (id) DO NOTHING",
        [role.id, DEMO_ORGANIZATION_ID, role.code, role.name],
      );
      for (const permissionKey of role.permissions) {
        await db.query(
          "INSERT INTO role_permissions (role_id,permission_id) VALUES ($1,$2) ON CONFLICT DO NOTHING",
          [role.id, DEMO_PERMISSIONS[permissionKey].id],
        );
      }
    }
    for (const actor of DEMO_ACTORS) {
      const role = DEMO_ROLES.find((entry) => entry.key === actor.roleKey);
      await db.query(
        "INSERT INTO users (id,organization_id,email,display_name,status,updated_at) VALUES ($1,$2,$3,$4,'ACTIVE',now()) ON CONFLICT (id) DO NOTHING",
        [actor.userId, DEMO_ORGANIZATION_ID, actor.email, actor.displayName],
      );
      await db.query(
        "INSERT INTO user_roles (user_id,role_id) VALUES ($1,$2) ON CONFLICT DO NOTHING",
        [actor.userId, role.id],
      );
      await db.query(
        "INSERT INTO external_identities (id,issuer,subject,organization_id,user_id) VALUES (gen_random_uuid(),$1,$2,$3,$4) ON CONFLICT DO NOTHING",
        [DEMO_ISSUER, actor.subject, DEMO_ORGANIZATION_ID, actor.userId],
      );
    }
    for (const area of DEMO_AREAS) {
      await db.query(
        `INSERT INTO fin_releases (environment,organization_id,unit_id,location_id,state,activated_at,activated_by_id)
         VALUES ($1,$2,$3,$4,'TEST_APPROVED',now(),$5)
         ON CONFLICT (environment,organization_id,unit_id,location_id)
         DO UPDATE SET state='TEST_APPROVED', activated_at=now(), activated_by_id=EXCLUDED.activated_by_id`,
        [DEMO_ENVIRONMENT, DEMO_ORGANIZATION_ID, area.unitId, area.locationId, coordinator.userId],
      );
    }
    for (const actor of DEMO_ACTORS) {
      const role = DEMO_ROLES.find((entry) => entry.key === actor.roleKey);
      for (const permissionKey of role.permissions) {
        for (const area of DEMO_AREAS) {
          await db.query(
            `INSERT INTO scoped_area_grants
              (id,organization_id,user_id,role_id,project_id,unit_id,location_id,permission_id,status,requested_by_id,approved_by_id,approved_at,valid_from,valid_to)
             VALUES (gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,'ACTIVE',$8,$9,now(),now(),now()+interval '365 days')
             ON CONFLICT (organization_id,user_id,role_id,project_id,unit_id,location_id,permission_id)
             DO UPDATE SET status='ACTIVE', revoked_at=NULL, revoked_by_id=NULL,
               approved_by_id=EXCLUDED.approved_by_id, approved_at=now(),
               valid_from=now(), valid_to=EXCLUDED.valid_to`,
            [
              DEMO_ORGANIZATION_ID,
              actor.userId,
              role.id,
              area.projectId,
              area.unitId,
              area.locationId,
              DEMO_PERMISSIONS[permissionKey].id,
              coordinator.userId,
              approver.userId,
            ],
          );
        }
      }
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

try {
  await main();
} catch (error) {
  console.error("FAIL " + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
}
