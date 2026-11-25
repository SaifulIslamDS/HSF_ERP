export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface ErpSessionBinding {
  readonly issuer: string;
  readonly subject: string;
  readonly providerSessionId: string;
}

export function providerSession(claims: {
  session_id?: unknown;
  aal?: unknown;
}): { providerSessionId: string; assurance: "aal1" | "aal2" } | null {
  const { session_id: providerSessionId, aal: assurance } = claims;
  return typeof providerSessionId === "string" &&
    uuid.test(providerSessionId) &&
    (assurance === "aal1" || assurance === "aal2")
    ? { providerSessionId, assurance }
    : null;
}

export type SessionAction = "issue" | "activity" | "logout";
export const sessionProofHeader = "x-hsf-session-proof";
export const comSessionApiPaths = {
  issue: "/api/v1/administration/organization-profile/session/issue",
  activity: "/api/v1/administration/organization-profile/session/activity",
  logout: "/api/v1/administration/organization-profile/session/logout",
} as const;

// Synthetic composition only. Hosting and cross-service secret provisioning require review.
export function createSessionTrust(key: Uint8Array, now = Date.now) {
  if (key.byteLength !== 32) throw new Error("Local ERP session trust requires a 256-bit key");
  const secret = crypto.subtle.importKey(
    "raw",
    new Uint8Array(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  const encoder = new TextEncoder();
  function message(action: SessionAction, bearer: string, id: string, at: string) {
    return encoder.encode(JSON.stringify(["hsf-erp-session", action, bearer, id, at]));
  }
  return {
    async sign(action: SessionAction, bearer: string, id: string = crypto.randomUUID()) {
      if (!uuid.test(id)) throw new Error("Invalid local ERP session proof identifier");
      const at = String(now());
      const signature = await crypto.subtle.sign(
        "HMAC",
        await secret,
        message(action, bearer, id, at),
      );
      const mac = Array.from(new Uint8Array(signature), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
      return [id, at, mac].join(".");
    },
    async verify(action: SessionAction, bearer: string, value: unknown) {
      if (typeof value !== "string" || value.length > 125) return null;
      const parts = value.split(".");
      const [id, at, mac] = parts;
      if (
        parts.length !== 3 ||
        !id ||
        !uuid.test(id) ||
        !at ||
        !/^[1-9][0-9]{12}$/.test(at) ||
        !mac ||
        !/^[0-9a-f]{64}$/.test(mac)
      )
        return null;
      const signedAt = Number(at);
      const elapsed = now() - signedAt;
      if (elapsed < -1000 || elapsed >= 15_000) return null;
      const signature = Uint8Array.from(mac.match(/../g) ?? [], (byte) =>
        Number.parseInt(byte, 16),
      );
      return (await crypto.subtle.verify(
        "HMAC",
        await secret,
        signature,
        message(action, bearer, id, at),
      ))
        ? { id, signedAt }
        : null;
    },
  };
}

export interface ErpSessionRegistry {
  issue(
    binding: ErpSessionBinding,
    organizationId: string,
    flowId: string,
    signedAt: number,
  ): Promise<boolean>;
  isActive(binding: ErpSessionBinding, organizationId: string): Promise<boolean>;
  recordActivity(
    binding: ErpSessionBinding,
    organizationId: string,
    signedAt: number,
  ): Promise<boolean>;
  revoke(binding: ErpSessionBinding): Promise<boolean>;
}
