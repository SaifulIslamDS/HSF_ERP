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

export function createErpSessionRegistry(transaction: Prisma.TransactionClient) {
  return {
    async issue(binding: SessionBinding, organizationId: string, flowId: string, signedAt: number) {
      const [result] = await transaction.$queryRaw<SessionResult[]>`
        SELECT public.hsf_issue_erp_session(
          ${randomUUID()}::uuid, ${binding.issuer}, ${binding.subject},
          ${binding.providerSessionId}::uuid, ${organizationId}::uuid, ${flowId}::uuid,
          ${BigInt(signedAt)}::bigint
        ) AS ok
      `;
      return result?.ok === true;
    },

    async isActive(binding: SessionBinding, organizationId: string) {
      const [result] = await transaction.$queryRaw<SessionResult[]>`
        SELECT public.hsf_erp_session_active(
          ${binding.issuer}, ${binding.subject}, ${binding.providerSessionId}::uuid,
          ${organizationId}::uuid
        ) AS ok
      `;
      return result?.ok === true;
    },

    async recordActivity(binding: SessionBinding, organizationId: string, signedAt: number) {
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
