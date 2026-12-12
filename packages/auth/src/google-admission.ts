const mailbox = /^[a-z0-9_%+-]+(?:\.[a-z0-9_%+-]+)*$/i;
const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

function normalizedEmail(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 254 || /[^\x21-\x7e]/.test(value)) return null;
  const parts = value.split("@");
  const [local, host] = parts;
  if (parts.length !== 2 || !local || local.length > 64 || !host) return null;
  return mailbox.test(local) && domain.test(host) ? value.toLowerCase() : null;
}

export function parseGoogleEmailAllowlist(input: string | undefined): ReadonlySet<string> | null {
  if (!input || input.length > 16384 || /[^\x20-\x7e]/.test(input)) return null;
  const addresses = new Set<string>();
  for (const entry of input.split(",")) {
    const email = normalizedEmail(entry.trim());
    if (!email || addresses.has(email)) return null;
    addresses.add(email);
  }
  return addresses;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function hasOAuthAuthentication(methods: unknown): boolean {
  return (
    Array.isArray(methods) && methods.some((method: unknown) => record(method)?.method === "oauth")
  );
}

// Use the token-verified subject and the provider's /user result. User-editable metadata
// and browser values never determine the verified email or any ERP authorization.
export function admitsGoogleUser(
  user: unknown,
  subject: string,
  approved: ReadonlySet<string>,
): boolean {
  const account = record(user);
  const appMetadata = record(account?.app_metadata);
  const identities = account?.identities;
  const email = normalizedEmail(account?.email);
  if (
    account?.id !== subject ||
    appMetadata?.provider !== "google" ||
    !Array.isArray(identities) ||
    identities.length !== 1 ||
    typeof account.email_confirmed_at !== "string" ||
    !Number.isFinite(Date.parse(account.email_confirmed_at)) ||
    !email ||
    !approved.has(email)
  ) {
    return false;
  }
  const identity = record(identities[0]);
  const providerData = record(identity?.identity_data);
  return (
    identity?.provider === "google" &&
    identity.user_id === subject &&
    providerData?.email_verified === true &&
    normalizedEmail(providerData.email) === email
  );
}

export function localComOrigin(value: string): string {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    !url.hostname.endsWith(".invalid") ||
    (value !== url.origin && value !== url.origin + "/")
  ) {
    throw new Error("Local COM requires an HTTPS origin under .invalid");
  }
  return url.origin;
}

/**
 * Exact HTTPS origin for an approved hosted boundary.
 *
 * Accepts the institutional origins while keeping the same canonical, single
 * service rule the test composition applies: HTTPS, no credentials, no port,
 * no path, query or fragment.
 */
export function comOrigin(value: string): string {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== "" ||
    (value !== url.origin && value !== url.origin + "/")
  ) {
    throw new Error("COM requires an explicit HTTPS origin");
  }
  return url.origin;
}

// Only a privileged Supabase hook invocation may supply this event.
export function admitsGoogleEnrollment(event: unknown, approved: ReadonlySet<string>) {
  const payload = record(event);
  const user = record(payload?.user);
  const app = record(user?.app_metadata);
  const identities = user?.identities;
  const email = normalizedEmail(user?.email);
  if (
    !record(payload?.metadata) ||
    !email ||
    !approved.has(email) ||
    user?.is_anonymous !== false ||
    app?.provider !== "google" ||
    !Array.isArray(app.providers) ||
    app.providers.length !== 1 ||
    app.providers[0] !== "google" ||
    !Array.isArray(identities) ||
    identities.length !== 1
  )
    return false;
  const identity = record(identities[0]);
  const data = record(identity?.identity_data);
  return (
    identity?.provider === "google" &&
    data?.email_verified === true &&
    normalizedEmail(data.email) === email
  );
}
