import { describe, expect, it } from "vitest";

import {
  VISIBLE_ASSET_SORTS,
  assetPageStatus,
  deleteEligibility,
  matchesPageFilter,
  matchesQrFilter,
  matchesRentalFilter,
  parseAssetListParams,
  sanitizeSearch,
} from "./list";

describe("asset sort options (Phase 3C.2)", () => {
  it("hides created_at from the visible sort selector", () => {
    expect(VISIBLE_ASSET_SORTS).not.toContain("created_at");
    expect(VISIBLE_ASSET_SORTS).toContain("asset_code");
    expect(VISIBLE_ASSET_SORTS).toContain("asset_name");
    expect(VISIBLE_ASSET_SORTS).toContain("category");
  });

  it("still accepts an old ?sort=created_at deep link (backward compatible)", () => {
    expect(parseAssetListParams({ sort: "created_at" }).sort).toBe("created_at");
    // Unknown sort falls back to the default.
    expect(parseAssetListParams({ sort: "nonsense" }).sort).toBe("asset_code");
  });
});

describe("parseAssetListParams", () => {
  it("defaults to active lifecycle, asset_code sort, and 'all' filters", () => {
    expect(parseAssetListParams({})).toEqual({
      q: "",
      publicStatus: "all",
      category: "",
      qr: "all",
      page: "all",
      lifecycle: "active",
      rental: "all",
      sort: "asset_code",
    });
  });

  it("validates the rental filter, falling back to 'all'", () => {
    expect(parseAssetListParams({ rental: "rented" }).rental).toBe("rented");
    expect(parseAssetListParams({ rental: "available" }).rental).toBe("available");
    expect(parseAssetListParams({ rental: "bogus" }).rental).toBe("all");
  });

  it("accepts valid values and rejects invalid ones to defaults", () => {
    const p = parseAssetListParams({
      q: "  excavator ",
      status: "private",
      qr: "missing",
      page: "published",
      lifecycle: "archived",
      sort: "created_at",
    });
    expect(p).toMatchObject({
      q: "excavator",
      publicStatus: "private",
      qr: "missing",
      page: "published",
      lifecycle: "archived",
      sort: "created_at",
    });
    expect(
      parseAssetListParams({ status: "bogus", sort: "drop", lifecycle: "x" })
    ).toMatchObject({ publicStatus: "all", sort: "asset_code", lifecycle: "active" });
  });

  it("takes the first value of array params", () => {
    expect(parseAssetListParams({ q: ["a", "b"] }).q).toBe("a");
  });
});

describe("sanitizeSearch", () => {
  it("removes PostgREST or-breaking characters", () => {
    const out = sanitizeSearch("a,b(c)*%\\d");
    for (const ch of [",", "(", ")", "*", "%", "\\"]) {
      expect(out).not.toContain(ch);
    }
    expect(out).toContain("a");
    expect(out).toContain("d");
  });
  it("leaves a safe query untouched", () => {
    expect(sanitizeSearch("EXCAVATOR-017")).toBe("EXCAVATOR-017");
  });
});

describe("matchesRentalFilter", () => {
  it("filters by active rental session", () => {
    expect(matchesRentalFilter("all", true)).toBe(true);
    expect(matchesRentalFilter("all", false)).toBe(true);
    expect(matchesRentalFilter("rented", true)).toBe(true);
    expect(matchesRentalFilter("rented", false)).toBe(false);
    expect(matchesRentalFilter("available", false)).toBe(true);
    expect(matchesRentalFilter("available", true)).toBe(false);
  });
});

describe("assetPageStatus", () => {
  it("maps presence + published flag", () => {
    expect(assetPageStatus(false, false)).toBe("missing");
    expect(assetPageStatus(true, false)).toBe("draft");
    expect(assetPageStatus(true, true)).toBe("published");
  });
});

describe("matchers", () => {
  it("qr filter", () => {
    expect(matchesQrFilter("all", false)).toBe(true);
    expect(matchesQrFilter("has", true)).toBe(true);
    expect(matchesQrFilter("has", false)).toBe(false);
    expect(matchesQrFilter("missing", false)).toBe(true);
  });
  it("page filter", () => {
    expect(matchesPageFilter("all", "missing")).toBe(true);
    expect(matchesPageFilter("draft", "draft")).toBe(true);
    expect(matchesPageFilter("published", "draft")).toBe(false);
  });
});

describe("deleteEligibility", () => {
  const none = {
    qr: 0,
    scans: 0,
    submissions: 0,
    acknowledgements: 0,
    rentals: 0,
    tagRequests: 0,
    documents: 0,
    page: 0,
  };
  it("allows delete only with zero dependencies", () => {
    expect(deleteEligibility(none).canDelete).toBe(true);
    expect(deleteEligibility({ ...none, qr: 1 }).canDelete).toBe(false);
    expect(deleteEligibility({ ...none, scans: 3 }).reason).toMatch(/archive/i);
    expect(deleteEligibility({ ...none, submissions: 2, documents: 1 }).reason).toMatch(
      /submissions/i
    );
  });

  it("counts renter acknowledgements, rental history and tag requests as history (0046)", () => {
    expect(deleteEligibility({ ...none, acknowledgements: 1 }).reason).toBe(
      "This asset has renter acknowledgements. Archive it instead to keep its history."
    );
    expect(deleteEligibility({ ...none, rentals: 1 }).canDelete).toBe(false);
    expect(deleteEligibility({ ...none, tagRequests: 1 }).canDelete).toBe(false);
  });

  it("names what blocks the delete as a plain list", () => {
    expect(deleteEligibility({ ...none, qr: 1, scans: 2 }).reason).toBe(
      "This asset has QR links and scan history. Archive it instead to keep its history."
    );
    expect(deleteEligibility({ ...none, qr: 1, rentals: 1, page: 1 }).reason).toBe(
      "This asset has QR links, rental history and an equipment page. Archive it instead to keep its history."
    );
  });
});
