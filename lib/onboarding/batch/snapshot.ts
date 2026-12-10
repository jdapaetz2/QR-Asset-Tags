/**
 * Engineering Phase E4B: everything the onboarding batch reads about ONE organization, in one place.
 *
 * The batch runs with the service role, which bypasses row-level security, so nothing here may rely on RLS for
 * scoping: every tenant query names the organization explicitly (`organization_id = …`, or `id = …` for the
 * organization itself). The only other read is the shared library's approved revisions. snapshot.test.ts fails on any
 * query that is not scoped this way.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { CategoryDefaultRecord } from "@/lib/inspections/category-defaults-data";
import type { TemplateContent } from "@/lib/onboarding/org-templates";

export type SnapshotOrganization = {
  id: string;
  name: string;
  slug: string;
  status: string;
  plan_key: string | null;
  asset_limit: number | null;
  support_phone: string | null;
  support_email: string | null;
};

export type SnapshotAsset = {
  id: string;
  asset_code: string;
  asset_name: string;
  make: string | null;
  model: string | null;
  category: string | null;
  public_status: string;
  archived_at: string | null;
  cover_image_url: string | null;
  serial_number: string | null;
  year: number | null;
  updated_at: string;
};

export type OrgSnapshot = {
  organization: SnapshotOrganization;
  assets: SnapshotAsset[];
  pages: { id: string; asset_id: string; updated_at: string }[];
  documents: { id: string; asset_id: string; content_revision_id: string | null; title: string }[];
  /** Asset ids with at least one QR link (any status): the coverage count's input. */
  qrAssetIds: string[];
  /** Asset ids the launch gate holds (E5A, migration 0044): drafts not released yet. */
  heldAssetIds: string[];
  /**
   * E5B: each machine a launch released (a released hold, none held now) and the plan its launch version was built
   * from (`batch_ref.plan_sha256`), so re-applying that plan for the rest of the batch can recognise its own live machines.
   */
  releasedBy?: Record<string, string | null>;
  orgTemplates: Map<string, TemplateContent>;
  categoryDefaults: CategoryDefaultRecord[];
  categories: string[];
  people: { email: string | null; role: string; status: string }[];
  tenantRevisions: { id: string; ingest_key: string; review_status: string; delivery: string; title: string }[];
  libraryRevisions: {
    id: string;
    manufacturer: string;
    model: string | null;
    configuration: string | null;
    title: string;
    edition: string | null;
    delivery: "hosted" | "link";
    source_url: string | null;
  }[];
};

const PAGE = 1000;

type Query<T> = PromiseLike<{ data: T[] | null; error: { message: string; code?: string } | null }>;

/** Read every row of a scoped query, a page at a time (the API returns at most 1000 rows per request). */
async function all<T>(build: (from: number, to: number) => Query<T>, what: string): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw new Error(`reading ${what} failed (${error.code ?? "error"}: ${error.message})`);
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) return rows;
  }
}

export async function loadOrgSnapshot(client: SupabaseClient, organizationId: string): Promise<OrgSnapshot> {
  const org = await client
    .from("organizations")
    .select("id, name, slug, status, plan_key, asset_limit, support_phone, support_email")
    .eq("id", organizationId)
    .maybeSingle();
  if (org.error) throw new Error(`reading the organization failed (${org.error.message})`);
  if (!org.data) throw new Error("no such organization");

  const scoped = (table: string, columns: string) => (from: number, to: number) =>
    client.from(table).select(columns).eq("organization_id", organizationId).order("id").range(from, to);

  const [assets, pages, documents, qr, holds, launches, templates, defaults, people, tenantRevisions] = await Promise.all([
    all<SnapshotAsset>(
      scoped(
        "assets",
        "id, asset_code, asset_name, make, model, category, public_status, archived_at, cover_image_url, serial_number, year, updated_at"
      ) as never,
      "assets"
    ),
    all<{ id: string; asset_id: string; updated_at: string }>(scoped("equipment_pages", "id, asset_id, updated_at") as never, "pages"),
    all<{ id: string; asset_id: string; content_revision_id: string | null; title: string }>(
      scoped("documents", "id, asset_id, content_revision_id, title") as never,
      "documents"
    ),
    all<{ asset_id: string }>(scoped("qr_links", "id, asset_id") as never, "QR links"),
    all<{ asset_id: string; released_at: string | null; released_review_id: string | null }>(
      scoped("launch_holds", "id, asset_id, released_at, released_review_id") as never,
      "launch holds"
    ),
    all<{ id: string; batch_ref: { plan_sha256?: unknown } | null }>(scoped("launch_reviews", "id, batch_ref") as never, "launch versions"),
    all<{ key: string; is_active: boolean } & TemplateContent>(
      scoped(
        "equipment_page_templates",
        "id, key, is_active, headline, quick_start_text, safety_notes, fuel_power_notes, return_notes, troubleshooting_notes, emergency_notes"
      ) as never,
      "page templates"
    ),
    all<CategoryDefaultRecord>(
      scoped(
        "inspection_category_defaults",
        "id, category_value, normalized_category_value, return_template_key, return_template_id, updated_at"
      ) as never,
      "category defaults"
    ),
    all<{ email: string | null; role: string; status: string }>(scoped("profiles", "id, email, role, status") as never, "people"),
    all<{ id: string; ingest_key: string; review_status: string; delivery: string; title: string }>(
      scoped("content_revisions", "id, ingest_key, review_status, delivery, title") as never,
      "tenant revisions"
    ),
  ]);

  const library = await all<OrgSnapshot["libraryRevisions"][number]>(
    ((from: number, to: number) =>
      client
        .from("content_revisions")
        .select("id, manufacturer, model, configuration, title, edition, delivery, source_url")
        .eq("scope", "library")
        .is("organization_id", null)
        .eq("review_status", "approved")
        .order("id")
        .range(from, to)) as never,
    "library revisions"
  );

  const orgTemplates = new Map<string, TemplateContent>();
  for (const t of templates) {
    if (!t.is_active) continue;
    orgTemplates.set(t.key, {
      headline: t.headline,
      quick_start_text: t.quick_start_text,
      safety_notes: t.safety_notes,
      fuel_power_notes: t.fuel_power_notes,
      return_notes: t.return_notes,
      troubleshooting_notes: t.troubleshooting_notes,
      emergency_notes: t.emergency_notes,
    });
  }

  const categories = [...new Set(assets.map((a) => a.category).filter((c): c is string => Boolean(c && c.trim())))];

  const heldAssetIds = holds.filter((h) => h.released_at === null).map((h) => h.asset_id);
  const held = new Set(heldAssetIds);
  const planOf = new Map(launches.map((l) => [l.id, typeof l.batch_ref?.plan_sha256 === "string" ? l.batch_ref.plan_sha256 : null]));
  const releasedBy: Record<string, string | null> = {};
  for (const h of holds) {
    if (h.released_at === null || held.has(h.asset_id)) continue;
    releasedBy[h.asset_id] = (h.released_review_id ? planOf.get(h.released_review_id) : null) ?? null;
  }

  return {
    organization: org.data as SnapshotOrganization,
    assets,
    pages,
    documents,
    qrAssetIds: qr.map((q) => q.asset_id),
    heldAssetIds,
    releasedBy,
    orgTemplates,
    categoryDefaults: defaults,
    categories,
    people,
    tenantRevisions,
    libraryRevisions: library,
  };
}
