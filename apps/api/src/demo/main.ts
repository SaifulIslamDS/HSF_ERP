import "reflect-metadata";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { Module, type DynamicModule } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { createSessionTrust } from "@hsf/auth/session-trust";
import {
  DEMO_ACTORS,
  DEMO_AREA_IDS,
  DEMO_AREAS,
  DEMO_ENVIRONMENT,
  DEMO_ISSUER,
  DEMO_ORGANIZATION_ID,
} from "@hsf/database/demo-fixtures";
import { createFinanceEngine } from "@hsf/database/finance-engine";
import { PrismaClient, PrismaPg } from "@hsf/database/runtime";
import { SyntheticFinanceModule } from "../modules/pilot/finance.module.js";
import { DemoCredentialsModule, type DemoCredentialsOptions } from "./credentials.module.js";
import { DemoSessionManager, type DemoDatabaseConfig } from "./session-manager.js";

/**
 * Isolated local synthetic demonstration API.
 *
 * This entry point is never imported by the ordinary NestJS `AppModule` and
 * refuses to start outside the explicit `local-synthetic` mode with the test
 * environment. It binds loopback only, reuses the accepted R5 session minting
 * and the accepted finance guard, and adds only a bridge-secret credential
 * exchange for the local Next.js server.
 */

const required = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(name + " is required for the local synthetic demo");
  return value;
};

const integer = (name: string, fallback: number): number => {
  const raw = process.env[name]?.trim();
  const value = raw ? Number(raw) : fallback;
  if (!Number.isInteger(value) || value < 1 || value > 65_535) {
    throw new Error(name + " must be a valid port");
  }
  return value;
};

@Module({})
class DemoAppModule {
  static register(
    finance: Parameters<typeof SyntheticFinanceModule.register>[0],
    credentials: DemoCredentialsOptions,
  ): DynamicModule {
    return {
      module: DemoAppModule,
      imports: [
        SyntheticFinanceModule.register(finance),
        DemoCredentialsModule.register(credentials),
      ],
    };
  }
}

async function bootstrap(): Promise<void> {
  if (process.env.HSF_DEMO_MODE?.trim() !== "local-synthetic") {
    throw new Error("HSF_DEMO_MODE must be local-synthetic");
  }
  if (process.env.NODE_ENV !== "test") {
    throw new Error("The synthetic demo API requires NODE_ENV=test");
  }
  const bridgeSecret = required("HSF_DEMO_BRIDGE_SECRET");
  if (bridgeSecret.length < 32) throw new Error("HSF_DEMO_BRIDGE_SECRET is too short");
  const host = process.env.HSF_DEMO_DB_HOST?.trim() || "127.0.0.1";
  if (host !== "127.0.0.1") throw new Error("The synthetic demo database must be loopback");
  const port = integer("HSF_DEMO_API_PORT", 4600);
  const database: DemoDatabaseConfig = {
    host,
    port: integer("HSF_DEMO_DB_PORT", 55432),
    database: required("HSF_DEMO_DB_NAME"),
    apiUser: required("HSF_DEMO_API_USER"),
    apiPassword: required("HSF_DEMO_API_PASSWORD"),
    webUser: required("HSF_DEMO_WEB_USER"),
    webPassword: required("HSF_DEMO_WEB_PASSWORD"),
  };
  const sessions = new DemoSessionManager({
    environment: DEMO_ENVIRONMENT,
    issuer: DEMO_ISSUER,
    organizationId: DEMO_ORGANIZATION_ID,
    auditUnitId: DEMO_AREA_IDS.com.unitId,
    auditLocationId: DEMO_AREA_IDS.com.locationId,
    database,
  });
  for (const actor of DEMO_ACTORS) {
    await sessions.ensure({ userId: actor.userId, subject: actor.subject });
  }

  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const keyId = "synthetic-demo";
  const jwk = {
    ...publicKey.export({ format: "jwk" }),
    kid: keyId,
    alg: "ES256",
    use: "sig",
    key_ops: ["verify"],
  };
  const fetcher: typeof fetch = () => Promise.resolve(Response.json({ keys: [jwk] }));
  const trust = createSessionTrust(randomBytes(32), Date.now, DEMO_ENVIRONMENT);

  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      host: database.host,
      port: database.port,
      database: database.database,
      user: database.apiUser,
      password: database.apiPassword,
      ssl: false,
      max: 2,
    }),
  });
  const engine = createFinanceEngine(prisma);

  const app = await NestFactory.create(
    DemoAppModule.register(
      {
        environment: DEMO_ENVIRONMENT,
        apiHost: "127.0.0.1:" + port,
        supabaseOrigin: "https://synthetic-demo.invalid",
        supabasePublishableKey: "sb_publishable_synthetic_demo",
        trust,
        areas: DEMO_AREAS.map((area) => ({
          key: area.key,
          scope: {
            organizationId: DEMO_ORGANIZATION_ID,
            projectId: area.projectId,
            unitId: area.unitId,
            locationId: area.locationId,
          },
        })),
        engine,
        fetcher,
      },
      {
        bridgeSecret,
        issuer: DEMO_ISSUER,
        keyId,
        privateKey,
        sessions,
        trust,
        actors: DEMO_ACTORS,
      },
    ),
    { logger: ["error", "warn"], abortOnError: false },
  );
  app.setGlobalPrefix("api/v1");
  app.enableShutdownHooks();
  await app.listen(port, "127.0.0.1");

  const shutdown = async () => {
    await app.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());

  console.log("LOCAL SYNTHETIC DEMO API ready on http://127.0.0.1:" + port + "/api/v1");
}

void bootstrap();
