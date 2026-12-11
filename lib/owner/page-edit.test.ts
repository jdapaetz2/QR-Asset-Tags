import { describe, expect, it } from "vitest";

import {
  afterSaveNotice,
  documentAddedSummary,
  documentChanges,
  machineState,
  machineStateLabel,
  pageTextChanges,
  photoChange,
  readPageEditRecord,
} from "./page-edit";

const page = (over: Record<string, string | null> = {}) => ({
  headline: "Read this first",
  quick_start_text: "Hitch it.",
  safety_notes: null,
  fuel_power_notes: null,
  return_notes: null,
  troubleshooting_notes: null,
  emergency_notes: null,
  is_published: false,
  ...over,
});

describe("the machine's state", () => {
  it("archived, then held, then live or draft", () => {
    expect(machineState({ archived_at: "2026-12-01T00:00:00Z", public_status: "public", held: true })).toBe("archived");
    expect(machineState({ archived_at: null, public_status: "private", held: true })).toBe("held");
    expect(machineState({ archived_at: null, public_status: "public", held: false })).toBe("live");
    expect(machineState({ archived_at: null, public_status: "private", held: false })).toBe("draft");
    expect(machineStateLabel("held")).toBe("Held");
  });

  it("says what a save does in each state (the launch rules)", () => {
    expect(afterSaveNotice("held")).toMatch(/review page shows this machine as changed/);
    expect(afterSaveNotice("held")).toMatch(/run launch/);
    expect(afterSaveNotice("held")).toMatch(/leaves this machine out of its release/);
    expect(afterSaveNotice("live")).toBe("Live: renters see the change as soon as you save.");
    expect(afterSaveNotice("draft")).toMatch(/draft only/);
  });
});

describe("what a save changed", () => {
  it("lists the changed sections by label, in the editor's order; empty and missing text are the same", () => {
    const before = { headline: "Read this first", quick_start_text: "Hitch it.", safety_notes: "" };
    expect(pageTextChanges(before, page())).toEqual([]);
    expect(pageTextChanges(before, page({ safety_notes: "Chock the wheels.", headline: "New" }))).toEqual(["Headline", "Safety notes"]);
    expect(pageTextChanges(null, page())).toEqual(["Headline", "Quick start"]);
  });

  it("names a photo added, replaced or removed", () => {
    expect(photoChange(null, "https://x/a.jpg")).toBe("Photo added");
    expect(photoChange("https://x/a.jpg", "https://x/b.jpg")).toBe("Photo replaced");
    expect(photoChange("https://x/a.jpg", null)).toBe("Photo removed");
    expect(photoChange("https://x/a.jpg", "https://x/a.jpg")).toBeNull();
  });

  it("names each document change, and who sees it in plain words", () => {
    const before = { title: "Manual", document_type: "manual", visibility: "public", url: "https://x/m.pdf" };
    expect(documentChanges(before, { ...before })).toEqual([]);
    expect(documentChanges(before, { ...before, visibility: "private" })).toEqual(["public → staff only"]);
    expect(documentChanges(before, { ...before, title: "Operator manual", url: "https://x/m2.pdf" })).toEqual([
      'title "Manual" → "Operator manual"',
      "new link address",
    ]);
    expect(documentAddedSummary({ ...before, kind: "file" })).toBe('Added "Manual" (Manual, a file, public)');
  });
});

describe("the record read back", () => {
  it("reads the editor's lines and ignores anything else", () => {
    const row = {
      created_at: "2026-12-11T18:00:00Z",
      metadata_json: {
        change: "text",
        summary: "Page text: Quick start",
        recorded_by: "Josh",
        instruction: { person: "Dana Smith", title: "Owner", channel: "email", at: "2026-12-11", stray: 1 },
      },
    };
    expect(readPageEditRecord(row)).toEqual({
      created_at: "2026-12-11T18:00:00Z",
      change: "text",
      summary: "Page text: Quick start",
      recorded_by: "Josh",
      instruction: { channel: "email", at: "2026-12-11", reference: undefined, person: "Dana Smith", title: "Owner" },
    });
    expect(readPageEditRecord({ created_at: "x", metadata_json: { run: 1 } })).toBeNull();
    expect(readPageEditRecord({ created_at: "x", metadata_json: null })).toBeNull();
  });
});
