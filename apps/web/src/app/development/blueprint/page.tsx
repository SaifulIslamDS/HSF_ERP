import Link from "next/link";
import { notFound } from "next/navigation";
import { ErpShell } from "@/components/erp-shell";
import { PortalPage } from "@/components/portal-page";
import { isBlueprintReferenceEnabled } from "@/lib/blueprint-reference";
import { portalRouteCount, resolvePortalRoute } from "@/lib/portal-catalog";

export const dynamic = "force-dynamic";

export default function BlueprintReferencePage() {
  if (!isBlueprintReferenceEnabled()) notFound();
  const resolution = resolvePortalRoute(["administration", "module-catalogue"]);
  if (!resolution) notFound();

  return (
    <ErpShell pageTitle="Route blueprint reference">
      <section className="erp-reference-notice">
        <div>
          <span className="erp-reference-tag">DEVELOPMENT REFERENCE</span>
          <h2>Complete management route blueprint</h2>
          <p>
            {portalRouteCount} planned base screens are preserved for design and planning review.
            They are not operational pages: no workflow, calculation, approval, export or data
            connection behind them is released.
          </p>
        </div>
        <div className="erp-reference-links">
          <Link href="/dashboard">Return to the workspace</Link>
          <Link href="/development/blueprint/finance/dashboard">Open a sample screen</Link>
        </div>
      </section>
      <PortalPage resolution={resolution} />
    </ErpShell>
  );
}
