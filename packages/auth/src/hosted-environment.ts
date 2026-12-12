/**
 * Validated server-side contract for the institutional read-only pilot.
 *
 * Every value is read from the server runtime only. Nothing here is derived
 * from a browser header, a query parameter or a `NEXT_PUBLIC_*` variable, and
 * the roster never leaves the server. A missing, blank or malformed value
 * fails closed: the caller must not register the functional routes.
 */
import { comEnvironment } from "./com-integration.js";
import { comOrigin, parseGoogleEmailAllowlist } from "./google-admission.js";
import { uuid } from "./session-trust.js";

export type HostedEnvironment = Readonly<Record<string, string | undefined>>;

export interface HostedComEnvironment {
  readonly environment: string;
  readonly environmentContext: string;
  readonly webOrigin: string;
  readonly apiOrigin: string;
  readonly supabaseOrigin: string;
  readonly supabasePublishableKey: string;
  readonly sessionKey: Uint8Array;
  readonly organizationId: string;
  readonly unitId: string;
  readonly locationId: string;
  readonly releaseEnvironment: "ISOLATED_TEST" | "STAGING" | "PRODUCTION";
  readonly releaseState: "TEST_APPROVED" | "PILOT_APPROVED";
}

const releaseEnvironments = ["ISOLATED_TEST", "STAGING", "PRODUCTION"] as const;

function required(env: HostedEnvironment, name: string): string {
  const value = env[name]?.trim() ?? "";
  if (!value) throw new Error("Institutional pilot configuration is incomplete");
  return value;
}

function identifier(env: HostedEnvironment, name: string): string {
  const value = required(env, name).toLowerCase();
  if (!uuid.test(value)) throw new Error("Institutional pilot scope is invalid");
  return value;
}

function sessionKey(env: HostedEnvironment): Uint8Array {
  const encoded = required(env, "HSF_COM_SESSION_PROOF_KEY");
  if (!/^[A-Za-z0-9_-]{43}$/.test(encoded)) {
    throw new Error("Institutional pilot proof key is invalid");
  }
  const padded = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=");
  const key = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if (key.byteLength !== 32) throw new Error("Institutional pilot proof key is invalid");
  return key;
}

/**
 * Returns the validated pilot contract, or `null` when institutional sign-in is
 * not enabled for this runtime.
 */
export function readHostedComEnvironment(env: HostedEnvironment): HostedComEnvironment | null {
  if (env.HSF_ERP_INSTITUTIONAL_AUTH?.trim().toLowerCase() !== "enabled") return null;

  const environment = required(env, "HSF_COM_ENVIRONMENT");
  const webOrigin = comOrigin(required(env, "HSF_COM_WEB_ORIGIN"));
  const apiOrigin = comOrigin(required(env, "HSF_COM_API_ORIGIN"));
  const supabaseOrigin = comOrigin(required(env, "HSF_SUPABASE_ORIGIN"));
  const supabasePublishableKey = required(env, "HSF_SUPABASE_PUBLISHABLE_KEY");
  if (!supabasePublishableKey.startsWith("sb_publishable_")) {
    throw new Error("Institutional pilot requires a Supabase publishable key");
  }
  if (!parseGoogleEmailAllowlist(env.HSF_ALLOWED_GOOGLE_EMAILS)) {
    throw new Error("Institutional pilot roster is invalid");
  }

  const declared = (env.HSF_COM_RELEASE_ENVIRONMENT?.trim() || "STAGING").toUpperCase();
  if (!releaseEnvironments.includes(declared as (typeof releaseEnvironments)[number])) {
    throw new Error("Institutional pilot release environment is invalid");
  }

  return {
    environment,
    environmentContext: comEnvironment({ environment, webOrigin, apiOrigin, supabaseOrigin }),
    webOrigin,
    apiOrigin,
    supabaseOrigin,
    supabasePublishableKey,
    sessionKey: sessionKey(env),
    organizationId: identifier(env, "HSF_COM_ORGANIZATION_ID"),
    unitId: identifier(env, "HSF_COM_UNIT_ID"),
    locationId: identifier(env, "HSF_COM_LOCATION_ID"),
    releaseEnvironment: declared as HostedComEnvironment["releaseEnvironment"],
    // A hosted boundary never accepts the synthetic isolated-test release.
    releaseState: declared === "ISOLATED_TEST" ? "TEST_APPROVED" : "PILOT_APPROVED",
  };
}
