import type { Prisma, PrismaClient } from "./generated/client.js";

/**
 * P1-R synthetic scoped-area store.
 *
 * Local demonstration only. The runtime role has no table privilege: every
 * call here is a controlled `SECURITY DEFINER` function keyed to the caller's
 * signed identity tuple. The caller never supplies a scope for a read; the
 * route selects the release. Grant administration resolves its own scope from
 * the caller's single live grant.
 *
 * Nothing here reads or writes a COM-specific table, so the reviewed R5
 * environment, release and audit controls are untouched.
 */

export interface BoundIdentity {
  readonly environment: string;
  readonly issuer: string;
  readonly subject: string;
  readonly providerSessionId: string;
  readonly browserDigest: string;
  readonly completionDigest: string;
  /** Signed proof timestamp (epoch ms). Freshness is enforced at the DB boundary. */
  readonly signedAt: number;
}

export interface ScopedAreaRow {
  readonly allowed: boolean;
  readonly reason: string;
  readonly unitCode: string | null;
  readonly locationCode: string | null;
  readonly locationName: string | null;
  readonly locationType: string | null;
  readonly projectCode: string | null;
  readonly projectName: string | null;
}

export interface ScopedGrantRow {
  readonly grantId: string;
  readonly targetUserId: string;
  readonly targetEmail: string;
  readonly roleCode: string;
  readonly permissionCode: string;
  readonly projectId: string | null;
  readonly unitId: string;
  readonly unitCode: string;
  readonly locationId: string;
  readonly locationCode: string;
  readonly status: string;
  readonly effectiveStatus: string;
  readonly requestedByEmail: string;
  readonly approvedByEmail: string | null;
  readonly validFrom: Date;
  readonly validTo: Date | null;
  readonly revokedAt: Date | null;
}

export interface GrantRequest {
  readonly targetUserId: string;
  readonly roleId: string;
  readonly permissionId: string;
  readonly projectId: string | null;
  readonly unitId: string;
  readonly locationId: string;
  readonly validUntil: Date;
}

const transactionBudget = {
  isolationLevel: "RepeatableRead",
  maxWait: 500,
  timeout: 2000,
} as const;

/**
 * A database that exposes only `$queryRaw` and `$transaction`. No model
 * delegate is available, so no table read or write can occur at runtime.
 */
export type FunctionOnlyClient = Pick<PrismaClient, "$queryRaw" | "$transaction">;

/** SQL label shapes returned by the reviewed functions, all snake_case. */
interface RawArea {
  allowed: boolean;
  reason: string;
  unit_code: string | null;
  location_code: string | null;
  location_name: string | null;
  location_type: string | null;
  project_code: string | null;
  project_name: string | null;
}

interface RawGrant {
  grant_id: string;
  target_user_id: string;
  target_email: string;
  role_code: string;
  permission_code: string;
  project_id: string | null;
  unit_id: string;
  unit_code: string;
  location_id: string;
  location_code: string;
  status: string;
  effective_status: string;
  requested_by_email: string;
  approved_by_email: string | null;
  valid_from: Date;
  valid_to: Date | null;
  revoked_at: Date | null;
}

function toArea(row: RawArea): ScopedAreaRow {
  return {
    allowed: row.allowed,
    reason: row.reason,
    unitCode: row.unit_code,
    locationCode: row.location_code,
    locationName: row.location_name,
    locationType: row.location_type,
    projectCode: row.project_code,
    projectName: row.project_name,
  };
}

function toGrant(row: RawGrant): ScopedGrantRow {
  return {
    grantId: row.grant_id,
    targetUserId: row.target_user_id,
    targetEmail: row.target_email,
    roleCode: row.role_code,
    permissionCode: row.permission_code,
    projectId: row.project_id,
    unitId: row.unit_id,
    unitCode: row.unit_code,
    locationId: row.location_id,
    locationCode: row.location_code,
    status: row.status,
    effectiveStatus: row.effective_status,
    requestedByEmail: row.requested_by_email,
    approvedByEmail: row.approved_by_email,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    revokedAt: row.revoked_at,
  };
}

export function createScopedAccessStore(database: FunctionOnlyClient) {
  return {
    /**
     * Opens one bounded repeatable-read transaction. The environment binding is
     * verified against `session_user` before any caller-bound function runs, so
     * a swapped runtime credential fails closed.
     */
    async inBoundSnapshot<T>(
      environment: string,
      work: (snapshot: ScopedSnapshot) => Promise<T>,
    ): Promise<T> {
      return database.$transaction(async (transaction) => {
        await transaction.$executeRaw`SET LOCAL statement_timeout = '1500ms'`;
        await transaction.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
        const [binding] = await transaction.$queryRaw<{ ok: boolean }[]>`
          SELECT public.hsf_com_environment_matches(${environment}, 'api') AS ok
        `;
        if (binding?.ok !== true) throw new Error("Scoped area environment unavailable");
        return work(createSnapshot(transaction, environment));
      }, transactionBudget);
    },
  };
}

export interface ScopedSnapshot {
  readArea(
    identity: BoundIdentity,
    route: string,
    action: string,
    correlationId: string,
  ): Promise<ScopedAreaRow | null>;
  recordDenial(
    identity: Pick<BoundIdentity, "environment" | "issuer" | "subject">,
    action: string,
    reason: "INVALID_IDENTITY" | "ACCESS_DENIED" | "ACCESS_UNAVAILABLE",
    correlationId: string,
  ): Promise<boolean>;
  listGrants(identity: BoundIdentity, correlationId: string): Promise<ScopedGrantRow[]>;
  createGrant(
    identity: BoundIdentity,
    correlationId: string,
    request: GrantRequest,
  ): Promise<string | null>;
  approveGrant(identity: BoundIdentity, correlationId: string, grantId: string): Promise<boolean>;
  revokeGrant(identity: BoundIdentity, correlationId: string, grantId: string): Promise<boolean>;
  requirePermission(identity: BoundIdentity, permission: string): Promise<boolean>;
}

function createSnapshot(
  transaction: Prisma.TransactionClient,
  environment: string,
): ScopedSnapshot {
  return {
    async readArea(identity, route, action, correlationId) {
      const rows = await transaction.$queryRaw<RawArea[]>`
        SELECT * FROM public.hsf_scoped_area_read(
          ${identity.environment}, ${route}, ${action}, ${correlationId}::uuid,
          ${identity.issuer}, ${identity.subject},
          ${identity.providerSessionId}::uuid, ${identity.browserDigest},
          ${identity.completionDigest}, ${BigInt(identity.signedAt)}::bigint
        )
      `;
      const row = rows[0];
      return row ? toArea(row) : null;
    },

    async recordDenial(identity, action, reason, correlationId) {
      const [row] = await transaction.$queryRaw<{ ok: boolean }[]>`
        SELECT public.hsf_scoped_area_deny(
          ${environment}, ${action}, ${reason}, ${correlationId}::uuid,
          ${identity.issuer}, ${identity.subject}
        ) AS ok
      `;
      return row?.ok === true;
    },

    async listGrants(identity, correlationId) {
      const rows = await transaction.$queryRaw<RawGrant[]>`
        SELECT * FROM public.hsf_scoped_grant_list(
          ${environment}, ${correlationId}::uuid, ${identity.issuer}, ${identity.subject},
          ${identity.providerSessionId}::uuid, ${identity.browserDigest},
          ${identity.completionDigest}, ${BigInt(identity.signedAt)}::bigint
        )
      `;
      return rows.map(toGrant);
    },

    async createGrant(identity, correlationId, request) {
      const [row] = await transaction.$queryRaw<{ id: string | null }[]>`
        SELECT public.hsf_scoped_grant_create(
          ${environment}, ${correlationId}::uuid, ${identity.issuer}, ${identity.subject},
          ${identity.providerSessionId}::uuid, ${identity.browserDigest},
          ${identity.completionDigest}, ${BigInt(identity.signedAt)}::bigint,
          ${request.targetUserId}::uuid,
          ${request.roleId}::uuid, ${request.permissionId}::uuid,
          ${request.projectId}::uuid, ${request.unitId}::uuid, ${request.locationId}::uuid,
          ${request.validUntil.toISOString()}::timestamptz
        ) AS id
      `;
      return row?.id ?? null;
    },

    async approveGrant(identity, correlationId, grantId) {
      const [row] = await transaction.$queryRaw<{ ok: boolean }[]>`
        SELECT public.hsf_scoped_grant_approve(
          ${environment}, ${correlationId}::uuid, ${identity.issuer}, ${identity.subject},
          ${identity.providerSessionId}::uuid, ${identity.browserDigest},
          ${identity.completionDigest}, ${BigInt(identity.signedAt)}::bigint, ${grantId}::uuid
        ) AS ok
      `;
      return row?.ok === true;
    },

    async revokeGrant(identity, correlationId, grantId) {
      const [row] = await transaction.$queryRaw<{ ok: boolean }[]>`
        SELECT public.hsf_scoped_grant_revoke(
          ${environment}, ${correlationId}::uuid, ${identity.issuer}, ${identity.subject},
          ${identity.providerSessionId}::uuid, ${identity.browserDigest},
          ${identity.completionDigest}, ${BigInt(identity.signedAt)}::bigint, ${grantId}::uuid
        ) AS ok
      `;
      return row?.ok === true;
    },

    async requirePermission(identity, permission) {
      const [row] = await transaction.$queryRaw<{ ok: boolean }[]>`
        SELECT public.hsf_scoped_require(
          ${identity.environment}, ${permission}, ${identity.issuer}, ${identity.subject},
          ${identity.providerSessionId}::uuid, ${identity.browserDigest},
          ${identity.completionDigest}, ${BigInt(identity.signedAt)}::bigint
        ) AS ok
      `;
      return row?.ok === true;
    },
  };
}
