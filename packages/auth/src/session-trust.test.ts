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

  it("authenticates the original deadline and browser and provider session binding", async () => {
    let now = 1_800_000_000_000;
    const key = crypto.getRandomValues(new Uint8Array(32));
    const trust = createSessionTrust(key, () => now, "alpha");
    const flow = {
      expiresAt: now + 4000,
      providerSessionId: crypto.randomUUID(),
      browserDigest: "a".repeat(64),
      completionDigest: "c".repeat(64),
    };
    const proof = await trust.sign("issue", bearer, sid, flow);
    expect(await trust.verify("issue", bearer, proof)).toEqual({ id: sid, signedAt: now, flow });
    await expect(trust.sign("issue", bearer, sid)).rejects.toThrow("flow proof");
    await expect(
      trust.sign("issue", bearer, sid, { ...flow, expiresAt: now + 0.5 }),
    ).rejects.toThrow("flow proof");
    const legacy = createSessionTrust(key, () => now);
    expect(await trust.verify("issue", bearer, await legacy.sign("issue", bearer, sid))).toBeNull();
    const other = createSessionTrust(key, () => now, "beta");
    expect(await other.verify("issue", bearer, proof)).toBeNull();
    for (const [value, replacement] of [
      [sid, crypto.randomUUID()],
      [String(flow.expiresAt), String(flow.expiresAt + 1)],
      [String(flow.expiresAt), "1.8e12"],
      [flow.providerSessionId, crypto.randomUUID()],
      [flow.browserDigest, "b".repeat(64)],
    ] as const) {
      expect(await trust.verify("issue", bearer, proof.replace(value, replacement))).toBeNull();
    }
    expect(await trust.verify("activity", bearer, proof)).toBeNull();
    expect(await trust.verify("issue", bearer + "x", proof)).toBeNull();
    now = flow.expiresAt;
    expect(await trust.verify("issue", bearer, proof)).toBeNull();
    await expect(trust.sign("issue", bearer, sid, flow)).rejects.toThrow("flow proof");
  });

  it("keeps the proof age limit independent of a still-valid original deadline", async () => {
    let now = 1_800_000_000_000;
    const trust = createSessionTrust(
      crypto.getRandomValues(new Uint8Array(32)),
      () => now,
      "alpha",
    );
    const flow = {
      expiresAt: now + 30_000,
      providerSessionId: sid,
      browserDigest: "b".repeat(64),
      completionDigest: "c".repeat(64),
    };
    const proof = await trust.sign("issue", bearer, sid, flow);
    now += 14_999;
    expect(await trust.verify("issue", bearer, proof)).toBeTruthy();
    now++;
    expect(await trust.verify("issue", bearer, proof)).toBeNull();
  });

  it("requires completion possession on reads, activity and refresh", async () => {
    let now = 1_800_000_000_000;
    const key = crypto.getRandomValues(new Uint8Array(32));
    const trust = createSessionTrust(key, () => now, "alpha");
    const evidence = { browserDigest: "a".repeat(64), completionDigest: "b".repeat(64) };
    for (const action of ["read", "activity", "refresh"] as const) {
      await expect(trust.sign(action, bearer)).rejects.toThrow("completion proof");
      const proof = await trust.sign(action, bearer, sid, undefined, evidence);
      expect((await trust.verify(action, bearer, proof))?.completion).toEqual(evidence);
      expect(
        await trust.verify(
          action,
          bearer,
          proof.replace(evidence.completionDigest, "c".repeat(64)),
        ),
      ).toBeNull();
      expect(
        await trust.verify(action, bearer, proof.replace(evidence.browserDigest, "c".repeat(64))),
      ).toBeNull();
      expect(
        await createSessionTrust(key, () => now, "beta").verify(action, bearer, proof),
      ).toBeNull();
      expect(await trust.verify("logout", bearer, proof)).toBeNull();
      now += 15_000;
      expect(await trust.verify(action, bearer, proof)).toBeNull();
    }
  });
});
