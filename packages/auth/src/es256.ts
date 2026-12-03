import { hasOAuthAuthentication } from "./google-admission.js";
import { providerSession, uuid } from "./session-trust.js";

const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();

function decode(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid JWT encoding");
  const text = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  if (btoa(text).replace(/[=]+$/, "").replace(/\+/g, "-").replace(/\//g, "_") !== value) {
    throw new Error("Invalid JWT encoding");
  }
  return Uint8Array.from(text, (byte) => byte.charCodeAt(0));
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid JWT object");
  return value as Record<string, unknown>;
}

export function createEs256Verifier(
  issuer: string,
  publishableKey: string,
  fetcher: typeof fetch,
  now = Date.now,
) {
  const url = new URL(issuer);
  if (
    url.protocol !== "https:" ||
    issuer !== url.origin + "/auth/v1" ||
    !/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey)
  )
    throw new Error("Invalid COM identity trust configuration");

  let cached: { keys: Map<string, CryptoKey>; expiresAt: number } | undefined;
  let refresh: Promise<Map<string, CryptoKey>> | undefined;
  let retryAt = 0;

  async function fetchKeys() {
    const response = await fetcher(issuer + "/.well-known/jwks.json", {
      headers: { apikey: publishableKey },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) throw new Error("Signing keys unavailable");
    const body = object(await response.json());
    if (!Array.isArray(body.keys) || body.keys.length > 16) throw new Error("Invalid JWKS");
    const seen = new Set<string>();
    const keys = new Map<string, CryptoKey>();
    for (const entry of body.keys as unknown[]) {
      const jwk = object(entry);
      const { kid, x, y } = jwk;
      if (typeof kid !== "string" || !kid || kid.length > 128 || seen.has(kid)) {
        throw new Error("Invalid JWKS key identifier");
      }
      seen.add(kid);
      if (
        jwk.kty !== "EC" ||
        jwk.crv !== "P-256" ||
        jwk.alg !== "ES256" ||
        (jwk.use !== undefined && jwk.use !== "sig") ||
        jwk.d !== undefined ||
        (jwk.key_ops !== undefined &&
          (!Array.isArray(jwk.key_ops) ||
            jwk.key_ops.length !== 1 ||
            jwk.key_ops[0] !== "verify")) ||
        typeof x !== "string" ||
        typeof y !== "string" ||
        decode(x).length !== 32 ||
        decode(y).length !== 32
      )
        continue;
      keys.set(
        kid,
        await crypto.subtle.importKey(
          "jwk",
          { kty: "EC", crv: "P-256", x, y },
          { name: "ECDSA", namedCurve: "P-256" },
          false,
          ["verify"],
        ),
      );
    }
    cached = { keys, expiresAt: now() + 15_000 };
    return keys;
  }

  async function trustedKeys() {
    if (cached && now() < cached.expiresAt) return cached.keys;
    if (refresh) return refresh;
    if (now() < retryAt) throw new Error("Signing keys unavailable");
    refresh = fetchKeys();
    try {
      return await refresh;
    } catch {
      retryAt = now() + 5000;
      throw new Error("Signing keys unavailable");
    } finally {
      refresh = undefined;
    }
  }

  return async (authorization: string | undefined) => {
    if (!authorization || authorization.length > 16_384) return null;
    const match = /^Bearer ([^. ]+)\.([^. ]+)\.([^. ]+)$/i.exec(authorization);
    const [, head, payload, signature] = match ?? [];
    if (!head || !payload || !signature) return null;
    let claims: Record<string, unknown>;
    let kid: string;
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      const header = object(JSON.parse(decoder.decode(decode(head))));
      if (
        header.alg !== "ES256" ||
        typeof header.kid !== "string" ||
        ["crit", "b64", "jku", "jwk", "x5u"].some((key) => key in header)
      )
        return null;
      kid = header.kid;
      bytes = decode(signature);
      if (bytes.length !== 64) return null;
      claims = object(JSON.parse(decoder.decode(decode(payload))));
    } catch {
      return null;
    }
    const time = now() / 1000;
    const session = providerSession(claims);
    if (
      !session ||
      claims.iss !== issuer ||
      claims.aud !== "authenticated" ||
      claims.role !== "authenticated" ||
      claims.is_anonymous !== false ||
      !hasOAuthAuthentication(claims.amr) ||
      typeof claims.sub !== "string" ||
      !uuid.test(claims.sub) ||
      typeof claims.exp !== "number" ||
      !Number.isFinite(claims.exp) ||
      claims.exp <= time ||
      typeof claims.iat !== "number" ||
      !Number.isFinite(claims.iat) ||
      claims.iat <= 0 ||
      claims.iat > time + 1 ||
      claims.iat >= claims.exp ||
      (claims.nbf !== undefined &&
        (typeof claims.nbf !== "number" || !Number.isFinite(claims.nbf) || claims.nbf > time))
    )
      return null;
    const key = (await trustedKeys()).get(kid);
    if (
      !key ||
      !(await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        bytes,
        encoder.encode(head + "." + payload),
      )) ||
      claims.exp <= now() / 1000
    )
      return null;
    return { ...session, issuer, subject: claims.sub, expiresAt: claims.exp * 1000 };
  };
}
