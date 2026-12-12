import { describe, expect, it } from "vitest";
import { isInstitutionalSignInConfigured } from "./institutional-sign-in";

const valid = {
  HSF_ERP_INSTITUTIONAL_AUTH: "enabled",
  HSF_COM_WEB_ORIGIN: "https://erp.example.org",
  HSF_COM_API_ORIGIN: "https://api.example.org",
  HSF_SUPABASE_ORIGIN: "https://auth.example.org",
  HSF_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic",
  HSF_COM_SESSION_PROOF_KEY: "x".repeat(43),
  HSF_ALLOWED_GOOGLE_EMAILS: "reader.one@gmail.com,reader.two@gmail.com",
};

describe("institutional sign-in readiness", () => {
  it("accepts the complete approved server configuration", () => {
    expect(isInstitutionalSignInConfigured(valid)).toBe(true);
  });

  it("requires the explicit enablement flag", () => {
    expect(isInstitutionalSignInConfigured({ ...valid, HSF_ERP_INSTITUTIONAL_AUTH: "" })).toBe(
      false,
    );
    expect(isInstitutionalSignInConfigured({ ...valid, HSF_ERP_INSTITUTIONAL_AUTH: "true" })).toBe(
      false,
    );
  });

  it("fails closed when a required server variable is missing", () => {
    for (const name of [
      "HSF_COM_WEB_ORIGIN",
      "HSF_COM_API_ORIGIN",
      "HSF_SUPABASE_ORIGIN",
      "HSF_SUPABASE_PUBLISHABLE_KEY",
      "HSF_COM_SESSION_PROOF_KEY",
    ]) {
      expect(isInstitutionalSignInConfigured({ ...valid, [name]: "" })).toBe(false);
    }
  });

  it("rejects non-HTTPS or path-bearing origins", () => {
    expect(
      isInstitutionalSignInConfigured({ ...valid, HSF_SUPABASE_ORIGIN: "http://auth.example.org" }),
    ).toBe(false);
    expect(
      isInstitutionalSignInConfigured({
        ...valid,
        HSF_COM_WEB_ORIGIN: "https://erp.example.org/app",
      }),
    ).toBe(false);
  });

  it("requires a modern publishable key and a proof key of sufficient length", () => {
    expect(
      isInstitutionalSignInConfigured({ ...valid, HSF_SUPABASE_PUBLISHABLE_KEY: "anon" }),
    ).toBe(false);
    expect(isInstitutionalSignInConfigured({ ...valid, HSF_COM_SESSION_PROOF_KEY: "short" })).toBe(
      false,
    );
  });

  it("never treats a client-exposed variable as the roster", () => {
    const withoutRoster: Record<string, string> = { ...valid };
    delete withoutRoster.HSF_ALLOWED_GOOGLE_EMAILS;
    expect(
      isInstitutionalSignInConfigured({
        ...withoutRoster,
        NEXT_PUBLIC_HSF_ALLOWED_GOOGLE_EMAILS: valid.HSF_ALLOWED_GOOGLE_EMAILS,
      }),
    ).toBe(false);
  });

  it("requires an exact lowercase Gmail roster", () => {
    expect(isInstitutionalSignInConfigured({ ...valid, HSF_ALLOWED_GOOGLE_EMAILS: "" })).toBe(
      false,
    );
    expect(
      isInstitutionalSignInConfigured({
        ...valid,
        HSF_ALLOWED_GOOGLE_EMAILS: "reader@example.org",
      }),
    ).toBe(false);
    expect(
      isInstitutionalSignInConfigured({
        ...valid,
        HSF_ALLOWED_GOOGLE_EMAILS: "Reader@Gmail.com",
      }),
    ).toBe(false);
    expect(
      isInstitutionalSignInConfigured({
        ...valid,
        HSF_ALLOWED_GOOGLE_EMAILS: "reader@gmail.com,",
      }),
    ).toBe(false);
  });
});
