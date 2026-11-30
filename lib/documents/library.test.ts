import { describe, expect, it } from "vitest";

import { toPreviewDocuments, type DocRow } from "@/lib/public/documents";
import {
  isPubliclyServable,
  libraryMeta,
  libraryOriginLabel,
  previewLibraryEntries,
  servedObjectPath,
  type OrgDocumentContentRow,
} from "./library";

// E4A: the dashboard's view of documents pinned to a content-library revision.
const row = (overrides: Partial<OrgDocumentContentRow> = {}): OrgDocumentContentRow => ({
  document_id: "d1",
  revision_id: "r1",
  scope: "library",
  review_status: "approved",
  delivery: "hosted",
  url: null,
  source_object_path: "library/source.pdf",
  presentation_object_path: null,
  byte_size: 5_721_256,
  content_type: "application/pdf",
  manufacturer: "Big Tex Trailers",
  model: null,
  edition: "Rev. March 2020",
  language: "en-US",
  version_label: null,
  attribution: "Big Tex Trailer Manufacturing, LLC",
  rights_status: "oem-permission",
  redistribution: "public-host",
  license_url: null,
  ...overrides,
});

describe("library documents in the dashboard", () => {
  it("serves the presentation copy when there is one, otherwise the exact source", () => {
    expect(servedObjectPath(row())).toBe("library/source.pdf");
    expect(servedObjectPath(row({ presentation_object_path: "library/view.pdf" }))).toBe("library/view.pdf");
    expect(servedObjectPath(row({ delivery: "link", url: "https://example.com/m.pdf", source_object_path: null }))).toBeNull();
  });

  it("matches the public test: approved, and rights that allow it", () => {
    expect(isPubliclyServable(row())).toBe(true);
    expect(isPubliclyServable(row({ review_status: "withdrawn" }))).toBe(false);
    expect(isPubliclyServable(row({ redistribution: "private-only" }))).toBe(false);
    expect(isPubliclyServable(row({ delivery: "link", redistribution: "link-only" }))).toBe(true);
  });

  it("labels where a document comes from, and what state it is in", () => {
    expect(libraryOriginLabel(row())).toBe("From the library");
    expect(libraryOriginLabel(row({ scope: "tenant" }))).toBe("From your company's files");
    expect(libraryOriginLabel(row({ review_status: "withdrawn" }))).toBe("Withdrawn from the library");
    expect(libraryOriginLabel(row({ review_status: "review_required" }))).toBe("Waiting for library review");
  });

  it("shows detail lines for a hosted document only", () => {
    expect(libraryMeta(row())?.lines).toEqual(["PDF · 5.5 MB · Rev. March 2020", "Courtesy of Big Tex Trailer Manufacturing, LLC"]);
    expect(libraryMeta(row({ delivery: "link", url: "https://example.com/m.pdf" }))).toBeUndefined();
  });

  it("puts a servable library document into the editor preview, and leaves a withdrawn one out", () => {
    const docs: DocRow[] = [
      { id: "d1", title: "Owners manual", document_type: "manual", url: null, storage_path: null, link_status: "unknown", content_revision_id: "r1" },
      { id: "d2", title: "Old manual", document_type: "manual", url: null, storage_path: null, link_status: "unknown", content_revision_id: "r2" },
      { id: "d3", title: "Link", document_type: "other", url: "https://example.com/x", storage_path: null, link_status: "ok", content_revision_id: null },
    ];
    const preview = toPreviewDocuments(
      docs,
      previewLibraryEntries([row(), row({ document_id: "d2", revision_id: "r2", review_status: "withdrawn" })])
    );
    expect(preview.map((d) => d.id)).toEqual(["d1", "d3"]);
    expect(preview[0]).toMatchObject({ href: "#", external: false, meta: { lines: expect.arrayContaining(["Courtesy of Big Tex Trailer Manufacturing, LLC"]) } });
  });
});
