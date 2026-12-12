/**
 * Authorized operational navigation.
 *
 * Only modules that have a functioning implementation are listed here. The
 * complete route blueprint remains available as a development reference, but it
 * is never part of this navigation and never treated as operational.
 *
 * Every item declares the capability that the backend must report for the
 * current identity and operational scope. Absence of a capability means the item
 * is not rendered. Navigation is a convenience only: direct URL, API and
 * database authorization are unchanged and remain authoritative.
 */
export type ModuleCapability =
  | "canCreate"
  | "canSubmit"
  | "canReview"
  | "canApprove"
  | "canDisburse"
  | "canExpense"
  | "canVerify"
  | "canPost"
  | "canReverse"
  | "canRead"
  | "canCashbook"
  | "canDashboard";

export type OperationalCapabilities = Readonly<Record<ModuleCapability, boolean>>;

export type OperationalNavItem = {
  readonly href: string;
  readonly title: string;
  readonly description: string;
  readonly requires: ModuleCapability;
};

export type OperationalNavGroup = {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly description: string;
  readonly items: readonly OperationalNavItem[];
};

export type OperationalNavigationState = "ready" | "signed-out" | "unavailable" | "no-access";

export type OperationalNavigation = {
  readonly groups: readonly OperationalNavGroup[];
  readonly quickActions: readonly OperationalNavItem[];
  readonly state: OperationalNavigationState;
};

export const EMPTY_NAVIGATION: OperationalNavigation = {
  groups: [],
  quickActions: [],
  state: "signed-out",
};

const financeItems: readonly OperationalNavItem[] = [
  {
    href: "/finance/workbench",
    title: "Finance Dashboard",
    description: "Posted advances, verified expenditure and cash position",
    requires: "canDashboard",
  },
  {
    href: "/finance/workbench/requisitions",
    title: "Requisitions & approvals",
    description: "Requisition register, review, approval and settlement",
    requires: "canRead",
  },
  {
    href: "/finance/workbench/cashbook",
    title: "Cashbook",
    description: "Database-derived cash movements and running balance",
    requires: "canCashbook",
  },
];

const financeQuickActions: readonly OperationalNavItem[] = [
  {
    href: "/finance/workbench/requisitions#new-requisition",
    title: "New requisition",
    description: "Start a synthetic requisition",
    requires: "canCreate",
  },
  {
    href: "/finance/workbench/requisitions",
    title: "Review queue",
    description: "Open independent coordinator review",
    requires: "canReview",
  },
  {
    href: "/finance/workbench/requisitions",
    title: "Approval queue",
    description: "Open budget and authority approval",
    requires: "canApprove",
  },
  {
    href: "/finance/workbench/requisitions",
    title: "Verify expenditure",
    description: "Open expense verification",
    requires: "canVerify",
  },
  {
    href: "/finance/workbench/cashbook",
    title: "Open cashbook",
    description: "Inspect posted cash movements",
    requires: "canCashbook",
  },
];

function allowed<T extends { requires: ModuleCapability }>(
  items: readonly T[],
  capabilities: OperationalCapabilities,
): T[] {
  return items.filter((item) => capabilities[item.requires] === true);
}

/**
 * Builds the navigation for one identity in one operational scope.
 *
 * `null` means the backend could not confirm capabilities, so nothing is
 * rendered. A capability set with no permitted item also renders nothing.
 */
export function buildOperationalNavigation(
  capabilities: OperationalCapabilities | null,
): OperationalNavigation {
  if (!capabilities) {
    return { groups: [], quickActions: [], state: "unavailable" };
  }

  const groups: OperationalNavGroup[] = [];
  const items = allowed(financeItems, capabilities);
  if (items.length > 0) {
    groups.push({
      id: "finance",
      code: "FN",
      title: "Finance & Accounting",
      description: "Requisition, approval, settlement and cashbook",
      items,
    });
  }

  return {
    groups,
    quickActions: allowed(financeQuickActions, capabilities),
    state: groups.length === 0 ? "no-access" : "ready",
  };
}

export function navigationHrefs(navigation: OperationalNavigation): Set<string> {
  return new Set(navigation.groups.flatMap((group) => group.items.map((item) => item.href)));
}

export type NavigationMatch = {
  readonly group: OperationalNavGroup;
  readonly item: OperationalNavItem;
};

/** Matches the longest authorized href prefix, so sub-pages highlight correctly. */
export function matchNavigation(
  groups: readonly OperationalNavGroup[],
  pathname: string,
): NavigationMatch | null {
  let match: NavigationMatch | null = null;
  for (const group of groups) {
    for (const item of group.items) {
      const exact = pathname === item.href;
      const nested = pathname.startsWith(item.href + "/");
      if (!exact && !nested) continue;
      if (!match || item.href.length > match.item.href.length) {
        match = { group, item };
      }
    }
  }
  return match;
}

export type NavigationSearchResult = NavigationMatch & { readonly groupTitle: string };

/** Searches only the authorized, released items already supplied to the client. */
export function searchAuthorizedNavigation(
  groups: readonly OperationalNavGroup[],
  query: string,
  limit = 8,
): NavigationSearchResult[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const results: NavigationSearchResult[] = [];
  for (const group of groups) {
    for (const item of group.items) {
      const haystack = `${item.title} ${item.description} ${group.title}`.toLowerCase();
      if (haystack.includes(needle)) {
        results.push({ group, item, groupTitle: group.title });
        if (results.length >= limit) return results;
      }
    }
  }
  return results;
}

export function anyCapability(capabilities: OperationalCapabilities | null): boolean {
  if (!capabilities) return false;
  return Object.values(capabilities).some((value) => value === true);
}
