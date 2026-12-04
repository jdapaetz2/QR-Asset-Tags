import { createHash, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import type { SupabaseClient } from "@supabase/supabase-js";

import { getStackConfig } from "./setup/stack";
import { ASSET, DOC, ORG_A, ORG_B, ORG_C_SUSPENDED, QR, anonClient, serviceClient, signInAs } from "./setup/fixtures";

/**
 * Engineering Phase E4A — the content library (migration 0042), proved through the same clients the app and the
 * operator tools use: anon (the scan page), signed-in members (the dashboard) and the service role (the operator tool).
 *
 * Sharing within a rights class only; tenant isolation of identical private files; no member can link a document to
 * the library or claim a hash; anonymous access only through a currently eligible public asset; approved revisions are
 * frozen and pinned; unlinking one organization keeps another's file; the three closed document gaps stay closed.
 */

const BUCKET = "content-library";
const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const pdf = (label: string) => Buffer.from(`%PDF-1.4\n% E4A security fixture: ${label}\n%%EOF\n`);

let admin: SupabaseClient;
let anon: SupabaseClient;
let adminA: SupabaseClient;
let adminB: SupabaseClient;
let db: Client;
const createdDocuments: string[] = [];
const throwawayOrgs: string[] = [];

type Claim = { file_id: string; object_path: string; status: string; claimed: boolean };

async function claimAndStore(scope: "library" | "tenant", organizationId: string | null, bytes: Buffer): Promise<Claim> {
  const { data, error } = await admin.rpc("content_claim_file", {
    p_scope: scope,
    p_organization_id: organizationId,
    p_sha256: sha(bytes),
    p_byte_size: bytes.length,
    p_content_type: "application/pdf",
  });
  if (error) throw new Error(`claim failed: ${error.message}`);
  const claim = (data as Claim[])[0];
  if (claim.status !== "active") {
    const up = await admin.storage.from(BUCKET).upload(claim.object_path, bytes, { contentType: "application/pdf", upsert: false });
    if (up.error && !/exist/i.test(up.error.message)) throw new Error(`upload failed: ${up.error.message}`);
    const act = await admin.from("content_files").update({ status: "active" }).eq("id", claim.file_id).eq("status", "pending");
    if (act.error) throw new Error(`activation failed: ${act.error.message}`);
  }
  return claim;
}

type RevisionInput = {
  scope: "library" | "tenant";
  organization_id?: string | null;
  delivery?: "hosted" | "link";
  source_file_id?: string | null;
  source_url?: string | null;
  rights_status?: string;
  redistribution?: string;
  shareable_across_orgs?: boolean;
  permission_ref?: string | null;
  attribution?: string | null;
  supersedes_revision_id?: string | null;
  title?: string;
};

async function approvedRevision(input: RevisionInput): Promise<string> {
  const row = {
    scope: input.scope,
    organization_id: input.organization_id ?? null,
    manufacturer: "Big Tex Trailers",
    document_type: "manual",
    title: input.title ?? "E4A security manual",
    edition: "Rev. test",
    language: "en-US",
    rights_status: input.rights_status ?? "oem-permission",
    redistribution: input.redistribution ?? "public-host",
    shareable_across_orgs: input.shareable_across_orgs ?? input.scope === "library",
    permission_ref: input.permission_ref === undefined ? "vault:test-permission" : input.permission_ref,
    attribution: input.attribution ?? "Big Tex Trailer Manufacturing, LLC",
    delivery: input.delivery ?? "hosted",
    source_file_id: input.source_file_id ?? null,
    source_url: input.source_url ?? null,
    supersedes_revision_id: input.supersedes_revision_id ?? null,
    review_status: "review_required",
    ingest_key: sha(randomUUID()),
  };
  const inserted = await admin.from("content_revisions").insert(row).select("id").single();
  if (inserted.error) throw new Error(`revision insert failed: ${inserted.error.message}`);
  const approved = await admin
    .from("content_revisions")
    .update({ review_status: "approved", reviewed_by: "E4A security suite", reviewed_at: new Date().toISOString() })
    .eq("id", inserted.data.id);
  if (approved.error) throw new Error(`approval failed: ${approved.error.message}`);
  return inserted.data.id as string;
}

async function linkDocument(organizationId: string, assetId: string, revisionId: string, visibility: "public" | "private" = "public") {
  const { data, error } = await admin
    .from("documents")
    .insert({ organization_id: organizationId, asset_id: assetId, title: "Library manual", document_type: "manual", visibility, content_revision_id: revisionId })
    .select("id")
    .single();
  if (error) throw new Error(`link failed: ${error.message}`);
  createdDocuments.push(data.id);
  return data.id as string;
}

const publicContent = async (assetId: string) => {
  const { data, error } = await anon.rpc("public_asset_content", { p_asset_id: assetId });
  if (error) throw new Error(error.message);
  return (data ?? []) as { document_id: string; object_path: string | null; url: string | null; attribution: string | null }[];
};

let library: Claim;
let libraryRevision: string;
let docA: string;
let docB: string;
let tenantA: Claim;
let tenantB: Claim;

beforeAll(async () => {
  admin = serviceClient();
  anon = anonClient();
  adminA = await signInAs("admin_a");
  adminB = await signInAs("admin_b");
  db = new Client({ connectionString: getStackConfig().dbUrl });
  await db.connect();

  library = await claimAndStore("library", null, pdf("shared library manual"));
  libraryRevision = await approvedRevision({ scope: "library", source_file_id: library.file_id });
  docA = await linkDocument(ORG_A, ASSET.A_PUBLIC, libraryRevision);
  docB = await linkDocument(ORG_B, ASSET.B_PUBLIC, libraryRevision);

  // The same private bytes, held by two organizations.
  const same = pdf("identical customer file");
  tenantA = await claimAndStore("tenant", ORG_A, same);
  tenantB = await claimAndStore("tenant", ORG_B, same);
});

afterAll(async () => {
  if (createdDocuments.length) await admin.from("documents").delete().in("id", createdDocuments);
  for (const org of throwawayOrgs) await admin.from("organizations").delete().eq("id", org);
  await db.end();
});

describe("sharing within a rights class", () => {
  it("two organizations share one permitted library file, and the scan page can sign it", async () => {
    const a = await publicContent(ASSET.A_PUBLIC);
    const b = await publicContent(ASSET.B_PUBLIC);
    const rowA = a.find((r) => r.document_id === docA);
    const rowB = b.find((r) => r.document_id === docB);
    expect(rowA?.object_path).toBe(library.object_path);
    expect(rowB?.object_path).toBe(library.object_path);
    expect(rowA?.attribution).toBe("Big Tex Trailer Manufacturing, LLC");
    const signed = await anon.storage.from(BUCKET).createSignedUrl(library.object_path, 60);
    expect(signed.error).toBeNull();
    expect(signed.data?.signedUrl).toBeTruthy();
  });

  it("a member sees only their own organization's library-linked documents", async () => {
    const own = await adminA.rpc("org_document_content", { p_asset_id: ASSET.A_PUBLIC });
    expect(own.error).toBeNull();
    expect((own.data as { document_id: string }[]).map((r) => r.document_id)).toContain(docA);
    const other = await adminA.rpc("org_document_content", { p_asset_id: ASSET.B_PUBLIC });
    expect(other.error).toBeNull();
    expect(other.data).toEqual([]);
  });

  it("E4B: the platform owner reads any asset's library documents, for the draft preview", async () => {
    const owner = await signInAs("owner");
    for (const [asset, doc] of [
      [ASSET.A_PUBLIC, docA],
      [ASSET.B_PUBLIC, docB],
    ] as const) {
      const rows = await owner.rpc("org_document_content", { p_asset_id: asset });
      expect(rows.error).toBeNull();
      expect((rows.data as { document_id: string }[]).map((r) => r.document_id)).toContain(doc);
    }
    // Staff of another organization still see nothing.
    const staffB = await signInAs("staff_b");
    const none = await staffB.rpc("org_document_content", { p_asset_id: ASSET.A_PUBLIC });
    expect(none.error).toBeNull();
    expect(none.data).toEqual([]);
  });

  it("the identical bytes of two tenants stay two separate files", () => {
    expect(tenantA.file_id).not.toBe(tenantB.file_id);
    expect(tenantA.object_path).toMatch(new RegExp(`^org/${ORG_A}/content/`));
    expect(tenantB.object_path).toMatch(new RegExp(`^org/${ORG_B}/content/`));
  });
});

describe("tenant isolation", () => {
  it("a member cannot read the library tables at all", async () => {
    for (const table of ["content_files", "content_revisions"]) {
      const { error } = await adminA.from(table).select("id").limit(1);
      expect(error?.code, table).toBe("42501");
    }
  });

  it("a member cannot sign, list or learn of another organization's private file", async () => {
    const own = await adminA.storage.from(BUCKET).createSignedUrl(tenantA.object_path, 60);
    expect(own.error).toBeNull();
    const other = await adminA.storage.from(BUCKET).createSignedUrl(tenantB.object_path, 60);
    expect(other.error).not.toBeNull();
    const listing = await adminA.storage.from(BUCKET).list(`org/${ORG_B}/content`);
    expect(listing.data ?? []).toEqual([]);
  });

  it("anon cannot sign a private tenant file or list the library", async () => {
    const signed = await anon.storage.from(BUCKET).createSignedUrl(tenantA.object_path, 60);
    expect(signed.error).not.toBeNull();
    const listing = await anon.storage.from(BUCKET).list(`org/${ORG_A}/content`);
    expect(listing.data ?? []).toEqual([]);
  });
});

describe("substitution fails", () => {
  it("a member cannot link a document to the library, on insert or on update", async () => {
    const insert = await adminA
      .from("documents")
      .insert({ organization_id: ORG_A, asset_id: ASSET.A_PUBLIC, title: "x", document_type: "manual", visibility: "private", content_revision_id: libraryRevision })
      .select("id");
    expect(insert.error?.code).toBe("42501");
    const update = await adminA.from("documents").update({ content_revision_id: libraryRevision, storage_path: null }).eq("id", DOC.A_PUBLIC).select("id");
    expect(update.error?.code).toBe("42501");
  });

  it("the platform owner cannot link either", async () => {
    const owner = await signInAs("owner");
    const insert = await owner
      .from("documents")
      .insert({ organization_id: ORG_A, asset_id: ASSET.A_PUBLIC, title: "x", document_type: "manual", visibility: "private", content_revision_id: libraryRevision })
      .select("id");
    expect(insert.error?.code).toBe("42501");
  });

  it("no member can claim a hash: the claim function is the service role's alone", async () => {
    const { error } = await adminA.rpc("content_claim_file", {
      p_scope: "tenant",
      p_organization_id: ORG_A,
      p_sha256: sha(pdf("identical customer file")),
      p_byte_size: 1,
      p_content_type: "application/pdf",
    });
    expect(error).not.toBeNull();
  });

  it("gap 2 is closed: a document cannot point at another organization's asset", async () => {
    const { error } = await adminA
      .from("documents")
      .insert({ organization_id: ORG_A, asset_id: ASSET.B_PUBLIC, title: "x", document_type: "manual", url: "https://example.com/m.pdf", visibility: "public" })
      .select("id");
    expect(error?.code).toBe("23503");
  });

  it("gap 3 is closed: a stored path must sit under the row's own organization", async () => {
    const { error } = await adminA
      .from("documents")
      .insert({ organization_id: ORG_A, asset_id: ASSET.A_PUBLIC, title: "x", document_type: "manual", storage_path: `org/${ORG_B}/private-manual.pdf`, visibility: "public" })
      .select("id");
    expect(error?.code).toBe("23514");
  });

  it("a document has exactly one target", async () => {
    const { error } = await admin
      .from("documents")
      .insert({ organization_id: ORG_A, asset_id: ASSET.A_PUBLIC, title: "x", document_type: "manual", url: "https://example.com/m.pdf", content_revision_id: libraryRevision, visibility: "private" })
      .select("id");
    expect(error?.code).toBe("23514");
  });

  it("a private-only tenant revision cannot become a public document", async () => {
    const revision = await approvedRevision({
      scope: "tenant",
      organization_id: ORG_A,
      source_file_id: tenantA.file_id,
      rights_status: "customer-supplied",
      redistribution: "private-only",
      shareable_across_orgs: false,
      permission_ref: null,
    });
    const docId = await linkDocument(ORG_A, ASSET.A_PRIVATE, revision, "private");
    const { error } = await adminA.from("documents").update({ visibility: "public" }).eq("id", docId).select("id");
    expect(error?.code).toBe("23514");
    // Title edits on a linked document stay allowed.
    const retitle = await adminA.from("documents").update({ title: "Our copy" }).eq("id", docId).select("id");
    expect(retitle.error).toBeNull();
    expect(retitle.data).toHaveLength(1);
  });

  it("a tenant revision is never linked into another organization", async () => {
    const revision = await approvedRevision({
      scope: "tenant",
      organization_id: ORG_A,
      source_file_id: tenantA.file_id,
      rights_status: "customer-supplied",
      redistribution: "private-only",
      shareable_across_orgs: false,
      permission_ref: null,
    });
    const { error } = await admin
      .from("documents")
      .insert({ organization_id: ORG_B, asset_id: ASSET.B_PRIVATE, title: "x", document_type: "manual", visibility: "private", content_revision_id: revision })
      .select("id");
    expect(error?.code).toBe("42501");
  });
});

describe("anonymous access only through a currently eligible public asset", () => {
  it("a draft page hides the library document from visitors", async () => {
    await admin.from("equipment_pages").update({ is_published: false }).eq("asset_id", ASSET.A_PUBLIC);
    try {
      expect((await publicContent(ASSET.A_PUBLIC)).find((r) => r.document_id === docA)).toBeUndefined();
      const signed = await anon.storage.from(BUCKET).createSignedUrl(library.object_path, 60);
      // B still serves the same file: the object stays signable through B's eligible link.
      expect(signed.error).toBeNull();
    } finally {
      await admin.from("equipment_pages").update({ is_published: true }).eq("asset_id", ASSET.A_PUBLIC);
    }
  });

  it("a disabled tag hides the asset's documents, and the asset's own public file", async () => {
    await admin.from("qr_links").update({ status: "disabled" }).eq("id", QR.A);
    try {
      expect(await publicContent(ASSET.A_PUBLIC)).toEqual([]);
      const legacy = await anon.from("documents").select("id").eq("asset_id", ASSET.A_PUBLIC);
      expect(legacy.data ?? []).toEqual([]);
    } finally {
      await admin.from("qr_links").update({ status: "active" }).eq("id", QR.A);
    }
  });

  it("a suspended organization's documents are not served, even with an active tag and a published page", async () => {
    // Give C's public asset everything else a scan page needs, so only the suspension can hide the document.
    const tag = await admin
      .from("qr_links")
      .insert({ organization_id: ORG_C_SUSPENDED, asset_id: ASSET.C_PUBLIC, short_code: `e4a-c-${randomUUID().slice(0, 8)}`, public_url: "http://127.0.0.1/t/e4a-c", status: "active" })
      .select("id")
      .single();
    expect(tag.error).toBeNull();
    const page = await admin.from("equipment_pages").insert({ asset_id: ASSET.C_PUBLIC, organization_id: ORG_C_SUSPENDED, headline: "C", is_published: true });
    expect(page.error).toBeNull();
    const revisionDoc = await linkDocument(ORG_C_SUSPENDED, ASSET.C_PUBLIC, libraryRevision);
    expect((await publicContent(ASSET.C_PUBLIC)).find((r) => r.document_id === revisionDoc)).toBeUndefined();
    const eligible = await anon.rpc("asset_publicly_eligible", { p_asset_id: ASSET.C_PUBLIC });
    expect(eligible.data).toBe(false);
  });

  it("anon never reads a library-linked documents row directly", async () => {
    const { data } = await anon.from("documents").select("id, content_revision_id").eq("asset_id", ASSET.A_PUBLIC);
    expect((data ?? []).every((r) => r.content_revision_id === null)).toBe(true);
    expect((data ?? []).map((r) => r.id)).toContain(DOC.A_PUBLIC);
  });
});

describe("pinned, frozen revisions", () => {
  it("an approved revision cannot be edited, and a new revision does not move existing links", async () => {
    const edit = await admin.from("content_revisions").update({ title: "Edited" }).eq("id", libraryRevision);
    expect(edit.error?.code).toBe("55000");
    const newer = await approvedRevision({ scope: "library", source_file_id: library.file_id, supersedes_revision_id: libraryRevision, title: "E4A security manual v2" });
    const { data } = await admin.from("documents").select("id, content_revision_id").in("id", [docA, docB]);
    for (const row of data ?? []) expect(row.content_revision_id).toBe(libraryRevision);
    expect(newer).not.toBe(libraryRevision);
  });

  it("a revision always starts under review, never approved", async () => {
    const { error } = await admin.from("content_revisions").insert({
      scope: "library",
      manufacturer: "Bobcat",
      document_type: "manual",
      title: "x",
      language: "en",
      rights_status: "unknown",
      redistribution: "link-only",
      delivery: "link",
      source_url: "https://example.com/",
      review_status: "approved",
      reviewed_by: "x",
      reviewed_at: new Date().toISOString(),
      ingest_key: sha(randomUUID()),
    });
    expect(error?.code).toBe("23514");
  });

  it("an approved revision and an active file are never deleted", async () => {
    const rev = await admin.from("content_revisions").delete().eq("id", libraryRevision);
    expect(rev.error).not.toBeNull();
    const file = await admin.from("content_files").delete().eq("id", library.file_id);
    expect(file.error).not.toBeNull();
  });

  it("withdrawing a revision stops every page serving it", async () => {
    const withdrawable = await approvedRevision({ scope: "library", source_file_id: library.file_id, title: "E4A withdraw test" });
    const docWithdrawn = await linkDocument(ORG_A, ASSET.A_PUBLIC, withdrawable);
    expect((await publicContent(ASSET.A_PUBLIC)).map((r) => r.document_id)).toContain(docWithdrawn);
    const w = await admin.from("content_revisions").update({ review_status: "withdrawn", review_note: "test takedown" }).eq("id", withdrawable);
    expect(w.error).toBeNull();
    expect((await publicContent(ASSET.A_PUBLIC)).map((r) => r.document_id)).not.toContain(docWithdrawn);
  });
});

describe("unlinking and deletion", () => {
  it("removing one organization's link keeps the other's file served", async () => {
    const removed = await adminB.from("documents").delete().eq("id", docB).select("id");
    expect(removed.error).toBeNull();
    expect(removed.data).toHaveLength(1);
    expect((await publicContent(ASSET.A_PUBLIC)).find((r) => r.document_id === docA)?.object_path).toBe(library.object_path);
    const stillThere = await admin.storage.from(BUCKET).download(library.object_path);
    expect(stillThere.error).toBeNull();
    const fileRow = await admin.from("content_files").select("status").eq("id", library.file_id).single();
    expect(fileRow.data?.status).toBe("active");
  });

  it("deleting an organization with library-linked documents works, and the library stays", async () => {
    const org = randomUUID();
    const asset = randomUUID();
    throwawayOrgs.push(org);
    expect((await admin.from("organizations").insert({ id: org, name: "E4A throwaway", slug: `e4a-${org.slice(0, 8)}` })).error).toBeNull();
    expect((await admin.from("assets").insert({ id: asset, organization_id: org, asset_code: "E4A-1", asset_name: "Throwaway" })).error).toBeNull();
    await linkDocument(org, asset, libraryRevision, "private");
    const deleted = await admin.from("organizations").delete().eq("id", org).select("id");
    expect(deleted.error).toBeNull();
    expect(deleted.data).toHaveLength(1);
    const rev = await admin.from("content_revisions").select("review_status").eq("id", libraryRevision).single();
    expect(rev.data?.review_status).toBe("approved");
  });
});

describe("concurrent identical claims converge", () => {
  it("two simultaneous claims of the same bytes return one row", async () => {
    const bytes = pdf(`concurrency ${randomUUID()}`);
    const call = () =>
      admin.rpc("content_claim_file", { p_scope: "library", p_organization_id: null, p_sha256: sha(bytes), p_byte_size: bytes.length, p_content_type: "application/pdf" });
    const [one, two] = await Promise.all([call(), call()]);
    expect(one.error).toBeNull();
    expect(two.error).toBeNull();
    const a = (one.data as Claim[])[0];
    const b = (two.data as Claim[])[0];
    expect(a.file_id).toBe(b.file_id);
    expect([a.claimed, b.claimed].filter(Boolean)).toHaveLength(1);
  });
});

describe("grants (migration 0042)", () => {
  it("anon and authenticated have no privilege on the library tables; the service role has what the tools need", async () => {
    for (const table of ["content_files", "content_revisions"]) {
      for (const role of ["anon", "authenticated"]) {
        for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
          const { rows } = await db.query<{ ok: boolean }>("select has_table_privilege($1, $2, $3) as ok", [role, `public.${table}`, privilege]);
          expect(rows[0].ok, `${role} ${privilege} ${table}`).toBe(false);
        }
      }
      for (const privilege of ["SELECT", "INSERT", "UPDATE"]) {
        const { rows } = await db.query<{ ok: boolean }>("select has_table_privilege('service_role', $1, $2) as ok", [`public.${table}`, privilege]);
        expect(rows[0].ok, `service_role ${privilege} ${table}`).toBe(true);
      }
    }
  });

  it("each function is executable by exactly the roles that need it", async () => {
    const expected: Record<string, Record<string, boolean>> = {
      "public.asset_publicly_eligible(uuid)": { anon: true, authenticated: true },
      "public.public_asset_content(uuid)": { anon: true, authenticated: true },
      "public.org_document_content(uuid)": { anon: false, authenticated: true },
      "public.org_unservable_library_documents(uuid)": { anon: false, authenticated: true },
      "public.content_object_member_readable(text)": { anon: false, authenticated: true },
      "public.content_claim_file(text, uuid, text, bigint, text)": { anon: false, authenticated: false },
    };
    for (const [fn, roles] of Object.entries(expected)) {
      for (const [role, ok] of Object.entries(roles)) {
        const { rows } = await db.query<{ ok: boolean }>("select has_function_privilege($1, $2, 'execute') as ok", [role, fn]);
        expect(rows[0].ok, `${role} execute ${fn}`).toBe(ok);
      }
    }
  });

  it("the content-library bucket is private and accepts only PDF and images", async () => {
    const { rows } = await db.query<{ public: boolean; file_size_limit: string; allowed_mime_types: string[] }>(
      "select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'content-library'"
    );
    expect(rows[0].public).toBe(false);
    expect(Number(rows[0].file_size_limit)).toBe(52428800);
    expect([...rows[0].allowed_mime_types].sort()).toEqual(["application/pdf", "image/jpeg", "image/png", "image/webp"]);
  });
});
