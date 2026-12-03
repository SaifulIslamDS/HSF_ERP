import { randomUUID } from "node:crypto";
import type { Prisma } from "./generated/client.js";

export interface SessionBinding {
  readonly issuer: string;
  readonly subject: string;
  readonly providerSessionId: string;
}

interface SessionResult {
  ok: boolean;
}

export interface CompletionEvidence {
  readonly browserDigest: string;
  readonly completionDigest: string;
}
export interface FlowIssuance extends CompletionEvidence {
  readonly expiresAt: number;
  readonly providerSessionId: string;
}

export function createErpSessionRegistry(
  transaction: Prisma.TransactionClient,
  environment?: string,
) {
  return {
    async issue(binding: SessionBinding, organizationId: string, flowId: string, signedAt: number) {
      if (environment !== undefined) return false;
      const [result] = await transaction.$queryRaw<SessionResult[]>`
        SELECT public.hsf_issue_erp_session(
          ${randomUUID()}::uuid, ${binding.issuer}, ${binding.subject},
          ${binding.providerSessionId}::uuid, ${organizationId}::uuid, ${flowId}::uuid,
          ${BigInt(signedAt)}::bigint
        ) AS ok
      `;
      return result?.ok === true;
    },

    async issueForFlow(
      binding: SessionBinding,
      organizationId: string,
      flowId: string,
      signedAt: number,
      flow: FlowIssuance,
    ) {
      if (environment === undefined || flow.providerSessionId !== binding.providerSessionId)
        return false;
      const [result] = await transaction.$queryRaw<SessionResult[]>`
        SELECT public.hsf_issue_com_erp_session(
          ${environment}, ${randomUUID()}::uuid, ${binding.issuer}, ${binding.subject},
          ${binding.providerSessionId}::uuid, ${organizationId}::uuid, ${flowId}::uuid,
          ${BigInt(signedAt)}::bigint, ${BigInt(flow.expiresAt)}::bigint, ${flow.browserDigest},
          ${flow.completionDigest}
        ) AS ok
      `;
      return result?.ok === true;
    },

    async checkFlowIssue(
      binding: SessionBinding,
      flowId: string,
      signedAt: number,
      flow: FlowIssuance,
    ) {
      if (environment === undefined || flow.providerSessionId !== binding.providerSessionId)
        return null;
      const [result] = await transaction.$queryRaw<{ expiry: bigint | null }[]>`
        SELECT public.hsf_com_issued_until(
          ${environment}, ${flowId}::uuid, ${binding.issuer}, ${binding.subject},
          ${binding.providerSessionId}::uuid, ${BigInt(signedAt)}::bigint,
          ${BigInt(flow.expiresAt)}::bigint, ${flow.browserDigest}, ${flow.completionDigest}
        ) AS expiry
      `;
      return typeof result?.expiry === "bigint" ? Number(result.expiry) : null;
    },

    async useCompletion(
      binding: SessionBinding,
      organizationId: string,
      completion: CompletionEvidence,
    ) {
      if (environment === undefined) return null;
      const [result] = await transaction.$queryRaw<{ state: number }[]>`
        SELECT public.hsf_use_com_completion(
          ${environment}, ${binding.issuer}, ${binding.subject},
          ${binding.providerSessionId}::uuid, ${organizationId}::uuid,
          ${completion.browserDigest}, ${completion.completionDigest}
        ) AS state
      `;
      return result?.state === 2
        ? ("first" as const)
        : result?.state === 1
          ? ("existing" as const)
          : null;
    },

    async isActive(binding: SessionBinding, organizationId: string) {
      if (environment !== undefined) return false;
      const [result] = await transaction.$queryRaw<SessionResult[]>`
        SELECT public.hsf_erp_session_active(
          ${binding.issuer}, ${binding.subject}, ${binding.providerSessionId}::uuid,
          ${organizationId}::uuid
        ) AS ok
      `;
      return result?.ok === true;
    },

    async recordActivity(
      binding: SessionBinding,
      organizationId: string,
      signedAt: number,
      completion?: CompletionEvidence,
    ) {
      if (environment !== undefined) {
        if (!completion) return false;
        const [result] = await transaction.$queryRaw<SessionResult[]>`
          SELECT public.hsf_record_com_activity(
            ${environment}, ${binding.issuer}, ${binding.subject},
            ${binding.providerSessionId}::uuid, ${organizationId}::uuid, ${BigInt(signedAt)}::bigint,
            ${completion.browserDigest}, ${completion.completionDigest}
          ) AS ok
        `;
        return result?.ok === true;
      }
      const [result] = await transaction.$queryRaw<SessionResult[]>`
        SELECT public.hsf_record_erp_session_activity(
          ${binding.issuer}, ${binding.subject}, ${binding.providerSessionId}::uuid,
          ${organizationId}::uuid, ${BigInt(signedAt)}::bigint
        ) AS ok
      `;
      return result?.ok === true;
    },

    async revoke(binding: SessionBinding) {
      const [result] = await transaction.$queryRaw<SessionResult[]>`
        SELECT public.hsf_revoke_erp_session(
          ${binding.issuer}, ${binding.subject}, ${binding.providerSessionId}::uuid
        ) AS ok
      `;
      return result?.ok === true;
    },
  };
}
