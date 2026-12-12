import { redirect } from "next/navigation";
import { ErpShell } from "@/components/erp-shell";
import { hostedProfilePath, isHostedComEnabled } from "@/lib/hosted-com.server";
import { loadShellNavigation } from "@/lib/navigation.server";
import { navigationHrefs } from "@/lib/operational-nav";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  // The institutional read-only pilot releases exactly one module. Its read
  // route performs the full environment, session, grant and release checks.
  if (isHostedComEnabled()) redirect(hostedProfilePath);

  const navigation = await loadShellNavigation();

  if (!navigation.demo) redirect("/sign-in");

  const hrefs = navigationHrefs({
    groups: navigation.groups,
    quickActions: navigation.quickActions,
    state: navigation.state,
  });
  if (hrefs.has("/finance/workbench")) redirect("/finance/workbench");
  if (hrefs.has("/finance/workbench/requisitions")) {
    redirect("/finance/workbench/requisitions");
  }

  return (
    <ErpShell pageTitle="Workspace" navigation={navigation}>
      <section className="erp-panel">
        <div className="erp-panel-head">
          <div>
            <span>Authorized access</span>
            <h3>No released module is assigned to this identity</h3>
          </div>
        </div>
        <p>
          {navigation.identity?.displayName ?? "This identity"} is signed in
          {navigation.scope ? ` for ${navigation.scope.label}` : ""} but holds no active permission
          for a released operational module, so the navigation is empty.
        </p>
        <p>
          Use the identity and operational scope control in the header to choose an authorized
          synthetic identity. Navigation visibility is a convenience only; every API and database
          request is authorized independently.
        </p>
        <p className="fw-note">
          This default-deny result is expected for the Synthetic Unauthorized Identity.
        </p>
      </section>
    </ErpShell>
  );
}
