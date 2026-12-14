/**
 * Builds the reviewed hosted migration package.
 *
 * Sources:
 *   * the reviewed R5 proposals and the pilot release delta, extracted
 *     byte-for-byte from their SQL fences;
 *   * the accepted pre-COM Prisma schema at the baseline commit;
 *   * `infrastructure/hosted-migration/src/*.sql.md`, the authored provisioning
 *     and rollback scripts kept as reviewable markdown (the repository guard
 *     prohibits committed `.sql` files).
 *
 * Output goes to the gitignored `dist/` directory together with a manifest that
 * pins every script by SHA-256, so the PowerShell runner can refuse a drifted
 * script before touching the hosted database.
 *
 * Usage: node scripts/hosted/build-migration-package.mjs
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const source = join(root, "infrastructure/hosted-migration/src");
const out = join(root, "infrastructure/hosted-migration/dist");
const baselineCommit = "c8d610f7409bb876168d3ab784cba8fbdfdb42e0";
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

function fences(relative) {
  const text = readFileSync(join(root, relative), "utf8");
  return [...text.matchAll(/^```sql\n([\s\S]*?)^```\s*$/gm)].map((match) => match[1]);
}

function authored(name) {
  const relative = join("infrastructure/hosted-migration/src", name);
  const [fence] = fences(relative);
  if (!fence) throw new Error("missing SQL fence in " + relative);
  return fence;
}

function baseline() {
  const work = mkdtempSync(join(tmpdir(), "hsf-package-"));
  const schema = join(work, "baseline.prisma");
  const script = join(work, "baseline.sql");
  try {
    const prisma = execFileSync(
      "git",
      ["show", `${baselineCommit}:packages/database/prisma/schema.prisma`],
      { encoding: "utf8", cwd: root },
    );
    writeFileSync(schema, prisma.endsWith("\n") ? prisma : prisma + "\n", "utf8");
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
        script,
      ],
      {
        cwd: root,
        stdio: "pipe",
        env: {
          ...process.env,
          DATABASE_URL: "postgresql://placeholder:placeholder@127.0.0.1:1/placeholder",
          CHECKPOINT_DISABLE: "1",
        },
      },
    );
    return readFileSync(script, "utf8");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

mkdirSync(out, { recursive: true });

const scripts = [
  {
    file: "00a-client-role-lockdown.sql",
    description: "Removes client-role default privileges for migration-owner objects",
    transaction: false,
    phase: "pre",
    sql: authored("client-role-lockdown.sql.md"),
  },
  {
    file: "00-baseline-public-schema.sql",
    description: "Accepted pre-COM public schema from " + baselineCommit,
    transaction: true,
    phase: "baseline",
    sql: baseline(),
  },
  {
    file: "01-com-profile.sql",
    description: "Durable COM authorization (reviewed R5 delta 2)",
    transaction: false,
    phase: "pilot",
    sql: fences("docs/codex/COM-PROFILE-MIGRATION-PROPOSAL.md")[0],
  },
  {
    file: "02-erp-session.sql",
    description: "Functional ERP session (reviewed R5 delta 3)",
    transaction: false,
    phase: "pilot",
    sql: fences("docs/codex/ERP-SESSION-MIGRATION-PROPOSAL.md")[0],
  },
  {
    file: "03-com-environment-and-flow.sql",
    description: "Environment binding and shared flow (reviewed R5 delta 4)",
    transaction: false,
    phase: "pilot",
    sql: fences("docs/codex/COM-ENVIRONMENT-AND-FLOW-MIGRATION-PROPOSAL.md")[0],
  },
  {
    file: "04-google-enrollment.sql",
    description: "Private roster, hook and roster reader (reviewed R5 delta 5)",
    transaction: false,
    phase: "pilot",
    sql: fences("docs/codex/COM-GOOGLE-ENROLLMENT-PROPOSAL.md")[0],
  },
  {
    file: "05-pilot-release-state.sql",
    description: "Adds the PILOT_APPROVED release state (proposal 6 step 1)",
    transaction: false,
    phase: "pilot",
    sql: fences("docs/codex/COM-PILOT-RELEASE-MIGRATION-PROPOSAL.md")[0],
  },
  {
    file: "06-pilot-release-check.sql",
    description: "Binds PILOT_APPROVED to staging/production (proposal 6 step 2)",
    transaction: false,
    phase: "pilot",
    sql: fences("docs/codex/COM-PILOT-RELEASE-MIGRATION-PROPOSAL.md")[1],
  },
  {
    file: "06a-pilot-master-data.sql",
    description: "Owner-approved organization, COM unit and Head Office records",
    transaction: false,
    phase: "master",
    sql: authored("pilot-master-data.sql.md"),
  },
  {
    file: "07-runtime-provisioning.sql",
    description: "Restricted runtime logins, grants, RLS hardening and a DISABLED release",
    transaction: false,
    phase: "pilot",
    sql: authored("runtime-provisioning.sql.md"),
  },
  {
    file: "08-google-enrollment-correction.sql",
    description: "Two-stage Google enrollment: roster/provider pre-creation admission",
    transaction: false,
    phase: "correction",
    sql: authored("google-enrollment-correction.sql.md"),
  },
  {
    file: "90-rollback-pilot.sql",
    description: "Disables and removes the pilot boundary without deleting audit",
    transaction: false,
    phase: "rollback",
    sql: authored("rollback-pilot.sql.md"),
  },
];

for (const script of scripts) {
  writeFileSync(join(out, script.file), script.sql, "utf8");
}

const manifest = {
  generatedFrom: "docs/codex proposals, commit " + baselineCommit + " and src/*.sql.md",
  target: {
    project: "pphowjtlaoojobpnnjit",
    host: "aws-1-ap-southeast-1.pooler.supabase.com",
    port: 5432,
    database: "postgres",
    user: "postgres.pphowjtlaoojobpnnjit",
  },
  scripts: scripts.map(({ file, description, transaction, phase }) => ({
    file,
    description,
    sha256: sha256(readFileSync(join(out, file), "utf8")),
    singleTransaction: transaction,
    phase,
  })),
};
writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");

for (const script of manifest.scripts) {
  console.log(script.sha256 + "  " + script.file + "  (" + script.description + ")");
}
console.log("manifest.json written with " + manifest.scripts.length + " entries");
