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
