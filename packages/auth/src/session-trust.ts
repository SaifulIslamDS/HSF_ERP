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

export type SessionAction = "issue" | "activity" | "logout" | "read" | "refresh";
export interface CompletionEvidence {
  readonly browserDigest: string;
  readonly completionDigest: string;
}
export interface FlowIssuance extends CompletionEvidence {
  readonly expiresAt: number;
  readonly providerSessionId: string;
}
export const flowLifetimeMs = 300_000;
const timestamp = /^[1-9][0-9]{12}$/;
const digest = /^[0-9a-f]{64}$/;
export const sessionProofHeader = "x-hsf-session-proof";
export const sessionExpiryHeader = "x-hsf-erp-expires-at";
export const comSessionApiPaths = {
  issue: "/api/v1/administration/organization-profile/session/issue",
  activity: "/api/v1/administration/organization-profile/session/activity",
  logout: "/api/v1/administration/organization-profile/session/logout",
  refresh: "/api/v1/administration/organization-profile/session/refresh",
} as const;

// Synthetic composition only. Hosting and cross-service secret provisioning require review.
export function createSessionTrust(key: Uint8Array, now = Date.now, environment?: string) {
  if (key.byteLength !== 32) throw new Error("Local ERP session trust requires a 256-bit key");
  const secret = crypto.subtle.importKey(
    "raw",
    new Uint8Array(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  const encoder = new TextEncoder();
  function message(
    action: SessionAction,
    bearer: string,
    id: string,
    at: string,
    flow?: FlowIssuance,
    completion?: CompletionEvidence,
  ) {
    return encoder.encode(
      JSON.stringify(
        environment === undefined
          ? ["hsf-erp-session", action, bearer, id, at]
          : flow
            ? [
                "hsf-erp-environment-issue",
                environment,
                action,
                bearer,
                id,
                at,
                flow.expiresAt,
                flow.providerSessionId,
                flow.browserDigest,
                flow.completionDigest,
              ]
            : completion
              ? [
                  "hsf-erp-environment-completion",
                  environment,
                  action,
                  bearer,
                  id,
                  at,
                  completion.browserDigest,
                  completion.completionDigest,
                ]
              : ["hsf-erp-environment-session", environment, action, bearer, id, at],
      ),
    );
  }
  const needsCompletion = (action: SessionAction) =>
    environment !== undefined &&
    (action === "read" || action === "activity" || action === "refresh");
  const validCompletion = (completion: CompletionEvidence) =>
    digest.test(completion.browserDigest) && digest.test(completion.completionDigest);
  function validFlow(flow: FlowIssuance, at: number, current: number) {
    return (
      Number.isSafeInteger(flow.expiresAt) &&
      timestamp.test(String(flow.expiresAt)) &&
      flow.expiresAt > at &&
      flow.expiresAt > current &&
      flow.expiresAt - at <= flowLifetimeMs &&
      uuid.test(flow.providerSessionId) &&
      validCompletion(flow)
    );
  }
  return {
    async sign(
      action: SessionAction,
      bearer: string,
      id: string = crypto.randomUUID(),
      flow?: FlowIssuance,
      completion?: CompletionEvidence,
    ) {
      if (!uuid.test(id)) throw new Error("Invalid local ERP session proof identifier");
      const current = now();
      const at = String(current);
      const requiresFlow = environment !== undefined && action === "issue";
      if (requiresFlow !== (flow !== undefined) || (flow && !validFlow(flow, current, current))) {
        throw new Error("Invalid local ERP session flow proof");
      }
      if (
        needsCompletion(action) !== (completion !== undefined) ||
        (completion && !validCompletion(completion)) ||
        (action === "refresh" && environment === undefined)
      ) {
        throw new Error("Invalid local ERP completion proof");
      }
      const signature = await crypto.subtle.sign(
        "HMAC",
        await secret,
        message(action, bearer, id, at, flow, completion),
      );
      const mac = Array.from(new Uint8Array(signature), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
      return flow
        ? [
            id,
            at,
            flow.expiresAt,
            flow.providerSessionId,
            flow.browserDigest,
            flow.completionDigest,
            mac,
          ].join(".")
        : completion
          ? [id, at, completion.browserDigest, completion.completionDigest, mac].join(".")
          : [id, at, mac].join(".");
    },
    async verify(action: SessionAction, bearer: string, value: unknown) {
      if (typeof value !== "string" || value.length > 296) return null;
      const parts = value.split(".");
      const requiresFlow = environment !== undefined && action === "issue";
      const requiresCompletion = needsCompletion(action);
      if (
        parts.length !== (requiresFlow ? 7 : requiresCompletion ? 5 : 3) ||
        (action === "refresh" && environment === undefined)
      )
        return null;
      const [id, at] = parts;
      const mac = parts.at(-1);
      if (
        !id ||
        !uuid.test(id) ||
        !at ||
        !timestamp.test(at) ||
        !mac ||
        !/^[0-9a-f]{64}$/.test(mac)
      )
        return null;
      const signedAt = Number(at);
      const current = now();
      const elapsed = current - signedAt;
      if (elapsed < -1000 || elapsed >= 15_000) return null;
      let flow: FlowIssuance | undefined;
      let completion: CompletionEvidence | undefined;
      if (requiresFlow) {
        const [, , expiry, providerSessionId, browserDigest, completionDigest] = parts;
        if (
          !expiry ||
          !timestamp.test(expiry) ||
          !providerSessionId ||
          !browserDigest ||
          !completionDigest
        )
          return null;
        flow = { expiresAt: Number(expiry), providerSessionId, browserDigest, completionDigest };
        if (!validFlow(flow, signedAt, current)) return null;
      }
      if (requiresCompletion) {
        const [, , browserDigest, completionDigest] = parts;
        if (!browserDigest || !completionDigest) return null;
        completion = { browserDigest, completionDigest };
        if (!validCompletion(completion)) return null;
      }
      const signature = Uint8Array.from(mac.match(/../g) ?? [], (byte) =>
        Number.parseInt(byte, 16),
      );
      return (await crypto.subtle.verify(
        "HMAC",
        await secret,
        signature,
        message(action, bearer, id, at, flow, completion),
      ))
        ? { id, signedAt, ...(flow ? { flow } : {}), ...(completion ? { completion } : {}) }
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
  issueForFlow?(
    binding: ErpSessionBinding,
    organizationId: string,
    flowId: string,
    signedAt: number,
    flow: FlowIssuance,
  ): Promise<boolean>;
  checkFlowIssue?(
    binding: ErpSessionBinding,
    flowId: string,
    signedAt: number,
    flow: FlowIssuance,
  ): Promise<number | null>;
  useCompletion?(
    binding: ErpSessionBinding,
    organizationId: string,
    completion: CompletionEvidence,
  ): Promise<"existing" | "first" | null>;
  isActive(binding: ErpSessionBinding, organizationId: string): Promise<boolean>;
  recordActivity(
    binding: ErpSessionBinding,
    organizationId: string,
    signedAt: number,
    completion?: CompletionEvidence,
  ): Promise<boolean>;
  revoke(binding: ErpSessionBinding): Promise<boolean>;
}
