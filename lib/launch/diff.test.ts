import { describe, expect, it } from "vitest";

import { changedFields, diffVersions, fieldLabel, type DiffItem } from "./diff";
import type { LaunchSnapshot } from "./snapshot";

function snap(over: { machine?: Partial<LaunchSnapshot["machine"]>; page?: LaunchSnapshot["page"]; rest?: Partial<LaunchSnapshot> } = {}): LaunchSnapshot {
  return {
    machine: {
      id: "a1",
      organization_id: "o1",
      archived: false,
      asset_code: "00101",
      asset_name: "Trailer 101",
      category: "Utility trailer",
      make: "Big Tex",
      model: "35SA",
      cover_image_url: null,
      support_phone_override: null,
      support_email_override: null,
      return_inspection_template_key: null,
      return_inspection_template_id: null,
      ...over.machine,
    },
    page: over.page ?? {
      exists: true,
      headline: "Big Tex 35SA",
      quick_start_text: "Hitch it.",
      safety_notes: null,
      fuel_power_notes: null,
      return_notes: null,
      troubleshooting_notes: null,
      emergency_notes: null,
    },
    documents: [],
    cover: { kind: "none" },
    return_template: null,
    tag: "new",
    problems: [],
    warnings: [],
    ...over.rest,
  };
}

const item = (asset_id: string, asset_code: string, snapshot: LaunchSnapshot, snapshot_sha256: string): DiffItem => ({ asset_id, asset_code, snapshot, snapshot_sha256 });

describe("changedFields", () => {
  it("names the renter-visible fields that moved, once each, in plain words", () => {
    const before = snap();
    const after = snap({
      machine: { asset_name: "Trailer 101 (blue)", return_inspection_template_key: "k", return_inspection_template_id: "t" },
      page: { ...(snap().page as Extract<LaunchSnapshot["page"], { exists: true }>), headline: "New headline" },
      rest: { cover: { kind: "external" }, tag: "none" },
    });
    expect(changedFields(before, after)).toEqual(["Name", "Return checklist", "Headline", "Photo", "Tag"]);
  });

  it("a page that appears or disappears is one change, not seven", () => {
    expect(changedFields(snap(), snap({ page: { exists: false } }))).toEqual(["Page"]);
  });

  it("documents and archiving count", () => {
    const docs = snap({ rest: { documents: [{ id: "d", title: "Manual", document_type: "manual", link_status: null, created_at: "2026-12-01", url: "https://x", stored: null, library: null }] } });
    expect(changedFields(snap(), docs)).toEqual(["Documents and manuals"]);
    expect(changedFields(snap(), snap({ machine: { archived: true } }))).toEqual(["Archived"]);
  });

  it("identical snapshots have no changes; unknown fields keep their own name", () => {
    expect(changedFields(snap(), snap())).toEqual([]);
    expect(fieldLabel("something_new")).toBe("something_new");
  });
});

describe("diffVersions", () => {
  it("lists added, removed and changed machines; unchanged ones are left out", () => {
    const previous = [item("a1", "00101", snap(), "h1"), item("a2", "00102", snap(), "h2"), item("a3", "00103", snap(), "h3")];
    const next = [
      item("a1", "00101", snap(), "h1"),
      item("a2", "00102", snap({ machine: { model: "35SA-HD" } }), "h2b"),
      item("a4", "00104", snap(), "h4"),
    ];
    expect(diffVersions(previous, next)).toEqual([
      { asset_id: "a2", asset_code: "00102", change: "changed", fields: ["Model"] },
      { asset_id: "a4", asset_code: "00104", change: "added" },
      { asset_id: "a3", asset_code: "00103", change: "removed" },
    ]);
  });

  it("a hash that moved with no visible field (a stored file replaced) says so", () => {
    expect(diffVersions([item("a1", "00101", snap(), "h1")], [item("a1", "00101", snap(), "h1b")])).toEqual([
      { asset_id: "a1", asset_code: "00101", change: "changed", fields: ["Stored files"] },
    ]);
  });
});
