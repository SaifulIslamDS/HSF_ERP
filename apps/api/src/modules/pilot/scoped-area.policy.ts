/**
 * P1-R synthetic scoped-area policy.
 *
 * Local demonstration only. Permission codes are synthetic and are not
 * canonical HSF roles, financial authority or approval limits. The policy is
 * deliberately one-grant-at-a-time: no role or membership is combined with
 * another to assemble a permission that no single grant carries.
 */

export const scopedActionPermissions = {
  read: "pilot.action.read",
  create: "pilot.action.create",
  update: "pilot.action.update",
  submit: "pilot.action.submit",
  review: "pilot.action.review",
  approve: "pilot.action.approve",
  disburse: "pilot.action.disburse",
  verify: "pilot.action.verify",
  post: "pilot.action.post",
} as const;

export const scopedAdminPermissions = {
  administer: "pilot.grant.admin",
  approve: "pilot.grant.approve",
} as const;

export type ScopedAction = keyof typeof scopedActionPermissions;

export type ScopedPermission =
  | (typeof scopedActionPermissions)[ScopedAction]
  | (typeof scopedAdminPermissions)[keyof typeof scopedAdminPermissions];

export const scopedPermissions: readonly ScopedPermission[] = [
  ...Object.values(scopedActionPermissions),
  ...Object.values(scopedAdminPermissions),
];

export function isScopedAction(value: string): value is ScopedAction {
  return Object.hasOwn(scopedActionPermissions, value);
}

export interface ScopedScope {
  readonly organizationId: string;
  readonly projectId: string | null;
  readonly unitId: string;
  readonly locationId: string;
}

export type ScopedGrantStatus = "PENDING" | "ACTIVE" | "REVOKED";

export type ScopedEffectiveStatus = "PENDING" | "ACTIVE" | "EXPIRED" | "REVOKED";

export interface ScopedGrant extends ScopedScope {
  readonly grantId: string;
  readonly userId: string;
  readonly roleCode: string;
  readonly permission: string;
  readonly status: ScopedGrantStatus;
  readonly effectiveStatus: ScopedEffectiveStatus;
  readonly validFrom: number;
  readonly validUntil: number | null;
}

export type ScopedAreaReason =
  "AUTHORIZED" | "INVALID_IDENTITY" | "ACCESS_DENIED" | "RELEASE_DISABLED" | "GRANT_DENIED";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && uuid.test(value);
}

/** A grant is live only when every independent dimension agrees at `now`. */
export function isLiveGrant(grant: ScopedGrant, now: number): boolean {
  return (
    grant.status === "ACTIVE" &&
    grant.effectiveStatus === "ACTIVE" &&
    Number.isFinite(now) &&
    Number.isFinite(grant.validFrom) &&
    grant.validFrom <= now &&
    (grant.validUntil === null || (Number.isFinite(grant.validUntil) && now < grant.validUntil))
  );
}

function sameScope(grant: ScopedScope, scope: ScopedScope): boolean {
  return (
    grant.organizationId === scope.organizationId &&
    grant.unitId === scope.unitId &&
    grant.locationId === scope.locationId &&
    grant.projectId === scope.projectId
  );
}

/**
 * Exactly one current, explicit grant for this action, user, organization,
 * project, unit and location. Zero matches deny; more than one deny, so no
 * duplicate grant can quietly widen authority.
 */
export function permittingGrants(
  grants: readonly ScopedGrant[],
  userId: string,
  permission: ScopedPermission,
  scope: ScopedScope,
  now: number,
): ScopedGrant[] {
  return grants.filter(
    (grant) =>
      grant.userId === userId &&
      grant.permission === permission &&
      sameScope(grant, scope) &&
      isLiveGrant(grant, now),
  );
}

export function isActionPermitted(
  grants: readonly ScopedGrant[],
  userId: string,
  permission: ScopedPermission,
  scope: ScopedScope,
  now: number,
): boolean {
  return permittingGrants(grants, userId, permission, scope, now).length === 1;
}

/** The set of live actions for one exact scope, for administration display. */
export function authorizedActions(
  grants: readonly ScopedGrant[],
  userId: string,
  scope: ScopedScope,
  now: number,
): ScopedPermission[] {
  return scopedPermissions.filter(
    (permission) => permittingGrants(grants, userId, permission, scope, now).length === 1,
  );
}

export interface ScopedAreaDecision {
  readonly allowed: boolean;
  readonly reason: ScopedAreaReason;
}

const reasons: readonly ScopedAreaReason[] = [
  "AUTHORIZED",
  "INVALID_IDENTITY",
  "ACCESS_DENIED",
  "RELEASE_DISABLED",
  "GRANT_DENIED",
];

export function isScopedAreaReason(value: unknown): value is ScopedAreaReason {
  return typeof value === "string" && (reasons as readonly string[]).includes(value);
}

/**
 * HTTP status for a resolved decision. A caller whose identity could not be
 * established is 401; an authenticated caller without authority is 403.
 */
export function httpStatusFor(reason: ScopedAreaReason): 200 | 401 | 403 {
  if (reason === "AUTHORIZED") return 200;
  if (reason === "INVALID_IDENTITY") return 401;
  return 403;
}
