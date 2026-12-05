/**
 * Engineering Phase E5A: the stored launch snapshot (built in SQL by launch_asset_snapshot, migration 0044) and the
 * explicit field lists it is built from. Pure: no I/O; safe for the app and the operator CLI.
 *
 * The snapshot holds exactly what renters will see for one machine. lib/launch/snapshot.test.ts keeps these lists
 * equal to the scan page's own selects (lib/public/resolve.ts), the preview component's fields, and the migration's
 * SQL, so a renter-visible field cannot be added in one place and missed in another.
 */
import type { DocRow, PreviewLibraryEntry, PublicDocument } from "@/lib/public/documents";
import { toPreviewDocuments } from "@/lib/public/documents";

/** Machine fields renters see (resolve.ts reads them; active_rental_session_id is operational state, not content). */
export const LAUNCH_MACHINE_FIELDS = [
  "asset_code",
  "asset_name",
  "category",
  "make",
  "model",
  "cover_image_url",
  "support_phone_override",
  "support_email_override",
  "return_inspection_template_key",
  "return_inspection_template_id",
] as const;

/** Columns the scan page reads that are not content (they change with rentals, not with what renters are shown). */
export const LAUNCH_OPERATIONAL_FIELDS = ["active_rental_session_id"] as const;

/** Page fields renters see. */
export const LAUNCH_PAGE_FIELDS = [
  "headline",
  "quick_start_text",
  "safety_notes",
  "fuel_power_notes",
  "return_notes",
  "troubleshooting_notes",
  "emergency_notes",
] as const;

/** Organization fields renters see (recorded with each version; a later change does not block the release). */
export const LAUNCH_ORG_FIELDS = ["name", "logo_url", "primary_color", "support_phone", "support_email", "powered_by_label"] as const;

export type StoredObject = {
  bucket: string;
  name: string;
  id?: string;
  version?: string | null;
  etag?: string | null;
  size?: string | null;
  mimetype?: string | null;
  missing?: true;
};

export type SnapshotDocument = {
  id: string;
  title: string;
  document_type: string;
  link_status: string | null;
  created_at: string;
  url: string | null;
  stored: StoredObject | null;
  library: {
    revision_id: string;
    review_status: string;
    delivery: "hosted" | "link";
    source_url: string | null;
    redistribution: string;
    edition: string | null;
    language: string | null;
    version_label: string | null;
    attribution: string | null;
    rights_status: string | null;
    license_url: string | null;
    file: { id: string; sha256: string; status: string; content_type: string; byte_size: number; object: StoredObject } | null;
    served: boolean;
  } | null;
};

export type LaunchSnapshot = {
  machine: { id: string; organization_id: string; archived: boolean } & Record<(typeof LAUNCH_MACHINE_FIELDS)[number], string | null>;
  page: ({ exists: true } & Record<(typeof LAUNCH_PAGE_FIELDS)[number], string | null>) | { exists: false };
  documents: SnapshotDocument[];
  cover: { kind: "none" } | { kind: "external" } | { kind: "stored"; object: StoredObject };
  return_template: { id: string; status: string; version: number; name: string; family_key: string; definition_sha256: string } | null;
  tag: "new" | "none";
  problems: string[];
  warnings: string[];
};

export type LaunchOrgSnapshot = Record<(typeof LAUNCH_ORG_FIELDS)[number], string | null> & {
  category_defaults: { category: string; return_template_key: string; return_template_id: string | null }[];
};

/** A snapshot warning code in plain words for the customer. Unknown codes fall back to a neutral line. */
export function warningText(code: string, titles: ReadonlyMap<string, string> = new Map()): string {
  const [kind, id] = code.split(":", 2);
  const doc = id ? titles.get(id) : undefined;
  switch (kind) {
    case "no_photo":
      return "No photo yet.";
    case "photo_external":
      return "The photo is linked from another website, so it can change without notice.";
    case "document_not_shown":
      return `${doc ? `"${doc}"` : "A document"} is not shown to renters yet: Mulemark is still reviewing it.`;
    case "document_link_broken":
      return `${doc ? `"${doc}"` : "A document"} has a link that did not open when it was last checked.`;
    case "return_template_not_published":
      return "The return checklist chosen for this machine is not published, so renters see the standard one.";
    default:
      return "Something on this page needs a second look.";
  }
}

/** The stored snapshot's documents as the preview component shows them (inert; no signed URLs). */
export function snapshotPreviewDocuments(snapshot: LaunchSnapshot): PublicDocument[] {
  const rows: DocRow[] = snapshot.documents.map((d) => ({
    id: d.id,
    title: d.title,
    document_type: d.document_type,
    url: d.url,
    storage_path: d.stored ? d.stored.name : null,
    link_status: d.link_status,
    content_revision_id: d.library ? d.library.revision_id : null,
  }));
  const library = new Map<string, PreviewLibraryEntry>();
  for (const d of snapshot.documents) {
    if (!d.library) continue;
    const lines = [
      d.library.file ? `${d.library.file.content_type === "application/pdf" ? "PDF" : "Image"}, ${formatBytes(d.library.file.byte_size)}` : null,
      d.library.edition ? `Edition: ${d.library.edition}` : null,
      d.library.version_label ? `Version: ${d.library.version_label}` : null,
      d.library.attribution ? `Credit: ${d.library.attribution}` : null,
    ].filter((x): x is string => Boolean(x));
    library.set(d.id, {
      external: d.library.delivery === "link",
      servable: d.library.served,
      meta: lines.length ? { lines, ...(d.library.license_url ? { licence: { label: "Licence", href: d.library.license_url } } : {}) } : undefined,
    });
  }
  return toPreviewDocuments(rows, library);
}

function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} bytes`;
}

/** The preview's page fields from a snapshot (empty strings for a missing page, as the editor preview does). */
export function snapshotPreviewFields(snapshot: LaunchSnapshot): Record<(typeof LAUNCH_PAGE_FIELDS)[number], string> {
  const page = snapshot.page;
  const out = {} as Record<(typeof LAUNCH_PAGE_FIELDS)[number], string>;
  for (const f of LAUNCH_PAGE_FIELDS) out[f] = page.exists ? (page[f] ?? "") : "";
  return out;
}
