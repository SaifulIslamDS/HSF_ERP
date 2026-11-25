import { createPublicKey, verify, type JsonWebKey, type KeyObject } from "node:crypto";
import { hasOAuthAuthentication } from "@hsf/auth/google-admission";
import { providerSession } from "@hsf/auth/session-trust";

export interface TrustedJwks {
  readonly issuer: string;
  readonly audience: string;
  readonly keys: readonly (JsonWebKey & { kid: string; alg?: string; use?: string })[];
  readonly googleOnly?: boolean;
}

export interface VerifiedIdentity {
  readonly issuer: string;
  readonly subject: string;
  readonly providerSessionId?: string;
  readonly assurance?: "aal1" | "aal2";
}

const base64Url = /^[A-Za-z0-9_-]+$/;
const decoder = new TextDecoder("utf-8", { fatal: true });

function decode(segment: string): Buffer {
  if (!base64Url.test(segment)) throw new Error("Invalid JWT encoding");
  const bytes = Buffer.from(segment, "base64url");
  if (bytes.toString("base64url") !== segment) throw new Error("Invalid JWT encoding");
  return bytes;
}

function parseObject(segment: string): Record<string, unknown> {
  const value: unknown = JSON.parse(decoder.decode(decode(segment)));
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid JWT object");
  }
  return value as Record<string, unknown>;
}

export class JwksVerifier {
  private readonly keys = new Map<string, KeyObject>();
  private readonly issuer: string;
  private readonly audience: string;
  private readonly googleOnly: boolean;

  constructor(trust: TrustedJwks) {
    if (!trust.issuer || !trust.audience || trust.keys.length === 0) {
      throw new Error("JWKS trust configuration is incomplete");
    }
    this.issuer = trust.issuer;
    this.audience = trust.audience;
    this.googleOnly = trust.googleOnly === true;
    for (const jwk of trust.keys) {
      if (
        !jwk.kid ||
        this.keys.has(jwk.kid) ||
        jwk.kty !== "RSA" ||
        (jwk.alg !== undefined && jwk.alg !== "RS256") ||
        (jwk.use !== undefined && jwk.use !== "sig") ||
        (jwk.key_ops !== undefined &&
          (!Array.isArray(jwk.key_ops) || !jwk.key_ops.includes("verify"))) ||
        jwk.d !== undefined
      ) {
        throw new Error("Unsupported JWT verification key");
      }
      const key = createPublicKey({ key: jwk, format: "jwk" });
      if (
        key.asymmetricKeyType !== "rsa" ||
        (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
      ) {
        throw new Error("Unsupported JWT verification key");
      }
      this.keys.set(jwk.kid, key);
    }
  }

  verifyBearer(
    authorization: string | undefined,
    now = Date.now() / 1000,
  ): VerifiedIdentity | null {
    if (!authorization || authorization.length > 16_384) return null;
    const match = /^Bearer ([^. ]+)\.([^. ]+)\.([^. ]+)$/i.exec(authorization);
    if (!match) return null;
    const [, encodedHeader, encodedClaims, encodedSignature] = match;
    if (!encodedHeader || !encodedClaims || !encodedSignature) return null;

    try {
      const header = parseObject(encodedHeader);
      if (
        header.alg !== "RS256" ||
        typeof header.kid !== "string" ||
        header.crit !== undefined ||
        header.b64 !== undefined
      ) {
        return null;
      }
      const key = this.keys.get(header.kid);
      if (
        !key ||
        !verify(
          "RSA-SHA256",
          Buffer.from(encodedHeader + "." + encodedClaims),
          key,
          decode(encodedSignature),
        )
      ) {
        return null;
      }

      const claims = parseObject(encodedClaims);
      const audienceMatches =
        claims.aud === this.audience ||
        (Array.isArray(claims.aud) &&
          claims.aud.every((value) => typeof value === "string") &&
          claims.aud.includes(this.audience));
      if (
        claims.iss !== this.issuer ||
        !audienceMatches ||
        (this.googleOnly &&
          (claims.aud !== this.audience || !hasOAuthAuthentication(claims.amr))) ||
        typeof claims.exp !== "number" ||
        !Number.isFinite(claims.exp) ||
        claims.exp <= now ||
        (claims.nbf !== undefined &&
          (typeof claims.nbf !== "number" || !Number.isFinite(claims.nbf) || claims.nbf > now)) ||
        claims.role !== "authenticated" ||
        claims.is_anonymous !== false ||
        typeof claims.sub !== "string" ||
        !claims.sub.trim() ||
        claims.sub !== claims.sub.trim()
      ) {
        return null;
      }
      return { issuer: this.issuer, subject: claims.sub, ...providerSession(claims) };
    } catch {
      return null;
    }
  }
}
