import { describe, expect, it } from "vitest";
import { isBlueprintReferenceEnabled } from "./blueprint-reference";

describe("blueprint development reference", () => {
  it("is available outside production builds", () => {
    expect(isBlueprintReferenceEnabled({ NODE_ENV: "development" })).toBe(true);
    expect(isBlueprintReferenceEnabled({ NODE_ENV: "test" })).toBe(true);
  });

  it("is always rejected by a production build", () => {
    expect(isBlueprintReferenceEnabled({ NODE_ENV: "production" })).toBe(false);
    expect(
      isBlueprintReferenceEnabled({ NODE_ENV: "production", HSF_ERP_BLUEPRINT_REFERENCE: "1" }),
    ).toBe(false);
    expect(
      isBlueprintReferenceEnabled({ NODE_ENV: "production", HSF_ERP_BLUEPRINT_REFERENCE: "true" }),
    ).toBe(false);
  });

  it("honours an explicit override outside production", () => {
    expect(
      isBlueprintReferenceEnabled({ NODE_ENV: "development", HSF_ERP_BLUEPRINT_REFERENCE: "0" }),
    ).toBe(false);
    expect(
      isBlueprintReferenceEnabled({ NODE_ENV: "development", HSF_ERP_BLUEPRINT_REFERENCE: "1" }),
    ).toBe(true);
  });
});
