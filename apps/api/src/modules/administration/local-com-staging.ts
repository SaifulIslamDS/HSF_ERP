import {
  admitsGoogleUser,
  comOrigin,
  localComOrigin,
  parseGoogleEmailAllowlist,
} from "@hsf/auth/google-admission";
import { createSessionTrust } from "@hsf/auth/session-trust";
import { createEs256Verifier } from "@hsf/auth/es256";
import {
  comEnvironment,
  synchronizedGoogleRoster,
  type ReadEnrollmentRoster,
} from "@hsf/auth/com-integration";
import { JwksVerifier, type TrustedJwks } from "../auth/jwks-verifier.js";
import {
  SyntheticOrganizationProfileModule,
  type ProfileDecisionStore,
  type ProfileIdentityVerifier,
} from "./organization-profile.module.js";
import type { ProfileScope } from "./organization-profile.policy.js";

interface LocalComApiConfig {
  readonly supabaseOrigin: string;
  readonly supabasePublishableKey: string;
  readonly scope: ProfileScope;
  readonly store: ProfileDecisionStore;
  readonly sessionKey: Uint8Array;
  /** `hosted` is the separately authorized institutional pilot composition. */
  readonly runtime?: "test" | "hosted";
  readonly integration?: {
    readonly environment: string;
    readonly webOrigin: string;
    readonly apiOrigin: string;
    readonly readEnrollmentRoster: ReadEnrollmentRoster;
  };
}

const keyLifetimeMs = 15_000;
const failedRefreshBackoffMs = 5_000;

function localGoogleVerifier(
  config: LocalComApiConfig,
  fetcher: typeof fetch,
): ProfileIdentityVerifier & { verifySignedBearer: ProfileIdentityVerifier["verifyBearer"] } {
  const issuer =
    (config.runtime === "hosted" ? comOrigin : localComOrigin)(config.supabaseOrigin) + "/auth/v1";
  if (!config.supabasePublishableKey.startsWith("sb_publishable_")) {
    throw new Error("Local COM requires a Supabase publishable key");
  }

  let cached: { verifier: JwksVerifier; expires: number } | undefined;
  let refreshing: Promise<JwksVerifier> | undefined;
  let retryAfter = 0;
  const request = (path: string, headers: HeadersInit = {}) =>
    fetcher(issuer + path, {
      headers: { ...headers, apikey: config.supabasePublishableKey },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });

  async function refresh(): Promise<JwksVerifier> {
    const response = await request("/.well-known/jwks.json");
    if (!response.ok) throw new Error("Local signing keys unavailable");
    const body: unknown = await response.json();
    if (
      !body ||
      typeof body !== "object" ||
      !("keys" in body) ||
      !Array.isArray(body.keys) ||
      body.keys.length > 16
    ) {
      throw new Error("Invalid local signing keys");
    }
    const verifier = new JwksVerifier({
      issuer,
      audience: "authenticated",
      googleOnly: true,
      keys: body.keys as TrustedJwks["keys"],
    });
    cached = { verifier, expires: Date.now() + keyLifetimeMs };
    return verifier;
  }

  async function trustedVerifier(): Promise<JwksVerifier> {
    const now = Date.now();
    if (cached && now < cached.expires) return cached.verifier;
    if (refreshing) return refreshing;
    if (now < retryAfter) throw new Error("Local signing keys unavailable");
    refreshing = refresh();
    try {
      return await refreshing;
    } catch {
      retryAfter = Date.now() + failedRefreshBackoffMs;
      throw new Error("Local signing keys unavailable");
    } finally {
      refreshing = undefined;
    }
  }

  const verifySignedBearer: ProfileIdentityVerifier["verifyBearer"] = config.integration
    ? createEs256Verifier(issuer, config.supabasePublishableKey, fetcher)
    : async (authorization) => {
        if (!authorization || authorization.length > 16_384) return null;
        return (await trustedVerifier()).verifyBearer(authorization);
      };
  return {
    verifySignedBearer,
    async verifyBearer(authorization) {
      if (!authorization || authorization.length > 16_384) return null;
      const approved = config.integration
        ? await synchronizedGoogleRoster(
            process.env.HSF_ALLOWED_GOOGLE_EMAILS,
            config.integration.readEnrollmentRoster,
          )
        : parseGoogleEmailAllowlist(process.env.HSF_ALLOWED_GOOGLE_EMAILS);
      if (!approved) return null;
      const identity = await verifySignedBearer(authorization);
      if (!identity) return null;
      const response = await request("/user", { Authorization: authorization });
      if (response.status === 401 || response.status === 403) return null;
      if (!response.ok) throw new Error("Local identity provider unavailable");
      const user: unknown = await response.json();
      return admitsGoogleUser(user, identity.subject, approved) ? identity : null;
    },
  };
}

export function createLocalComApiModule(config: LocalComApiConfig, fetcher: typeof fetch) {
  if (config.runtime !== "hosted" && process.env.NODE_ENV !== "test") {
    throw new Error("Local COM API requires the test environment");
  }
  if (config.runtime === "hosted" && process.env.NODE_ENV !== "production") {
    throw new Error("Hosted COM API requires the production runtime");
  }
  const integration = config.integration;
  const context =
    integration && comEnvironment({ ...integration, supabaseOrigin: config.supabaseOrigin });
  if (integration && config.store.environment !== integration.environment) {
    throw new Error("COM database context mismatch");
  }
  const verifier = localGoogleVerifier(config, fetcher);
  return SyntheticOrganizationProfileModule.register({
    scope: config.scope,
    store: config.store,
    verifier,
    ...(config.runtime ? { runtime: config.runtime } : {}),
    functionalSession: {
      trust: createSessionTrust(config.sessionKey, Date.now, context),
      ...(integration ? { apiHost: new URL(integration.apiOrigin).host } : {}),
      verifyForLogout: verifier.verifySignedBearer,
    },
  });
}
