import type { PrismaClient } from "./generated/client.js";

interface FlowKey {
  id: string;
  environment: string;
  context: string;
  callback: string;
  browserDigest: string;
  phase: "callback" | "mfa";
}

interface Flow extends FlowKey {
  expiresAt: number;
  identity: { issuer: string; subject: string; providerSessionId: string } | null;
}

export function createComFlowStore(database: Pick<PrismaClient, "$queryRaw">, environment: string) {
  function verifyEnvironment(key: FlowKey) {
    if (environment !== key.environment) throw new Error("COM flow environment mismatch");
  }
  return {
    async create(flow: Flow) {
      verifyEnvironment(flow);
      if (!Number.isSafeInteger(flow.expiresAt)) return false;
      const expiresAt = new Date(flow.expiresAt);
      if (!Number.isFinite(expiresAt.getTime())) return false;
      const [result] = await database.$queryRaw<{ ok: boolean }[]>`
        SELECT public.hsf_create_com_flow(
          ${environment}, ${flow.id}, ${flow.phase}, ${flow.callback}, ${flow.context},
          ${flow.browserDigest}, ${expiresAt.toISOString()}::timestamptz,
          ${flow.identity?.issuer ?? null}, ${flow.identity?.subject ?? null}::uuid,
          ${flow.identity?.providerSessionId ?? null}::uuid
        ) AS ok
      `;
      return result?.ok === true;
    },
    async consume(key: FlowKey): Promise<Flow | null> {
      verifyEnvironment(key);
      const [row] = await database.$queryRaw<
        {
          expiresMs: bigint;
          issuer: string | null;
          subject: string | null;
          providerSessionId: string | null;
        }[]
      >`
        SELECT * FROM public.hsf_consume_com_flow(
          ${environment}, ${key.id}, ${key.phase}, ${key.callback},
          ${key.context}, ${key.browserDigest}
        )
      `;
      if (!row) return null;
      const identity =
        row.issuer && row.subject && row.providerSessionId
          ? { issuer: row.issuer, subject: row.subject, providerSessionId: row.providerSessionId }
          : null;
      return { ...key, expiresAt: Number(row.expiresMs), identity };
    },
  };
}

export function createComEnrollmentRosterReader(
  database: Pick<PrismaClient, "$queryRaw">,
  environment: string,
  role: "web" | "api",
) {
  return async () => {
    const [row] = await database.$queryRaw<{ roster: string | null }[]>`
      SELECT public.hsf_read_com_roster(${environment}, ${role}) AS roster
    `;
    return row?.roster ?? null;
  };
}
