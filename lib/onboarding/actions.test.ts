import { beforeEach, describe, expect, it, vi } from "vitest";

// The dashboard's bulk import (lib/onboarding/actions.ts importAssets): written first as characterization tests (E4B),
// so the shared code key and mapping can be introduced without changing what a customer admin sees.

const { requireCustomerAdmin, createClient, getOrgCategories, getOrgCategoryDefaults } = vi.hoisted(() => ({
  requireCustomerAdmin: vi.fn(),
  createClient: vi.fn(),
  getOrgCategories: vi.fn(),
  getOrgCategoryDefaults: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ requireCustomerAdmin }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/env", () => ({ publicEnv: { siteUrl: "https://mulemark.test" } }));
vi.mock("@/lib/assets/categories", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/assets/categories")>()),
  getOrgCategories,
}));
vi.mock("@/lib/inspections/category-defaults-data", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/inspections/category-defaults-data")>();
  const { buildCategoryDefaultLookup } = await import("@/lib/inspections/category-defaults");
  return {
    ...original,
    getOrgCategoryDefaults,
    getOrgCategoryDefaultLookup: vi.fn(async () => buildCategoryDefaultLookup(await getOrgCategoryDefaults())),
  };
});

import { importAssets, type ImportState } from "@/lib/onboarding/actions";
import { IMPORT_COLUMNS } from "@/lib/onboarding/import";

const ORG = "11111111-1111-4111-8111-111111111111";
const CUSTOM_TEMPLATE = "77777777-7777-4777-8777-777777777777";

type Row = Partial<Record<(typeof IMPORT_COLUMNS)[number] | "organization_id", string>>;

function csv(rows: Row[], extraHeader: string[] = []): string {
  const header = [...IMPORT_COLUMNS, ...extraHeader];
  const lines = [header.join(",")];
  for (const row of rows) lines.push(header.map((h) => (row as Record<string, string>)[h] ?? "").join(","));
  return lines.join("\n") + "\n";
}

function form(text: string, fields: Record<string, string> = {}): FormData {
  const fd = new FormData();
  fd.set("csv", text);
  for (const [key, value] of Object.entries(fields)) fd.set(key, value);
  return fd;
}

type Calls = {
  assets: Record<string, unknown>[];
  pages: { values: Record<string, unknown>; method: "insert" | "upsert" }[];
  qr: Record<string, unknown>[];
};

function fakeClient(opts: {
  duplicateCodes?: string[];
  pageError?: { code: string } | null;
  qrError?: { code: string } | null;
  orgTemplates?: Record<string, unknown>[];
} = {}) {
  const calls: Calls = { assets: [], pages: [], qr: [] };
  let nextId = 0;
  const client = {
    from: vi.fn((table: string) => {
      if (table === "equipment_page_templates") {
        const b = {
          select: vi.fn(() => b),
          eq: vi.fn(() => b),
          then: (resolve: (v: unknown) => unknown) => resolve({ data: opts.orgTemplates ?? [], error: null }),
        };
        return b;
      }
      if (table === "assets") {
        return {
          insert: vi.fn((values: Record<string, unknown>) => {
            calls.assets.push(values);
            const duplicate = (opts.duplicateCodes ?? []).includes(String(values.asset_code));
            const id = (values.id as string | undefined) ?? `00000000-0000-4000-8000-${String(++nextId).padStart(12, "0")}`;
            const chain = {
              select: vi.fn(() => chain),
              single: vi.fn(async () =>
                duplicate ? { data: null, error: { code: "23505" } } : { data: { id }, error: null }
              ),
            };
            return chain;
          }),
        };
      }
      if (table === "equipment_pages") {
        const record = (method: "insert" | "upsert") =>
          vi.fn(async (values: Record<string, unknown>) => {
            calls.pages.push({ values, method });
            return { error: opts.pageError ?? null };
          });
        return { insert: record("insert"), upsert: record("upsert") };
      }
      if (table === "qr_links") {
        return {
          insert: vi.fn(async (values: Record<string, unknown>) => {
            calls.qr.push(values);
            return { error: opts.qrError ?? null };
          }),
        };
      }
      throw new Error(`unexpected table ${table}`);
    }),
  };
  createClient.mockResolvedValue(client);
  return calls;
}

const EMPTY: ImportState = {};

beforeEach(() => {
  vi.clearAllMocks();
  requireCustomerAdmin.mockResolvedValue({ orgId: ORG, profile: { organization_id: ORG } });
  getOrgCategories.mockResolvedValue(["Mini Excavator", "Utility Trailer"]);
  getOrgCategoryDefaults.mockResolvedValue([]);
});

describe("importAssets (characterization)", () => {
  it("needs a CSV", async () => {
    fakeClient();
    expect(await importAssets(EMPTY, form(" "))).toEqual({ error: "Upload a CSV file first." });
  });

  it("imports valid rows into the caller's organization, whatever the CSV says", async () => {
    const calls = fakeClient();
    const text = csv(
      [
        { asset_code: "00101", asset_name: "Trailer 101", category: "Utility Trailer", template_key: "utility_trailer", organization_id: "99999999-9999-4999-8999-999999999999" },
        { asset_code: "EX-1", asset_name: "Excavator 1", category: "Mini Excavator" },
      ],
      ["organization_id"]
    );
    const state = await importAssets(EMPTY, form(text));
    expect(state.summary).toMatchObject({ created: 2, skipped: 0, pagesCreated: 1, qrCreated: 0, rowErrors: [] });
    expect(calls.assets.map((a) => a.organization_id)).toEqual([ORG, ORG]);
    expect(calls.assets[0]).toMatchObject({ asset_code: "00101", public_status: "private" });
    expect(calls.pages[0].values).toMatchObject({ organization_id: ORG, is_published: false });
    expect(calls.qr).toHaveLength(0);
  });

  it("keeps leading zeros and stores the code exactly as given", async () => {
    const calls = fakeClient();
    await importAssets(EMPTY, form(csv([{ asset_code: " 007 ", asset_name: "Seven", category: "Utility Trailer" }])));
    expect(calls.assets[0].asset_code).toBe("007");
  });

  it("honours the customer's own publish and QR choices", async () => {
    const calls = fakeClient();
    const state = await importAssets(
      EMPTY,
      form(
        csv([
          {
            asset_code: "T-9",
            asset_name: "Trailer 9",
            category: "Utility Trailer",
            template_key: "utility_trailer",
            create_qr_link: "true",
            publish_asset: "true",
            publish_equipment_page: "true",
          },
        ])
      )
    );
    expect(state.summary).toMatchObject({ created: 1, pagesCreated: 1, qrCreated: 1 });
    expect(calls.assets[0].public_status).toBe("public");
    expect(calls.pages[0].values.is_published).toBe(true);
    expect(calls.qr[0]).toMatchObject({ organization_id: ORG, status: "active", public_url: expect.stringMatching(/^https:\/\/mulemark\.test\/t\//) });
  });

  it("skips a code that already exists in the organization", async () => {
    fakeClient({ duplicateCodes: ["EX-1"] });
    const state = await importAssets(EMPTY, form(csv([{ asset_code: "EX-1", asset_name: "Excavator 1", category: "Mini Excavator" }])));
    expect(state.summary).toMatchObject({ created: 0, skipped: 1 });
    expect(state.summary?.rowErrors[0]).toMatchObject({ assetCode: "EX-1", message: "asset_code already exists in your organization." });
  });

  it("asks before creating a category that is new to the organization", async () => {
    const calls = fakeClient();
    const text = csv([{ asset_code: "G-1", asset_name: "Generator 1", category: "Portable Generator" }]);
    const first = await importAssets(EMPTY, form(text));
    expect(first).toMatchObject({ needsCategoryConfirm: true, newCategories: ["Portable Generator"] });
    expect(calls.assets).toHaveLength(0);
    const second = await importAssets(EMPTY, form(text, { confirm_new_categories: "true" }));
    expect(second.summary?.created).toBe(1);
  });

  it("asks before falling back to the Generic return inspection", async () => {
    const calls = fakeClient();
    getOrgCategories.mockResolvedValue(["Widget"]);
    const text = csv([{ asset_code: "W-1", asset_name: "Widget 1", category: "Widget" }]);
    const first = await importAssets(EMPTY, form(text));
    expect(first).toMatchObject({ needsGenericReturnConfirm: true, genericReturnCount: 1 });
    expect(calls.assets).toHaveLength(0);
    const second = await importAssets(EMPTY, form(text, { confirm_generic_return: "true" }));
    expect(second.summary?.created).toBe(1);
  });

  it("refuses when nothing is valid", async () => {
    fakeClient();
    const state = await importAssets(EMPTY, form(csv([{ asset_code: "", asset_name: "" }, { asset_code: "X", asset_name: "" }])));
    expect(state.error).toMatch(/No valid rows/);
  });

  it("CHANGED IN E4B: reports a page that could not be added instead of swallowing it", async () => {
    fakeClient({ pageError: { code: "XX000" } });
    const state = await importAssets(
      EMPTY,
      form(csv([{ asset_code: "T-2", asset_name: "Trailer 2", category: "Utility Trailer", template_key: "utility_trailer" }]))
    );
    expect(state.summary).toMatchObject({ created: 1, pagesCreated: 0 });
    expect(state.summary?.rowErrors).toEqual([
      { row: 1, assetCode: "T-2", message: "The asset was created, but its equipment page could not be added." },
    ]);
  });

  it("CHANGED IN E4B: reports QR coverage running out instead of swallowing it", async () => {
    fakeClient({ qrError: { code: "23514" } });
    const state = await importAssets(
      EMPTY,
      form(csv([{ asset_code: "T-3", asset_name: "Trailer 3", category: "Utility Trailer", create_qr_link: "true" }]))
    );
    expect(state.summary).toMatchObject({ created: 1, qrCreated: 0 });
    expect(state.summary?.rowErrors[0]?.message).toBe(
      "The asset was created without a QR link: your plan's QR coverage is used up."
    );
  });

  it("CHANGED IN E4B: a page is only ever inserted for the new asset, never upserted over another", async () => {
    const calls = fakeClient();
    await importAssets(
      EMPTY,
      form(csv([{ asset_code: "T-4", asset_name: "Trailer 4", category: "Utility Trailer", template_key: "utility_trailer" }]))
    );
    expect(calls.pages.map((p) => p.method)).toEqual(["insert"]);
  });

  it("CHANGED IN E4B: uses the organization's custom return template for the category, as createAsset does", async () => {
    const calls = fakeClient();
    getOrgCategoryDefaults.mockResolvedValue([
      {
        id: "d1",
        category_value: "Utility Trailer",
        normalized_category_value: "utility trailer",
        return_template_key: null,
        return_template_id: CUSTOM_TEMPLATE,
        updated_at: "2026-12-01T00:00:00Z",
      },
    ]);
    const state = await importAssets(
      EMPTY,
      form(csv([{ asset_code: "T-5", asset_name: "Trailer 5", category: "Utility Trailer" }]))
    );
    expect(state.summary?.created).toBe(1);
    expect(calls.assets[0]).toMatchObject({ return_inspection_template_id: CUSTOM_TEMPLATE, return_inspection_template_key: null });
  });

  it("CHANGED IN E4B: one duplicate key for codes: case, spacing and Unicode form", async () => {
    fakeClient();
    const state = await importAssets(
      EMPTY,
      form(
        csv([
          { asset_code: "EX 17", asset_name: "Excavator A", category: "Mini Excavator" },
          { asset_code: "ex  17", asset_name: "Excavator B", category: "Mini Excavator" },
        ])
      )
    );
    expect(state.summary?.created).toBe(1);
  });
});
