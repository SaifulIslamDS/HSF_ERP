/**
 * Pure guard for the isolated local demonstration composition.
 *
 * Ordinary builds default to disabled. Enabling the workbench requires all of:
 * the exact explicit mode, a bridge secret of at least 256 bits, and an HTTP
 * loopback API URL with an explicit port. A production host, HTTPS, a missing
 * port, or the wrong mode string keeps the demonstration disabled.
 */
export type DemoEnvironment = Readonly<Record<string, string | undefined>>;

export function isDemoModeConfigured(env: DemoEnvironment = process.env): boolean {
  // Production is rejected unconditionally and before any environment value is
  // read, so a manipulated HSF_DEMO_MODE cannot activate the demonstration in an
  // ordinary production composition.
  if (env.NODE_ENV?.trim() === "production") return false;
  if (!["development", "test"].includes(env.NODE_ENV?.trim() ?? "")) return false;
  if (env.HSF_DEMO_MODE?.trim() !== "local-synthetic") return false;
  const secret = env.HSF_DEMO_BRIDGE_SECRET?.trim() ?? "";
  if (secret.length < 32) return false;
  const url = env.HSF_DEMO_API_URL?.trim() ?? "";
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "http:" &&
      parsed.hostname === "127.0.0.1" &&
      parsed.port.length > 0 &&
      parsed.pathname === "/"
    );
  } catch {
    return false;
  }
}
