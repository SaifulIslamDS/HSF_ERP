import { localComOrigin, parseGoogleEmailAllowlist } from "./google-admission.js";
import type { ErpSessionBinding } from "./session-trust.js";

export const environmentName = /^[a-z][a-z0-9-]{1,23}$/;

export interface ComEnvironment {
  readonly environment: string;
  readonly webOrigin: string;
  readonly apiOrigin: string;
  readonly supabaseOrigin: string;
}

export function comEnvironment(config: ComEnvironment) {
  if (!environmentName.test(config.environment)) throw new Error("Invalid COM environment");
  const origins = [config.webOrigin, config.apiOrigin, config.supabaseOrigin].map(localComOrigin);
  if (new Set(origins).size !== 3) throw new Error("COM origins must be distinct");
  return JSON.stringify([config.environment, ...origins]);
}

export type ReadEnrollmentRoster = () => Promise<string | null>;

export async function synchronizedGoogleRoster(
  localValue: string | undefined,
  read: ReadEnrollmentRoster,
) {
  const local = parseGoogleEmailAllowlist(localValue);
  const enrollment = parseGoogleEmailAllowlist((await read()) ?? undefined);
  if (
    !local ||
    !enrollment ||
    local.size !== enrollment.size ||
    [...local].some((email) => !enrollment.has(email))
  ) {
    throw new Error("COM enrollment roster unavailable");
  }
  return local;
}

export { flowLifetimeMs } from "./session-trust.js";
export interface ComFlowKey {
  readonly id: string;
  readonly environment: string;
  readonly callback: string;
  readonly context: string;
  readonly browserDigest: string;
  readonly phase: "callback" | "mfa";
}
export interface ComFlow extends ComFlowKey {
  readonly expiresAt: number;
  readonly identity: ErpSessionBinding | null;
}
export interface ComFlowStore {
  create(flow: ComFlow): Promise<boolean>;
  consume(key: ComFlowKey): Promise<ComFlow | null>;
}
