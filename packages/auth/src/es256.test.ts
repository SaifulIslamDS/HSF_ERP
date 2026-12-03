import { describe, expect, it, vi } from "vitest";
import { admitsGoogleEnrollment, parseGoogleEmailAllowlist } from "./google-admission.js";
import { synchronizedGoogleRoster } from "./com-integration.js";
import { createEs256Verifier } from "./es256.js";

const issuer = "https://provider.com-test.invalid/auth/v1";
const email = "reader@example.invalid";
const key = "sb_publishable_synthetic";
const encode = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
const encoder = new TextEncoder();

async function setup() {
  const first = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const second = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  let now = 1_800_000_000_000;
  const jwk = {
    ...(await crypto.subtle.exportKey("jwk", first.publicKey)),
    alg: "ES256",
    kid: "synthetic-first",
  };
  const replacement = {
    ...(await crypto.subtle.exportKey("jwk", second.publicKey)),
    alg: "ES256",
    kid: "synthetic-second",
  };
  let keys: object[] = [jwk];
  let unavailable = false;
  const fetcher = vi.fn<typeof fetch>((input, init) => {
    expect(input).toBe(issuer + "/.well-known/jwks.json");
    expect(new Headers(init?.headers).get("apikey")).toBe(key);
    expect(init?.redirect).toBe("error");
    return Promise.resolve(
      unavailable ? new Response(null, { status: 503 }) : Response.json({ keys }),
    );
  });
  const subject = crypto.randomUUID();
  const session = crypto.randomUUID();
  async function token(
    claims: Record<string, unknown> = {},
    header: Record<string, unknown> = {},
    signingKey = first.privateKey,
  ) {
    const input = [
      { kid: jwk.kid, alg: "ES256", ...header },
      {
        iss: issuer,
        sub: subject,
        aud: "authenticated",
        exp: now / 1000 + 300,
        iat: Math.floor(now / 1000),
        role: "authenticated",
        is_anonymous: false,
        amr: [{ method: "oauth" }],
        aal: "aal2",
        session_id: session,
        ...claims,
      },
    ]
      .map((part) => encode(encoder.encode(JSON.stringify(part))))
      .join(".");
    const sig = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      signingKey,
      encoder.encode(input),
    );
    return "Bearer " + input + "." + encode(new Uint8Array(sig));
  }
  return {
    verify: createEs256Verifier(issuer, key, fetcher, () => now),
    token,
    fetcher,
    subject,
    session,
    first,
    second,
    jwk,
    replacement,
    advance: (ms: number) => {
      now += ms;
    },
    changeKeys: (newKeys: object[]) => {
      keys = newKeys;
    },
    setUnavailable: () => {
      unavailable = true;
    },
  };
}

describe("strict COM provider trust", () => {
  it("accepts signed Google MFA and rejects wrong algorithm, issuer, audience, signature, or session", async () => {
    const f = await setup();
    expect(await f.verify(await f.token())).toMatchObject({
      issuer,
      subject: f.subject,
      providerSessionId: f.session,
      assurance: "aal2",
    });
    for (const claims of [
      { iss: "https://other.invalid/auth/v1" },
      { aud: ["authenticated"] },
      { exp: 1 },
      { iat: undefined },
      { amr: [{ method: "password" }] },
      { session_id: undefined },
      { aal: "invalid" },
    ])
      expect(await f.verify(await f.token(claims))).toBeNull();
    expect(await f.verify(await f.token({}, { alg: "HS256" }))).toBeNull();
    expect(await f.verify(await f.token({}, { alg: "RS256" }))).toBeNull();
    expect(await f.verify(await f.token({}, {}, f.second.privateKey))).toBeNull();
  });

  it("rejects keys of the wrong curve and fails closed after bounded refresh and retirement", async () => {
    const f = await setup();
    expect(await f.verify(await f.token())).toBeTruthy();
    const replacement = await f.token({}, { kid: f.replacement.kid }, f.second.privateKey);
    f.changeKeys([f.replacement]);
    expect(await f.verify(replacement)).toBeNull();
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    f.advance(15_000);
    expect(await f.verify(replacement)).toBeTruthy();
    expect(await f.verify(await f.token())).toBeNull();
    f.changeKeys([{ ...f.replacement, crv: "P-384" }]);
    f.advance(15_000);
    expect(await f.verify(replacement)).toBeNull();
    f.setUnavailable();
    f.advance(15_000);
    await expect(f.verify(replacement)).rejects.toThrow("Signing keys unavailable");
    await expect(f.verify(replacement)).rejects.toThrow("Signing keys unavailable");
    expect(f.fetcher).toHaveBeenCalledTimes(4);
  });
});

it("requires the hook's Google identity evidence and a synchronized exact-email roster", async () => {
  const roster = parseGoogleEmailAllowlist(email)!;
  const event = {
    metadata: {},
    user: {
      email,
      is_anonymous: false,
      app_metadata: { provider: "google", providers: ["google"] },
      identities: [{ provider: "google", identity_data: { email, email_verified: true } }],
    },
  };
  expect(admitsGoogleEnrollment(event, roster)).toBe(true);
  expect(
    admitsGoogleEnrollment(
      {
        ...event,
        user: { ...event.user, identities: [], user_metadata: { email_verified: true } },
      },
      roster,
    ),
  ).toBe(false);
  expect(
    admitsGoogleEnrollment(
      { ...event, user: { ...event.user, app_metadata: { provider: "email" } } },
      roster,
    ),
  ).toBe(false);
  expect(
    admitsGoogleEnrollment(event, parseGoogleEmailAllowlist("different@example.invalid")!),
  ).toBe(false);
  expect(await synchronizedGoogleRoster(email, () => Promise.resolve(email.toUpperCase()))).toEqual(
    roster,
  );
  await expect(
    synchronizedGoogleRoster(email, () => Promise.resolve("different@example.invalid")),
  ).rejects.toThrow();
  await expect(synchronizedGoogleRoster(email, () => Promise.resolve(null))).rejects.toThrow();
});
