import type { DynamicModule } from "@nestjs/common";
import { readHostedComEnvironment } from "@hsf/auth/hosted-environment";
import { PrismaPg, PrismaClient, createSupabasePostgresOptions } from "@hsf/database/runtime";
import { createComEnrollmentRosterReader } from "@hsf/database/com-flow-store";
import { createComProfileStore } from "@hsf/database/com-profile-access";
import { createLocalComApiModule } from "../modules/administration/local-com-staging.js";

/**
 * Institutional read-only pilot composition for the API runtime.
 *
 * Returns `null` unless `HSF_ERP_INSTITUTIONAL_AUTH=enabled`, so the ordinary
 * deployment keeps the accepted health-only surface. When enabled it reuses the
 * accepted R5 verifier, environment binding, completion credential, grant,
 * release and committed-audit path with the real PostgreSQL store.
 */
export function createHostedComModule(env: NodeJS.ProcessEnv = process.env): DynamicModule | null {
  const config = readHostedComEnvironment(env);
  if (!config) return null;

  const connectionString = env.HSF_COM_API_DATABASE_URL?.trim() ?? "";
  if (!connectionString) throw new Error("Institutional pilot database is not configured");
  if (process.env.NODE_ENV !== "production") {
    throw new Error("Hosted COM API requires the production runtime");
  }
  // Explicit verified TLS with the official Supabase root CA embedded in the
  // backend runtime bundle, independent of NODE_EXTRA_CA_CERTS file presence.
  const client = new PrismaClient({
    adapter: new PrismaPg(createSupabasePostgresOptions(connectionString, { max: 5 })),
  });

  const scope = {
    organizationId: config.organizationId,
    unitId: config.unitId,
    locationId: config.locationId,
  };
  return createLocalComApiModule(
    {
      runtime: "hosted",
      supabaseOrigin: config.supabaseOrigin,
      supabasePublishableKey: config.supabasePublishableKey,
      scope,
      store: createComProfileStore(client, scope, config.environment, {
        environment: config.releaseEnvironment,
        state: config.releaseState,
      }),
      sessionKey: config.sessionKey,
      integration: {
        environment: config.environment,
        webOrigin: config.webOrigin,
        apiOrigin: config.apiOrigin,
        readEnrollmentRoster: createComEnrollmentRosterReader(client, config.environment, "api"),
      },
    },
    fetch,
  );
}
