import "server-only";
import { readHostedComEnvironment, type HostedComEnvironment } from "@hsf/auth/hosted-environment";
import { PrismaPg, PrismaClient } from "@hsf/database/runtime";
import { createComEnrollmentRosterReader, createComFlowStore } from "@hsf/database/com-flow-store";
import type { NextRequest, NextResponse } from "next/server";
import { createLocalComWebHandler } from "./local-com-staging.server";

/**
 * Institutional read-only pilot composition.
 *
 * Ordinary builds keep every `/auth/com/*` route unregistered because
 * `HSF_ERP_INSTITUTIONAL_AUTH` is absent. When the owner enables the pilot the
 * accepted R5 handlers are reused unchanged: the same Google admission, PKCE
 * and MFA flow, the same environment-bound session proofs and the same durable
 * logout. Only the transport changes from a synthetic store to PostgreSQL.
 */

export const hostedProfilePath = "/auth/com/profile";

export type HostedComHandler = (request: NextRequest) => Promise<NextResponse>;

let composed: HostedComHandler | null | undefined;

function readConfig(): HostedComEnvironment | null {
  return readHostedComEnvironment(process.env);
}

/** True only when the complete server contract validated. */
export function isHostedComEnabled(): boolean {
  try {
    return readConfig() !== null;
  } catch {
    return false;
  }
}

function database(): PrismaClient {
  // TLS verification, including the CA bundle, is carried by the connection
  // string (`sslmode=verify-full` and `sslrootcert`), so no file path is read
  // here and the server bundle needs no filesystem access.
  const connectionString = process.env.HSF_COM_WEB_DATABASE_URL?.trim() ?? "";
  if (!connectionString) throw new Error("Institutional pilot database is not configured");
  return new PrismaClient({ adapter: new PrismaPg({ connectionString, max: 3 }) });
}

export function hostedComHandler(): HostedComHandler | null {
  if (composed !== undefined) return composed;
  const config = readConfig();
  if (!config) {
    composed = null;
    return null;
  }
  const client = database();
  composed = createLocalComWebHandler(
    {
      runtime: "hosted",
      webOrigin: config.webOrigin,
      apiOrigin: config.apiOrigin,
      supabaseOrigin: config.supabaseOrigin,
      supabasePublishableKey: config.supabasePublishableKey,
      sessionKey: config.sessionKey,
      destinationPath: hostedProfilePath,
      integration: {
        environment: config.environment,
        flowStore: createComFlowStore(client, config.environment),
        readEnrollmentRoster: createComEnrollmentRosterReader(client, config.environment, "web"),
      },
    },
    fetch,
  );
  return composed;
}
