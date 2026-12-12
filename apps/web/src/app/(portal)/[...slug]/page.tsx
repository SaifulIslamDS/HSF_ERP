import { notFound, redirect } from "next/navigation";
import { loadShellNavigation } from "@/lib/navigation.server";
import { navigationHrefs } from "@/lib/operational-nav";

/**
 * Operational module paths that map onto the accepted finance implementation.
 * The blueprint catalogue keeps its own `/finance/...` definitions; unreleased
 * blueprint routes are no longer served here and return 404.
 */
const releasedFinanceAliases: Record<string, string> = {
  "finance/dashboard": "/finance/workbench",
  "finance/requisitions": "/finance/workbench/requisitions",
  "finance/cashbook": "/finance/workbench/cashbook",
};

export const dynamic = "force-dynamic";

export default async function PlannedModuleRoute({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}) {
  const { slug } = await params;
  const target = releasedFinanceAliases[slug.filter(Boolean).join("/")];
  if (target) {
    const navigation = await loadShellNavigation();
    if (navigationHrefs(navigation).has(target)) redirect(target);
  }
  notFound();
}
