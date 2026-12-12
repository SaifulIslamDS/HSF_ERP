/**
 * The complete management route blueprint is preserved as a development
 * reference. It is not operational navigation and is not served as an
 * operational page.
 *
 * `HSF_ERP_BLUEPRINT_REFERENCE` may force the reference on or off. When it is
 * unset the reference is available outside production builds only.
 */
export type BlueprintEnvironment = Readonly<Record<string, string | undefined>>;

export function isBlueprintReferenceEnabled(env: BlueprintEnvironment = process.env): boolean {
  // Production is rejected unconditionally, so a manipulated
  // HSF_ERP_BLUEPRINT_REFERENCE cannot expose the reference in a production
  // build.
  if (env.NODE_ENV?.trim() === "production") return false;
  const explicit = env.HSF_ERP_BLUEPRINT_REFERENCE?.trim().toLowerCase();
  if (["1", "true", "on", "yes"].includes(explicit ?? "")) return true;
  if (["0", "false", "off", "no"].includes(explicit ?? "")) return false;
  return true;
}

export const BLUEPRINT_REFERENCE_PATH = "/development/blueprint";
