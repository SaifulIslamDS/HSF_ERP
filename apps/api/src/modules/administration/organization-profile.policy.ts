import type { VerifiedIdentity } from "../auth/jwks-verifier.js";

export const organizationProfilePermission = "administration.organization.view";

export interface ProfileScope {
  readonly organizationId: string;
  readonly unitId: string;
  readonly locationId: string;
}

export interface ProfileAssignment extends ProfileScope {
  readonly active: boolean;
  readonly roleActive: boolean;
  readonly validFrom: number;
  readonly validUntil: number | null;
  readonly permissions: readonly string[];
}

export interface ProfileAccount {
  readonly id: string;
  readonly organizationId: string;
  readonly status: "active" | "inactive" | "suspended";
  readonly organizationActive: boolean;
  readonly assignments: readonly ProfileAssignment[];
  readonly displayName?: string | undefined;
  readonly unitLabel?: string | undefined;
  readonly locationLabel?: string | undefined;
}

export type ProfileReleaseState = "test-approved" | "pilot-approved" | "blueprint" | "disabled";

export interface ProfileAccessSource {
  findAccount(identity: VerifiedIdentity): Promise<ProfileAccount | null>;
  findRelease(scope: ProfileScope): Promise<ProfileReleaseState | null>;
}

export async function canReadProfile(
  source: ProfileAccessSource,
  account: ProfileAccount,
  scope: ProfileScope,
  now: number,
): Promise<boolean> {
  if (
    account.status !== "active" ||
    account.organizationActive !== true ||
    ![account.id, scope.organizationId, scope.unitId, scope.locationId].every(
      (id) => typeof id === "string" && id.trim().length > 0,
    ) ||
    account.organizationId !== scope.organizationId
  ) {
    return false;
  }

  const assigned = account.assignments.some(
    (assignment) =>
      assignment.organizationId === scope.organizationId &&
      assignment.unitId === scope.unitId &&
      assignment.locationId === scope.locationId &&
      assignment.active === true &&
      assignment.roleActive === true &&
      Number.isFinite(assignment.validFrom) &&
      assignment.validFrom <= now &&
      (assignment.validUntil === null ||
        (Number.isFinite(assignment.validUntil) && now < assignment.validUntil)) &&
      Array.isArray(assignment.permissions) &&
      assignment.permissions.includes(organizationProfilePermission),
  );
  if (!assigned) return false;
  const release = await source.findRelease(scope);
  return release === "test-approved" || release === "pilot-approved";
}
