import { beforeEach, describe, expect, it, vi } from "vitest";

// Mulemark edits a machine's page on the customer's instruction (lib/owner/page-edit-actions.ts): the owner check comes
// first, then the instruction, then this organization's machine (never another's, never the showcase), then the shared
// core and one activity_log line with the owner as actor.

const { requireRole, createClient, launchHeld, redirect, revalidatePath } = vi.hoisted(() => ({
  requireRole: vi.fn(),
  createClient: vi.fn(),
  launchHeld: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ requireRole }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/launch/queries", () => ({ launchHeld }));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("next/cache", () => ({ revalidatePath }));

import {
  ownerAddDocument,
  ownerPrepareCoverUpload,
  ownerPrepareDocumentUpload,
  ownerRemoveDocument,
  ownerSaveDocument,
  ownerSavePageText,
  ownerSavePhoto,
} from "./page-edit-actions";
import { MACHINE_NOT_FOUND, NOTHING_CHANGED, OWNER_PAGE_EDIT_ACTION, SHOWCASE_REFUSAL } from "./page-edit";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER = "44444444-4444-4444-8444-444444444444";
const ASSET = "22222222-2222-4222-8222-222222222222";
const DOC = "33333333-3333-4333-8333-333333333333";
const OWNER = { id: "55555555-5555-4555-8555-555555555555", name: "Josh at Mulemark", role: "platform_owner", organization_id: null };
const EDIT = `REDIRECT:/owner/organizations/${ORG}/assets/${ASSET}/edit`;

type Row = Record<string, unknown>;
type State = {
  org: Row;
  asset: Row;
  page: Row | null;
  doc: Row | null;
  insertError?: { message: string } | null;
};

const baseState = (): State => ({
  org: { id: ORG, name: "Synthetic Rentals", plan_key: "pilot", status: "active" },
  asset: {
    id: ASSET,
    organization_id: ORG,
    asset_code: "TG 5762",
    asset_name: "Tandem trailer",
    category: "Trailer",
    cover_image_url: "https://example.com/old.jpg",
    public_status: "private",
    archived_at: null,
    return_inspection_template_key: "trailer",
    return_inspection_template_id: null,
  },
  page: { headline: "Read this first", quick_start_text: "Hitch it.", safety_notes: null },
  doc: { id: DOC, title: "Operator manual", document_type: "manual", visibility: "public", link_status: "unknown", url: "https://example.com/m.pdf", storage_path: null, content_revision_id: null },
});

/**
 * A small table-aware fake of the owner's own client. A filtered read returns the row only when every `eq` filter
 * matches it, so an organization filter that names another organization reads nothing (as the database would).
 */
function fakeClient(state: State) {
  const writes = { upserts: [] as Row[], updates: [] as { table: string; values: Row }[], inserts: [] as { table: string; row: Row }[], deletes: [] as string[] };
  const rowFor = (table: string): Row | null =>
    table === "organizations" ? state.org : table === "assets" ? state.asset : table === "equipment_pages" ? state.page : table === "documents" ? state.doc : null;
  const matches = (row: Row | null, filters: [string, unknown][]) => {
    if (!row) return null;
    for (const [col, value] of filters) {
      const actual = col === "asset_id" ? (row.asset_id ?? ASSET) : col === "organization_id" && !("organization_id" in row) ? ORG : row[col];
      if (actual !== value) return null;
    }
    return row;
  };
  const from = (table: string) => {
    const filters: [string, unknown][] = [];
    let mode: "read" | "update" | "delete" = "read";
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (col: string, value: unknown) => {
        filters.push([col, value]);
        return q;
      },
      is: () => q,
      order: () => q,
      limit: () => q,
      maybeSingle: async () => {
        if (mode === "update") return { data: matches(rowFor(table), filters) ? { id: ASSET, asset_id: ASSET } : null, error: null };
        return { data: matches(rowFor(table), filters), error: null };
      },
      update: (values: Row) => {
        mode = "update";
        writes.updates.push({ table, values });
        return q;
      },
      delete: () => {
        mode = "delete";
        return {
          eq: () => ({
            select: async () => {
              writes.deletes.push(table);
              return { data: [{ id: DOC }], error: null };
            },
          }),
        };
      },
      upsert: async (row: Row) => {
        writes.upserts.push(row);
        return { error: null };
      },
      insert: async (row: Row) => {
        writes.inserts.push({ table, row });
        return { error: table === "activity_log" ? (state.insertError ?? null) : null };
      },
    };
    return q;
  };
  const storageApi = {
    createSignedUploadUrl: vi.fn(async (path: string) => ({ data: { signedUrl: `https://storage.test/sign/${path}?token=t` }, error: null })),
    remove: vi.fn(async (paths: string[]) => ({ data: paths.map((name) => ({ name })), error: null })),
    getPublicUrl: vi.fn((path: string) => ({ data: { publicUrl: `https://storage.test/public/${path}` } })),
  };
  const client = { from: vi.fn(from), storage: { from: vi.fn(() => storageApi) } };
  createClient.mockResolvedValue(client);
  return { writes, client, storageApi };
}

const INSTRUCTION = { person: "Dana Smith", person_title: "Owner", channel: "email", at: "2026-12-11", reference: "Re: the trailer page" };

function form(fields: Record<string, string>, instruction: Record<string, string> | null = INSTRUCTION): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ ...(instruction ?? {}), ...fields })) fd.set(k, v);
  return fd;
}

const pageForm = (over: Record<string, string> = {}) =>
  form({ headline: "Read this first", quick_start_text: "Hitch it.", safety_notes: "", ...over });

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(OWNER);
  launchHeld.mockResolvedValue(true);
});

describe("who may edit", () => {
  const declared = { size: 10, type: "image/png" };
  const actions: [string, () => Promise<unknown>][] = [
    ["page text", () => ownerSavePageText(ORG, ASSET, {}, pageForm({ quick_start_text: "New" }))],
    ["photo", () => ownerSavePhoto(ORG, ASSET, {}, form({ cover_image_url: "" }))],
    ["add a document", () => ownerAddDocument(ORG, ASSET, {}, form({ title: "M", document_type: "manual", visibility: "public", url: "https://example.com/x.pdf" }))],
    ["change a document", () => ownerSaveDocument(ORG, ASSET, DOC, {}, form({ title: "M", document_type: "manual", visibility: "private" }))],
    ["remove a document", () => ownerRemoveDocument(ORG, ASSET, DOC, {}, form({}))],
    ["a photo upload", () => ownerPrepareCoverUpload(ORG, ASSET, declared)],
    ["a document upload", () => ownerPrepareDocumentUpload(ORG, ASSET, { size: 10, type: "application/pdf" })],
  ];

  it.each(actions)("%s: anyone but the platform owner is sent away before anything is read", async (_name, run) => {
    fakeClient(baseState());
    requireRole.mockImplementation(async () => {
      throw new Error("REDIRECT:/dashboard");
    });
    await expect(run()).rejects.toThrow("REDIRECT:/dashboard");
    expect(requireRole).toHaveBeenCalledWith("platform_owner");
    expect(createClient).not.toHaveBeenCalled();
  });

  it.each(actions)("%s: another organization's machine is not found and nothing is written", async (_name, run) => {
    const state = baseState();
    state.asset.organization_id = OTHER;
    const { writes, storageApi } = fakeClient(state);
    const result = (await run()) as { error?: string; ok?: boolean };
    expect(result.error).toBe(MACHINE_NOT_FOUND);
    expect(writes).toEqual({ upserts: [], updates: [], inserts: [], deletes: [] });
    expect(storageApi.createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it.each(actions)("%s: the showcase organization is refused", async (_name, run) => {
    const state = baseState();
    state.org.plan_key = "demo";
    const { writes, storageApi } = fakeClient(state);
    expect(((await run()) as { error?: string }).error).toBe(SHOWCASE_REFUSAL);
    expect(writes).toEqual({ upserts: [], updates: [], inserts: [], deletes: [] });
    expect(storageApi.createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it("a save without the customer's instruction is refused before anything is read", async () => {
    fakeClient(baseState());
    expect(await ownerSavePageText(ORG, ASSET, {}, form({ quick_start_text: "New" }, { channel: "email", at: "2026-12-11" }))).toEqual({
      error: "Enter who at the customer gave the instruction, and their title.",
    });
    expect(await ownerRemoveDocument(ORG, ASSET, DOC, {}, form({}, { person: "Dana", person_title: "Owner", at: "2026-12-11" }))).toEqual({
      error: "Choose how the customer gave the instruction.",
    });
    expect(createClient).not.toHaveBeenCalled();
  });

  it("an invalid id is not found", async () => {
    fakeClient(baseState());
    expect(await ownerSavePageText("not-a-uuid", ASSET, {}, pageForm())).toEqual({ error: MACHINE_NOT_FOUND });
    expect(await ownerSavePageText(ORG, "not-a-uuid", {}, pageForm())).toEqual({ error: MACHINE_NOT_FOUND });
  });
});

describe("page text", () => {
  it("saves the text without touching the published flag, then records what changed and who asked", async () => {
    const { writes } = fakeClient(baseState());
    await expect(ownerSavePageText(ORG, ASSET, {}, pageForm({ quick_start_text: "Hitch it, then check the lights." }))).rejects.toThrow(
      `${EDIT}?done=text`
    );
    expect(writes.upserts).toHaveLength(1);
    expect(writes.upserts[0]).toMatchObject({ asset_id: ASSET, organization_id: ORG, quick_start_text: "Hitch it, then check the lights." });
    expect(writes.upserts[0]).not.toHaveProperty("is_published");
    expect(writes.inserts).toEqual([
      {
        table: "activity_log",
        row: {
          organization_id: ORG,
          actor_user_id: OWNER.id,
          action: OWNER_PAGE_EDIT_ACTION,
          entity_type: "asset",
          entity_id: ASSET,
          metadata_json: {
            change: "text",
            summary: "Page text: Quick start",
            details: { sections: ["Quick start"] },
            asset_code: "TG 5762",
            instruction: { channel: "email", at: "2026-12-11", reference: "Re: the trailer page", person: "Dana Smith", title: "Owner" },
            recorded_by: OWNER.name,
          },
        },
      },
    ]);
  });

  it("refuses a save that changes nothing, and records nothing", async () => {
    const { writes } = fakeClient(baseState());
    expect(await ownerSavePageText(ORG, ASSET, {}, pageForm())).toEqual({ error: NOTHING_CHANGED });
    expect(writes.upserts).toEqual([]);
    expect(writes.inserts).toEqual([]);
  });

  it("says so when the change is saved but its record can't be written", async () => {
    const state = baseState();
    state.insertError = { message: "denied" };
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    fakeClient(state);
    const result = await ownerSavePageText(ORG, ASSET, {}, pageForm({ quick_start_text: "New" }));
    expect(result.error).toBe("The change is saved, but its record wasn't written. Note it in the customer's file: Page text: Quick start.");
    const logged = error.mock.calls[0].join(" ");
    expect(logged).toContain("owner_edit_unrecorded");
    expect(logged).not.toContain("Dana");
    error.mockRestore();
  });
});

describe("photo and return checklist", () => {
  it("changes the photo and keeps the checklist unless it was changed on the form", async () => {
    const { writes } = fakeClient(baseState());
    await expect(
      ownerSavePhoto(ORG, ASSET, {}, form({ cover_image_url: "https://example.com/new.jpg", return_inspection_template_key: "generic" }))
    ).rejects.toThrow(`${EDIT}?done=photo`);
    expect(writes.updates).toEqual([
      {
        table: "assets",
        values: { cover_image_url: "https://example.com/new.jpg", return_inspection_template_key: "trailer", return_inspection_template_id: null },
      },
    ]);
    expect(writes.inserts[0].row.metadata_json).toMatchObject({ change: "photo", summary: "Photo replaced" });
  });

  it("changes the checklist when it was changed on the form, and names it", async () => {
    const { writes } = fakeClient(baseState());
    await expect(
      ownerSavePhoto(
        ORG,
        ASSET,
        {},
        form({ cover_image_url: "https://example.com/old.jpg", checklist_changed: "1", return_inspection_template_key: "generic" })
      )
    ).rejects.toThrow(`${EDIT}?done=photo`);
    expect(writes.updates[0].values).toMatchObject({ return_inspection_template_key: "generic", return_inspection_template_id: null });
    expect((writes.inserts[0].row.metadata_json as { summary: string }).summary).toMatch(/^Return checklist: /);
  });

  it("refuses a save that changes nothing", async () => {
    const { writes } = fakeClient(baseState());
    expect(await ownerSavePhoto(ORG, ASSET, {}, form({ cover_image_url: "https://example.com/old.jpg" }))).toEqual({ error: NOTHING_CHANGED });
    expect(writes.updates).toEqual([]);
  });
});

describe("documents", () => {
  it("makes a manual staff-only and records the change", async () => {
    const { writes } = fakeClient(baseState());
    await expect(
      ownerSaveDocument(ORG, ASSET, DOC, {}, form({ title: "Operator manual", document_type: "manual", visibility: "private" }))
    ).rejects.toThrow(`${EDIT}?done=document_edited`);
    expect(writes.updates).toEqual([{ table: "documents", values: { title: "Operator manual", document_type: "manual", visibility: "private" } }]);
    expect(writes.inserts[0].row.metadata_json).toMatchObject({
      change: "document_edited",
      summary: '"Operator manual": public → staff only',
      details: { document_id: DOC },
    });
  });

  it("adds a link and records it", async () => {
    const { writes } = fakeClient(baseState());
    await expect(
      ownerAddDocument(ORG, ASSET, {}, form({ title: "Parts list", document_type: "manual", visibility: "public", url: "https://example.com/parts.pdf" }))
    ).rejects.toThrow(`${EDIT}?done=document_added`);
    expect(writes.inserts.map((i) => i.table)).toEqual(["documents", "activity_log"]);
    expect(writes.inserts[0].row).toMatchObject({ organization_id: ORG, asset_id: ASSET, url: "https://example.com/parts.pdf" });
    expect((writes.inserts[1].row.metadata_json as { summary: string }).summary).toBe('Added "Parts list" (Manual, a link, public)');
  });

  it("removes a document and records it", async () => {
    const { writes } = fakeClient(baseState());
    await expect(ownerRemoveDocument(ORG, ASSET, DOC, {}, form({}))).rejects.toThrow(`${EDIT}?done=document_removed`);
    expect(writes.deletes).toEqual(["documents"]);
    expect((writes.inserts[0].row.metadata_json as { summary: string }).summary).toBe('Removed "Operator manual"');
  });
});
