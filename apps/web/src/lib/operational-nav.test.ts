import { describe, expect, it } from "vitest";
import {
  buildOperationalNavigation,
  matchNavigation,
  navigationHrefs,
  searchAuthorizedNavigation,
  type OperationalCapabilities,
} from "./operational-nav";

const none: OperationalCapabilities = {
  canCreate: false,
  canSubmit: false,
  canReview: false,
  canApprove: false,
  canDisburse: false,
  canExpense: false,
  canVerify: false,
  canPost: false,
  canReverse: false,
  canRead: false,
  canCashbook: false,
  canDashboard: false,
};

const requester: OperationalCapabilities = {
  ...none,
  canCreate: true,
  canSubmit: true,
  canExpense: true,
  canRead: true,
};

const coordinator: OperationalCapabilities = { ...none, canReview: true, canRead: true };

const finance: OperationalCapabilities = {
  ...none,
  canRead: true,
  canVerify: true,
  canCashbook: true,
  canDashboard: true,
};

const hrefs = (capabilities: OperationalCapabilities) =>
  buildOperationalNavigation(capabilities).groups.flatMap((group) =>
    group.items.map((item) => item.href),
  );

describe("authorized operational navigation", () => {
  it("denies by default when no capability is confirmed", () => {
    const navigation = buildOperationalNavigation(none);
    expect(navigation.groups).toHaveLength(0);
    expect(navigation.quickActions).toHaveLength(0);
    expect(navigation.state).toBe("no-access");
  });

  it("renders nothing when capabilities cannot be confirmed", () => {
    const navigation = buildOperationalNavigation(null);
    expect(navigation.groups).toHaveLength(0);
    expect(navigation.state).toBe("unavailable");
  });

  it("gives each synthetic role a different released menu", () => {
    expect(hrefs(requester)).toEqual(["/finance/workbench/requisitions"]);
    expect(hrefs(coordinator)).toEqual(["/finance/workbench/requisitions"]);
    expect(hrefs(finance)).toEqual([
      "/finance/workbench",
      "/finance/workbench/requisitions",
      "/finance/workbench/cashbook",
    ]);
  });

  it("gates quick actions by the same capability", () => {
    expect(buildOperationalNavigation(requester).quickActions.map((item) => item.title)).toEqual([
      "New requisition",
    ]);
    expect(buildOperationalNavigation(coordinator).quickActions.map((item) => item.title)).toEqual([
      "Review queue",
    ]);
    expect(buildOperationalNavigation(finance).quickActions.map((item) => item.title)).toEqual([
      "Verify expenditure",
      "Open cashbook",
    ]);
  });

  it("searches only the authorized items supplied to the client", () => {
    const financeGroups = buildOperationalNavigation(finance).groups;
    const requesterGroups = buildOperationalNavigation(requester).groups;
    expect(searchAuthorizedNavigation(financeGroups, "cashbook")).toHaveLength(1);
    expect(searchAuthorizedNavigation(requesterGroups, "cashbook")).toHaveLength(0);
    expect(searchAuthorizedNavigation(financeGroups, "dashboard")[0]?.item.href).toBe(
      "/finance/workbench",
    );
    expect(searchAuthorizedNavigation(financeGroups, "")).toHaveLength(0);
  });

  it("matches the most specific authorized route for breadcrumbs", () => {
    const groups = buildOperationalNavigation(finance).groups;
    expect(matchNavigation(groups, "/finance/workbench/requisitions/abc")?.item.href).toBe(
      "/finance/workbench/requisitions",
    );
    expect(matchNavigation(groups, "/finance/workbench")?.item.href).toBe("/finance/workbench");
    expect(
      matchNavigation(buildOperationalNavigation(requester).groups, "/finance/workbench"),
    ).toBeNull();
  });

  it("collects only authorized hrefs", () => {
    const set = navigationHrefs(buildOperationalNavigation(requester));
    expect(set.has("/finance/workbench/requisitions")).toBe(true);
    expect(set.has("/finance/workbench/cashbook")).toBe(false);
  });
});
