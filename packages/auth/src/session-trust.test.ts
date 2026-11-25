import { describe, expect, it } from "vitest";
import { createSessionTrust, providerSession } from "./session-trust.js";

const sid = "01404353-cf94-4397-aeda-605c3fbf6962";
const bearer = "Bearer synthetic-session-test";

describe("functional session trust", () => {
  it("retains only a canonical signed session ID and recognized assurance", () => {
    expect(providerSession({ session_id: sid, aal: "aal2" })).toEqual({
      providerSessionId: sid,
      assurance: "aal2",
    });
    expect(providerSession({ session_id: sid, aal: "aal1" })?.assurance).toBe("aal1");
    expect(providerSession({ session_id: sid })).toBeNull();
    expect(providerSession({ session_id: sid, aal: true })).toBeNull();
    expect(providerSession({ aal: "aal2" })).toBeNull();
    expect(providerSession({ session_id: sid.toUpperCase(), aal: "aal2" })).toBeNull();
  });

  it("authenticates the action, bearer, flow, and timestamp", async () => {
    const now = 1_800_000_000_000;
    const key = crypto.getRandomValues(new Uint8Array(32));
    const trust = createSessionTrust(key, () => now);
    const proof = await trust.sign("issue", bearer, sid);
    expect(await trust.verify("issue", bearer, proof)).toEqual({ id: sid, signedAt: now });
    expect(await trust.verify("activity", bearer, proof)).toBeNull();
    expect(await trust.verify("issue", bearer + "-other", proof)).toBeNull();
    expect(await trust.verify("issue", bearer, proof.replace(sid, crypto.randomUUID()))).toBeNull();
    expect(
      await trust.verify("issue", bearer, proof.replace(String(now), String(now + 1))),
    ).toBeNull();
    expect(await trust.verify("issue", bearer, [proof, proof])).toBeNull();
    const other = createSessionTrust(crypto.getRandomValues(new Uint8Array(32)), () => now);
    expect(await other.verify("issue", bearer, proof)).toBeNull();
    expect(() => createSessionTrust(new Uint8Array(31))).toThrow();
  });

  it("rejects proofs at the expiry boundary and outside allowed clock skew", async () => {
    let now = 1_800_000_000_000;
    const trust = createSessionTrust(crypto.getRandomValues(new Uint8Array(32)), () => now);
    const proof = await trust.sign("activity", bearer, sid);
    now -= 1001;
    expect(await trust.verify("activity", bearer, proof)).toBeNull();
    now++;
    expect(await trust.verify("activity", bearer, proof)).toBeTruthy();
    now += 16_999;
    expect(await trust.verify("activity", bearer, proof)).toBeNull();
    now -= 1000;
    expect(await trust.verify("activity", bearer, proof)).toBeTruthy();
    now++;
    expect(await trust.verify("activity", bearer, proof)).toBeNull();
  });
});
