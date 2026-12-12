/**
 * Institutional sign-in readiness.
 *
 * The approved model is Google OAuth only, with an exact verified Gmail roster
 * held in protected server-side configuration. This check is deliberately
 * server-only and reads no `NEXT_PUBLIC_*` variable, so the roster can never be
 * baked into a client bundle.
 *
 * Hosted Supabase, Netlify and Google provider configuration remain separately
 * approved changes. Until the runtime wiring is enabled, the page fails closed
 * to an explanatory state instead of offering a non-functional button.
 */
export type SignInEnvironment = Readonly<Record<string, string | undefined>>;

const requiredServerVariables = [
  "HSF_COM_WEB_ORIGIN",
  "HSF_COM_API_ORIGIN",
  "HSF_SUPABASE_ORIGIN",
  "HSF_SUPABASE_PUBLISHABLE_KEY",
  "HSF_COM_SESSION_PROOF_KEY",
] as const;

function isExactHttpsOrigin(value: string | undefined): boolean {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return false;
  try {
    const url = new URL(trimmed);
    return url.protocol === "https:" && trimmed === url.origin;
  } catch {
    return false;
  }
}

function hasRoster(value: string | undefined): boolean {
  const raw = value?.trim() ?? "";
  if (!raw) return false;
  const entries = raw.split(",");
  return (
    entries.length > 0 &&
    entries.every(
      (entry) =>
        entry.length > 0 &&
        entry === entry.trim() &&
        entry === entry.toLowerCase() &&
        /^[^\s@,]+@gmail\.com$/.test(entry),
    )
  );
}

export function isInstitutionalSignInConfigured(env: SignInEnvironment = process.env): boolean {
  if (env.HSF_ERP_INSTITUTIONAL_AUTH?.trim().toLowerCase() !== "enabled") return false;
  if (!requiredServerVariables.every((name) => (env[name]?.trim() ?? "").length > 0)) {
    return false;
  }
  if (!isExactHttpsOrigin(env.HSF_COM_WEB_ORIGIN)) return false;
  if (!isExactHttpsOrigin(env.HSF_COM_API_ORIGIN)) return false;
  if (!isExactHttpsOrigin(env.HSF_SUPABASE_ORIGIN)) return false;
  if (!env.HSF_SUPABASE_PUBLISHABLE_KEY?.trim().startsWith("sb_publishable_")) return false;
  if ((env.HSF_COM_SESSION_PROOF_KEY?.trim() ?? "").length < 32) return false;
  return hasRoster(env.HSF_ALLOWED_GOOGLE_EMAILS);
}
