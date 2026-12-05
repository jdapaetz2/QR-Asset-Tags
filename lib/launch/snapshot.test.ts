import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  LAUNCH_MACHINE_FIELDS,
  LAUNCH_OPERATIONAL_FIELDS,
  LAUNCH_ORG_FIELDS,
  LAUNCH_PAGE_FIELDS,
  snapshotPreviewDocuments,
  snapshotPreviewFields,
  warningText,
  type LaunchSnapshot,
} from "./snapshot";

// The launch snapshot must hold exactly what renters see. These checks keep its field lists equal to the scan page's
// own selects (lib/public/resolve.ts, lib/public/documents-server.ts) and to the migration's SQL (0044), so a field
// added to the public page cannot be missed by the approval.

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const RESOLVE = read("lib/public/resolve.ts");
const DOCUMENTS = read("lib/public/documents-server.ts");
const MIGRATION = read("supabase/migrations/0044_launch_approval.sql");

/** The column list of the `.from(<table>).select("…")` call in a source file. */
function selectColumns(source: string, table: string): string[] {
  const m = new RegExp(`\\.from\\("${table}"\\)\\s*\\.select\\(\\s*"([^"]+)"`).exec(source);
  if (!m) throw new Error(`no select on ${table}`);
  return m[1].split(",").map((c) => c.trim());
}

/** The body of a SQL function in the migration. */
function sqlFunction(name: string): string {
  const start = MIGRATION.indexOf(`create or replace function public.${name}(`);
  if (start < 0) throw new Error(`no function ${name}`);
  const end = MIGRATION.indexOf("$$;", start);
  return MIGRATION.slice(start, end);
}

/** The keys of the LAST `'<key>', jsonb_build_object(…)` in a SQL body (the function's full return value). */
function sqlObjectKeys(body: string, key: string): string[] {
  const start = body.lastIndexOf(`'${key}', jsonb_build_object(`);
  if (start < 0) throw new Error(`no object '${key}'`);
  let depth = 0;
  let i = body.indexOf("(", start);
  const open = i;
  for (; i < body.length; i++) {
    if (body[i] === "(") depth++;
    else if (body[i] === ")" && --depth === 0) break;
  }
  const inner = body.slice(open + 1, i);
  return [...inner.matchAll(/'([a-z_]+)',\s/g)].map((m) => m[1]);
}

describe("launch snapshot field lists", () => {
  it("machine fields: what the scan page reads, minus operational state", () => {
    expect([...LAUNCH_MACHINE_FIELDS, ...LAUNCH_OPERATIONAL_FIELDS].sort()).toEqual(selectColumns(RESOLVE, "assets").sort());
  });

  it("page fields: what the scan page reads", () => {
    expect([...LAUNCH_PAGE_FIELDS].sort()).toEqual(selectColumns(RESOLVE, "equipment_pages").sort());
  });

  it("organization fields: what the scan page reads", () => {
    expect([...LAUNCH_ORG_FIELDS].sort()).toEqual(selectColumns(RESOLVE, "organizations").sort());
  });

  it("the SQL snapshot builds every machine and page field, and the documents the Manual button reads", () => {
    const body = sqlFunction("launch_asset_snapshot");
    const machine = sqlObjectKeys(body, "machine");
    for (const f of LAUNCH_MACHINE_FIELDS) expect(machine, `machine.${f}`).toContain(f);
    expect(machine).toContain("archived");
    for (const f of LAUNCH_OPERATIONAL_FIELDS) expect(machine, `operational ${f} must stay out`).not.toContain(f);

    const pageStart = body.indexOf("v_page := jsonb_build_object(");
    const pageKeys = [...body.slice(pageStart, body.indexOf(");", pageStart)).matchAll(/'([a-z_]+)',\s/g)].map((m) => m[1]);
    expect(pageKeys.filter((k) => k !== "exists").sort()).toEqual([...LAUNCH_PAGE_FIELDS].sort());

    // Every document column the scan page selects is in the snapshot (storage_path as the bound object, `stored`).
    const docStart = body.indexOf("jsonb_build_object(\n        'id', d.id,");
    expect(docStart).toBeGreaterThan(0);
    const docBlock = body.slice(docStart, body.indexOf("'library'", docStart));
    for (const column of selectColumns(DOCUMENTS, "documents")) {
      if (column === "storage_path") expect(docBlock).toContain("d.storage_path");
      else expect(docBlock, `documents.${column}`).toContain(`'${column}', d.${column}`);
    }
  });

  it("the SQL organization snapshot holds every organization field", () => {
    const body = sqlFunction("launch_org_snapshot");
    for (const f of LAUNCH_ORG_FIELDS) expect(body, `org.${f}`).toContain(`'${f}', o.${f}`);
  });

  it("the functions that hash run in UTC, so a timestamp hashes the same on every server", () => {
    for (const fn of ["launch_asset_snapshot", "launch_org_snapshot", "launch_version_hash", "launch_prepare", "launch_approve", "launch_status", "launch_release_asset"]) {
      expect(sqlFunction(fn), fn).toContain("set timezone to 'UTC'");
    }
  });
});

const SNAPSHOT: LaunchSnapshot = {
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
  },
  page: { exists: true, headline: "Big Tex 35SA", quick_start_text: "Hitch it.", safety_notes: null, fuel_power_notes: null, return_notes: null, troubleshooting_notes: null, emergency_notes: null },
  documents: [
    {
      id: "d1",
      title: "Owner's manual",
      document_type: "manual",
      link_status: null,
      created_at: "2026-12-01T00:00:00+00:00",
      url: null,
      stored: null,
      library: {
        revision_id: "r1",
        review_status: "approved",
        delivery: "hosted",
        source_url: null,
        redistribution: "public-host",
        edition: "2024",
        language: "en",
        version_label: null,
        attribution: "Big Tex Trailers",
        rights_status: "licensed",
        license_url: null,
        file: { id: "f1", sha256: "0".repeat(64), status: "active", content_type: "application/pdf", byte_size: 2_400_000, object: { bucket: "content-library", name: "x.pdf" } },
        served: true,
      },
    },
    { id: "d2", title: "Spec sheet", document_type: "spec_sheet", link_status: "broken", created_at: "2026-12-02T00:00:00+00:00", url: "https://example.com/spec.pdf", stored: null, library: null },
  ],
  cover: { kind: "none" },
  return_template: null,
  tag: "new",
  problems: [],
  warnings: ["no_photo", "document_link_broken:d2"],
};

describe("snapshot helpers", () => {
  it("warnings read in plain words, with the document's title when known", () => {
    const titles = new Map([["d2", "Spec sheet"]]);
    expect(warningText("no_photo")).toBe("No photo yet.");
    expect(warningText("document_link_broken:d2", titles)).toBe('"Spec sheet" has a link that did not open when it was last checked.');
    expect(warningText("document_not_shown:zz", titles)).toBe("A document is not shown to renters yet: Mulemark is still reviewing it.");
    expect(warningText("photo_external")).toMatch(/linked from another website/);
    expect(warningText("return_template_not_published")).toMatch(/standard one/);
    expect(warningText("brand_new_code")).toBe("Something on this page needs a second look.");
  });

  it("the preview fields come from the stored page; a missing page previews empty", () => {
    expect(snapshotPreviewFields(SNAPSHOT)).toMatchObject({ headline: "Big Tex 35SA", quick_start_text: "Hitch it.", safety_notes: "" });
    expect(Object.values(snapshotPreviewFields({ ...SNAPSHOT, page: { exists: false } })).every((v) => v === "")).toBe(true);
  });

  it("the preview documents are inert: no file is signed, a library file shows its facts", () => {
    const docs = snapshotPreviewDocuments(SNAPSHOT);
    expect(docs.map((d) => d.title)).toEqual(expect.arrayContaining(["Owner's manual", "Spec sheet"]));
    expect(JSON.stringify(docs)).not.toMatch(/token=|signature|X-Amz/i);
    expect(JSON.stringify(docs)).toContain("PDF, 2.3 MB");
  });
});
