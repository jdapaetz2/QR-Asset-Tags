import { describe, expect, it } from "vitest";

import { buildCategoryDefaultTargetLookup } from "@/lib/inspections/category-defaults";
import { IMPORT_COLUMNS, parseImportRows } from "@/lib/onboarding/import";
import {
  assetRowValues,
  isValidImportRow,
  pageRowValues,
  returnTemplateAssignment,
} from "@/lib/onboarding/import-plan";
import { EQUIPMENT_TEMPLATES } from "@/lib/onboarding/templates";

const ORG = "11111111-1111-4111-8111-111111111111";
const ASSET = "22222222-2222-4222-8222-222222222222";
const CUSTOM = "77777777-7777-4777-8777-777777777777";

function rowsOf(cells: Partial<Record<(typeof IMPORT_COLUMNS)[number], string>>) {
  const header = IMPORT_COLUMNS.join(",");
  const line = IMPORT_COLUMNS.map((c) => cells[c] ?? "").join(",");
  return parseImportRows(`${header}\n${line}\n`).rows.filter(isValidImportRow);
}

describe("assetRowValues", () => {
  const [row] = rowsOf({ asset_code: "00101", asset_name: "Trailer", category: "Utility Trailer", publish_asset: "true" });
  const assignment = returnTemplateAssignment(row, {});

  it("takes the organization from the caller and keeps the code exactly", () => {
    const values = assetRowValues(row, ORG, assignment, { forceDraft: false });
    expect(values).toMatchObject({ organization_id: ORG, asset_code: "00101", public_status: "public" });
  });

  it("forceDraft keeps the asset private whatever the row asks", () => {
    expect(assetRowValues(row, ORG, assignment, { forceDraft: true }).public_status).toBe("private");
  });
});

describe("pageRowValues", () => {
  const template = EQUIPMENT_TEMPLATES[Object.keys(EQUIPMENT_TEMPLATES)[0] as keyof typeof EQUIPMENT_TEMPLATES];

  it("publishes only when asked and never under forceDraft", () => {
    expect(pageRowValues(template, ASSET, ORG, true, { forceDraft: false }).is_published).toBe(true);
    expect(pageRowValues(template, ASSET, ORG, true, { forceDraft: true }).is_published).toBe(false);
    expect(pageRowValues(template, ASSET, ORG, false, { forceDraft: false })).toMatchObject({ asset_id: ASSET, organization_id: ORG, is_published: false });
  });
});

describe("returnTemplateAssignment", () => {
  const targets = buildCategoryDefaultTargetLookup([
    { id: "d1", category_value: "Utility Trailer", normalized_category_value: "utility trailer", return_template_key: null, return_template_id: CUSTOM, updated_at: "2026-12-01T00:00:00Z" },
  ] as never);

  it("an organization's custom default wins over a suggestion", () => {
    const [row] = rowsOf({ asset_code: "T-1", asset_name: "Trailer", category: "Utility Trailer" });
    expect(returnTemplateAssignment(row, targets)).toEqual({ return_inspection_template_id: CUSTOM, return_inspection_template_key: null, generic: false });
  });

  it("an explicit key in the row wins over everything", () => {
    const [row] = rowsOf({ asset_code: "T-2", asset_name: "Trailer", category: "Utility Trailer", return_inspection_template_key: "generic" });
    expect(returnTemplateAssignment(row, targets)).toMatchObject({ return_inspection_template_id: null, return_inspection_template_key: "generic" });
  });

  it("an unknown category ends on Generic, flagged for the dashboard's confirmation", () => {
    const [row] = rowsOf({ asset_code: "W-1", asset_name: "Widget", category: "Widget" });
    expect(returnTemplateAssignment(row, targets)).toMatchObject({ return_inspection_template_key: "generic", generic: true });
  });
});
