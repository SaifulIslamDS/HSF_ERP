import type { Prisma, PrismaClient } from "./generated/client.js";
import { createErpSessionRegistry } from "./erp-session-registry.js";

interface ComScope {
  readonly organizationId: string;
  readonly unitId: string;
  readonly locationId: string;
}

/**
 * Which row of `com_profile_releases` may authorize this boundary.
 *
 * The isolated synthetic acceptance run keeps the accepted
 * `ISOLATED_TEST/TEST_APPROVED` pair. A hosted read-only pilot binds its own
 * environment and the separately approved pilot state. Anything else resolves
 * to no release and the guard fails closed.
 */
export interface ComProfileReleaseBinding {
  readonly environment: "ISOLATED_TEST" | "STAGING" | "PRODUCTION";
  readonly state: "TEST_APPROVED" | "PILOT_APPROVED";
}

const isolatedTestRelease: ComProfileReleaseBinding = {
  environment: "ISOLATED_TEST",
  state: "TEST_APPROVED",
};

const route = "/api/v1/administration/organization-profile";
const auditDecisions = { allow: "ALLOW", deny: "DENY" } as const;
const auditReasons = {
  authorized: "AUTHORIZED",
  invalid_identity: "INVALID_IDENTITY",
  access_denied: "ACCESS_DENIED",
  access_unavailable: "ACCESS_UNAVAILABLE",
} as const;

interface AuditRecord {
  readonly id: string;
  readonly timestamp: string;
  readonly action: "administration.organization.view";
  readonly decision: keyof typeof auditDecisions;
  readonly reason: keyof typeof auditReasons;
  readonly correlationId: string;
  readonly eventKind?: "CANDIDATE_ISSUED" | "ERP_ADMISSION" | "ACTIVITY" | "REFRESH_CHECK";
  readonly actorId?: string;
  readonly organizationId?: string;
  readonly unitId?: string;
  readonly locationId?: string;
}

export function createComProfileStore(
  database: Pick<PrismaClient, "$transaction">,
  scope: ComScope,
  environment?: string,
  release: ComProfileReleaseBinding = isolatedTestRelease,
) {
  return {
    ...(environment ? { environment } : {}),
    inSnapshot<T>(work: (snapshot: ReturnType<typeof createSnapshot>) => Promise<T>): Promise<T> {
      return database.$transaction(
        async (transaction) => {
          await transaction.$executeRaw`SET LOCAL statement_timeout = '1500ms'`;
          // The pg adapter normalizes timestamp offsets to UTC without shifting the clock time.
          await transaction.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
          if (environment !== undefined) {
            const [binding] = await transaction.$queryRaw<{ ok: boolean }[]>`
              SELECT public.hsf_com_environment_matches(${environment}, 'api') AS ok
            `;
            if (binding?.ok !== true) throw new Error("COM database environment unavailable");
          }
          return work(createSnapshot(transaction, scope, environment, release));
        },
        { isolationLevel: "RepeatableRead", maxWait: 500, timeout: 2000 },
      );
    },
  };
}

function createSnapshot(
  transaction: Prisma.TransactionClient,
  scope: ComScope,
  environment?: string,
  release: ComProfileReleaseBinding = isolatedTestRelease,
) {
  return {
    sessions: createErpSessionRegistry(transaction, environment),
    async findAccount(identity: { issuer: string; subject: string }) {
      const link = await transaction.externalIdentity.findUnique({
        where: { issuer_subject: { issuer: identity.issuer, subject: identity.subject } },
        select: {
          revokedAt: true,
          user: {
            select: {
              id: true,
              organizationId: true,
              status: true,
              displayName: true,
              organization: { select: { status: true } },
              comProfileGrants: {
                where: {
                  organizationId: scope.organizationId,
                  unitId: scope.unitId,
                  locationId: scope.locationId,
                },
                select: {
                  organizationId: true,
                  unitId: true,
                  locationId: true,
                  status: true,
                  validFrom: true,
                  validTo: true,
                  revokedAt: true,
                  userRole: { select: { validFrom: true, validTo: true } },
                  scope: {
                    select: {
                      status: true,
                      unit: { select: { status: true, code: true } },
                      location: { select: { status: true, name: true } },
                    },
                  },
                  role: {
                    select: {
                      status: true,
                      permissions: { select: { permission: { select: { code: true } } } },
                    },
                  },
                },
              },
            },
          },
        },
      });
      if (link === null) return null;

      const user = link.user;
      const status: "active" | "inactive" | "suspended" =
        user.status === "SUSPENDED"
          ? "suspended"
          : user.status === "ACTIVE" && link.revokedAt === null
            ? "active"
            : "inactive";
      const boundScope = user.comProfileGrants[0]?.scope;
      return {
        id: user.id,
        organizationId: user.organizationId,
        status,
        organizationActive: user.organization.status === "ACTIVE",
        displayName: user.displayName,
        unitLabel: boundScope?.unit.code,
        locationLabel: boundScope?.location.name,
        assignments: user.comProfileGrants.map((grant) => {
          const ends = [grant.validTo, grant.userRole.validTo]
            .filter((end) => end !== null)
            .map((end) => end.getTime());
          return {
            organizationId: grant.organizationId,
            unitId: grant.unitId,
            locationId: grant.locationId,
            active:
              grant.status === "ACTIVE" &&
              grant.revokedAt === null &&
              grant.scope.status === "ACTIVE" &&
              grant.scope.unit.status === "ACTIVE" &&
              grant.scope.location.status === "ACTIVE",
            roleActive: grant.role.status === "ACTIVE",
            validFrom: Math.max(grant.validFrom.getTime(), grant.userRole.validFrom.getTime()),
            validUntil: ends.length ? Math.min(...ends) : null,
            permissions: grant.role.permissions.map(({ permission }) => permission.code),
          };
        }),
      };
    },

    async findRelease(
      requestedScope: ComScope,
    ): Promise<"test-approved" | "pilot-approved" | null> {
      if (
        requestedScope.organizationId !== scope.organizationId ||
        requestedScope.unitId !== scope.unitId ||
        requestedScope.locationId !== scope.locationId
      ) {
        return null;
      }
      // Raw SQL keeps the release lookup bound to the configured environment
      // without regenerating Prisma for a state that is only applied on the
      // separately approved hosted delta.
      const [row] = await transaction.$queryRaw<
        {
          state: string;
          unit_id: string;
          location_id: string;
          activated_at: Date | null;
          activated_by_id: string | null;
        }[]
      >`
        SELECT state::text AS state, unit_id, location_id, activated_at, activated_by_id
        FROM "com_profile_releases"
        WHERE environment = ${release.environment}::"ComProfileEnvironment"
          AND organization_id = ${scope.organizationId}::uuid
          AND route = ${route}
        LIMIT 1
      `;
      if (
        !row ||
        row.state !== release.state ||
        row.unit_id !== scope.unitId ||
        row.location_id !== scope.locationId ||
        row.activated_at === null ||
        row.activated_at.getTime() > Date.now() ||
        row.activated_by_id === null
      ) {
        return null;
      }
      return release.state === "PILOT_APPROVED" ? "pilot-approved" : "test-approved";
    },

    async record(event: AuditRecord) {
      // INSERT without RETURNING permits a runtime role with no audit read access.
      if (environment !== undefined) {
        await transaction.$executeRaw`
          INSERT INTO "com_profile_audits"
            ("id","timestamp","action","decision","reason","correlation_id",
            "actor_id","organization_id","unit_id","location_id","event_kind")
          VALUES (
            ${event.id}::uuid, ${event.timestamp}::timestamptz, ${event.action},
            ${auditDecisions[event.decision]}::"ComProfileAuditDecision",
            ${auditReasons[event.reason]}::"ComProfileAuditReason", ${event.correlationId}::uuid,
            ${event.actorId ?? null}::uuid, ${event.organizationId ?? null}::uuid,
            ${event.unitId ?? null}::uuid, ${event.locationId ?? null}::uuid,
            ${event.eventKind ?? "PROTECTED_ACCESS"}
          )
        `;
        return;
      }
      await transaction.$executeRaw`
        INSERT INTO "com_profile_audits"
          ("id", "timestamp", "action", "decision", "reason", "correlation_id",
           "actor_id", "organization_id", "unit_id", "location_id")
        VALUES (
          ${event.id}::uuid, ${event.timestamp}::timestamptz, ${event.action},
          ${auditDecisions[event.decision]}::"ComProfileAuditDecision",
          ${auditReasons[event.reason]}::"ComProfileAuditReason", ${event.correlationId}::uuid,
          ${event.actorId ?? null}::uuid, ${event.organizationId ?? null}::uuid,
          ${event.unitId ?? null}::uuid, ${event.locationId ?? null}::uuid
        )
      `;
    },
  };
}
