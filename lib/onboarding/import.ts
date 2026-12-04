/**
 * Pure CSV → import-row parsing and validation for bulk asset import. No I/O.
 * `organization_id` is never accepted from the CSV (ignored + warned); the server
 * action derives it from the signed-in profile. Per-row asset fields reuse
 * `normalizeAssetForm`. The duplicate-against-the-database check happens in the
 * action (on insert); this module flags in-file duplicates and field errors.
 */

import { parseCsv } from "@/lib/csv/parse";
import { normalizeAssetForm, type AssetInput } from "@/lib/assets/validate";
import { csvField } from "@/lib/submissions/csv";
import { isTemplateKey } from "@/lib/onboarding/templates";
import { isReturnTemplateKey } from "@/lib/inspections/templates";
import { resolveReturnTemplateKey, type TemplateSource } from "@/lib/inspections/resolve";
import type { CategoryDefaultLookup } from "@/lib/inspections/category-defaults";
import { assetCodeKey, assetCodeProblem } from "@/lib/onboarding/code-key";

export const IMPORT_COLUMNS = [
  "asset_code",
  "asset_name",
  "category",
  "make",
  "model",
  "serial_number",
  "year",
  "support_phone_override",
  "support_email_override",
  "cover_image_url",
  "template_key",
  "create_qr_link",
  "publish_asset",
  "publish_equipment_page",
  "return_inspection_template_key",
] as const;

export type ImportColumn = (typeof IMPORT_COLUMNS)[number];

export type ImportRowFlags = {
  /** A built-in system key or an organization custom template key (or null). */
  templateKey: string | null;
  createQrLink: boolean;
  publishAsset: boolean;
  publishEquipmentPage: boolean;
  /** Resolved return-inspection template key (always set for valid rows). */
  returnInspectionTemplateKey: string;
  /** How the return template was chosen (drives the preview status). */
  returnInspectionSource: TemplateSource;
};

export type ImportRow = {
  /** 1-based data row number (excludes the header). */
  index: number;
  assetCode: string;
  asset?: AssetInput;
  flags?: ImportRowFlags;
  errors: string[];
  warnings: string[];
};

export type ParsedImport = {
  rows: ImportRow[];
  fileWarnings: string[];
  /** Header columns that were recognized (in file order). */
  headers: string[];
};

const TRUE_VALUES = new Set(["true", "1", "yes", "y"]);
const FALSE_VALUES = new Set(["false", "0", "no", "n", ""]);

/** Parse a CSV boolean cell. Empty → default false. Junk → error. */
export function parseImportBool(
  value: string | undefined,
  field: string
): { value: boolean } | { error: string } {
  const v = (value ?? "").trim().toLowerCase();
  if (TRUE_VALUES.has(v)) return { value: true };
  if (FALSE_VALUES.has(v)) return { value: false };
  return { error: `Invalid ${field} value "${value}" (use true or false).` };
}

export function parseImportRows(
  text: string,
  extraKeys: ReadonlySet<string> = new Set(),
  categoryDefaults: CategoryDefaultLookup = {}
): ParsedImport {
  const table = parseCsv(text);
  const fileWarnings: string[] = [];

  if (table.length === 0) {
    return { rows: [], fileWarnings: ["The file is empty."], headers: [] };
  }

  const rawHeaders = table[0].map((h) => h.trim().toLowerCase());
  if (rawHeaders.includes("organization_id")) {
    fileWarnings.push(
      "The organization_id column is ignored — assets are always imported into your own organization."
    );
  }
  const known = new Set<string>(IMPORT_COLUMNS);
  const headers = rawHeaders.filter((h) => known.has(h));
  const colIndex = (col: ImportColumn) => rawHeaders.indexOf(col);

  if (colIndex("asset_code") === -1 || colIndex("asset_name") === -1) {
    fileWarnings.push(
      "Missing required columns: asset_code and asset_name are both required."
    );
  }

  const seenCodes = new Map<string, number>();
  const rows: ImportRow[] = [];

  for (let r = 1; r < table.length; r++) {
    const cells = table[r];
    // Skip fully blank lines.
    if (cells.every((c) => c.trim() === "")) continue;

    const get = (col: ImportColumn): string | undefined => {
      const idx = colIndex(col);
      return idx === -1 ? undefined : cells[idx];
    };

    const errors: string[] = [];
    const warnings: string[] = [];
    const assetCode = (get("asset_code") ?? "").trim();

    // Asset fields reuse the existing normalizer (code/name required, year, email,
    // cover URL). organization_id is never part of this map.
    const assetResult = normalizeAssetForm({
      asset_code: get("asset_code"),
      asset_name: get("asset_name"),
      category: get("category"),
      make: get("make"),
      model: get("model"),
      serial_number: get("serial_number"),
      year: get("year"),
      support_phone_override: get("support_phone_override"),
      support_email_override: get("support_email_override"),
      cover_image_url: get("cover_image_url"),
    });
    if (!assetResult.value) errors.push(assetResult.error);

    // A code with hidden or control characters is refused (it could look like another machine's code).
    const codeProblem = assetCode ? assetCodeProblem(assetCode) : null;
    if (codeProblem) errors.push(codeProblem);

    // In-file duplicate asset_code, by the one shared sameness key (lib/onboarding/code-key.ts).
    if (assetCode) {
      const key = assetCodeKey(assetCode);
      const prev = seenCodes.get(key);
      if (prev !== undefined) {
        errors.push(`Duplicate asset_code "${assetCode}" (also on row ${prev}).`);
      } else {
        seenCodes.set(key, r);
      }
    }

    // Booleans (empty → false; junk → error).
    const readBool = (col: ImportColumn): boolean => {
      const parsed = parseImportBool(get(col), col);
      if ("error" in parsed) {
        errors.push(parsed.error);
        return false;
      }
      return parsed.value;
    };
    // Return-inspection template: an explicit key must be a known system key (else a ROW ERROR);
    // otherwise resolve organization category default → conservative system suggestion → generic
    // (generic is a non-blocking warning). Same pure resolver the server import uses.
    const returnKeyRaw = (get("return_inspection_template_key") ?? "").trim();
    if (returnKeyRaw && !isReturnTemplateKey(returnKeyRaw)) {
      errors.push(
        `Unknown return_inspection_template_key "${returnKeyRaw}".`
      );
    }
    const returnResolution = resolveReturnTemplateKey({
      assignmentKey: returnKeyRaw && isReturnTemplateKey(returnKeyRaw) ? returnKeyRaw : null,
      category: assetResult.value?.category ?? null,
      categoryDefaults,
    });
    if (returnResolution.source === "generic") {
      warnings.push(
        "No specific return inspection matched the category — using Generic. Review recommended."
      );
    }

    const flags: ImportRowFlags = {
      templateKey: null,
      createQrLink: readBool("create_qr_link"),
      publishAsset: readBool("publish_asset"),
      publishEquipmentPage: readBool("publish_equipment_page"),
      returnInspectionTemplateKey: returnResolution.key,
      returnInspectionSource: returnResolution.source,
    };

    // Template key: a built-in system key or one of this org's custom keys.
    // Unknown → warn, allow import without a template.
    const tplRaw = (get("template_key") ?? "").trim();
    if (tplRaw) {
      if (isTemplateKey(tplRaw) || extraKeys.has(tplRaw)) {
        flags.templateKey = tplRaw;
      } else {
        warnings.push(
          `Unknown template_key "${tplRaw}" — importing without a template page.`
        );
      }
    }

    rows.push({
      index: r,
      assetCode,
      asset: assetResult.value,
      flags: errors.length === 0 ? flags : undefined,
      errors,
      warnings,
    });
  }

  return { rows, fileWarnings, headers };
}

/** Downloadable template: header row + two example rows (RFC-4180 escaped). */
export function buildImportTemplateCsv(): string {
  const header = IMPORT_COLUMNS.map(csvField).join(",");
  const examples: string[][] = [
    [
      "EXCAVATOR-101",
      "Mini Excavator 101",
      "Mini Excavator",
      "Kubota",
      "U17",
      "",
      "2022",
      "",
      "",
      "",
      "mini_excavator",
      "false",
      "false",
      "false",
      "mini_excavator_skid_steer",
    ],
    [
      "METER-204",
      "Insulation Tester 204",
      "Electrical Test Equipment",
      "Fluke",
      "1587",
      "",
      "2023",
      "",
      "",
      "",
      "electrical_test_equipment",
      "false",
      "false",
      "false",
      "electrical_test_equipment",
    ],
  ];
  const lines = [header, ...examples.map((row) => row.map(csvField).join(","))];
  return lines.join("\r\n") + "\r\n";
}
