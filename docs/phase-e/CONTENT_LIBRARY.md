# Content library (Engineering Phase E4A)

A small curated library of equipment documents. One approved revision is stored once and used by many assets. Rights
decide what may be hosted, shared or only linked. Removing one asset's link never removes a file something else uses.
It is not a document-management system: there is no customer upload into it, no editing, no automatic versioning.

**Built:** migration `0042_content_library.sql`, the operator tool `scripts/content/content-library.mjs`
(`npm run content:<target> -- <command>`), the scan page and dashboard changes, the Phase E tooling updates, and the
tests listed in "Tests". The approval record and the rollout are in `WORK_LOG.md`, "E4A".

## 1. Three classes

| Class | Stored as | Used by | Rule |
|---|---|---|---|
| **Library**: platform-curated, rights-cleared | `content_revisions.scope = 'library'`, no organization. Hosted bytes in the private bucket `content-library` at `library/<file id>.<ext>` | Any organization's documents, once the operator approved the revision | Hosting needs `public-host` with a recorded basis. A link-only entry hosts nothing |
| **Tenant**: one customer's own | `scope = 'tenant'` plus `organization_id`. Bytes at `org/<org>/content/<file id>.<ext>` in the same bucket | That organization's documents only | Never visible to, or matched against, another organization |
| **External-only** | A revision with `delivery = 'link'`: the official URL, no bytes | Library or tenant, as above | Linking an official URL needs no hosting rights |

- **Customer uploads in the dashboard are unchanged:** one file per asset in the `documents` bucket, through the existing
  direct-upload contract. They never enter the library on their own.
- **Publicly downloadable is not a licence,** and the same hash never grants sharing: a match finds bytes only inside
  the same class (the library, or one organization), and only the operator tool asks.
- **The five unknown-rights files** that E2C made private stay exactly as they are.

## 2. Rights (enforced by the database, `content_revisions` CHECK constraints)

- Library content is `public-host` or `link-only`; hosted library content is `public-host`.
- `public-host` is never `unknown` or `purchased-private`.
- `cc-by` / `cc-by-sa` need an attribution and a licence URL (shown on the page, with "adapted" for a derived copy).
- `oem-permission` needs a `permission_ref` (where the permission is kept, with its hash).
- `blocked` can never be approved. Only library content is `shareable_across_orgs`.
- A document becomes public only if its revision's rights allow it (the link guard; members get "permission denied" or
  a check error, never a silent change).

**Recorded decision (operator, 2026-11-27):** the two Big Tex owner's manuals are hosted, credited "Big Tex Trailer
Manufacturing, LLC". The permission is Big Tex's reply of 2026-11-03, kept in the source vault at
`e2a/oem/bigtex/big-tex-permission-reply.txt` (SHA-256 `2f15baf4…a817`). The Bobcat E20 and Cat 301.5 manuals stay links
(both are sold; Mulemark has no hosting rights). The E2A source register keeps its entries as approved in E2A; for
hosting, `docs/phase-e/library/library-manifest.json` is the record.

## 3. Model (migration 0042)

- **`content_files`:** the exact bytes: scope, organization, object path (from the row's random id, so a name never
  reveals a hash), sha256, size, type (PDF, PNG, JPEG, WebP), status `pending` → `active`. Unique sha256 within the
  library and within each organization. Immutable apart from that one status step; an active file is never deleted
  (except a tenant's, when its organization itself is deleted).
- **`content_revisions`:** one catalog entry per exact revision: manufacturer, model, configuration, serial range, model
  years, applicability notes, document type, title, edition, language, part number, version label; source URL, retrieval
  date, the source's own last-modified date (never rewritten); rights; delivery; `source_file_id` (the exact source
  bytes) and an optional `presentation_file_id` (a derived copy, with a derivation note); `derived_from_revision_id` (a
  quick guide or pictogram points at its source manual); `supersedes_revision_id`; review status `draft` →
  `review_required` → `approved` → `withdrawn`, reviewer and date; `ingest_key` (unique). A revision always starts under
  review: approval is a separate step, even when bytes match an earlier file. Approved revisions are frozen; the only
  later change is to `withdrawn`. Approved and withdrawn revisions are never deleted.
- **`documents.content_revision_id`:** an asset's document pinned to one exact approved revision, never "the latest".
  A newer revision changes nothing until the operator relinks (see `content:report`).

### Three gaps closed in the same migration

They existed before E4A and would have been worse with shared files. Each is now a constraint or a rule, checked
against existing rows when 0042 is applied (the preflight below must return zeros first).

1. **Anonymous reads skipped the scan page's checks.** The anon document rule and the file rule now require
   `asset_publicly_eligible(asset)`: public, not archived, page published, organization active, at least one active tag
   (the scan page's own test, `lib/public/resolve.ts`). Library-linked rows are never handed to visitors directly.
2. **A member could attach a document to another organization's asset.** `documents (asset_id, organization_id)` now
   references `assets (id, organization_id)`.
3. **The anon file rule matched on path alone.** A stored path must sit under its row's own organization folder
   (`documents_storage_path_in_org`), and the public file rule checks the folder too. One stored file backs at most one
   row (`documents_storage_path_key`), and every document has exactly one target: a link, its own file or a revision.

### Who can do what

| | Visitors (anon) | Members (incl. staff, and the platform owner) | Operator tool (service role) |
|---|---|---|---|
| Library tables | No access | No access (tested) | Read and write |
| Library-linked documents | Through `public_asset_content(asset)` only: eligible, approved, rights allow | Their own organization's, through `org_document_content(asset)`; retitle, make private, remove the link | Link, unlink, create |
| Set `content_revision_id` | Refused | Refused (42501), the platform owner included | Allowed, within the rules |
| `content-library` files | Sign only an eligible public library document's served file | Sign files linked from their own organization's documents, and their organization's own files | Upload (never overwrite) and read |
| Claim bytes by hash | Refused | Refused | `content_claim_file` only |

## 4. Procedures (`npm run content:<local|staging|production> -- <command>`)

Every write is planned first. Without `--apply` the tool prints the plan (and writes it to `--plan-out=<file>`). Local
applies with `--apply`; staging and Production apply only with `--apply --approved-plan=<file>`, which must equal the
plan computed at apply time. Hosted plans go outside the repository and outside OneDrive. The service role key comes
from the target's env file and is never printed.

1. **Ingest** `ingest --entry=<id>` (tenant entries add `--org=<uuid>`).
   - The entry comes from `docs/phase-e/library/library-manifest.json`. A hosted entry names one vault file by path,
     size and SHA-256; the bytes must match exactly.
   - Content checks (`scripts/lib/content-inspect.mjs`): the type comes from the bytes; a PDF must open with `pdf-lib`
     (in a worker, with a timeout) and carry no JavaScript, launch actions, embedded files, XFA, RichMedia, submit or
     import actions, additional actions or an action OpenAction, jumps into other files (`GoToR`, `GoToE`),
     multimedia, 3D, or links other than web, mail or phone, judged on every parsed object (earlier definitions
     included). Encrypted or unparsable PDFs are refused. Nothing in a file is ever executed.
   - **Second parser (E4B):** pdf-lib reads the file front to back, so an object a crafted cross-reference table hides
     inside stream data is not seen by it. Every PDF is therefore also read by pdf.js (`pdfjs-dist`, in its own capped
     worker, eval off, no fonts, CMaps or network), which follows the cross-reference table: scripts, open and
     additional actions, attachments, annotations and their links, form fields, outlines, XFA and encryption. The two
     verdicts are merged, and the file is refused when the parsers disagree (one fails, or they count different
     pages). Remaining limit: pdf.js reports only what its own viewer acts on, so a Launch, SubmitForm or ImportData
     action hidden from pdf-lib is caught only when the hiding also changes the page count or breaks one parser.
   - Then: claim the one file row for those bytes in their class → upload without overwrite → read back and re-hash →
     mark it active → insert the revision as `review_required`. Run twice, or twice at once, it ends with the same rows.
   - On the local stack only, `--manifest=<file> --vault=<dir>` replace the tracked manifest and the vault (the
     synthetic rehearsal uses them); staging and Production refuse both.
2. **Approve** `approve --revision=<uuid> --reviewer="<name>" [--note=…]`. Applicability and rights are reviewed even when
   the bytes match an earlier file.
3. **Link** `link --revision=<uuid> --document=<uuid>` (an existing external-link document) or `--asset=<uuid>
   --title="…" [--visibility=public]` (a new one). The asset's make and model must match the revision, or the operator
   records why with `--accept-applicability="…"`. An asset's own hosted file is never relinked. On Production the four
   protected routes are re-checked before and after.
4. **Unlink** `unlink --document=<uuid> --restore-url=<https url>`: the exact rollback of a link.
5. **Withdraw** `withdraw --revision=<uuid> --note="…"`: the takedown. Every page stops serving it at once.
6. **Report** `report`: revisions and their links, documents still pinned to a superseded revision (to review; nothing
   relinks automatically), stale pending files, and stored objects with no row.
7. **Quarantine** `quarantine --object=<path>` (and `--undo`): moves one stored object that has no row and is at least
   48 hours old to `quarantine/<date>/…`, reversibly. Nothing is deleted. Only the local stack may go below 48 hours
   (`--older-than-hours=N`).
8. **Archive** `archive --out=<abs root>`; `npm run content:verify-archive -- --dir=<package>`; on the local stack,
   `restore-archive --dir=<package>` (rows of organizations that are not on the stack are skipped: they come back with
   their tenant package; any broken reference stops the restore before it commits).

### External retrieval (`--fetch`; `scripts/lib/content-fetch.mjs`)

Only the URL a reviewed manifest entry names, on the manifest's host allowlist. No crawling, guessing or scraping, and
nothing fetched is published automatically (it lands as `review_required`). Runs on the operator's machine, never on the
app's servers.
- HTTPS on port 443 only; no credentials in the URL; no cookies or authorization headers sent; proxy settings ignored.
- Every address the name resolves to must be public (loopback, private, link-local, CGNAT, unique-local, multicast,
  reserved and cloud-metadata addresses, and IPv4-mapped or NAT64 forms of them, are refused), and the connection is
  pinned to the address that was checked.
- Redirects are followed by hand, at most 3, each one re-checked from scratch.
- A deadline and a byte cap (50 MB) apply, counted after decompression.

## 5. Serving, caching and links

- **From Storage, not through the app:** the scan page signs the served file (presentation copy if any, else the source)
  for 1 hour with the anonymous client, as for an asset's own files. Bytes go straight from Supabase Storage to the
  phone. Nothing streams through a Vercel function.
- **Signed URLs are never stored,** in the database or anywhere else. Each page view signs again.
- **No eager bytes:** the page shows the title and two short muted lines ("PDF · 4.1 MB · Rev. March 2020", then
  "Courtesy of Big Tex Trailer Manufacturing, LLC"); the file loads only when tapped. No new scan-page JavaScript (the
  lines are rendered on the server). Sizes use the dashboard's binary MB.
- **Caching:** a library path is used once (a new file is a new path), so uploads carry a one-year cache lifetime
  (Storage records `max-age=31536000`). That does not make downloads cheaper. Measured on staging (2026-11-30):
  - a signed download reaches the browser as `private, no-cache`;
  - Supabase's CDN caches per signed link: a repeat of the same link can come from the edge, but a newly signed link
    does not, and every page view signs again.
  - So the cost worksheet (§9) counts every download as uncached egress, and that is what happens. The scan page itself
    is dynamic and is never shared between visitors.
- **Revocation has limits.** Withdrawing a revision (or making a document private, or unpublishing a page) stops new
  links at once. A link already handed out keeps working until it expires (at most 1 hour), and a file someone already
  downloaded is theirs. Revocation is not a promise to erase copies.
- **Quality:** the library stores the OEM's bytes exactly. A presentation copy (for example a smaller PDF) is optional,
  checked for legible text, warnings and diagrams first, and recorded as derived. The Big Tex manuals are served as
  published, including the OEM's own placeholder lug-nut torque table.
- **The Manual button is deterministic:** documents are ordered by type, then oldest first, then id.

## 6. Lifecycle, cleanup and deletion

- **E4A deletes no library file.** Removing a document's link (the dashboard's "Remove from this asset") deletes only
  that row. Withdrawal is the takedown. Library rows and files stay, so pinned revisions, approvals and history keep
  their bytes.
- **Asset deletion and organization deletion:** an asset with documents still cannot be deleted in the app. An
  organization deletion cascades its documents and its own tenant rows; library rows are untouched (tested).
- **`npm run cleanup:orphans:<target>`** now also reports the `content-library` bucket, report only: objects with a row
  are referenced, objects with no row are counted (named with `--verbose`). Nothing in that bucket is ever a deletion
  candidate. `content:<target> -- quarantine` is the only action, and it is reversible.
- **Races:** linking needs an approved revision with active files, and nothing deletes an active file, so a link can
  never race a deletion. Ingest claims the row before uploading, so an object of an unfinished ingest always has a row.
- **A future release path (not built):** retire rather than delete; lock the revision, then the file; refuse while any
  document links any revision using the file, while an approved revision derives from it, or while a retention list
  names it; remove the object through the Storage API only after that commits; dry run and quarantine first.

## 7. Backups and restore

- **Library package:** `content:<target> -- archive --out=<root>` writes every content row and every active file
  (checked against its recorded SHA-256), in the Phase E package format (`verifyArchiveDir` re-checks it offline).
  Keep it with the other archives (`%USERPROFILE%\Mulemark-Ops-Archive`), with a second copy on separate media.
- **Tenant packages** (`phase-e:archive:*`) now also export the organization's own files in `content-library` and, as
  `library.json`, the library revisions and files its documents use. A restore inserts library rows only when missing
  (an existing one must match on the columns that never change) and uploads a shared file only when missing (re-hashing
  one already there); it never rewrites library rows for one tenant. The reset planner reads library rows as shared
  records and never writes them.
- **Rehearsal (local suite):** one shared manual on two tenants' assets; archive both tenants and the library; wipe;
  restore; both links serve the same bytes; removing one tenant's link leaves the other's served.
- **The 2026-11-23 Production package** (`northridge-production-20261123T162851Z`, the pre-cutover rollback point) was
  taken under the pre-0042 schema graph. It restores into a local copy reset to its own migrations, then migrated
  forward (`DEMO_RECOVERY_RUNBOOK.md`); it no longer drives a Production rollback directly.
- **The rollback point from 0042 to 0043** was `northridge-production-20261201T002025Z` (manifest `1bb71fc4…`), taken
  right after 0042 and before any link. `northridge-production-20261201T211820Z` (manifest `a30a00b8…`) was taken after
  the showcase links and carries the library rows and both files in `library.json`. Both are in
  `%USERPROFILE%\Mulemark-Ops-Archive\e4a\`, with verified copies on the USB backup drive. Since 0043 (E4B) changed the
  graph, they restore into a copy reset to their own migrations (`DEMO_RECOVERY_RUNBOOK.md`).
- **The rollback point from 0043 to 0044** was `northridge-production-20261204T211734Z` (manifest `3a49bf72…`,
  2026-12-04), taken right after 0043; its `library.json` holds the 4 approved revisions and both files. It is in
  `%USERPROFILE%\Mulemark-Ops-Archive\e4b\`, with a verified copy on the USB backup drive. Since 0044 (E5A) changed
  the graph, it restores into a copy reset to its own migrations (`DEMO_RECOVERY_RUNBOOK.md`).
- **The rollback point since 0044** is `northridge-production-20261207T170255Z` (manifest `b91aab95…`, 2026-12-07),
  taken right after 0044; its `library.json` again holds the 4 approved revisions and both files. It is in
  `%USERPROFILE%\Mulemark-Ops-Archive\e5a\`, with a verified copy on the USB backup drive.
- **Staging's library** keeps the E4A rehearsal's revision of `bigtex-owners-2020` (`f5416767…`), withdrawn, and its
  file. A repeat ingest of that entry on staging converges on the withdrawn revision, so hosting it there again needs a
  new manifest entry that supersedes it.

## 8. Read-only preflight (staging, then Production, before 0042)

Run in the SQL editor of the target; it only reads. The first row must be all zeros, or 0042 would fail (and must not
be forced). The second query lists public documents the tightened rule will stop showing to visitors (expected: only
pages a visitor could not open anyway).

```sql
select
  (select count(*) from public.documents d join public.assets a on a.id = d.asset_id where d.organization_id <> a.organization_id) as asset_org_mismatch,
  (select count(*) from public.documents where storage_path is not null and storage_path not like 'org/' || organization_id::text || '/%') as path_outside_org,
  (select count(*) from public.documents where num_nonnulls(url, storage_path) <> 1) as not_one_target,
  (select count(*) from (select 1 from public.documents where storage_path is not null group by storage_path having count(*) > 1) s) as shared_paths;

select a.organization_id, count(*) as public_documents_hidden_from_visitors
from public.documents d
join public.assets a on a.id = d.asset_id
join public.organizations o on o.id = a.organization_id
left join public.equipment_pages p on p.asset_id = a.id
where d.visibility = 'public' and a.public_status = 'public' and a.archived_at is null
  and (p.is_published is not true or o.status <> 'active'
       or not exists (select 1 from public.qr_links q where q.asset_id = a.id and q.status = 'active'))
group by 1;
```

## 9. Cost worksheet

Assumptions are marked **(A)**. Plan figures were read on 2026-11-30 from https://supabase.com/pricing and
https://supabase.com/docs/guides/platform/manage-your-usage/egress; check them again before quoting any price.

| Supabase plan | File storage | Egress per month | Largest file | Backups |
|---|---|---|---|---|
| Free (Production today) | 1 GB | 5 GB uncached + 5 GB cached (one quota across database, auth and Storage) | 50 MB | None automatic |
| Pro, from $25/month | 100 GB, then $0.0213 per GB | 250 GB uncached (then $0.09/GB) + 250 GB cached (then $0.03/GB) | 500 GB | Daily, kept 7 days (whether they include Storage files is not stated) |

**Measured:** the two hosted Big Tex manuals are 10,019,448 bytes together (4,298,192 + 5,721,256). The five private
legacy files are 15,903,962 bytes. Today the showcase serves manuals only to its own visitors.

**Example customers** (A): a manual averages 8 MB; one manual per model; 4 assets per model; 10 scans per asset per
month; 5% of scans open the manual; no cache hits counted (worst case: every signed download is uncached egress).

| Customer | Models | Unique manual bytes (one copy per model) | One copy per asset (before E4A) | Manual downloads / month | Manual egress / month |
|---|---|---|---|---|---|
| 25 assets | 6 | 48 MB | 200 MB | 13 | 0.1 GB |
| 100 assets | 25 | 200 MB | 800 MB | 50 | 0.4 GB |
| 250 assets | 63 | 504 MB | 2.0 GB | 125 | 1.0 GB |

- **Deduplication** cuts stored bytes by the assets-per-model factor (4× here), and a library manual shared by several
  customers is stored once for all of them.
- **On Free,** one 250-asset customer's manuals (about 0.5 GB) already take half of the 1 GB of file storage, and every
  customer's downloads share the 5 GB egress quota with everything else. Expect to move to Pro around the second or
  third mid-size customer. On Pro the example customers stay far inside 100 GB and 250 GB.
- **Backups** of the library are local packages on the operator's machine and a second medium: no cloud cost, about the
  size of the unique bytes.
- Files over 50 MB cannot be stored on Free (the bucket caps them at 50 MB anyway); such a manual would be linked, or
  split into a presentation copy with the source kept in the vault.

## 10. Tests

- **Security suite** (`tests/security/content-library.test.ts`): sharing within a rights class; identical private files
  of two tenants kept apart (signing, listing, the read functions); no member, the platform owner included, can link or
  claim a hash; gaps 2 and 3; exactly one target; rights block a public document; tenant revisions stay in their
  organization; draft page, disabled tag and suspended organization hide documents from visitors; approved revisions are
  frozen and pinned; withdrawal stops serving; unlinking one organization keeps the other's file; organization deletion
  with linked documents; concurrent identical claims converge; exact grants on tables, functions and the bucket.
- **Unit tests:** the fetcher and the content checks (`scripts/lib/content-fetch.test.mjs`,
  `content-inspect.test.mjs`); the manifest and plan helpers (`content-library.test.mjs`); the scan page's merge, order
  and detail lines (`lib/public/documents-server.test.ts`, `library-meta.test.ts`); the dashboard helpers and preview
  (`lib/documents/library.test.ts`); exports; the cleanup report (`orphan-media.test.mjs`).
- **Local suite:** the two-tenant restore rehearsal and duplicate ingest convergence (`tests/phase-e-local`).
- **Unchanged behaviour:** the D4.1 hosted PDF, HEIC document and external-link cases, end-to-end tests and the
  walkthrough.
