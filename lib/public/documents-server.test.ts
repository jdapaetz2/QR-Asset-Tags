import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { getPublicDocuments } from "./documents-server";

// E4A: the scan page's documents merge the asset's own rows with its eligible library documents, sign each bucket once,
// and come out in a fixed order (type, then oldest first).
function fakeClient({ rows, library, libraryError = null }: { rows: unknown[]; library: unknown[]; libraryError?: unknown }) {
  const signed: { bucket: string; paths: string[] }[] = [];
  const client = {
    from: () => ({ select: () => ({ eq: async () => ({ data: rows, error: null }) }) }),
    rpc: async () => ({ data: libraryError ? null : library, error: libraryError }),
    storage: {
      from: (bucket: string) => ({
        createSignedUrls: async (paths: string[]) => {
          signed.push({ bucket, paths });
          return { data: paths.map((path) => ({ path, signedUrl: `https://signed.example/${bucket}/${path}`, error: null })), error: null };
        },
      }),
    },
  };
  return { client: client as never, signed };
}

const libraryRow = {
  document_id: "lib-doc",
  title: "Big Tex Owners Manual",
  document_type: "manual",
  delivery: "hosted",
  url: null,
  object_path: "library/f1.pdf",
  byte_size: 4_298_192,
  content_type: "application/pdf",
  edition: "Rev. March 2020",
  language: "en-US",
  version_label: null,
  attribution: "Big Tex Trailer Manufacturing, LLC",
  rights_status: "oem-permission",
  license_url: null,
  derived: false,
  link_status: "unknown",
  created_at: "2026-11-23T16:46:00Z",
};

describe("getPublicDocuments with the content library", () => {
  it("signs library files in their own bucket and adds the detail lines", async () => {
    const { client, signed } = fakeClient({
      rows: [{ id: "own", title: "Wiring", document_type: "safety_sheet", url: null, storage_path: "org/o/asset/a/documents/x/x.pdf", link_status: "ok", created_at: "2026-11-01T00:00:00Z" }],
      library: [libraryRow],
    });
    const docs = await getPublicDocuments(client, "asset");
    expect(signed).toEqual([
      { bucket: "documents", paths: ["org/o/asset/a/documents/x/x.pdf"] },
      { bucket: "content-library", paths: ["library/f1.pdf"] },
    ]);
    const manual = docs.find((d) => d.id === "lib-doc");
    expect(manual).toMatchObject({
      href: "https://signed.example/content-library/library/f1.pdf",
      external: false,
      meta: { lines: ["PDF · 4.1 MB · Rev. March 2020", "Courtesy of Big Tex Trailer Manufacturing, LLC"] },
    });
  });

  it("shows a link-only library document exactly like any other link", async () => {
    const { client } = fakeClient({
      rows: [],
      library: [{ ...libraryRow, delivery: "link", url: "https://shop.example.com/manual", object_path: null, byte_size: null, content_type: null }],
    });
    const [doc] = await getPublicDocuments(client, "asset");
    expect(doc).toEqual({ id: "lib-doc", title: "Big Tex Owners Manual", document_type: "manual", href: "https://shop.example.com/manual", external: true, link_status: "unknown" });
  });

  it("orders by type, then oldest first, so the Manual button never flips", async () => {
    const { client } = fakeClient({
      rows: [
        { id: "z-new", title: "Newer manual", document_type: "manual", url: "https://example.com/new", storage_path: null, link_status: "ok", created_at: "2026-11-25T00:00:00Z" },
        { id: "a-sheet", title: "Sheet", document_type: "safety_sheet", url: "https://example.com/s", storage_path: null, link_status: "ok", created_at: "2026-01-01T00:00:00Z" },
      ],
      library: [libraryRow],
    });
    const docs = await getPublicDocuments(client, "asset");
    expect(docs.map((d) => d.id)).toEqual(["lib-doc", "z-new", "a-sheet"]);
  });

  it("still shows the asset's own documents when the library lookup fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { client } = fakeClient({
      rows: [{ id: "own", title: "Link", document_type: "manual", url: "https://example.com/m", storage_path: null, link_status: "ok", created_at: "2026-11-01T00:00:00Z" }],
      library: [],
      libraryError: { code: "42883", message: "function does not exist" },
    });
    const docs = await getPublicDocuments(client, "asset");
    expect(docs.map((d) => d.id)).toEqual(["own"]);
    expect(warn).toHaveBeenCalledWith("[public-documents]", JSON.stringify({ event: "library_lookup_failed", code: "42883" }));
    warn.mockRestore();
  });
});
