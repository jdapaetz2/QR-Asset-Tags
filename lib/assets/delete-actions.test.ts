import { beforeEach, describe, expect, it, vi } from "vitest";

// Permanent asset delete (lib/assets/delete-actions.ts): Administrators only, only before the asset has any history,
// row first and the managed cover after. The database enforces the same history rule (migration 0046).

const { requireCustomerAdmin, createClient, redirect } = vi.hoisted(() => ({
  requireCustomerAdmin: vi.fn(),
  createClient: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));

vi.mock("@/lib/auth/session", () => ({ requireCustomerAdmin }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("next/navigation", () => ({ redirect }));

import { deleteAsset } from "@/lib/assets/delete-actions";

const ORG = "11111111-1111-4111-8111-111111111111";
const ASSET = "22222222-2222-4222-8222-222222222222";
const OTHER = "44444444-4444-4444-8444-444444444444";
const OLD_COVER = `org/${ORG}/asset/${ASSET}/cover/55555555-5555-4555-8555-555555555555.png`;
const publicUrl = (path: string) => `http://127.0.0.1:54321/storage/v1/object/public/public-assets/${path}`;
const CAN_T = { error: "This asset can't be deleted. Archive it instead to keep its history." };

function deleteClient(
  opts: {
    asset?: { id: string; organization_id: string; cover_image_url: string | null } | null;
    counts?: Record<string, number | "error">;
    deleteResult?: { data: unknown; error: { message: string; code?: string } | null };
    removeResult?: { data: unknown; error: { message: string } | null };
  } = {}
) {
  const order: string[] = [];
  const asset =
    opts.asset === undefined ? { id: ASSET, organization_id: ORG, cover_image_url: publicUrl(OLD_COVER) } : opts.asset;
  const storageApi = {
    remove: vi.fn(async (paths: string[]) => {
      order.push("object");
      return opts.removeResult ?? { data: paths.map((name) => ({ name })), error: null };
    }),
  };
  const readFilters: unknown[][] = [];
  const deleteFilters: unknown[][] = [];
  const assets = {
    select: vi.fn(() => assets),
    eq: vi.fn((...args: unknown[]) => {
      readFilters.push(args);
      return assets;
    }),
    maybeSingle: vi.fn(async () => ({ data: asset, error: null })),
    delete: vi.fn(() => {
      const chain = {
        eq: vi.fn((...args: unknown[]) => {
          deleteFilters.push(args);
          return chain;
        }),
        select: vi.fn(async () => {
          order.push("row");
          return opts.deleteResult ?? { data: [{ id: ASSET }], error: null };
        }),
      };
      return chain;
    }),
  };
  const counted: string[] = [];
  const dependents = (table: string) => ({
    select: vi.fn(() => ({
      eq: vi.fn(async () => {
        counted.push(table);
        const n = opts.counts?.[table] ?? 0;
        return n === "error" ? { count: null, error: { message: "boom" } } : { count: n, error: null };
      }),
    })),
  });
  createClient.mockResolvedValue({
    from: vi.fn((table: string) => (table === "assets" ? assets : dependents(table))),
    storage: { from: vi.fn(() => storageApi) },
  });
  return { order, storageApi, assets, counted, readFilters, deleteFilters };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireCustomerAdmin.mockResolvedValue({ orgId: ORG, profile: { role: "customer_admin", organization_id: ORG } });
});

describe("deleteAsset", () => {
  it("deletes the asset row, then its managed cover object", async () => {
    const { order, storageApi } = deleteClient();
    await expect(deleteAsset(ASSET, undefined, {}, new FormData())).rejects.toThrow("REDIRECT:/dashboard/assets");
    expect(order).toEqual(["row", "object"]);
    expect(storageApi.remove).toHaveBeenCalledWith([OLD_COVER]);
  });

  it("is for Administrators only: staff are sent away before anything is read", async () => {
    requireCustomerAdmin.mockImplementation(async () => redirect("/dashboard"));
    deleteClient();
    await expect(deleteAsset(ASSET, undefined, {}, new FormData())).rejects.toThrow("REDIRECT:/dashboard");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("scopes the read and the delete to the caller's organization", async () => {
    const { readFilters, deleteFilters } = deleteClient();
    await expect(deleteAsset(ASSET, undefined, {}, new FormData())).rejects.toThrow("REDIRECT:");
    expect(readFilters).toContainEqual(["organization_id", ORG]);
    expect(deleteFilters).toEqual([
      ["id", ASSET],
      ["organization_id", ORG],
    ]);
  });

  it("counts every kind of history before deleting", async () => {
    const { counted } = deleteClient();
    await expect(deleteAsset(ASSET, undefined, {}, new FormData())).rejects.toThrow("REDIRECT:");
    expect([...counted].sort()).toEqual([
      "asset_acknowledgements",
      "asset_rental_sessions",
      "documents",
      "equipment_pages",
      "form_submissions",
      "qr_links",
      "scan_events",
      "tag_request_assets",
    ]);
  });

  it.each([
    ["qr_links", "QR links"],
    ["scan_events", "scan history"],
    ["form_submissions", "submissions"],
    ["asset_acknowledgements", "renter acknowledgements"],
    ["asset_rental_sessions", "rental history"],
    ["tag_request_assets", "tag requests"],
    ["documents", "documents"],
    ["equipment_pages", "an equipment page"],
  ])("does not delete an asset with rows in %s", async (table, phrase) => {
    const { assets, storageApi } = deleteClient({ counts: { [table]: 1 } });
    expect(await deleteAsset(ASSET, undefined, {}, new FormData())).toEqual({
      error: `This asset has ${phrase}. Archive it instead to keep its history.`,
    });
    expect(assets.delete).not.toHaveBeenCalled();
    expect(storageApi.remove).not.toHaveBeenCalled();
  });

  it("fails closed when a count cannot be read", async () => {
    const { assets } = deleteClient({ counts: { documents: "error" } });
    expect(await deleteAsset(ASSET, undefined, {}, new FormData())).toEqual({
      error: "Could not check this asset's history. Try again.",
    });
    expect(assets.delete).not.toHaveBeenCalled();
  });

  it("refuses an asset the caller cannot see", async () => {
    const { assets } = deleteClient({ asset: null });
    expect(await deleteAsset(OTHER, undefined, {}, new FormData())).toEqual({ error: "Asset not found." });
    expect(assets.delete).not.toHaveBeenCalled();
  });

  it.each([
    ["an external cover URL", "https://cdn.example.com/cover.jpg"],
    ["demo artwork", "/demo-assets/excavator-017.svg"],
    ["another asset's object", publicUrl(`org/${ORG}/asset/${OTHER}/cover/33333333-3333-4333-8333-333333333333.jpg`)],
    ["no cover", null],
  ])("never removes %s", async (_name, cover) => {
    const { storageApi } = deleteClient({ asset: { id: ASSET, organization_id: ORG, cover_image_url: cover } });
    await expect(deleteAsset(ASSET, undefined, {}, new FormData())).rejects.toThrow("REDIRECT:");
    expect(storageApi.remove).not.toHaveBeenCalled();
  });

  it("keeps the cover and reports failure when the delete errors", async () => {
    const { storageApi } = deleteClient({ deleteResult: { data: null, error: { message: "boom" } } });
    expect(await deleteAsset(ASSET, undefined, {}, new FormData())).toEqual({ error: "Could not delete the asset." });
    expect(storageApi.remove).not.toHaveBeenCalled();
  });

  it("says to archive when the database refuses the delete (zero rows) and keeps the cover", async () => {
    const { storageApi } = deleteClient({ deleteResult: { data: [], error: null } });
    expect(await deleteAsset(ASSET, undefined, {}, new FormData())).toEqual(CAN_T);
    expect(storageApi.remove).not.toHaveBeenCalled();
  });

  it("explains a machine still waiting for its launch approval", async () => {
    const { storageApi } = deleteClient({ deleteResult: { data: null, error: { message: "held", code: "MH001" } } });
    expect(await deleteAsset(ASSET, undefined, {}, new FormData())).toEqual({
      error: "This machine is waiting for its launch approval, so it can't be deleted here. Ask Mulemark to remove it.",
    });
    expect(storageApi.remove).not.toHaveBeenCalled();
  });

  it("still succeeds when the cover cannot be removed, logging the orphan without its path", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    deleteClient({ removeResult: { data: [], error: null } });
    await expect(deleteAsset(ASSET, undefined, {}, new FormData())).rejects.toThrow("REDIRECT:");
    const logged = warn.mock.calls.map((call) => call.join(" ")).join("\n");
    expect(logged).toContain("asset_cover_orphaned");
    expect(logged).not.toContain("org/");
    warn.mockRestore();
  });
});
