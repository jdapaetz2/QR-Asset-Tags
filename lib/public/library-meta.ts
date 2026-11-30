import { formatFileSize } from "@/lib/documents/upload";

/**
 * Engineering Phase E4A: what a hosted content-library document shows under its title, on the scan page and in the
 * dashboard. Pure; imported only by server modules (the public loader and the admin pages), so the scan page's client
 * bundle never carries it.
 *
 * Line 1 is what the file is: format, size and edition ("PDF · 4.3 MB · 2020 edition").
 * Line 2 is whose it is: "Courtesy of <attribution>" for permission-based and owned content, or the attribution and
 * the licence (with a link) for Creative Commons content, marked "adapted" when the served copy is a derived one.
 * Link-only library documents show nothing extra: they look exactly like any other external link.
 */
export type LibraryDisplayInput = {
  byte_size: number | null;
  content_type: string | null;
  edition: string | null;
  attribution: string | null;
  rights_status: string | null;
  license_url: string | null;
  derived: boolean | null;
};

export type LibraryDisplay = {
  lines: string[];
  licence?: { label: string; href: string };
};

const FORMAT_BY_TYPE: Record<string, string> = {
  "application/pdf": "PDF",
  "image/png": "PNG image",
  "image/jpeg": "JPEG image",
  "image/webp": "WebP image",
};

const CC_LICENCES: Record<string, string> = {
  "cc-by": "CC BY",
  "cc-by-sa": "CC BY-SA",
};

export function libraryDisplay(input: LibraryDisplayInput): LibraryDisplay {
  const lines: string[] = [];
  const first = [
    input.content_type ? FORMAT_BY_TYPE[input.content_type] ?? null : null,
    typeof input.byte_size === "number" && input.byte_size > 0 ? formatFileSize(input.byte_size) : null,
    input.edition?.trim() || null,
  ]
    .filter((part): part is string => Boolean(part))
    .join(" · ");
  if (first) lines.push(first);

  const attribution = input.attribution?.trim();
  const ccLabel = input.rights_status ? CC_LICENCES[input.rights_status] : undefined;
  if (ccLabel) {
    if (attribution) lines.push(input.derived ? `${attribution} · adapted` : attribution);
    if (input.license_url) return { lines, licence: { label: ccLabel, href: input.license_url } };
    return { lines };
  }
  if (attribution) lines.push(`Courtesy of ${attribution}`);
  return { lines };
}
