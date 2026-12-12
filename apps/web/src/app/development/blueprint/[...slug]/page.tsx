import { notFound } from "next/navigation";
import { ErpShell } from "@/components/erp-shell";
import { PortalPage } from "@/components/portal-page";
import { isBlueprintReferenceEnabled } from "@/lib/blueprint-reference";
import { resolvePortalRoute } from "@/lib/portal-catalog";

export const dynamic = "force-dynamic";

export default async function BlueprintReferenceScreen({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}) {
  if (!isBlueprintReferenceEnabled()) notFound();
  const { slug } = await params;
  const resolution = resolvePortalRoute(slug);
  if (!resolution) notFound();

  return (
    <ErpShell pageTitle={resolution.route.title}>
      <div className="erp-reference-strip">
        Development reference · synthetic blueprint content · not an operational release
      </div>
      <PortalPage resolution={resolution} />
    </ErpShell>
  );
}
