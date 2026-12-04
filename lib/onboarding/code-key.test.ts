import { describe, expect, it } from "vitest";

import {
  assetCodeKey,
  assetCodeLookalikeKey,
  assetCodeProblem,
  indexCodes,
  matchCode,
} from "@/lib/onboarding/code-key";
import { kitCodeKey, kitLookalikeKey } from "@/scripts/phase-e/intake/readiness.mjs";

describe("the intake kit's keys are the same keys (scripts/phase-e/intake/readiness.mjs)", () => {
  const samples = [
    "00101",
    " EX-1 ",
    "ex-1",
    "EX-１",
    "０１０１",
    "TR  2041",
    "TR\t2041",
    "TR 2041",
    "TR 2041",
    "Café-1",
    "Café-1",
    "İ-7",
    "straße-1",
    "ﬁ-3",
    "Ⅻ",
    "A/B.7",
    "",
  ];
  it.each(samples)("%j", (code) => {
    expect(kitCodeKey(code)).toBe(assetCodeKey(code));
    expect(kitLookalikeKey(code)).toBe(assetCodeLookalikeKey(code));
  });
});

describe("assetCodeKey", () => {
  it("folds case, surrounding and repeated spaces, and Unicode composition", () => {
    expect(assetCodeKey("  EX  17 ")).toBe("ex 17");
    expect(assetCodeKey("Café-1")).toBe(assetCodeKey("Café-1"));
  });

  it("keeps what makes codes different: leading zeros and punctuation", () => {
    expect(assetCodeKey("00101")).not.toBe(assetCodeKey("101"));
    expect(assetCodeKey("AB-1")).not.toBe(assetCodeKey("AB1"));
    expect(assetCodeKey("TR 2041")).not.toBe(assetCodeKey("TR2041"));
  });

  it("only the look-alike key folds compatibility forms such as full-width digits", () => {
    expect(assetCodeKey("０１０１")).not.toBe(assetCodeKey("0101"));
    expect(assetCodeLookalikeKey("０１０１")).toBe(assetCodeLookalikeKey("0101"));
  });
});

describe("assetCodeProblem", () => {
  it("refuses hidden, bidi and control characters", () => {
    for (const bad of ["EX​1", "EX‮1", "EX\u00001", "EX\t1", "﻿EX1", "EX⁦1"]) {
      expect(assetCodeProblem(bad)).toMatch(/hidden or control character/);
    }
  });

  it("accepts ordinary codes", () => {
    for (const ok of ["00101", "EX-017", "TR 2041", "Café-1", "A/B.7"]) expect(assetCodeProblem(ok)).toBeNull();
  });
});

describe("matchCode", () => {
  const index = indexCodes(["EX-1", "00101", "TR 2041", "0101"]);

  it("exact means the very same stored code", () => {
    expect(matchCode(" EX-1 ", index)).toEqual({ kind: "exact", code: "EX-1" });
  });

  it("a different case or spacing is a near match, never the same machine automatically", () => {
    expect(matchCode("ex-1", index)).toEqual({ kind: "near", code: "EX-1" });
    expect(matchCode("TR  2041", index)).toEqual({ kind: "near", code: "TR 2041" });
  });

  it("full-width digits are a near match", () => {
    expect(matchCode("０１０１", index)).toEqual({ kind: "near", code: "0101" });
  });

  it("a code that lost its zeros is a different code", () => {
    expect(matchCode("101", index)).toEqual({ kind: "none" });
  });
});
