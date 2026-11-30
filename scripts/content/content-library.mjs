#!/usr/bin/env node
/**
 * Engineering Phase E4A — the content library's operator tool (docs/phase-e/CONTENT_LIBRARY.md).
 *
 *   npm.cmd run content:local -- <command> …
 *   npm.cmd run content:staging -- <command> …        (reads .env.staging.local)
 *   npm.cmd run content:production -- <command> …     (reads .env.local)
 *   npm.cmd run content:verify-archive -- --dir=<abs package dir>
 *
 * Commands that write (each is planned first; see "Plans" below):
 *   ingest   --entry=<id> [--org=<uuid> for a tenant entry] [--fetch]
 *            (local only: --manifest=<file> --vault=<dir> replace the tracked manifest and the operator's vault, for
 *            synthetic rehearsals)
 *            Bytes come from the source vault (or, with --fetch, the guarded fetcher for the entry's own URL on the
 *            manifest's host allowlist), must match the manifest's size and SHA-256, and must pass the content checks
 *            (type from the bytes; PDFs open and carry no active content). Then: claim the one file row for those bytes
 *            in their class → upload without overwrite → read back and re-hash → mark active → insert the revision as
 *            review_required. Run twice, or twice at once, it converges on the same rows.
 *   approve  --revision=<uuid> --reviewer="<name>" [--note="…"]
 *   link     --revision=<uuid> (--document=<uuid> | --asset=<uuid> --title="…" [--type=<document type>]
 *            [--visibility=private|public]) [--accept-applicability="<why>"]
 *            Points an existing external-link document (or a new document) at one approved revision. An asset's own
 *            hosted file is never relinked. Production also re-checks the protected routes before and after.
 *   unlink   --document=<uuid> --restore-url=<https url>     the exact rollback of a link: the link comes back
 *   withdraw --revision=<uuid> --note="…"                   the takedown: no page serves it any more
 *   quarantine --object=<content-library path> [--undo] [--older-than-hours=N]   move ONE stored object that has no
 *            row (and is at least 48 h old; only local may go lower) to quarantine/<date>/<path>; --undo with the
 *            quarantine path moves it back. Never deletes.
 * Read-only:
 *   report                                  revisions, links, pins on superseded revisions, stale pending files, and
 *                                           stored objects with no row
 *   archive  --out=<abs root outside the repo and OneDrive>   rows + bytes, hashed (checked with verify-archive)
 *   verify-archive --dir=<abs package dir>
 * Local only:
 *   restore-archive --dir=<abs package dir>  inserts missing rows (existing ones must match) and missing objects
 *
 * PLANS. Without --apply a write command only prints its plan and writes it to --plan-out=<file> (default: next to
 * nothing; give a path outside the repository for hosted targets). Local applies with --apply. Staging and Production
 * apply only with --apply --approved-plan=<the reviewed plan file>, which must equal the plan computed now.
 *
 * Writes go through the service role (PostgREST and Storage); the library link guard (migration 0042) trusts only
 * that. Secrets and URLs are never printed. Nothing here deletes a stored file: E4A has no purge.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createClient } from "@supabase/supabase-js";
import pg from "pg";

import { guardedFetch } from "../lib/content-fetch.mjs";
import { inspectContent } from "../lib/content-inspect.mjs";
import {
  LIBRARY_BUCKET,
  MANIFEST_SCHEMA,
  PLAN_SCHEMA,
  applicabilityProblem,
  entryProblems,
  ingestKey,
  isUuid,
  planHash,
  revisionRow,
  samePlan,
  vaultFile,
} from "../lib/content-library.mjs";
import { assertTarget } from "../lib/env-target.mjs";
import { readLocalStackStatus } from "../lib/local-stack.mjs";
import {
  ARCHIVE_SCHEMA,
  archiveRootProblems,
  buildSums,
  sha256,
  tableHash,
  verifyArchiveDir,
  writeJson,
  writeObject,
} from "../lib/showcase-archive.mjs";
import { STAGING_REF } from "../lib/showcase-target.mjs";

const TAG = "[content]";
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_MANIFEST = path.join(REPO, "docs/phase-e/library/library-manifest.json");
const PROTECTED = JSON.parse(readFileSync(path.join(REPO, "docs/phase-e/manifests/protected-demo-routes.json"), "utf8"));
const TARGETS = ["local", "staging", "production"];
const WRITE_COMMANDS = ["ingest", "approve", "link", "unlink", "withdraw", "quarantine"];
const HOUR_MS = 60 * 60 * 1000;
const CONTENT_OBJECT = /^(?:library|org\/[0-9a-f-]{36}\/content)\/[0-9a-f-]{36}\.(pdf|png|jpg|webp)$/;
const READ_COMMANDS = ["report", "archive", "verify-archive", "restore-archive"];
const PENDING_STALE_MS = 24 * 60 * 60 * 1000;

class Refusal extends Error {}
const refuse = (message) => {
  throw new Refusal(message);
};
const log = (...lines) => {
  for (const line of lines) console.log(`${TAG} ${line}`);
};

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (const arg of argv) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    if (m) flags[m[1]] = m[2] === undefined ? true : m[2];
    else positional.push(arg);
  }
  return { command: positional[0], flags };
}

// ---------------------------------------------------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------------------------------------------------

function serviceClient(url, key) {
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function connect(target) {
  if (target === "local") {
    const status = readLocalStackStatus(REPO);
    return { target, supabase: serviceClient(status.apiUrl, status.serviceRoleKey), dbUrl: status.dbUrl };
  }
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!supabaseUrl || !key) refuse("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required (never printed).");
  try {
    assertTarget(target, { supabaseUrl, expectedStagingRef: STAGING_REF });
  } catch (error) {
    refuse(error.message);
  }
  return { target, supabase: serviceClient(supabaseUrl, key), dbUrl: null };
}

async function must(promise, what) {
  const { data, error } = await promise;
  if (error) refuse(`${what} failed (${error.code ?? "error"}: ${error.message})`);
  return data;
}

// ---------------------------------------------------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------------------------------------------------

/** Print and save the plan; return true only when the caller should apply it now. */
function decide(plan, flags, target) {
  const hash = planHash(plan);
  log(`plan ${plan.command} (${target}) sha256 ${hash}`);
  console.log(JSON.stringify(plan, null, 2));
  if (flags["plan-out"]) {
    const out = path.resolve(String(flags["plan-out"]));
    if (target !== "local" && archiveRootProblems(path.dirname(out), { repoRoot: REPO }).length > 0) {
      refuse("a hosted plan is written outside the repository and outside OneDrive (--plan-out)");
    }
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(plan, null, 2)}\n`);
    log(`plan written to ${out}`);
  }
  if (!flags.apply) {
    log("dry run: nothing written. Re-run with --apply" + (target === "local" ? "." : " --approved-plan=<this plan file>."));
    return false;
  }
  if (target !== "local") {
    if (!flags["approved-plan"]) refuse(`${target} applies only an approved plan: --approved-plan=<file>`);
    const approved = JSON.parse(readFileSync(path.resolve(String(flags["approved-plan"])), "utf8"));
    if (!samePlan(approved, plan)) refuse("the approved plan differs from the plan computed now; nothing was written");
  }
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// Production: the protected routes must be exactly as tracked, before and after a link change
// ---------------------------------------------------------------------------------------------------------------------

async function assertProtectedRoutes(ctx) {
  if (ctx.target !== "production") return;
  const routes = PROTECTED.routes.filter((r) => r.class === "protected");
  if (routes.length === 0) refuse("the protected-routes manifest lists no protected route");
  const rows = await must(
    ctx.supabase
      .from("qr_links")
      .select("id, short_code, status, asset_id, organization_id")
      .in("id", routes.map((r) => r.qr_link_id)),
    "reading the protected routes"
  );
  for (const route of routes) {
    const row = rows.find((r) => r.id === route.qr_link_id);
    const same =
      row &&
      row.short_code === route.short_code &&
      row.status === route.qr_status &&
      row.asset_id === route.asset_id &&
      row.organization_id === PROTECTED.organization_id;
    if (!same) refuse(`protected route ${route.short_code} is not exactly as tracked; stopping`);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// ingest
// ---------------------------------------------------------------------------------------------------------------------

function readManifest(file) {
  const manifest = JSON.parse(readFileSync(path.resolve(file ?? DEFAULT_MANIFEST), "utf8"));
  if (manifest.schema !== MANIFEST_SCHEMA) refuse(`unknown manifest schema ${String(manifest.schema).slice(0, 60)}`);
  return manifest;
}

async function cmdIngest(ctx, flags) {
  if (ctx.target !== "local" && (flags.manifest || flags.vault)) {
    refuse("--manifest and --vault are for the local stack only; hosted targets use the tracked manifest and the vault");
  }
  const manifest = readManifest(flags.manifest);
  const entry = (manifest.entries ?? []).find((e) => e.entry_id === flags.entry);
  if (!entry) refuse(`no manifest entry --entry=${flags.entry ?? ""}`);
  const organizationId = flags.org ? String(flags.org) : null;
  const problems = entryProblems(entry, { organizationId });
  if (problems.length > 0) refuse(`the entry cannot be ingested:\n  - ${problems.join("\n  - ")}`);

  let bytes = null;
  let pages = null;
  if (entry.delivery === "hosted") {
    if (flags.fetch) {
      const fetched = await guardedFetch(entry.revision.source_url, { allowHosts: manifest.fetch_allow_hosts ?? [] });
      bytes = fetched.bytes;
    } else {
      bytes = readFileSync(vaultFile(entry.file.vault_path, { root: typeof flags.vault === "string" ? flags.vault : null }));
    }
    if (bytes.length !== entry.file.bytes || sha256(bytes) !== entry.file.sha256) {
      refuse("the bytes do not match the manifest's size and SHA-256; nothing was written");
    }
    const inspection = await inspectContent(bytes, { declaredType: entry.file.content_type });
    if (inspection.problems.length > 0) refuse(`the file fails the content checks: ${inspection.problems.join(", ")}`);
    pages = inspection.pages ?? null;
  }

  const key = ingestKey(entry, { organizationId });
  const existing = await must(
    ctx.supabase.from("content_revisions").select("id, review_status").eq("ingest_key", key).maybeSingle(),
    "looking up the ingest key"
  );
  const plan = {
    schema: PLAN_SCHEMA,
    command: "ingest",
    target: ctx.target,
    entry_id: entry.entry_id,
    ingest_key: key,
    file: entry.delivery === "hosted" ? { ...entry.file, pages } : null,
    revision: revisionRow(entry, { organizationId, sourceFileId: entry.delivery === "hosted" ? "(claimed at apply)" : null, key }),
    state: existing ? { already_ingested: existing.id, review_status: existing.review_status } : "new",
  };
  if (!decide(plan, flags, ctx.target)) return;
  if (existing) {
    log(`already ingested as revision ${existing.id} (${existing.review_status}); nothing to do`);
    return;
  }

  let fileId = null;
  if (entry.delivery === "hosted") {
    const claims = await must(
      ctx.supabase.rpc("content_claim_file", {
        p_scope: entry.scope,
        p_organization_id: organizationId,
        p_sha256: entry.file.sha256,
        p_byte_size: entry.file.bytes,
        p_content_type: entry.file.content_type,
      }),
      "claiming the file row"
    );
    const claim = claims[0];
    fileId = claim.file_id;
    log(claim.claimed ? "file row claimed" : `file row already recorded (${claim.status}); reusing it`);
    if (claim.status !== "active") {
      const upload = await ctx.supabase.storage
        .from(LIBRARY_BUCKET)
        .upload(claim.object_path, bytes, { contentType: entry.file.content_type, upsert: false, cacheControl: "31536000" });
      if (upload.error && !/exist/i.test(upload.error.message ?? "")) refuse(`upload failed (${upload.error.message})`);
      // Read back and re-hash: this also proves an object left by an earlier interrupted run.
      const back = await ctx.supabase.storage.from(LIBRARY_BUCKET).download(claim.object_path);
      if (back.error) refuse(`reading the stored object back failed (${back.error.message})`);
      const stored = Buffer.from(await back.data.arrayBuffer());
      if (sha256(stored) !== entry.file.sha256) refuse("the stored object does not match the manifest; the file stays pending");
      await must(
        ctx.supabase.from("content_files").update({ status: "active" }).eq("id", fileId).eq("status", "pending").select("id"),
        "activating the file"
      );
      const now = await must(ctx.supabase.from("content_files").select("status").eq("id", fileId).single(), "re-reading the file");
      if (now.status !== "active") refuse("the file did not become active");
    }
  }

  const row = revisionRow(entry, { organizationId, sourceFileId: fileId, key });
  const inserted = await ctx.supabase.from("content_revisions").insert(row).select("id").single();
  if (inserted.error) {
    if (inserted.error.code !== "23505") refuse(`inserting the revision failed (${inserted.error.message})`);
    const again = await must(ctx.supabase.from("content_revisions").select("id").eq("ingest_key", key).single(), "re-reading the revision");
    log(`another run ingested it first: revision ${again.id}`);
    return;
  }
  log(`ingested: revision ${inserted.data.id} (review_required)${fileId ? `, file ${fileId}` : ""}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// approve / withdraw
// ---------------------------------------------------------------------------------------------------------------------

const REVISION_SUMMARY =
  "id, scope, organization_id, title, edition, document_type, delivery, rights_status, redistribution, shareable_across_orgs, review_status";

async function loadRevision(ctx, id) {
  if (!isUuid(id)) refuse("--revision=<uuid> is required");
  const rev = await must(ctx.supabase.from("content_revisions").select(REVISION_SUMMARY).eq("id", id).maybeSingle(), "reading the revision");
  if (!rev) refuse("no such revision");
  return rev;
}

async function cmdApprove(ctx, flags) {
  const rev = await loadRevision(ctx, flags.revision);
  if (!["draft", "review_required"].includes(rev.review_status)) refuse(`the revision is ${rev.review_status}, not under review`);
  const reviewer = typeof flags.reviewer === "string" ? flags.reviewer.trim() : "";
  if (!reviewer) refuse('--reviewer="<name>" is required');
  const plan = { schema: PLAN_SCHEMA, command: "approve", target: ctx.target, revision: rev, reviewer, note: flags.note ?? null };
  if (!decide(plan, flags, ctx.target)) return;
  const updated = await must(
    ctx.supabase
      .from("content_revisions")
      .update({ review_status: "approved", reviewed_by: reviewer, reviewed_at: new Date().toISOString(), review_note: flags.note ?? null })
      .eq("id", rev.id)
      .eq("review_status", rev.review_status)
      .select("id"),
    "approving"
  );
  if (updated.length !== 1) refuse("the revision changed meanwhile; nothing was approved");
  log(`approved: revision ${rev.id}`);
}

async function cmdWithdraw(ctx, flags) {
  const rev = await loadRevision(ctx, flags.revision);
  if (rev.review_status !== "approved") refuse(`the revision is ${rev.review_status}; only an approved revision is withdrawn`);
  const note = typeof flags.note === "string" ? flags.note.trim() : "";
  if (!note) refuse('--note="<why>" is required');
  const linked = await must(
    ctx.supabase.from("documents").select("id, asset_id, organization_id, visibility").eq("content_revision_id", rev.id),
    "reading the linked documents"
  );
  const plan = { schema: PLAN_SCHEMA, command: "withdraw", target: ctx.target, revision: rev, note, linked_documents: linked };
  if (!decide(plan, flags, ctx.target)) return;
  const updated = await must(
    ctx.supabase.from("content_revisions").update({ review_status: "withdrawn", review_note: note }).eq("id", rev.id).eq("review_status", "approved").select("id"),
    "withdrawing"
  );
  if (updated.length !== 1) refuse("the revision changed meanwhile; nothing was withdrawn");
  log(`withdrawn: revision ${rev.id}; ${linked.length} linked document(s) stop showing it`);
}

// ---------------------------------------------------------------------------------------------------------------------
// link / unlink
// ---------------------------------------------------------------------------------------------------------------------

async function cmdLink(ctx, flags) {
  const rev = await must(
    ctx.supabase
      .from("content_revisions")
      .select(`${REVISION_SUMMARY}, manufacturer, model`)
      .eq("id", isUuid(flags.revision) ? flags.revision : "00000000-0000-0000-0000-000000000000")
      .maybeSingle(),
    "reading the revision"
  );
  if (!rev) refuse("--revision=<uuid> must name an existing revision");
  if (rev.review_status !== "approved") refuse(`the revision is ${rev.review_status}; only an approved revision is linked`);

  let document = null;
  let assetId;
  if (flags.document) {
    if (!isUuid(flags.document)) refuse("--document=<uuid>");
    document = await must(
      ctx.supabase
        .from("documents")
        .select("id, organization_id, asset_id, title, document_type, visibility, url, storage_path, content_revision_id")
        .eq("id", flags.document)
        .maybeSingle(),
      "reading the document"
    );
    if (!document) refuse("no such document");
    if (document.storage_path) refuse("an asset's own hosted file is never relinked (E4A): its file would be left behind");
    if (document.content_revision_id === rev.id) refuse("the document already uses this revision");
    assetId = document.asset_id;
  } else {
    if (!isUuid(flags.asset)) refuse("--document=<uuid> or --asset=<uuid> is required");
    if (!flags.title || flags.title === true) refuse('--title="…" is required for a new document');
    assetId = flags.asset;
  }
  const asset = await must(
    ctx.supabase.from("assets").select("id, organization_id, asset_code, make, model").eq("id", assetId).maybeSingle(),
    "reading the asset"
  );
  if (!asset) refuse("no such asset");
  if (rev.scope === "tenant" && rev.organization_id !== asset.organization_id) refuse("a tenant revision is linked only within its own organization");

  const visibility = document ? document.visibility : flags.visibility === "public" ? "public" : "private";
  if (visibility === "public") {
    const allowed = rev.redistribution === "public-host" || (rev.delivery === "link" && rev.redistribution === "link-only");
    if (!allowed) refuse("this revision's rights do not allow a public document");
  }
  const mismatch = applicabilityProblem(asset, rev);
  const accepted = typeof flags["accept-applicability"] === "string" ? flags["accept-applicability"].trim() : "";
  if (mismatch && !accepted) refuse(`${mismatch}. If the operator has checked it applies, re-run with --accept-applicability="<why>".`);

  const plan = {
    schema: PLAN_SCHEMA,
    command: "link",
    target: ctx.target,
    revision: { id: rev.id, title: rev.title, edition: rev.edition, delivery: rev.delivery, scope: rev.scope },
    asset: { id: asset.id, asset_code: asset.asset_code, organization_id: asset.organization_id },
    document: document
      ? {
          id: document.id,
          title: document.title,
          visibility: document.visibility,
          before: { url: document.url, content_revision_id: document.content_revision_id },
          after: { url: null, content_revision_id: rev.id },
        }
      : {
          id: "new",
          title: String(flags.title),
          document_type: typeof flags.type === "string" ? flags.type : rev.document_type,
          visibility,
          after: { content_revision_id: rev.id },
        },
    applicability: mismatch ? { mismatch, accepted_because: accepted } : "matches",
  };
  if (!decide(plan, flags, ctx.target)) return;
  await assertProtectedRoutes(ctx);
  if (document) {
    let query = ctx.supabase.from("documents").update({ url: null, content_revision_id: rev.id }).eq("id", document.id);
    query = document.url === null ? query.is("url", null) : query.eq("url", document.url);
    query = document.content_revision_id === null ? query.is("content_revision_id", null) : query.eq("content_revision_id", document.content_revision_id);
    const updated = await must(query.select("id"), "linking the document");
    if (updated.length !== 1) refuse("the document changed meanwhile; nothing was linked");
    log(`linked: document ${document.id} → revision ${rev.id}`);
  } else {
    const inserted = await must(
      ctx.supabase
        .from("documents")
        .insert({
          organization_id: asset.organization_id,
          asset_id: asset.id,
          title: plan.document.title,
          document_type: plan.document.document_type,
          visibility,
          content_revision_id: rev.id,
        })
        .select("id")
        .single(),
      "creating the document"
    );
    log(`linked: new document ${inserted.id} on ${asset.asset_code} → revision ${rev.id}`);
  }
  await assertProtectedRoutes(ctx);
}

async function cmdUnlink(ctx, flags) {
  if (!isUuid(flags.document)) refuse("--document=<uuid> is required");
  const restoreUrl = typeof flags["restore-url"] === "string" ? flags["restore-url"] : "";
  if (!/^https:\/\//i.test(restoreUrl)) refuse("--restore-url=<https url> is required: the link the document goes back to");
  const document = await must(
    ctx.supabase.from("documents").select("id, asset_id, title, url, storage_path, content_revision_id").eq("id", flags.document).maybeSingle(),
    "reading the document"
  );
  if (!document) refuse("no such document");
  if (!document.content_revision_id) refuse("the document is not linked to the library");
  const plan = {
    schema: PLAN_SCHEMA,
    command: "unlink",
    target: ctx.target,
    document: {
      id: document.id,
      title: document.title,
      before: { url: null, content_revision_id: document.content_revision_id },
      after: { url: restoreUrl, content_revision_id: null },
    },
  };
  if (!decide(plan, flags, ctx.target)) return;
  await assertProtectedRoutes(ctx);
  const updated = await must(
    ctx.supabase
      .from("documents")
      .update({ url: restoreUrl, content_revision_id: null })
      .eq("id", document.id)
      .eq("content_revision_id", document.content_revision_id)
      .select("id"),
    "unlinking"
  );
  if (updated.length !== 1) refuse("the document changed meanwhile; nothing was unlinked");
  await assertProtectedRoutes(ctx);
  log(`unlinked: document ${document.id} is an external link again`);
}

// ---------------------------------------------------------------------------------------------------------------------
// quarantine (a reversible move of one row-less object; nothing is ever deleted)
// ---------------------------------------------------------------------------------------------------------------------

async function objectEntry(ctx, objectPath) {
  const folder = objectPath.split("/").slice(0, -1).join("/");
  const name = objectPath.split("/").pop();
  const entries = await must(ctx.supabase.storage.from(LIBRARY_BUCKET).list(folder, { limit: 100, search: name }), "listing the object");
  return entries.find((e) => e.name === name && e.id) ?? null;
}

async function cmdQuarantine(ctx, flags) {
  const object = typeof flags.object === "string" ? flags.object : "";
  let from = object;
  let to;
  if (flags.undo) {
    const m = /^quarantine\/\d{8}\/(.+)$/.exec(object);
    if (!m || !CONTENT_OBJECT.test(m[1])) refuse("--undo needs --object=quarantine/<yyyymmdd>/<original content-library path>");
    to = m[1];
    if (await objectEntry(ctx, to)) refuse("an object already exists at the original path; nothing is overwritten");
  } else {
    const hours = flags["older-than-hours"] === undefined ? 48 : Number(flags["older-than-hours"]);
    if (!Number.isInteger(hours) || hours < 0) refuse("--older-than-hours must be a whole number of hours");
    if (ctx.target !== "local" && hours < 48) refuse("staging and Production quarantine only objects at least 48 hours old");
    if (!CONTENT_OBJECT.test(object)) refuse("--object must be a content-library object path (library/… or org/<org>/content/…)");
    const row = await must(ctx.supabase.from("content_files").select("id").eq("object_path", object).maybeSingle(), "checking for a row");
    if (row) refuse("the object has a content_files row: it is in use and is never quarantined");
    const entry = await objectEntry(ctx, object);
    if (!entry) refuse("no such stored object");
    if (Date.now() - Date.parse(entry.created_at) < hours * HOUR_MS) refuse(`the object is less than ${hours} hours old; an ingest may still be finishing it`);
    to = `quarantine/${new Date().toISOString().slice(0, 10).replace(/-/g, "")}/${object}`;
  }
  const plan = { schema: PLAN_SCHEMA, command: "quarantine", target: ctx.target, undo: Boolean(flags.undo), from, to };
  if (!decide(plan, flags, ctx.target)) return;
  if (!flags.undo) {
    // Re-check right before the move: a row that appeared meanwhile means the object is in use.
    const row = await must(ctx.supabase.from("content_files").select("id").eq("object_path", from).maybeSingle(), "re-checking for a row");
    if (row) refuse("a row appeared for the object; it was not moved");
  }
  await must(ctx.supabase.storage.from(LIBRARY_BUCKET).move(from, to), "moving the object");
  if (!flags.undo) {
    const row = await must(ctx.supabase.from("content_files").select("id").eq("object_path", from).maybeSingle(), "re-checking for a row");
    if (row) {
      await must(ctx.supabase.storage.from(LIBRARY_BUCKET).move(to, from), "moving the object back");
      refuse("a row appeared during the move; the object was moved back");
    }
  }
  log(`moved ${from} → ${to}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// report
// ---------------------------------------------------------------------------------------------------------------------

async function listObjects(ctx, prefix) {
  const out = [];
  for (let offset = 0; ; offset += 1000) {
    const page = await must(ctx.supabase.storage.from(LIBRARY_BUCKET).list(prefix, { limit: 1000, offset }), `listing ${prefix || "/"}`);
    for (const item of page) {
      const name = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.id === null) out.push(...(await listObjects(ctx, name)));
      else out.push(name);
    }
    if (page.length < 1000) return out;
  }
}

async function cmdReport(ctx) {
  const revisions = await must(
    ctx.supabase.from("content_revisions").select(`${REVISION_SUMMARY}, supersedes_revision_id, created_at`).order("created_at"),
    "reading revisions"
  );
  const files = await must(ctx.supabase.from("content_files").select("id, scope, organization_id, object_path, status, created_at"), "reading files");
  const links = await must(
    ctx.supabase.from("documents").select("id, asset_id, organization_id, content_revision_id").not("content_revision_id", "is", null),
    "reading links"
  );
  const linksByRevision = new Map();
  for (const l of links) linksByRevision.set(l.content_revision_id, (linksByRevision.get(l.content_revision_id) ?? 0) + 1);
  log(`${revisions.length} revision(s), ${files.length} file(s), ${links.length} linked document(s)`);
  for (const r of revisions) {
    log(`  ${r.id}  ${r.review_status.padEnd(15)} ${r.scope.padEnd(7)} ${r.delivery.padEnd(6)} links ${linksByRevision.get(r.id) ?? 0}  ${r.title}${r.edition ? ` (${r.edition})` : ""}`);
  }
  // A newer approved revision that supersedes one still pinned somewhere: those assets need a review, never an
  // automatic relink.
  const superseded = revisions.filter((r) => r.review_status === "approved" && r.supersedes_revision_id);
  for (const newer of superseded) {
    const pinned = links.filter((l) => l.content_revision_id === newer.supersedes_revision_id);
    if (pinned.length) log(`REVIEW: ${pinned.length} document(s) still use ${newer.supersedes_revision_id}, superseded by ${newer.id}`);
  }
  const stale = files.filter((f) => f.status === "pending" && Date.now() - Date.parse(f.created_at) > PENDING_STALE_MS);
  for (const f of stale) log(`STALE PENDING: file ${f.id} (an unfinished ingest; re-run it to finish)`);
  const known = new Set(files.map((f) => f.object_path));
  const objects = [...(await listObjects(ctx, "library")), ...(await listObjects(ctx, "org"))];
  const rowless = objects.filter((name) => !known.has(name));
  for (const name of rowless) log(`NO ROW: stored object ${name} (report only; once 48 h old, quarantine --object=<path> moves it aside)`);
  log(`superseded pins ${superseded.length ? "listed above" : "none"}; stale pending ${stale.length}; objects with no row ${rowless.length}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// archive / verify / restore
// ---------------------------------------------------------------------------------------------------------------------

async function cmdArchive(ctx, flags) {
  const root = typeof flags.out === "string" ? path.resolve(flags.out) : "";
  const problems = archiveRootProblems(root, { repoRoot: REPO });
  if (problems.length > 0) refuse(`--out is not acceptable: ${problems.join("; ")}`);
  const files = await must(ctx.supabase.from("content_files").select("*").order("id"), "reading files");
  const revisions = await must(ctx.supabase.from("content_revisions").select("*").order("id"), "reading revisions");
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const final = path.join(root, `content-library-${ctx.target}-${stamp}`);
  const dir = `${final}.partial`;
  mkdirSync(dir, { recursive: true });
  const objects = [];
  for (const file of files.filter((f) => f.status === "active")) {
    const download = await ctx.supabase.storage.from(LIBRARY_BUCKET).download(file.object_path);
    if (download.error) refuse(`downloading file ${file.id} failed (${download.error.message})`);
    const bytes = Buffer.from(await download.data.arrayBuffer());
    if (sha256(bytes) !== file.sha256) refuse(`file ${file.id} does not match its recorded SHA-256; the archive is incomplete`);
    writeObject(dir, bytes);
    objects.push({ bucket: LIBRARY_BUCKET, name: file.object_path, sha256: file.sha256, bytes: bytes.length });
  }
  writeJson(dir, "rows/content_files.json", files);
  writeJson(dir, "rows/content_revisions.json", revisions);
  writeJson(dir, "objects.json", objects);
  const sums = buildSums(dir);
  writeFileSync(path.join(dir, "SHA256SUMS"), sums);
  writeJson(dir, "manifest.json", {
    schema: ARCHIVE_SCHEMA,
    kind: "content-library",
    status: "complete",
    target: ctx.target,
    created_at: new Date().toISOString(),
    tables: {
      content_files: { rows: files.length, table_hash: tableHash(files) },
      content_revisions: { rows: revisions.length, table_hash: tableHash(revisions) },
    },
    objects: objects.length,
    object_bytes: objects.reduce((sum, o) => sum + o.bytes, 0),
    data_files_sha256: sha256(sums),
  });
  renameSync(dir, final);
  const verdict = verifyArchiveDir(final);
  if (!verdict.ok) refuse(`the written package does not verify: ${verdict.problems.join("; ")}`);
  log(`archived ${revisions.length} revision(s), ${files.length} file row(s), ${objects.length} object(s) to ${final}`);
}

function cmdVerifyArchive(flags) {
  const dir = typeof flags.dir === "string" ? path.resolve(flags.dir) : "";
  if (!dir || !existsSync(dir)) refuse("--dir=<package directory> is required");
  const verdict = verifyArchiveDir(dir);
  if (verdict.manifest?.kind !== "content-library") verdict.problems.push("this is not a content-library package");
  if (verdict.problems.length > 0) refuse(`the package does not verify:\n  - ${verdict.problems.join("\n  - ")}`);
  log(`verified: ${verdict.manifest.tables.content_revisions.rows} revision(s), ${verdict.manifest.objects} object(s)`);
}

/** The columns a restored row must already match when it exists (never review fields of a revision). */
const FROZEN = {
  content_files: ["id", "scope", "organization_id", "object_path", "sha256", "byte_size", "content_type"],
  content_revisions: ["id", "scope", "organization_id", "ingest_key", "delivery", "source_file_id", "presentation_file_id", "title", "edition"],
};

async function cmdRestoreArchive(ctx, flags) {
  if (ctx.target !== "local") refuse("restore-archive runs on the local stack only");
  const dir = typeof flags.dir === "string" ? path.resolve(flags.dir) : "";
  const verdict = verifyArchiveDir(dir);
  if (!verdict.ok || verdict.manifest?.kind !== "content-library") refuse("the package does not verify as a content-library package");
  const read = (rel) => JSON.parse(readFileSync(path.join(dir, ...rel.split("/")), "utf8"));
  const tables = { content_files: read("rows/content_files.json"), content_revisions: read("rows/content_revisions.json") };
  const client = new pg.Client({ connectionString: ctx.dbUrl });
  await client.connect();
  let inserted = 0;
  let skipped = 0;
  const skippedFiles = new Set();
  try {
    await client.query("begin");
    // The rows are restored exactly as archived (approved revisions included), so the row guards are bypassed for
    // this transaction only. Replica mode also skips foreign-key checks, so the references are re-checked below;
    // CHECK and UNIQUE constraints still apply.
    await client.query("set local session_replication_role = replica");
    for (const [table, rows] of Object.entries(tables)) {
      for (const row of rows) {
        // A tenant's own rows come back with that organization (its tenant package); without it they are skipped.
        if (row.organization_id) {
          const org = await client.query(`select 1 from public.organizations where id = $1`, [row.organization_id]);
          if (org.rowCount === 0) {
            skipped += 1;
            if (table === "content_files") skippedFiles.add(row.object_path);
            continue;
          }
        }
        const existing = (await client.query(`select * from public.${table} where id = $1`, [row.id])).rows[0];
        if (existing) {
          for (const column of FROZEN[table]) {
            if (String(existing[column] ?? "") !== String(row[column] ?? "")) refuse(`${table} ${row.id} exists with a different ${column}`);
          }
          continue;
        }
        const columns = Object.keys(row);
        await client.query(
          `insert into public.${table} (${columns.map((c) => `"${c}"`).join(", ")}) values (${columns.map((_, i) => `$${i + 1}`).join(", ")})`,
          columns.map((c) => row[c])
        );
        inserted += 1;
      }
    }
    const dangling = Number(
      (
        await client.query(`
          select
            (select count(*) from public.content_files f
              where f.organization_id is not null and not exists (select 1 from public.organizations o where o.id = f.organization_id))
          + (select count(*) from public.content_revisions r
              where r.organization_id is not null and not exists (select 1 from public.organizations o where o.id = r.organization_id))
          + (select count(*) from public.content_revisions r
              where (r.source_file_id is not null and not exists (select 1 from public.content_files f where f.id = r.source_file_id))
                 or (r.presentation_file_id is not null and not exists (select 1 from public.content_files f where f.id = r.presentation_file_id))
                 or (r.derived_from_revision_id is not null and not exists (select 1 from public.content_revisions x where x.id = r.derived_from_revision_id))
                 or (r.supersedes_revision_id is not null and not exists (select 1 from public.content_revisions x where x.id = r.supersedes_revision_id)))
          as n`)
      ).rows[0].n
    );
    if (dangling > 0) refuse(`the restored rows would leave ${dangling} broken reference(s); nothing was restored`);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
  let uploaded = 0;
  const typeByPath = new Map(tables.content_files.map((f) => [f.object_path, f.content_type]));
  for (const object of read("objects.json")) {
    if (skippedFiles.has(object.name)) continue;
    const bytes = readFileSync(path.join(dir, "objects", object.sha256));
    const existing = await ctx.supabase.storage.from(LIBRARY_BUCKET).download(object.name);
    if (!existing.error) {
      if (sha256(Buffer.from(await existing.data.arrayBuffer())) !== object.sha256) refuse(`stored object ${object.name} differs from the archive`);
      continue;
    }
    const contentType = typeByPath.get(object.name);
    if (!contentType) refuse(`the archive has no file row for ${object.name}`);
    const up = await ctx.supabase.storage.from(LIBRARY_BUCKET).upload(object.name, bytes, { contentType, upsert: false, cacheControl: "31536000" });
    if (up.error) refuse(`uploading ${object.name} failed (${up.error.message})`);
    uploaded += 1;
  }
  log(
    `restored ${inserted} row(s) and ${uploaded} object(s); existing rows and objects matched the archive` +
      (skipped ? `; ${skipped} row(s) of organizations not on this stack were skipped (they return with their tenant package)` : "")
  );
}

// ---------------------------------------------------------------------------------------------------------------------

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (command === "verify-archive") return cmdVerifyArchive(flags);
  if (![...WRITE_COMMANDS, ...READ_COMMANDS].includes(command)) {
    refuse(`unknown command "${command ?? ""}". Commands: ${[...WRITE_COMMANDS, ...READ_COMMANDS].join(", ")}`);
  }
  const target = String(flags.target ?? "");
  if (!TARGETS.includes(target)) refuse(`--target must be one of ${TARGETS.join(", ")}`);
  const ctx = connect(target);
  const run = {
    ingest: cmdIngest,
    approve: cmdApprove,
    link: cmdLink,
    unlink: cmdUnlink,
    withdraw: cmdWithdraw,
    quarantine: cmdQuarantine,
    report: cmdReport,
    archive: cmdArchive,
    "restore-archive": cmdRestoreArchive,
  }[command];
  await run(ctx, flags);
}

// Exit codes are set, not forced: process.exit() while a request socket is still closing trips a libuv assertion on
// Windows ("UV_HANDLE_CLOSING"). The process ends once open sockets close (seconds at most).
main().catch((error) => {
  if (error instanceof Refusal) {
    console.error(`\n${TAG} REFUSING TO RUN\n\n  ${error.message}\n`);
    process.exitCode = 1;
    return;
  }
  console.error(`\n${TAG} FAILED: ${error?.message ?? error}\n`);
  process.exitCode = 2;
});
