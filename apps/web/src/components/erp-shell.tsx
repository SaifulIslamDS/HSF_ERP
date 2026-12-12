import type { ReactNode } from "react";
import { PortalShell } from "@/components/portal-shell";
import { loadShellNavigation, type ShellNavigation } from "@/lib/navigation.server";

/**
 * Server entry for the operational shell.
 *
 * Navigation is always derived on the server from the current identity and
 * scope. Callers may pass an already-loaded value to avoid a duplicate lookup.
 */
export async function ErpShell({
  children,
  pageTitle,
  navigation,
}: {
  children: ReactNode;
  pageTitle: string;
  navigation?: ShellNavigation;
}) {
  const resolved = navigation ?? (await loadShellNavigation());
  return (
    <PortalShell pageTitle={pageTitle} navigation={resolved}>
      {children}
    </PortalShell>
  );
}
