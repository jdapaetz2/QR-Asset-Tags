# Abandoned-Upload Cleanup — Runbook (Phase A4; hardened in D4.1)

Browsers upload straight to storage **before** the row that references the object exists: public and staff
submission photos (migration 0037), hosted documents and asset cover images (0038). In-request failures clean up after
themselves — objects that fail verification are deleted, unclaimed objects under a submission are removed after the
row commits, a refused document or cover save removes its upload, and deleting a document or asset removes its file
after the row is gone. `scripts/cleanup-orphan-media.mjs` is the **operator backstop** for what still slips through:
a form abandoned after uploading, a process killed between upload and save, or a best-effort removal that failed
(logged as `document_object_orphaned` / `asset_cover_orphaned`, without the path).

**Invariant:** it deletes only *bytes with no record*. Anything a row references is never touched
(see [`STORAGE_MEDIA_LIFECYCLE.md`](STORAGE_MEDIA_LIFECYCLE.md)).

## What it covers

| Bucket | Managed path | Referenced by | Deletion candidate (≥ 48 h old) | Reported for review only |
|---|---|---|---|---|
| `submissions` | `org/{org}/asset/{asset}/submission/{id}/{file}` | a `form_submissions` row with that id | every object under an id with **no row**, when all of them are old enough | objects under a recorded submission that its `media_urls` do not list |
| `documents` | `org/{org}/asset/{asset}/documents/{id}/{id}.{ext}` | any `documents.storage_path` | an object no row points at | document rows whose file is missing |
| `public-assets` | `org/{org}/asset/{asset}/cover/{uuid}.{ext}` | any `assets.cover_image_url` or `organizations.logo_url` naming it | an object no stored URL names (including covers of deleted assets) | — |
| `public-assets` | `org/{org}/logo/{uuid}.{ext}` | as above | as above | — |
| `content-library` (E4A) | `library/{file id}.{ext}`, `org/{org}/content/{file id}.{ext}` | a `content_files.object_path` | **never** (report only) | objects with no row, counted (named with `--verbose`); objects with no row that are under 48 h old are counted apart |
| any | anything else (legacy paths, demo artwork, placeholders) | — | **never** | counted as "outside the managed paths" |

**Onboarding batch uploads (E4B)** follow the same rules: a batch uploads each cover under a new name per attempt and
attaches it only after verifying it in the same run, so an interrupted or stale upload is an unreferenced
`public-assets` cover, counted as too new for 48 hours and a deletion candidate after that, with this tool's own
confirmation. The batch ledger (`onboarding_batch_items.result.orphaned_object`) names any upload it left on purpose.
Its manuals go through the content library's store, so they are never deletion candidates.

**The content library is report-only.** Its files back approved revisions that many assets may share, so no
`--delete` run ever considers them. The only action on a stored object with no row is the content tool's reversible
`npm run content:<target> -- quarantine --object=<path>` (moves it under `quarantine/<date>/`; `--undo` moves it
back). See [`phase-e/CONTENT_LIBRARY.md`](phase-e/CONTENT_LIBRARY.md) §6.

## Safety

- **Report by default.** Nothing is deleted without `--delete` **and** `--confirm=<target>:<count>`, where the count
  is the candidate count the same run finds. If anything changed since the report, the count differs and the run
  refuses. Production also needs `--acknowledge-production-deletion`.
- **Target stated twice.** `--target` (fixed in the npm script) must equal `MULEMARK_TARGET` (from the env file),
  and the Supabase URL must resolve to that target: the staging ref from `STAGING_SUPABASE_REF`, the known production
  ref, or a loopback URL for local. Anything unrecognised is treated as production and refused.
- **Strict arguments.** Unknown or repeated flags, and numbers that are not plain whole numbers, stop the run —
  no silent defaults. The age floor is 48 hours on staging and production (signed upload URLs last 2 hours and saves
  refuse objects older than 24 hours); only `local` may go lower.
- **Bounded.** At most `--max-delete` objects per run (default 50, hard cap 200), oldest first.
- **Re-checked.** Immediately before each removal the tool asks the database again whether anything references the
  object; one that became referenced is skipped, and a re-check that errors stops the run. Objects are removed one at
  a time through the Storage API with a per-object result.
- **Quiet output.** Counts and bytes by kind and organization. Object paths appear only with `--verbose`. Keys and
  signed URLs are never printed.
- **Never scheduled.** It is a manual operator tool; there is no cron or automatic deletion.
- **Retention hold (Engineering Phase E1).** Objects under an organization prefix that is held in
  `docs/phase-e/manifests/northridge-archive-boundary.json#retention` are never candidates. That covers every
  Northridge object, including those an E2C cutover leaves unreferenced. They are counted as "retention hold". The
  tool stops if it cannot read that manifest. Only the operator releases the hold, after Phase E closes, by setting
  `hold_active: false` with `released_at` and `approval_ref`. On 2026-09-13 a run removed 11 unreferenced Northridge
  objects. After a cutover, archived objects would look unreferenced in the same way, and the hold keeps them.

## Who runs it

The **platform operator** only. It needs the service-role key and is a CLI script, not a route — customer roles cannot
reach it.

## How to run

Staging (`.env.staging.local` carries the URL, key, `STAGING_SUPABASE_REF` and `MULEMARK_TARGET=staging`):

```bash
npm run cleanup:orphans:staging
npm run cleanup:orphans:staging -- --verbose
npm run cleanup:orphans:staging -- --delete --confirm=staging:12
```

Production (`.env.local` carries the URL and key; the untracked `.env.production-ops.local` holds only
`MULEMARK_TARGET=production`):

```bash
npm run cleanup:orphans:production
```

Deleting on production is a separate, explicitly approved step: review the report, then re-run with
`--delete --confirm=production:<count> --acknowledge-production-deletion`. D4.1 ran reports only.

Flags: `--older-than-hours=N` (≥ 48 hosted), `--max-delete=N` (1–200), `--verbose`, `--delete`,
`--confirm=<target>:<count>`, `--acknowledge-production-deletion`. Exit codes: 0 done, 1 stopped or a removal failed,
2 refused (arguments, target or confirmation).

## Reading the report

- **candidates** — what a deleting run would consider, by kind (`submission`, `document`, `cover`, `logo`) and by
  organization.
- **kept** — referenced objects, objects newer than the threshold (or with no known age), and objects outside the
  managed paths.
- **for review** — never deleted. Extra objects under a recorded submission, or document rows whose file is missing,
  point at a failed in-request cleanup or a manual storage change; look at them with `--verbose` before acting.

## D4.1 reports (no deletion)

- **Staging, 2026-09-12** (after the D4.1 QA runs): 31 objects scanned, **0 candidates**, 31 referenced; for review:
  2 document rows without a file — the seeded "Staging QA operator manual (public)" and "Staging QA internal notes
  (private)" rows from the 2026-08-19 staging seed, which never had files. Not a D4.1 defect.
- **Production, 2026-09-12:** 111 objects scanned, **11 candidates (5.5 MB), all submission photos** of the
  Northridge Rentals demo organization with no `form_submissions` row and older than 48 hours; 100 referenced; nothing
  for review.
- **Production deletion, 2026-09-13 (operator-approved; "they are all trial/test photos"):** a fresh report showed the
  same 11 candidates (123 objects scanned, 112 referenced, nothing newer than 48 hours or outside the managed paths —
  the transient failed QA upload left no objects). `npm run cleanup:orphans:production -- --delete
  --confirm=production:11 --acknowledge-production-deletion` removed **11 of 11 (5.5 MB)**, each re-checked just
  before removal, 0 skipped, 0 failed. A follow-up report: 112 objects, **0 candidates**, 112 referenced, nothing for
  review.

## Local smoke test

Against the local stack (`npx supabase start`), with the local URL and service-role key exported and
`MULEMARK_TARGET=local`:

1. Upload an object with the service role to an unreferenced managed path, e.g.
   `org/<uuid>/asset/<uuid>/documents/<id>/<id>.pdf` in `documents`.
2. `node scripts/cleanup-orphan-media.mjs --target=local --older-than-hours=0 --verbose` → it is a candidate.
3. Insert a `documents` row with that `storage_path` → re-run → it is kept (record wins).
4. Delete the row, then re-run with `--delete --confirm=local:<count>` → the object is removed.

Unit tests: `scripts/lib/orphan-media.test.mjs` (arguments, target, grammars checked against the application's path
rules, planning, confirmation, re-check and stop rules).
