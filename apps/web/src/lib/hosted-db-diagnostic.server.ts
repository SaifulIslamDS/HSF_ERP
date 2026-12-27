import "server-only";
import {
  HOSTED_WEB_DIAG_ENVIRONMENT,
  evaluateHostedDiagnosticSecrets,
  runHostedDatabaseIsolation,
} from "@hsf/database/runtime";

const attemptedFlag = Symbol.for("hsf.com.webDbDiagnosticAttempted");
type DiagnosticGlobal = typeof globalThis & { [attemptedFlag]?: boolean };

export async function runHostedDatabaseDiagnosticsOnce(): Promise<void> {
  if (process.env[HOSTED_WEB_DIAG_ENVIRONMENT.enabled]?.trim().toLowerCase() !== "enabled") {
    return;
  }
  if (process.env.NODE_ENV !== "production") return;
  if (process.env.CONTEXT && process.env.CONTEXT !== "production") return;

  const global = globalThis as DiagnosticGlobal;
  if (global[attemptedFlag]) return;
  global[attemptedFlag] = true;

  try {
    const connectionString = process.env.HSF_COM_WEB_DATABASE_URL ?? "";
    const inspection = evaluateHostedDiagnosticSecrets(connectionString, process.env);
    console.info(
      JSON.stringify({
        diagnostic: "HSF_DB_DIAG_RUNTIME",
        stage: "runtime_uri_check",
        classification: "checked",
        contextPresent: Boolean(process.env.CONTEXT),
        contextProduction: process.env.CONTEXT === "production",
        commitRefPresent: Boolean(process.env.COMMIT_REF),
        ...inspection,
      }),
    );
    if (!inspection.driverIsolationReady) {
      console.info(
        JSON.stringify({
          diagnostic: "HSF_DB_DIAG_DRIVER",
          stage: "skipped",
          classification: "signature_mismatch_or_unconfigured",
        }),
      );
      return;
    }
    const environment = process.env.HSF_COM_ENVIRONMENT?.trim() || "pilot";
    const results = await runHostedDatabaseIsolation(connectionString, environment, "web");
    for (const result of results) console.info(JSON.stringify(result));
  } catch {
    console.info(
      JSON.stringify({
        diagnostic: "HSF_DB_DIAG_RUNTIME",
        stage: "runtime_uri_check",
        classification: "unclassified",
      }),
    );
  }
}
