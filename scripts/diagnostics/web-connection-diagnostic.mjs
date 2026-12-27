import { spawnSync } from "node:child_process";
import {
  HOSTED_WEB_DIAG_EXPECTED,
  createHostedDiagnosticVerificationMaterial,
  evaluateLocalHostedConnection,
  runHostedDatabaseIsolation,
} from "../../packages/database/dist/runtime.js";

function safeLine(value) {
  console.log(JSON.stringify(value));
}

const password = process.env.HSF_DIAG_WEB_PASSWORD;
delete process.env.HSF_DIAG_WEB_PASSWORD;
const prepareVerification = process.env.HSF_DIAG_PREPARE_HMAC === "1";
delete process.env.HSF_DIAG_PREPARE_HMAC;

if (!password) {
  safeLine({
    diagnostic: "HSF_DB_DIAG_LOCAL",
    stage: "input",
    classification: "password_missing",
  });
  process.exit(2);
}

const uri =
  "postgresql://" +
  HOSTED_WEB_DIAG_EXPECTED.username +
  ":" +
  encodeURIComponent(password) +
  "@" +
  HOSTED_WEB_DIAG_EXPECTED.host +
  ":" +
  HOSTED_WEB_DIAG_EXPECTED.port +
  "/" +
  HOSTED_WEB_DIAG_EXPECTED.database +
  "?sslmode=" +
  HOSTED_WEB_DIAG_EXPECTED.sslmode;

const summary = evaluateLocalHostedConnection(uri, password);
safeLine({
  diagnostic: "HSF_DB_DIAG_LOCAL",
  stage: "uri_construction",
  ...summary,
});

let results = [];
try {
  results = await runHostedDatabaseIsolation(
    uri,
    process.env.HSF_COM_ENVIRONMENT?.trim() || "pilot",
    "web",
  );
  for (const result of results) safeLine(result);
} catch {
  safeLine({
    diagnostic: "HSF_DB_DIAG_LOCAL",
    stage: "driver_isolation",
    classification: "unclassified",
  });
}

const allLocalChecksPassed =
  summary.uriParsed &&
  summary.helperAccepted &&
  summary.effectiveParsed &&
  summary.tlsExplicit &&
  summary.usernameMatches &&
  summary.hostMatches &&
  summary.portMatches &&
  summary.databaseMatches &&
  summary.sslmodeMatches &&
  summary.passwordMatchesPrompted &&
  !summary.unexpectedParametersPresent &&
  results.length > 0 &&
  results.every((result) => result.succeeded) &&
  results.some((result) => result.method === "hosted_roster_read");

if (prepareVerification) {
  if (!allLocalChecksPassed) {
    safeLine({
      diagnostic: "HSF_DB_DIAG_LOCAL",
      stage: "verification_material",
      clipboardCopied: false,
      allLocalChecksPassed: false,
      classification: "local_checks_failed",
    });
    process.exit(1);
  }
  const material = createHostedDiagnosticVerificationMaterial(uri);
  const block =
    Object.entries(material)
      .map(([name, value]) => name + "=" + value)
      .join("\n") + "\n";
  const clipboard = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$ErrorActionPreference='Stop'; $content=[Console]::In.ReadToEnd(); Set-Clipboard -Value $content",
    ],
    { input: block, encoding: "utf8", windowsHide: true },
  );
  safeLine({
    diagnostic: "HSF_DB_DIAG_LOCAL",
    stage: "verification_material",
    clipboardCopied: clipboard.status === 0,
    allLocalChecksPassed: true,
    classification: clipboard.status === 0 ? "copied" : "clipboard_failed",
  });
  process.exit(clipboard.status === 0 ? 0 : 1);
}

process.exit(allLocalChecksPassed ? 0 : 1);
