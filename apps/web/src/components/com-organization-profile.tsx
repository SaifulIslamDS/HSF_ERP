import "server-only";
import { createElement } from "react";
import type { ComProfileResult } from "../lib/com-profile.server";

const messages = {
  "signed-out": "Sign in with an authorized HSF account to view the organization profile.",
  denied: "You do not have access to this organization profile.",
  unavailable: "The organization profile is currently unavailable.",
};

export function ComOrganizationProfile({ result }: { result: ComProfileResult }) {
  if (result.state !== "allowed") {
    return createElement("p", { role: "status" }, messages[result.state]);
  }

  return createElement(
    "section",
    { className: "erp-panel", "aria-labelledby": "com-profile-title" },
    createElement("h2", { id: "com-profile-title" }, result.name),
    createElement("p", null, "Synthetic COM Head Office profile for integration testing."),
    createElement(
      "dl",
      null,
      createElement("dt", null, "Unit"),
      createElement("dd", null, result.unit),
      createElement("dt", null, "Location"),
      createElement("dd", null, result.location),
    ),
  );
}
