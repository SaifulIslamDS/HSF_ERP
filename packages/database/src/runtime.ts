/**
 * Explicit runtime exports for isolated compositions that must construct a
 * Prisma client without importing the configured singleton in `client.ts`.
 */

export { PrismaClient } from "./generated/client.js";
export { PrismaPg } from "@prisma/adapter-pg";
export {
  createSupabasePostgresOptions,
  verifySupabaseRootCa,
  type VerifiedPostgresOptions,
} from "./postgres-tls.js";
// Temporary incident diagnostics; remove after hosted authentication is resolved.
export {
  DIAG_PRISMA_IDENTITY_SQL,
  HOSTED_WEB_DIAG_EXPECTED,
  HOSTED_WEB_DIAG_ENVIRONMENT,
  classifyPrismaDiagnosticFailure,
  createHostedDiagnosticVerificationMaterial,
  evaluateHostedDiagnosticSecrets,
  evaluateLocalHostedConnection,
  runHostedDatabaseIsolation,
  type DriverComparisonResult,
  type HostedRuntimeDiagnosticInspection,
  type LocalConnectionDiagnostic,
  type PrismaDiagnosticFailure,
} from "./postgres-diagnostics.js";
