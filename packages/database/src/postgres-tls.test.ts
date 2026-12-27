import { createHash, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import {
  createSupabasePostgresOptions,
  createVerifiedPostgresOptions,
  SUPABASE_ROOT_CA_DER_SHA256,
  SUPABASE_ROOT_CA_PEM,
  SUPABASE_ROOT_CA_SHA256,
  verifySupabaseRootCa,
} from "./postgres-tls.js";

const endpoint =
  "postgresql://hsf_com_pilot_web.pphowjtlaoojobpnnjit:secret-password@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres";

const SYNTHETIC_ROOT_CA_PEM = `-----BEGIN CERTIFICATE-----
MIIDLTCCAhWgAwIBAgIQMWCwb4aSe5ZNchcguWYXmDANBgkqhkiG9w0BAQsFADAh
MR8wHQYDVQQDDBZTeW50aGV0aWMgVGVzdCBSb290IENBMB4XDTI2MTIyNzA4NDUz
M1oXDTM2MTIyNzA4NTUzNFowITEfMB0GA1UEAwwWU3ludGhldGljIFRlc3QgUm9v
dCBDQTCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBANHm+E55bGHCLRve
yg0YZB8TWV3fM5wgRLQOVv9lWGBCg5LkXXxfQSqJMKMKVGmUmjl83ubDdi0nDLZY
eR4ZEzoaPMdtOImMDWVKSPwdsr8HxOyivI3ZECqiPkLwWjqXKvgETjdfP+id94ao
/BQ+kLN+749QgPXV8sldxm/0iExamhnucG4whu2pMg4Jb2ccLAhypnzYTe6BdmEx
AILcLB+GnxNWwWN/QmvIzDOzwBf+aHfLcIGtQNFzeCTnff0KkaRqVEE/tjG9TPhH
nS6hh00DBNKLTuqB15mClIUEWlmVOzrbDQWKkoZ+3h3zoFGmqiJTP/BNU1mwOrbT
PHpQeZECAwEAAaNhMF8wDgYDVR0PAQH/BAQDAgGGMB0GA1UdJQQWMBQGCCsGAQUF
BwMCBggrBgEFBQcDATAPBgNVHRMBAf8EBTADAQH/MB0GA1UdDgQWBBTYSSqrGC4r
6HjtZh1/92qd7EnLhDANBgkqhkiG9w0BAQsFAAOCAQEA0dZ9MmfbjTJ5pidHI57/
ropJDGtAkpqC2yIzXHaL2riaDy8OM2ynPeQYkV4trCsiZ7z/p0IaDa2VVetkzpr1
5vCrvMLL2PUF1phe5ujgsCVJHXXwYKFxMjA2Eqj3PIdkMzClxTixt0E30llJe0p+
G+qXlRb0Qlp+TFjlLF0lHU5sn/CsleVj1Z+uymqI1i9EpVJad48GFjnItMhlbRQv
n0L7HWBZffocArJd8yl8OMYlQcOZ7tg+QR0kSf03LRGszZ568y0UoipoDX67zvMI
XIl7/bDH3Jwv0Ho0O8AayQ4FJatFCTNfzhApiXWNCurNYlP4QRX+PRAPY8M1M2gs
Fg==
-----END CERTIFICATE-----
`;

const SYNTHETIC_LEAF_PEM = `-----BEGIN CERTIFICATE-----
MIIDWTCCAkGgAwIBAgIQKW8N3pVcg7dNLUAbizHvIjANBgkqhkiG9w0BAQsFADAh
MR8wHQYDVQQDDBZTeW50aGV0aWMgVGVzdCBSb290IENBMB4XDTI2MTIyNzA4NDUz
NFoXDTMxMTIyNzA4NTUzNFowFDESMBAGA1UEAwwJbG9jYWxob3N0MIIBIjANBgkq
hkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAp0dQg1I3f9Ka2Ak26CWxxcSpJR4IvRQi
ULnuCX7H9DriJZ4+7pZv2hQXUlq/Z2EM1Qo2uo6aB7OURW2z9NM0ILLDx6cct82l
OEYBf5HjA5lHO4OKoOwMgV+xsMtm8n/bPd+wlE1cHkh8Rv/FmKuTbfYo42rsNhdm
rg6WWwfaAVvtoAkV9POkS2lWwtoxV14SYsfyFX1ClkKIdy9oO18TxhNZ+3lljqoQ
CcyUbMUPIjG20EtJH0QV6jAuOuW72hcxJhxijP/IHQKY7m35UIonBZLQq6fLSNVT
ccHcwWUyAeoLjPIjgwt6H3Du8siyaNyxe/e/jATxghFuMEjMpIS9OQIDAQABo4GZ
MIGWMA4GA1UdDwEB/wQEAwIFoDAdBgNVHSUEFjAUBggrBgEFBQcDAgYIKwYBBQUH
AwEwJQYDVR0RBB4wHIIJbG9jYWxob3N0gg9kYi50ZXN0LmludmFsaWQwHwYDVR0j
BBgwFoAU2EkqqxguK+h47WYdf/dqnexJy4QwHQYDVR0OBBYEFL3yM12Hx6Z2j7Ks
HTsOLFbrZwqfMA0GCSqGSIb3DQEBCwUAA4IBAQAFnOAHkTriw8B7pQDAoiyr0XsT
3h/Scy3MD90z5sxChPYAZyOzuitFiR8aNtQgCbujp8HyzLMMbLwBLDKRqxnhPsI/
Kg2XW9gm7yHTJ0YM748AJtHmH9KI2VGv2Vk12Dkk8bgxrspUWbGQGMKH/fyPYLh6
k6dM1ZFJnj7WWiw72HyM2IY148UqPk6RmqpYUnBt/wGEW4bfOnR9wSmnlM2tn6kP
sJ/r9GZtthSZvZUeoSitOcMo4v3jiJ8yXaaxS12NUtiOT03ftx6ftwVFyCcYI9DY
N2owb702IwNJFIUbiMZLHbYXCSyTTezriwFTPNxO7eouh04QVx4i8xMFpuAg
-----END CERTIFICATE-----
`;

const leafPfx = Buffer.from(
  readFileSync(
    fileURLToPath(new URL("../test-fixtures/synthetic-tls/leaf.pfx.b64", import.meta.url)),
    "utf8",
  ).trim(),
  "base64",
);

function connectionParameters(options: ReturnType<typeof createSupabasePostgresOptions>) {
  const client = new Client(options as unknown as ConstructorParameters<typeof Client>[0]);
  return (
    client as unknown as {
      connectionParameters: {
        ssl: Record<string, unknown> | undefined;
        host: string;
        port: number;
        database: string;
        user: string;
        application_name: string | undefined;
      };
    }
  ).connectionParameters;
}

const officialCertificate = new X509Certificate(SUPABASE_ROOT_CA_PEM);

describe("Supabase PostgreSQL explicit TLS", () => {
  it("pins the official Supabase root CA across the runtime bundle and repository copies", () => {
    const derSha256 = createHash("sha256")
      .update(officialCertificate.raw)
      .digest("hex")
      .toUpperCase();
    expect(derSha256).toBe(SUPABASE_ROOT_CA_DER_SHA256);
    expect(officialCertificate.ca).toBe(true);
    expect(officialCertificate.subject).toContain("CN=Supabase Root 2021 CA");
    expect(officialCertificate.issuer).toContain("CN=Supabase Root 2021 CA");
    expect(officialCertificate.verify(officialCertificate.publicKey)).toBe(true);
    expect(Date.parse(officialCertificate.validTo)).toBeGreaterThan(Date.now());

    for (const relative of [
      "../../../apps/web/public/certs/supabase-prod-ca-2021.crt",
      "../../../infrastructure/certs/supabase-prod-ca-2021.crt",
    ]) {
      const file = readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
      const hash = createHash("sha256").update(file, "utf8").digest("hex").toUpperCase();
      expect(hash).toBe(SUPABASE_ROOT_CA_SHA256);
      expect(file.replaceAll("\r\n", "\n")).toBe(SUPABASE_ROOT_CA_PEM);
    }
  });

  it("builds explicit verified SSL options and keeps unrelated parameters", () => {
    const options = createSupabasePostgresOptions(
      endpoint +
        "?sslmode=verify-full&application_name=hsf_erp_web&connect_timeout=10&options=-c%20statement_timeout%3D5000",
      { max: 3 },
    );
    expect(options.max).toBe(3);
    expect(options.ssl).toEqual({
      ca: SUPABASE_ROOT_CA_PEM,
      rejectUnauthorized: true,
    });
    expect(Object.hasOwn(options.ssl, "checkServerIdentity")).toBe(false);

    const parsed = new URL(options.connectionString);
    expect(parsed.searchParams.has("sslmode")).toBe(false);
    expect(parsed.searchParams.get("application_name")).toBe("hsf_erp_web");
    expect(parsed.searchParams.get("connect_timeout")).toBe("10");
    expect(parsed.searchParams.get("options")).toBe("-c statement_timeout=5000");

    const parameters = connectionParameters(options);
    expect(parameters.host).toBe("aws-1-ap-southeast-1.pooler.supabase.com");
    expect(parameters.port).toBe(5432);
    expect(parameters.database).toBe("postgres");
    expect(parameters.user).toBe("hsf_com_pilot_web.pphowjtlaoojobpnnjit");
    expect(parameters.application_name).toBe("hsf_erp_web");
    expect(parameters.ssl).toEqual({
      ca: SUPABASE_ROOT_CA_PEM,
      rejectUnauthorized: true,
    });
  });

  it("documents node-postgres overwriting explicit ssl when sslmode remains in the URL", () => {
    const overwritten = connectionParameters({
      connectionString: endpoint + "?sslmode=verify-full",
      ssl: { ca: SUPABASE_ROOT_CA_PEM, rejectUnauthorized: true as const },
    } as never);
    expect(overwritten.ssl).toEqual({});
  });

  it.each([
    ["missing sslmode", ""],
    ["sslmode=disable", "sslmode=disable"],
    ["sslmode=require", "sslmode=require"],
    ["sslmode=prefer", "sslmode=prefer"],
    ["sslmode=verify-ca", "sslmode=verify-ca"],
    ["sslmode=no-verify", "sslmode=no-verify"],
    ["duplicate sslmode", "sslmode=verify-full&sslmode=require"],
    ["sslmode=verify-full casing", "sslmode=VERIFY-FULL"],
    ["uppercase SSLMode", "SSLMode=verify-full"],
    ["sslrootcert conflict", "sslmode=verify-full&sslrootcert=C:/tmp/ca.pem"],
    ["sslcert conflict", "sslmode=verify-full&sslcert=C:/tmp/client.crt"],
    ["sslkey conflict", "sslmode=verify-full&sslkey=C:/tmp/client.key"],
    ["ssl query conflict", "sslmode=verify-full&ssl=true"],
    ["ssl=no-verify conflict", "sslmode=verify-full&ssl=no-verify"],
    ["uselibpqcompat downgrade", "sslmode=verify-full&uselibpqcompat=true"],
    ["direct negotiation conflict", "sslmode=verify-full&sslnegotiation=direct"],
    ["host authority override", "sslmode=verify-full&host=other.example.invalid"],
    ["user authority override", "sslmode=verify-full&user=postgres"],
    ["unknown ssl parameter", "sslmode=verify-full&sslcrl=C:/tmp/crl.pem"],
  ])("rejects %s without exposing credentials or hosts", (_case, query) => {
    let caught: unknown;
    try {
      createSupabasePostgresOptions(endpoint + "?" + query, { max: 3 });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).not.toContain("secret-password");
    expect(message).not.toContain("pooler.supabase.com");
    expect(message).not.toContain("hsf_com_pilot_web");
    expect(message).not.toContain("verify-full");
  });

  it("rejects non-Supabase endpoints and caller SSL overrides", () => {
    expect(() =>
      createSupabasePostgresOptions(
        "postgresql://user:pass@evil.example.invalid:5432/postgres?sslmode=verify-full",
      ),
    ).toThrow(/TLS configuration is invalid/);
    expect(() =>
      createSupabasePostgresOptions(endpoint + "?sslmode=verify-full", {
        ssl: { rejectUnauthorized: false },
      }),
    ).toThrow(/TLS configuration is invalid/);
    expect(() =>
      createSupabasePostgresOptions(endpoint + "?sslmode=verify-full", {
        connectionString: endpoint,
      }),
    ).toThrow(/TLS configuration is invalid/);
  });

  it("rejects missing, invalid and incorrect CA certificates", () => {
    expect(() => verifySupabaseRootCa("")).toThrow(/trust anchor is missing/);
    expect(() => verifySupabaseRootCa("not-a-certificate")).toThrow(/trust anchor is invalid/);
    expect(() => verifySupabaseRootCa(SYNTHETIC_ROOT_CA_PEM)).toThrow(
      /does not match the official Supabase root CA/,
    );
    expect(() =>
      createVerifiedPostgresOptions(endpoint + "?sslmode=verify-full", SYNTHETIC_LEAF_PEM, {
        max: 1,
      }),
    ).toThrow(/not a CA certificate/);
    expect(() =>
      createVerifiedPostgresOptions(endpoint + "?sslmode=verify-full", "", { max: 1 }),
    ).toThrow(/trust anchor is missing/);
  });

  it("preserves certificate-chain and hostname verification in a TLS handshake", async () => {
    const root = new X509Certificate(SYNTHETIC_ROOT_CA_PEM);
    const leaf = new X509Certificate(SYNTHETIC_LEAF_PEM);
    expect(leaf.ca).toBe(false);
    expect(leaf.checkIssued(root)).toBe(true);
    expect(leaf.verify(root.publicKey)).toBe(true);
    expect(leaf.checkIssued(officialCertificate)).toBe(false);

    const verifiedSynthetic = createVerifiedPostgresOptions(
      endpoint + "?sslmode=verify-full",
      SYNTHETIC_ROOT_CA_PEM,
      { max: 1 },
    );
    const officialOptions = createSupabasePostgresOptions(endpoint + "?sslmode=verify-full", {
      max: 1,
    });

    const server = tls.createServer({ pfx: leafPfx, passphrase: "synthetic-test-only" }, (socket) =>
      socket.end(),
    );
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test TLS server has no port");

    const attempt = (connectOptions: tls.ConnectionOptions) =>
      new Promise<{ ok: boolean; code?: string | number | undefined }>((resolve) => {
        const socket = tls.connect({
          host: "127.0.0.1",
          port: address.port,
          rejectUnauthorized: true,
          ...connectOptions,
        });
        let settled = false;
        const finish = (result: { ok: boolean; code?: string | number | undefined }) => {
          if (settled) return;
          settled = true;
          socket.destroy();
          resolve(result);
        };
        socket.setTimeout(5000, () => finish({ ok: false, code: "TIMEOUT" }));
        socket.once("secureConnect", () => {
          const reason = socket.authorizationError;
          finish({
            ok: socket.authorized,
            code: typeof reason === "string" ? reason : undefined,
          });
        });
        socket.once("error", (error: NodeJS.ErrnoException) =>
          finish({ ok: false, code: error.code }),
        );
      });

    try {
      // Correct pinned CA and matching SAN hostname.
      expect(await attempt({ ...verifiedSynthetic.ssl, servername: "localhost" })).toEqual({
        ok: true,
        code: undefined,
      });
      // Matching second SAN entry.
      expect(await attempt({ ...verifiedSynthetic.ssl, servername: "db.test.invalid" })).toEqual({
        ok: true,
        code: undefined,
      });
      // Hostname mismatch keeps default checkServerIdentity enforcement.
      expect(await attempt({ ...verifiedSynthetic.ssl, servername: "wrong.invalid" })).toEqual({
        ok: false,
        code: "ERR_TLS_CERT_ALTNAME_INVALID",
      });
      // Wrong CA (official Supabase root cannot verify the synthetic leaf).
      expect(await attempt({ ...officialOptions.ssl, servername: "localhost" })).toMatchObject({
        ok: false,
      });
      // Missing CA at the handshake boundary.
      expect(
        await attempt({ ca: [], rejectUnauthorized: true, servername: "localhost" }),
      ).toMatchObject({
        ok: false,
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
