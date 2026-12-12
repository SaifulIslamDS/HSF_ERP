import { describe, expect, it } from "vitest";
import {
  authorizedActions,
  httpStatusFor,
  isActionPermitted,
  isLiveGrant,
  permittingGrants,
  scopedActionPermissions,
  type ScopedGrant,
  type ScopedPermission,
  type ScopedScope,
} from "./scoped-area.policy.js";

const now = Date.UTC(2026, 11, 9, 12, 0, 0);
const org = "00000000-0000-4000-8000-000000000001";
const project = "00000000-0000-4000-8000-000000000002";
const unit = "00000000-0000-4000-8000-000000000003";
const location = "00000000-0000-4000-8000-000000000004";
const userId = "00000000-0000-4000-8000-000000000010";

const scope: ScopedScope = {
  organizationId: org,
  projectId: project,
  unitId: unit,
  locationId: location,
};

function grant(overrides: Partial<ScopedGrant> = {}): ScopedGrant {
  return {
    ...scope,
    grantId: "00000000-0000-4000-8000-000000000020",
    userId,
    roleCode: "SYNTHETIC_E4BL_READER",
    permission: scopedActionPermissions.read,
    status: "ACTIVE",
    effectiveStatus: "ACTIVE",
    validFrom: now - 1000,
    validUntil: null,
    ...overrides,
  };
}

describe("P1-R scoped grant policy", () => {
  it("allows one exact, current, approved grant", () => {
    expect(isActionPermitted([grant()], userId, scopedActionPermissions.read, scope, now)).toBe(
      true,
    );
  });

  it("denies cross-project, cross-unit, cross-location and cross-organization scope", () => {
    for (const change of [
      { projectId: "00000000-0000-4000-8000-000000000099" },
      { unitId: "00000000-0000-4000-8000-000000000098" },
      { locationId: "00000000-0000-4000-8000-000000000097" },
      { organizationId: "00000000-0000-4000-8000-000000000096" },
    ]) {
      expect(
        isActionPermitted([grant(change)], userId, scopedActionPermissions.read, scope, now),
      ).toBe(false);
    }
  });

  it("denies a grant held by a different user", () => {
    expect(
      isActionPermitted(
        [grant()],
        "00000000-0000-4000-8000-0000000000ff",
        scopedActionPermissions.read,
        scope,
        now,
      ),
    ).toBe(false);
  });

  it("requires the exact action and never substitutes a near-match", () => {
    for (const action of Object.values(scopedActionPermissions)) {
      const permitted = isActionPermitted(
        [grant({ permission: action })],
        userId,
        action,
        scope,
        now,
      );
      expect(permitted).toBe(true);
      for (const other of Object.values(scopedActionPermissions)) {
        if (other === action) continue;
        expect(isActionPermitted([grant({ permission: action })], userId, other, scope, now)).toBe(
          false,
        );
      }
    }
    expect(
      isActionPermitted(
        [grant({ permission: "pilot.action.reads" })],
        userId,
        scopedActionPermissions.read,
        scope,
        now,
      ),
    ).toBe(false);
  });

  it("does not union independent grants into a permission neither carries", () => {
    const coins = grant({ grantId: "00000000-0000-4000-8000-000000000021" });
    const otherAction = grant({
      grantId: "00000000-0000-4000-8000-000000000022",
      permission: scopedActionPermissions.approve,
    });
    const otherScope = grant({
      grantId: "00000000-0000-4000-8000-000000000023",
      locationId: "00000000-0000-4000-8000-000000000096",
      permission: scopedActionPermissions.post,
    });
    expect(
      isActionPermitted(
        [coins, otherAction, otherScope],
        userId,
        scopedActionPermissions.verify,
        scope,
        now,
      ),
    ).toBe(false);
    expect(authorizedActions([coins, otherAction, otherScope], userId, scope, now).sort()).toEqual(
      [scopedActionPermissions.read, scopedActionPermissions.approve].sort(),
    );
  });

  it("denies pending, revoked and expired grants even when every other field matches", () => {
    for (const change of [
      { status: "PENDING" as const, effectiveStatus: "PENDING" as const },
      { status: "REVOKED" as const, effectiveStatus: "REVOKED" as const },
      { status: "ACTIVE" as const, effectiveStatus: "EXPIRED" as const },
      { validFrom: now + 1 },
      { validUntil: now },
      { validFrom: Number.NaN },
      { validUntil: Number.POSITIVE_INFINITY },
    ]) {
      expect(
        isActionPermitted([grant(change)], userId, scopedActionPermissions.read, scope, now),
      ).toBe(false);
    }
  });

  it("treats the validity window as half-open", () => {
    expect(isLiveGrant(grant({ validUntil: now + 1 }), now)).toBe(true);
    expect(isLiveGrant(grant({ validUntil: now }), now)).toBe(false);
    expect(isLiveGrant(grant({ validFrom: now }), now)).toBe(true);
    expect(isLiveGrant(grant({ validFrom: now + 1 }), now)).toBe(false);
  });

  it("denies ambiguous duplicate grants instead of picking one", () => {
    const duplicate = grant({ grantId: "00000000-0000-4000-8000-000000000021" });
    expect(
      permittingGrants([grant(), duplicate], userId, scopedActionPermissions.read, scope, now),
    ).toHaveLength(2);
    expect(
      isActionPermitted([grant(), duplicate], userId, scopedActionPermissions.read, scope, now),
    ).toBe(false);
  });

  it("maps resolved reasons to status codes without leaking denial as success", () => {
    expect(httpStatusFor("AUTHORIZED")).toBe(200);
    expect(httpStatusFor("INVALID_IDENTITY")).toBe(401);
    for (const reason of ["ACCESS_DENIED", "RELEASE_DISABLED", "GRANT_DENIED"] as const) {
      expect(httpStatusFor(reason)).toBe(403);
    }
  });

  it("exposes only the nine synthetic action permissions plus admin", () => {
    expect(Object.values(scopedActionPermissions)).toHaveLength(9);
    expect(
      Object.values(scopedActionPermissions).every((code) => code.startsWith("pilot.action.")),
    ).toBe(true);
    const admin: ScopedPermission[] = ["pilot.grant.admin", "pilot.grant.approve"];
    for (const code of admin) expect(code.startsWith("pilot.grant.")).toBe(true);
  });
});
