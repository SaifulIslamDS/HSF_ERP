import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { ErpShell } from "@/components/erp-shell";
import { getDemoContext, isDemoEnabled } from "@/lib/demo-finance.server";
import { loadShellNavigation } from "@/lib/navigation.server";
import "./workbench.css";

export default async function FinanceWorkbenchLayout({ children }: { children: ReactNode }) {
  if (!isDemoEnabled()) notFound();
  const context = await getDemoContext();
  if (!context) notFound();

  const navigation = await loadShellNavigation();

  if (navigation.state !== "ready") {
    return (
      <ErpShell pageTitle="Finance" navigation={navigation}>
        <section className="erp-panel">
          <div className="erp-panel-head">
            <div>
              <span>Authorization</span>
              <h3>
                {navigation.state === "unavailable"
                  ? "Finance permissions could not be confirmed"
                  : "Finance is not available to this identity and scope"}
              </h3>
            </div>
          </div>
          <p>
            {navigation.state === "unavailable"
              ? "The loopback authorization service did not answer, so the workbench fails closed. No financial data has been displayed."
              : "No active finance permission exists for the selected synthetic identity in this operational scope. Nothing is shown, and the backend would still deny a direct request."}
          </p>
          <p className="fw-note">
            Choose an authorized synthetic identity and scope from the header to continue.
          </p>
        </section>
      </ErpShell>
    );
  }

  return (
    <ErpShell pageTitle="Finance" navigation={navigation}>
      <div className="fw-shell">{children}</div>
    </ErpShell>
  );
}
