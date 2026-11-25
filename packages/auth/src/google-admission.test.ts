import { describe, expect, it } from "vitest";
import {
  admitsGoogleUser,
  hasOAuthAuthentication,
  localComOrigin,
  parseGoogleEmailAllowlist,
} from "./google-admission.js";

const email = "reader@example.invalid";
const subject = "synthetic-subject";
const identity = {
  user_id: subject,
  provider: "google",
  identity_data: { email, email_verified: true },
};
const user = {
  id: subject,
  email,
  email_confirmed_at: "2026-11-24T00:00:00Z",
  app_metadata: { provider: "google" },
  identities: [identity],
};
const admission = new Set([email]);

describe("Google-only email admission", () => {
  it("uses deterministic ASCII case normalization and preserves aliases literally", () => {
    expect(
      parseGoogleEmailAllowlist(" READER@example.invalid, other+pilot@example.invalid "),
    ).toEqual(new Set([email, "other+pilot@example.invalid"]));
    expect(admitsGoogleUser(user, subject, admission)).toBe(true);
    expect(admitsGoogleUser(user, subject, new Set(["reader+pilot@example.invalid"]))).toBe(false);
    expect(admitsGoogleUser(user, subject, new Set(["re.ader@example.invalid"]))).toBe(false);
  });

  it.each([
    undefined,
    "",
    "   ",
    "reader@example.invalid,",
    "reader@example.invalid; other@example.invalid",
    "reader@example.invalid\nother@example.invalid",
    "reader@example.invalid,\tother@example.invalid",
    "reader@example.invalid,READER@example.invalid",
    "Reader <reader@example.invalid>",
    "first..last@example.invalid",
    "reader@-example.invalid",
    "réader@example.invalid",
  ])("fails closed for malformed/missing %j", (value) => {
    expect(parseGoogleEmailAllowlist(value)).toBeNull();
  });

  it.each([
    { id: "different-subject" },
    { email_confirmed_at: null },
    { app_metadata: { provider: "email" } },
    { identities: [] },
    { identities: [identity, { ...identity, provider: "email" }] },
    { identities: [{ ...identity, provider: "email" }] },
    { identities: [{ ...identity, user_id: "different-subject" }] },
    { identities: [{ ...identity, identity_data: { email, email_verified: "true" } }] },
    { identities: [{ ...identity, identity_data: { email, email_verified: false } }] },
    {
      identities: [
        { ...identity, identity_data: { email: "other@example.invalid", email_verified: true } },
      ],
    },
    { email: "other@example.invalid" },
  ])("rejects untrusted provider identity data %#", (change) => {
    expect(
      admitsGoogleUser(
        { ...user, ...change, user_metadata: { email, email_verified: true } },
        subject,
        admission,
      ),
    ).toBe(false);
  });

  it("requires a signed OAuth authentication method to accompany the user check", () => {
    expect(hasOAuthAuthentication([{ method: "oauth" }, { method: "totp" }])).toBe(true);
    expect(hasOAuthAuthentication([{ method: "password" }])).toBe(false);
    expect(hasOAuthAuthentication("oauth")).toBe(false);
  });

  it.each([
    "http://web.example.invalid",
    "https://example.org",
    "https://web.example.invalid/path",
    "https://user@web.example.invalid",
    "https://web.example.invalid/?return=other",
  ])("rejects non-local or noncanonical origin %s", (origin) => {
    expect(() => localComOrigin(origin)).toThrow();
  });
});
