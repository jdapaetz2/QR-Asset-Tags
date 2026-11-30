import { describe, expect, it } from "vitest";

import { libraryDisplay } from "./library-meta";

// E4A: the detail lines under a hosted library document on the scan page and in the dashboard.
describe("libraryDisplay", () => {
  const bigTex = {
    byte_size: 4_298_192,
    content_type: "application/pdf",
    edition: "Rev. March 2020",
    attribution: "Big Tex Trailer Manufacturing, LLC",
    rights_status: "oem-permission",
    license_url: null,
    derived: false,
  };

  it("names the format, size and edition, then credits the maker", () => {
    expect(libraryDisplay(bigTex)).toEqual({
      lines: ["PDF · 4.1 MB · Rev. March 2020", "Courtesy of Big Tex Trailer Manufacturing, LLC"],
    });
  });

  it("gives Creative Commons content its attribution and a licence link, marked adapted for a derived copy", () => {
    expect(
      libraryDisplay({ ...bigTex, attribution: "Jane Doe", rights_status: "cc-by-sa", license_url: "https://creativecommons.org/licenses/by-sa/4.0/", derived: true })
    ).toEqual({
      lines: ["PDF · 4.1 MB · Rev. March 2020", "Jane Doe · adapted"],
      licence: { label: "CC BY-SA", href: "https://creativecommons.org/licenses/by-sa/4.0/" },
    });
  });

  it("leaves out what it does not know, and never invents a credit", () => {
    expect(libraryDisplay({ ...bigTex, edition: null, attribution: null, byte_size: null })).toEqual({ lines: ["PDF"] });
    expect(libraryDisplay({ ...bigTex, content_type: null, byte_size: null, edition: null, attribution: null })).toEqual({ lines: [] });
  });
});
