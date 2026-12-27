import { createHash, X509Certificate } from "node:crypto";

/**
 * Official Supabase Root 2021 CA.
 *
 * The public root is embedded in the server bundle so verified TLS does not
 * depend on a runtime `NODE_EXTRA_CA_CERTS` path being present in the packaged
 * serverless function. The same certificate is kept at
 * `apps/web/public/certs/supabase-prod-ca-2021.crt` and
 * `infrastructure/certs/supabase-prod-ca-2021.crt` and pinned below by its
 * SHA-256 fingerprint.
 */
export const SUPABASE_ROOT_CA_PEM = `-----BEGIN CERTIFICATE-----
MIIDxDCCAqygAwIBAgIUbLxMod62P2ktCiAkxnKJwtE9VPYwDQYJKoZIhvcNAQEL
BQAwazELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5l
dyBDYXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJh
c2UgUm9vdCAyMDIxIENBMB4XDTIxMDQyODEwNTY1M1oXDTMxMDQyNjEwNTY1M1ow
azELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5ldyBD
YXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJhc2Ug
Um9vdCAyMDIxIENBMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqQXW
QyHOB+qR2GJobCq/CBmQ40G0oDmCC3mzVnn8sv4XNeWtE5XcEL0uVih7Jo4Dkx1Q
DmGHBH1zDfgs2qXiLb6xpw/CKQPypZW1JssOTMIfQppNQ87K75Ya0p25Y3ePS2t2
GtvHxNjUV6kjOZjEn2yWEcBdpOVCUYBVFBNMB4YBHkNRDa/+S4uywAoaTWnCJLUi
cvTlHmMw6xSQQn1UfRQHk50DMCEJ7Cy1RxrZJrkXXRP3LqQL2ijJ6F4yMfh+Gyb4
O4XajoVj/+R4GwywKYrrS8PrSNtwxr5StlQO8zIQUSMiq26wM8mgELFlS/32Uclt
NaQ1xBRizkzpZct9DwIDAQABo2AwXjALBgNVHQ8EBAMCAQYwHQYDVR0OBBYEFKjX
uXY32CztkhImng4yJNUtaUYsMB8GA1UdIwQYMBaAFKjXuXY32CztkhImng4yJNUt
aUYsMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAB8spzNn+4VU
tVxbdMaX+39Z50sc7uATmus16jmmHjhIHz+l/9GlJ5KqAMOx26mPZgfzG7oneL2b
VW+WgYUkTT3XEPFWnTp2RJwQao8/tYPXWEJDc0WVQHrpmnWOFKU/d3MqBgBm5y+6
jB81TU/RG2rVerPDWP+1MMcNNy0491CTL5XQZ7JfDJJ9CCmXSdtTl4uUQnSuv/Qx
Cea13BX2ZgJc7Au30vihLhub52De4P/4gonKsNHYdbWjg7OWKwNv/zitGDVDB9Y2
CMTyZKG3XEu5Ghl1LEnI3QmEKsqaCLv12BnVjbkSeZsMnevJPs1Ye6TjjJwdik5P
o/bKiIz+Fq8=
-----END CERTIFICATE-----
`;

export const SUPABASE_ROOT_CA_SHA256 =
  "700723581420DD1AC98FD7E9AC529F0EF210EADCAF87FC868A3AD7D114C2F3B7";
export const SUPABASE_ROOT_CA_DER_SHA256 =
  "807025AD50D4ED219D2C9C7D299C004F824EB00CF7F65AFEF607D07B72E6CAFA";

const SUPABASE_DATABASE_HOST_SUFFIXES = [".supabase.co", ".supabase.com"];
const AUTHORITY_OVERRIDE_PARAMETERS = new Set(["host", "hostaddr", "port", "user", "password"]);
const TLS_QUERY_PREFIX = "ssl";

export type VerifiedPostgresSslOptions = {
  readonly ca: string;
  readonly rejectUnauthorized: true;
};

export type VerifiedPostgresOptions<TPoolOptions extends Record<string, unknown>> = TPoolOptions & {
  readonly connectionString: string;
  readonly ssl: VerifiedPostgresSslOptions;
};

function invalidConfiguration(): Error {
  return new Error("Supabase PostgreSQL TLS configuration is invalid");
}

function verifyTrustAnchor(ca: string): string {
  const normalized = ca.trim();
  if (!normalized) throw new Error("PostgreSQL TLS trust anchor is missing");
  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(normalized);
  } catch {
    throw new Error("PostgreSQL TLS trust anchor is invalid");
  }
  if (!certificate.ca) throw new Error("PostgreSQL TLS trust anchor is not a CA certificate");
  const now = Date.now();
  if (now < Date.parse(certificate.validFrom) || now > Date.parse(certificate.validTo)) {
    throw new Error("PostgreSQL TLS trust anchor is not currently valid");
  }
  return normalized + "\n";
}

/** Verifies the bundled certificate is the official Supabase Root 2021 CA. */
export function verifySupabaseRootCa(ca: string = SUPABASE_ROOT_CA_PEM): string {
  const verified = verifyTrustAnchor(ca);
  const certificate = new X509Certificate(verified);
  const derSha256 = createHash("sha256").update(certificate.raw).digest("hex").toUpperCase();
  if (
    derSha256 !== SUPABASE_ROOT_CA_DER_SHA256 ||
    !certificate.subject.includes("CN=Supabase Root 2021 CA") ||
    !certificate.issuer.includes("CN=Supabase Root 2021 CA") ||
    !certificate.verify(certificate.publicKey)
  ) {
    throw new Error("PostgreSQL TLS trust anchor does not match the official Supabase root CA");
  }
  return verified;
}

/**
 * Validates the `sslmode=verify-full` contract and removes only the SSL query
 * parameters so node-postgres cannot overwrite the explicit verified `ssl`
 * object with its own connection-string parse result. Every unrelated
 * connection parameter is preserved.
 */
function verifiedConnectionString(connectionString: string): string {
  const trimmed = connectionString.trim();
  if (!trimmed) throw invalidConfiguration();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw invalidConfiguration();
  }
  if (
    (url.protocol !== "postgresql:" && url.protocol !== "postgres:") ||
    !url.hostname ||
    url.hash
  ) {
    throw invalidConfiguration();
  }
  const host = url.hostname.toLowerCase();
  if (!SUPABASE_DATABASE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    throw invalidConfiguration();
  }

  const sslModes: string[] = [];
  for (const [key, value] of url.searchParams.entries()) {
    const lower = key.toLowerCase();
    if (AUTHORITY_OVERRIDE_PARAMETERS.has(lower)) throw invalidConfiguration();
    if (lower === "uselibpqcompat") throw invalidConfiguration();
    if (!lower.startsWith(TLS_QUERY_PREFIX)) continue;
    if (key !== lower) throw invalidConfiguration();
    if (key === "sslmode") {
      sslModes.push(value);
      continue;
    }
    if (key === "sslnegotiation") {
      if (value !== "postgres") throw invalidConfiguration();
      continue;
    }
    throw invalidConfiguration();
  }
  if (sslModes.length !== 1 || sslModes[0] !== "verify-full") throw invalidConfiguration();
  url.searchParams.delete("sslmode");
  return url.toString();
}

/**
 * Builds explicit verified node-postgres options from a validated Supabase
 * connection string and a supplied CA trust anchor. Production callers must
 * use `createSupabasePostgresOptions`.
 */
export function createVerifiedPostgresOptions<TPoolOptions extends Record<string, unknown>>(
  connectionString: string,
  ca: string,
  poolOptions: TPoolOptions = {} as TPoolOptions,
): VerifiedPostgresOptions<TPoolOptions> {
  const verifiedCa = verifyTrustAnchor(ca);
  for (const key of Object.keys(poolOptions)) {
    const lower = key.toLowerCase();
    if (key === "connectionString" || lower.startsWith(TLS_QUERY_PREFIX)) {
      throw invalidConfiguration();
    }
  }
  const normalized = verifiedConnectionString(connectionString);
  return {
    ...poolOptions,
    connectionString: normalized,
    ssl: { ca: verifiedCa, rejectUnauthorized: true },
  };
}

/** Explicit Supabase TLS options for server-only PrismaPg pools. */
export function createSupabasePostgresOptions<TPoolOptions extends Record<string, unknown>>(
  connectionString: string,
  poolOptions: TPoolOptions = {} as TPoolOptions,
): VerifiedPostgresOptions<TPoolOptions> {
  return createVerifiedPostgresOptions(connectionString, verifySupabaseRootCa(), poolOptions);
}
