import "server-only";
import { DEMO_ACTORS, DEMO_AREAS, DEMO_ROLES, type DemoAreaKey } from "@hsf/database/demo-fixtures";
import type { FinCapabilities } from "@hsf/database/finance-engine";
import { BLUEPRINT_REFERENCE_PATH, isBlueprintReferenceEnabled } from "./blueprint-reference";
import {
  anyCapability,
  buildOperationalNavigation,
  EMPTY_NAVIGATION,
  type OperationalCapabilities,
  type OperationalNavGroup,
  type OperationalNavItem,
  type OperationalNavigationState,
} from "./operational-nav";
import { getDemoContext, isDemoEnabled, loadCapabilities } from "./demo-finance.server";

/**
 * Server-derived navigation for the current identity.
 *
 * In the isolated synthetic demonstration the identity and scope come from the
 * demo cookies and every capability is read from the accepted finance guard.
 * There is no client-supplied permission and no optimistic default: if the
 * backend cannot confirm a capability, the item is absent.
 *
 * This module is not imported by client components.
 */
export type ShellIdentity = {
  readonly key: string;
  readonly displayName: string;
  readonly roleLabel: string;
  readonly email: string;
  readonly initials: string;
};

export type ShellScopeOption = {
  readonly key: string;
  readonly label: string;
  readonly hint: string;
};

export type ShellNavigation = {
  readonly demo: boolean;
  readonly identity: ShellIdentity | null;
  readonly scope: ShellScopeOption | null;
  readonly scopes: readonly ShellScopeOption[];
  readonly actors: readonly ShellScopeOption[];
  readonly groups: readonly OperationalNavGroup[];
  readonly quickActions: readonly OperationalNavItem[];
  readonly state: OperationalNavigationState;
  readonly blueprintReferenceHref: string | null;
};

function toCapabilities(capabilities: FinCapabilities): OperationalCapabilities {
  return {
    canCreate: capabilities.canCreate,
    canSubmit: capabilities.canSubmit,
    canReview: capabilities.canReview,
    canApprove: capabilities.canApprove,
    canDisburse: capabilities.canDisburse,
    canExpense: capabilities.canExpense,
    canVerify: capabilities.canVerify,
    canPost: capabilities.canPost,
    canReverse: capabilities.canReverse,
    canRead: capabilities.canRead,
    canCashbook: capabilities.canCashbook,
    canDashboard: capabilities.canDashboard,
  };
}

function initials(displayName: string): string {
  const parts = displayName
    .split(/\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part.toLowerCase() !== "synthetic");
  const source = parts.length > 0 ? parts : displayName.split(/\s+/).filter(Boolean);
  return source
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
}

function scopeOption(key: DemoAreaKey): ShellScopeOption {
  const area = DEMO_AREAS.find((entry) => entry.key === key);
  return {
    key,
    label: area?.label ?? key,
    hint: area?.description ?? "",
  };
}

export async function loadShellNavigation(): Promise<ShellNavigation> {
  const demo = isDemoEnabled();
  const blueprintReferenceHref = isBlueprintReferenceEnabled() ? BLUEPRINT_REFERENCE_PATH : null;

  if (!demo) {
    return {
      ...EMPTY_NAVIGATION,
      demo: false,
      identity: null,
      scope: null,
      scopes: [],
      actors: [],
      blueprintReferenceHref,
    };
  }

  const context = await getDemoContext();
  if (!context) {
    return {
      ...EMPTY_NAVIGATION,
      demo: true,
      identity: null,
      scope: null,
      scopes: [],
      actors: [],
      blueprintReferenceHref,
    };
  }

  const permissions = await Promise.all(
    DEMO_AREAS.map(async (area) => {
      try {
        const result = await loadCapabilities({ actor: context.actor, area });
        return toCapabilities(result.capabilities);
      } catch {
        return null;
      }
    }),
  );

  const authorized = DEMO_AREAS.filter((_area, index) => anyCapability(permissions[index] ?? null));
  const selectedIndex = DEMO_AREAS.findIndex((area) => area.key === context.area.key);
  const selected = selectedIndex >= 0 ? (permissions[selectedIndex] ?? null) : null;
  const navigation = buildOperationalNavigation(selected);
  const role = DEMO_ROLES.find((entry) => entry.key === context.actor.roleKey);

  return {
    demo: true,
    identity: {
      key: context.actor.key,
      displayName: context.actor.displayName,
      roleLabel: (role?.name ?? context.actor.roleKey).replace(/^Synthetic\s+/i, ""),
      email: context.actor.email,
      initials: initials(context.actor.displayName),
    },
    scope: scopeOption(context.area.key),
    scopes: authorized.map((area) => ({
      key: area.key,
      label: area.label,
      hint: area.description,
    })),
    actors: DEMO_ACTORS.map((actor) => ({
      key: actor.key,
      label: actor.displayName,
      hint: actor.summary,
    })),
    groups: navigation.groups,
    quickActions: navigation.quickActions,
    state: navigation.state,
    blueprintReferenceHref,
  };
}
