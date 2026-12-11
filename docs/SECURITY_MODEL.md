# Security Model — Mulemark (MVP)

Security is multi-tenant from day one and enforced in the database with Supabase row-level security (RLS), not just in the UI. The UI may hide things, but the database is the boundary that actually protects data.

## Principles

The system must support multi-tenant organization isolation from the first migration. Customer admins can only access their own organization's data. Public QR pages expose only published public content and require no login. Public users can create form submissions but cannot list or read them. Public users can upload media only through form-submission flows. Admin users can view submissions only for their own organization. The platform owner can manage all organizations. Private notes, internal notes, billing info, and submissions are never shown on public pages.

## Roles and access

**Platform owner** (`platform_owner`) — full access across all organizations: create organizations and admin users, manage any org's assets, view all QR links, view usage/submissions across organizations.

**Customer admin** (`customer_admin`) — full access scoped to a single organization: manage org profile, assets, equipment pages, documents, QR links, and review that org's submissions.

**Customer staff** (`customer_staff`) — same org scope as customer admin, for the limited day-to-day loop. **The admin/staff split is now defined and route-enforced** (Wave 3N.1): configuration surfaces (Settings, Users, Export, Tag requests, Templates, Import) require `customer_admin` server-side via `requireCustomerAdminOrgId`, while operational surfaces (Dashboard, Assets + detail, Submissions, Rentals, Analytics, and the staff scan workflow) allow both roles. Navigation visibility matches these guards. **The same split is now enforced independently at the database** (Phase A3.1, migration 0032 — applied): administrative write policies require `is_current_org_admin()`, so a `customer_staff` cannot write organization config, tag requests, or templates via direct PostgREST. See "Role enforcement at the database" below. **One operational exception (migration 0046):** permanently deleting an asset is `customer_admin` only, and only for an asset with no history; staff archive instead. See "Machine deletion and history" below.

**Public scanner** — anonymous, no auth. Read-only access to published public content; insert-only access to form submissions and their media.

## Tenancy enforcement (RLS)

Every tenant-scoped table (`assets`, `qr_links`, `equipment_pages`, `documents`, `form_submissions`, `scan_events`, `activity_log`, `profiles`) carries `organization_id`. RLS policies resolve the caller's organization from their `profiles` row (via `auth.uid()`) and restrict rows accordingly:

- Authenticated non-owner users may read/write rows only where `organization_id` matches their own profile's organization.
- `platform_owner` policies bypass the org match (a role check in the policy) so the owner can operate across organizations.
- A request for another organization's data returns zero rows / is rejected by the policy — denial happens in Postgres, not in application code.
- **Exception, `activity_log` (migration 0045):** members may read and add lines but never edit or delete them; only
  the platform owner edits or deletes. See "Activity log (migration 0045)".

RLS is enabled on all tenant tables before any data is loaded. No table relies solely on application-layer filtering.

## Public access rules

The public equipment page is served by an anonymous role. It may read:

- An `equipment_pages` row only where `is_published = true` and the parent asset's `public_status` permits public display.
- The parent asset's public-safe fields only (name, code, category, photo, support contacts) — never `internal_notes`.
- `documents` only where `visibility = 'public'` and, since migration 0042, only when the asset passes the scan page's
  own checks (`asset_publicly_eligible`: public, not archived, page published, organization active, an active tag).
  Library-linked documents are never read directly; visitors get them through `public_asset_content(asset)`.
- Organization public-branding fields only (name/label, logo, color, support contact, powered-by label, website) — never billing fields.

The public role may **insert** into `form_submissions`, but has **no select/update/delete** on submissions. Since migration 0037 it has **no storage write policy**: public photos reach the private `submissions` bucket only through server-issued, path-bound signed upload URLs. It cannot list or read storage objects.

Browsers without JavaScript are served copies of the public scan and form routes under `/nojs/…` (reached through
the `?nojs=1` rewrite in `lib/public/nojs.ts`; `noindex`). They run the same page code — the same
`resolvePublicEquipment` eligibility and the same form actions — only without a streamed loading skeleton, and the
scan copy records no scan (the visit's first request already did).

Admin hosted documents (up to 50 MB, private `documents` bucket) and asset cover images (up to 5 MB, public bucket)
also upload **browser → storage directly** (`lib/storage/direct-upload.ts`), because both can exceed Vercel's 4.5 MB
request limit. `prepareDocumentUpload` / `prepareCoverUpload` require a signed-in user with an organization, an asset
visible under RLS and valid declared metadata, then sign ONE server-built path with the user's **own RLS client** — so
the org storage policies (0002, 0005) still decide the organization. The save (`createDocument` / `updateAsset`)
re-parses the claimed path for this organization and asset and verifies the stored object (type, extension, size,
leading bytes; `lib/storage/verify-object.ts`) before any row references it; a failing object is deleted. **No
service-role importer was added.** An unfinalized document object is never publicly readable (0006 requires a public
`documents` row).

## Submissions and uploads

Public users submit forms with the asset prefilled and not editable; the server validates that the asset/QR exists and derives `organization_id` server-side rather than trusting client input. Media uploads:

- Are restricted by allowed file types and a maximum file size — checked on the declared metadata before an upload
  URL is issued, enforced again by the bucket (JPEG/PNG/WebP, 10 MB; migration 0037), and re-verified on the stored
  object (size, stored type, magic bytes) before any row references it.
- Go **browser → storage directly** when JavaScript runs, because Vercel refuses Function request bodies over 4.5 MB
  before the app runs. A prepare action runs the honeypot, rate limiter, live tag resolution and caps, then mints one
  signed upload URL per photo, bound to one server-built path
  (`org/{org}/asset/{asset}/submission/{id}/{uuid}.{ext}`), valid 2 h, no overwrite. The submit action carries only
  text plus the claimed paths; the server re-derives the prefix, lists it, verifies each claimed object, deletes
  objects that fail verification and, after the row commits, any unclaimed extras (`lib/forms/media-verify.ts`).
  Staff flows mint with their own RLS client, so the org upload policy still applies. Without JavaScript the form
  posts small photos (under 4 MB in total) through the server action.
- Are identified by their **bytes**, never the extension or declared type (Engineering Phase D4.1). The browser
  converts HEIC/AVIF/GIF and oversized photos to JPEG before upload, but that is convenience only: the server verifies
  every stored photo, cover and logo as JPEG/PNG/WebP by leading bytes with a readable frame size (≤ 40 MP,
  ≤ 16,384 px per side, read from up to 1 MB) and refuses a claimed object uploaded more than 24 hours earlier.
  No-JavaScript and logo uploads get the same byte check before anything is stored. The HEIC decoder (libheif-js,
  LGPL-3.0) runs only in the user's own browser worker on their own file and is never loaded by the scan page. Private
  hosted documents may hold HEIC/HEIF/AVIF originals (migration 0039); `submissions` and `public-assets` still accept
  only JPEG/PNG/WebP. Deleting a document removes its row before its file; deleting an asset removes its managed cover.
- Are stored in organization-scoped storage paths (e.g. `org/{organization_id}/...`).
- Are not publicly listable; public users can upload through forms only and cannot enumerate or read other files.
- Admin users can view uploads only for their own organization.

Anti-abuse: a **honeypot** field (fixed internal `company_website`) is the first layer, plus a **shared-store
rate limiter** (Phase A4). Public writes (damage/support/return/acknowledgement) run a preflight limit check
**before** any resolve/upload/insert, so a limited request incurs no storage/DB/notification cost and returns a
generic message that reveals no asset/org state. The limiter is a private Postgres fixed-window counter
(`rate_limit_counters`) driven by an atomic SECURITY DEFINER RPC `rate_limit_touch`, callable by **service_role
only** (trusted server code in `lib/ratelimit/limiter.ts`) — production-safe across serverless instances where
process memory would not be. Keys are `(action, salted-IP-hash, salted-short-code-hash)` — **never a raw IP**,
NAT-friendly (per short code), stricter for media-bearing writes; thresholds are centralized in
`lib/ratelimit/policy.ts`. **Scans stay unlimited** (product rule). Failed uploads are cleaned up best-effort
(`lib/forms/cleanup.ts`), a client idempotency token makes a rapid resubmit a PK no-op, and an operator
abandoned-upload tool (`scripts/cleanup-orphan-media.mjs`: service role, report by default, submissions + documents +
covers + logos, target stated twice and verified, `--confirm=<target>:<count>` plus a production acknowledgement to
delete, per-object re-check, never scheduled) is the backstop. See `docs/ORPHAN_MEDIA_CLEANUP.md`.

## Privacy / data minimization

Raw IP addresses are not stored. `scan_events.ip_hash` holds a hashed or truncated value sufficient for basic dedup/analytics. Internal notes, private documents, billing fields, and submissions never appear on public surfaces. The activity log records actor, action, and entity for auditability without storing sensitive payloads in plaintext where avoidable.

**Notification logs (Phase A5)** emit only redacted, structured `[notifications]` records: event, outcome, org id, reference, the recipient **domain** and a **redacted** recipient (`r***@domain`), and provider metadata (id/status/attempts/failure class). They never contain the full recipient address, the message body, a media URL (the email builders never include media), the Resend API key, the auth header, or a raw IP. Email is always best-effort and never blocks a submission.

**Actionable notifications (Engineering Phase D, closed at D5 2026-09-14).**

- **The saved record is authoritative.** The deferred job carries identifiers only; the notifier reloads the committed submission, and the asset scoped to the scheduling organization, and refuses any mismatch (`record_missing`, `organization_mismatch`, `asset_mismatch`, `form_type_mismatch`, `origin_mismatch`, `asset_missing`). Nothing is sent and only the class is logged.
- **No browser-chosen recipient.** Recipients come only from the organization's stored settings through `lib/notifications/routing.ts`; the forms have no recipient input, stored addresses are re-validated before every send, and each recipient gets its own provider request (never To+CC/BCC). Only a customer admin can change notification settings, and the database refuses an urgent switch without an address (CHECK, migration 0034; refused live in D5).
- **Preview never sends.** `lib/notifications/send.ts` returns `dry_run` / `preview_environment` before any credential is read (observed live again 2026-09-13).
- **Scheduled summary.** `/api/cron/return-digest` accepts only Production and a constant-time `CRON_SECRET` bearer (a bare 401 otherwise); the run ledger `notification_digest_runs` is service-role only (0036); every query is organization-scoped.
- **Email content.** No storage path, bucket, signed URL, raw JSON or original filename. Previews are at most three server-generated, metadata-stripped JPEGs from the submission's own objects, referenced by `cid:`. Links are the canonical host plus normalized `tel:` / `mailto:`; no link changes state.
- **Logs and keys.** Counts, route, coarse failure class and a redacted recipient only; idempotency keys carry a recipient hash, never an address.
- **No automatic state change.** Notification code never writes asset, rental or submission status.
- **Evidence.** `lib/notifications/*.test.ts`, the security suite, and the live D5 record in `docs/PHASE_D_NOTIFICATION_READINESS.md` (design §15.7).

## Role enforcement at the database (Phase A3.1, migration 0032 — APPLIED)

`customer_admin` / `customer_staff` are application roles in `profiles.role`; both authenticate as the Postgres
`authenticated` role. Until migration 0032 **no policy read `profiles.role` except to test `= 'platform_owner'`**, so
customer write policies were pure org-membership checks. 0032 adds:

- **`current_profile_role()`** and **`is_current_org_admin()`** — SECURITY DEFINER, `STABLE`, `search_path` locked,
  scope derived from `auth.uid()` only; disabled profiles and suspended orgs fail closed (same gating as
  `current_org_id()`).
- **`protect_profile_privileged_fields`** (BEFORE UPDATE on `profiles`) — makes `role`, `organization_id`, and
  `status` immutable for the caller. This closes a **critical self-escalation**: `profiles_update` (0001) validated
  only *which row* was written, so any authenticated user could set their own `role` to `platform_owner` via
  PostgREST and gain cross-tenant access. Carve-outs: platform owner; trusted server context (`auth.uid() is null` —
  service-role/definer, unreachable by anon under `profiles_update`); and the narrow invite→set-password
  self-activation (`invited` → `active` with role/org unchanged).
- **Role-aware WRITE policies** on `organizations`, `tag_requests`, `tag_request_assets`,
  `equipment_page_templates`, `inspection_templates`, `inspection_category_defaults` — customer writes now require
  `is_current_org_admin()`. **Every SELECT predicate is unchanged**, because staff operational reads depend on them
  (`organizations` for `/dashboard`'s active-org check, `tag_requests` for briefing counts).

**Untouched by design:** `assets`, `asset_rental_sessions`, `form_submissions`, and storage — the staff outbound/return
RPCs (`start_outbound_rental`, `complete_staff_return`) are **SECURITY INVOKER**, so staff INSERT/UPDATE rights on
those tables are load-bearing. (0046 later limited DELETE on `assets`, `asset_rental_sessions` and `form_submissions`;
0047 narrowed INSERT and UPDATE on the last two to the columns and rows the app and these functions write, and they
still work: "History rows (migration 0047)".)

**Server layer (independent of the DB):** every administrative server action now calls `requireCustomerAdmin(OrgId)`.
Next server actions are independently invocable POST endpoints, so an admin-only *page* is not a guard for the action
it renders.

## Tag request internal columns (migration 0035)

`tag_requests.production_notes`, `platform_viewed_at` and `platform_viewed_by_profile_id` are the platform owner's
working data. Until 0035 they were protected only by the app not selecting them: `authenticated` held table-wide
SELECT and the select policy is organization-scoped, so any customer admin or staff member could read them for their
own organization through the API. RLS cannot restrict columns, so 0035 uses privileges:

- **Column-level SELECT.** Table-wide SELECT is revoked from `authenticated` and re-granted on every column except
  those three. **A column added to `tag_requests` later is not readable by customers until it is added to that
  grant.** RLS policies and INSERT/UPDATE/DELETE privileges are unchanged.
- **Owner-only functions.** The platform owner uses the same `authenticated` role, so the owner console reads the
  internal fields through `owner_tag_request_internal(uuid)` and marks requests viewed through
  `mark_tag_request_viewed(uuid)` — SECURITY DEFINER, `search_path` locked, gated on `is_platform_owner()`, no rows /
  `false` for anyone else, anon execute revoked. Service-role reach is unchanged.
- **Insert protection.** `protect_tag_request_insert` (BEFORE INSERT) coerces `status` to `requested`, clears
  `production_notes`, `delivered_at`, `completed_at` and the viewed markers, and sets `requested_by_profile_id` to the
  caller — for every caller except the platform owner and trusted server context (`auth.uid() is null`), the same
  carve-outs as `protect_profile_privileged_fields`.
- **Order matters.** `REVOKE` of a table privilege also removes that privilege's column-level grants, so the revoke
  always precedes the column grant.
- **Local test parity.** `tests/security/setup/grants.ts` re-grants hosted default privileges after migrations, so it
  re-runs 0035's own `local-parity` revoke+grant block verbatim; any future migration that revokes from
  `authenticated` must be added there too (the list is `LOCAL_PARITY_MIGRATIONS` in `scripts/lib/local-stack.mjs`;
  0042 is on it).

## Content library (migration 0042, Engineering Phase E4A)

Full rules: `docs/phase-e/CONTENT_LIBRARY.md`.

- **Who writes it.** `content_files` and `content_revisions` are revoked from anon and authenticated and written only
  by the operator tool (`scripts/content/content-library.mjs`, service role, on the operator's machine; no app module
  gained a service-role import). Members, the platform owner included, can neither read the tables nor set
  `documents.content_revision_id`: the SECURITY DEFINER trigger `documents_content_link_guard` refuses (42501) any
  request that carries a signed-in user or the anon role. Members may still retitle a linked document, make it private
  or remove the link.
- **Rights are constraints.** Library content is `public-host` or `link-only`; hosted library content is
  `public-host`; `public-host` needs a rights basis; Creative Commons needs attribution and a licence URL; OEM
  permission needs a recorded reference; `blocked` is never approved. A document is public only if its revision's
  rights allow it.
- **No cross-tenant matching.** sha256 is unique within the library and within one organization only, and only
  `content_claim_file` (service role) looks bytes up by hash, so a customer's file is never matched, revealed or reused
  for another organization.
- **Reads.** Visitors: `public_asset_content(asset)` (eligible asset, approved revision, rights allow, document public)
  and the `content-library` file rule, which signs only an eligible public library document's served file. Members:
  `org_document_content(asset)` for their own organization, and the member file rule (files linked from their own
  documents, and their organization's own files). Nothing lists the bucket.
- **Three earlier gaps closed in the same migration:** anon document and file reads now apply the scan page's checks;
  a document must belong to its asset's organization (`documents (asset_id, organization_id)` → `assets (id,
  organization_id)`); a stored path sits under its own organization folder, is unique, and the public file rule
  checks the folder too.
- **Tests:** `tests/security/content-library.test.ts`.

## Onboarding batch (migration 0043, Engineering Phase E4B)

- **Who:** the platform operator, from their own machine (`npm run onboard:<target>`), with the service role. The
  key never reaches the app or a browser, and no app code imports the batch (`scripts/onboarding/batch-guard.test.mjs`).
  No public endpoint, no self-signup, no queue.
- **Guard first** (`scripts/lib/onboarding-target.mjs`): the target's own project; never the Northridge showcase or a
  Demo-plan organization; during E4B hosted runs only into tracked onboarding test organizations; hosted writes need a
  clean git tree and an approved plan identical to the one computed now.
- **Scoping without RLS:** the service role bypasses RLS, so every tenant read and write names the organization
  explicitly; `lib/onboarding/batch/snapshot.test.ts` fails on an unscoped query. Ledger items carry a composite
  foreign key to their batch's organization.
- **Drafts only:** private assets, unpublished pages, no QR rows (codes at release, E5A), documents linked only to
  approved revisions through the 0042 link guard; nothing published, invited or emailed. Customer-supplied maker PDFs
  stay staff-only without a rights basis.
- **Files:** photos re-encoded with metadata stripped (no GPS) to the dashboard's cover profile and verified with the
  same `verifyClaimedObject` rules; PDFs must pass both parsers (pdf-lib and pdf.js); reader caps against
  decompression bombs, hidden sheets, formula injection, external links and hostile file names.
- **Ledger:** `onboarding_batches` / `onboarding_batch_items` are service-role only (RLS on, no policies; revoked from
  anon and authenticated). `onboarding_take_lease` / `onboarding_release_lease`: service role only.
- **Owner preview** (`/owner/organizations/[id]/assets/[assetId]/preview`): platform owner only (`requireRole`),
  read through the owner's own RLS access and filtered by the organization in the URL; inert; public documents only.
  `org_document_content` answers the platform owner for it (members still see only their own organization).
- **Dashboard import changes (same engine):** refuses codes with hidden or control characters, reports page and QR
  failures instead of swallowing them, inserts (never upserts) pages.
- **Tests:** `tests/security/rls/onboarding.test.ts`, `tests/security/content-library.test.ts` (owner preview read),
  `lib/onboarding/actions.test.ts`, `lib/onboarding/batch/*.test.ts`, `tests/phase-e-local/onboarding.local.test.ts`.

## Launch approval (migration 0044, Engineering Phase E5A)

Design and commands: `docs/phase-e/LAUNCH_APPROVAL.md`.

- **Who:** a customer's **active Administrator** reviews, asks for changes, approves and withdraws
  (`/dashboard/launch`, in `ADMIN_ONLY`). Staff, invited-but-not-active users, disabled users, suspended organizations
  and other organizations are refused by the page and by every function (`launch_caller_kind`: owner, customer or
  nothing). The **platform owner** sees every version and records changes, an approval or a withdrawal only **on the
  customer's instruction** (who, their title, how, when, a reference), stored as `owner_on_instruction` and never shown
  like the customer's own approval. The **operator** (service role, the batch CLI) prepares and releases; nobody else
  can.
- **No direct writes:** the six `launch_*` tables have RLS on and select-only grants (all revoked from anon,
  authenticated and the service role, then select granted to authenticated and the service role; anon gets nothing).
  Reads: the owner, and the organization's active Administrators (`launch_admin_org()`); holds are also readable by
  the organization's members, for the "waiting" label. Writes happen only inside SECURITY DEFINER functions:
  `launch_request_changes`, `launch_approve`, `launch_withdraw` (authenticated, then checked per caller);
  `launch_prepare`, `launch_start_release`, `launch_release_asset`, `launch_finish_release` (service role only);
  `launch_status`, `launch_render_ack` (authenticated and service role). Anon executes only `launch_hold_active`, which
  the read backstop needs. A local-parity block re-applies these privileges after the local harness's blanket grant.
- **The gate binds every role, the service role included:** three triggers keep a held machine private, its page
  unpublished and without a QR row (`assets_launch_gate`, `equipment_pages_launch_gate`, `qr_links_launch_gate`; the
  page and QR triggers lock the machine row first). A held machine can't change its id or organization, and a
  signed-in member can't delete it. The hold is placed by the database when the batch inserts a planned machine. The
  refusal is SQLSTATE `MH001`; server actions show it in plain words (`lib/launch/errors.ts`).
- **Approval integrity:** `launch_approve` locks the version, recomputes every machine's hash from live rows and
  refuses a stale, replayed, superseded or mismatched version; the approval stores the rendered wording, its SHA-256,
  its version (`pilot-1`) and the version hash, append-only. The release recomputes each machine's hash again under
  locks and holds back any machine that changed since approval. Hashes are computed only in SQL, with `TimeZone = UTC`.
- **Hardening for every organization (no screen changes):**
  - **G1** a page and a QR link must belong to their machine's organization (composite keys to
    `assets(id, organization_id)`), so one organization can't attach a published page or an active code to another's
    machine;
  - **G2** a signed-in user who isn't the owner can't change a QR row's code, machine, organization or URL, and only
    the owner deletes a QR row (`protect_qr_governance`, restrictive delete policy);
  - **G3** the coverage trigger locks the organization row, so two requests can't both take the last covered slot;
  - **G4** the `public-assets` bucket can be listed only by the owner and the members of the folder's organization
    (public links keep working); anonymous listing of draft photos is closed;
  - **G5** anonymous reads never return a held machine, even if its flags were set behind the triggers' back
    (`asset_publicly_eligible()` and `assets_public_select` check the hold).
- **Tag files:** written by the operator only, never creating a code; staging and local files are marked TEST and
  never authorized for manufacture; the Production URL is checked with `productionBaseUrlIssue`.
- **Tests:** `tests/security/rls/launch.test.ts` (roles, no direct writes, the gate per role, the backstop, G1–G3),
  `tests/security/storage.test.ts` (G4), `tests/phase-e-local/launch.local.test.ts`, `tests/e2e/launch/`,
  `lib/launch/*.test.ts`.

## Activity log (migration 0045)

`activity_log` is the internal audit trail. Until 0045 it had one policy for every command (`activity_log_rw`, 0001),
so any signed-in member of an organization, staff included, could edit or delete its lines and add lines naming
someone else or carrying any time (found in Engineering Phase E5A). Since 0045 it is **append-only for members**:

- **Read:** members (Administrators and staff) read their own organization's lines; the platform owner reads every
  organization's (`activity_log_select`, unchanged).
- **Add:** members add lines to their own organization, the owner to any, and every signed-in line must name the
  caller's own profile as `actor_user_id` (`activity_log_insert`). `authenticated` may insert only the content columns
  (`organization_id`, `actor_user_id`, `action`, `entity_type`, `entity_id`, `metadata_json`), so the database sets
  `id` and `created_at`: no backdated line, no chosen id, no upsert onto an existing line.
- **Edit and delete:** the platform owner only (`activity_log_update`, `activity_log_delete`), by the operator's
  decision of 2026-12-07; members can no longer edit or delete any line, their own included. Because the owner keeps
  the table grant, a member's attempt is refused by the policies: it changes 0 rows without an error.
- **anon:** no policy and, since 0045, no privilege at all. `TRUNCATE`, `REFERENCES` and `TRIGGER` (hosted default
  privileges) are revoked from both `anon` and `authenticated`.
- **Unchanged:** the service role and the table owner. The onboarding batch writes its run lines with the service role
  and no actor; the Phase E audit, archive, reset and restore tools read and write as the service role or `postgres`.
  Foreign-key actions run as the table owner, so deleting an organization still removes its lines and deleting a
  profile still clears `actor_user_id`. One app screen uses the table: the owner's page editor (below) adds one
  line per save, as the owner, and lists a machine's lines on its edit page.
- **Local parity:** the grants sit in a `local-parity` block, re-applied after the local harness's blanket grant
  (`scripts/lib/local-stack.mjs`).
- **Tests:** `tests/security/rls/activity-log.test.ts` (catalog and privileges; reads, inserts and refusals for
  admin_a, staff_a, admin_b, the owner and anon; members' edits and deletes change nothing; the owner and the service
  role keep their powers).

## The owner's page edits (2026-12-11, no migration)

After E5B, the platform owner can change one machine's page on the customer's instruction: Owner › Organizations › the
customer › **Machines** › Edit (`app/(platform)/owner/organizations/[organizationId]/machines` and
`.../assets/[assetId]/edit`). It changes the page text, the photo and return checklist, and the documents (add a file
or a link, change one's title, type or who sees it, remove one).

- **Who:** every page and every action calls `requireRole(PLATFORM_OWNER)`; anyone else is sent to their own landing.
- **Which machine:** the actions read the machine through the owner's own client, filtered by the organization in the
  URL, so another organization's machine is not found. The showcase organization (plan `demo`) is refused.
- **No new power:** the work goes through the same cores as the customer's own edits (`lib/assets/page-core.ts`,
  `lib/assets/cover-core.ts`, `lib/documents/core.ts`), with the owner's session. RLS already lets the owner write
  pages, documents and machines, the storage policies let it write cover and document files, and the launch gate
  (0044) still refuses publishing a held machine. Nothing here publishes or unpublishes.
- **The record:** every save needs the customer's instruction (who, their title, how, when, a reference;
  `lib/launch/instruction.ts`, shared with the launch approval). It writes one `activity_log` line,
  `owner.page_edited`, with the owner as `actor_user_id` (0045 requires the caller), what changed and the
  instruction. If that line can't be written, the change stays and the page says it wasn't recorded.
- **Tests:** `lib/owner/page-edit-actions.test.ts` (all seven actions refuse a non-owner, another organization's
  machine and the showcase; a save without the instruction is refused; the recorded line);
  `tests/e2e/owner/page-edit.spec.ts` (the edits; another organization's machine and the showcase; the customer's
  review page saying the machines changed; admins and staff refused). With the owner check removed, 8 of its 32 tests fail; with the organization filter removed, 7 fail.

## Machine deletion and history (migration 0046)

Every table that records a machine's history references it with `on delete cascade`. Until 0046, `assets_rw` (0001)
let any signed-in member of an organization, staff included, delete a machine through the API, and that one delete
removed its QR rows (the printed codes stop resolving), scans, submissions, renter acknowledgements, rental sessions
and tag-request lines, with its page and documents. 0044's G2 kept direct QR-row deletes for the owner, but row level
security never applies to a cascade (found in Engineering Phase E5A). Since 0046 **deleting never erases history**:

- **Who deletes a machine:** the platform owner, or an active Administrator of its organization
  (`assets_delete_admin_only`, restrictive). Staff read, add, edit, archive and restore machines as before.
- **Which machines:** an Administrator deletes only a machine with no history (`assets_delete_without_history`,
  restrictive): no QR row of any status, scan, submission, renter acknowledgement, rental session of any status or
  tag-request line in its organization. Scans are matched by machine, so a tag the owner moved to another machine still
  counts. The check is `asset_has_history(machine, organization)` (SECURITY DEFINER, `search_path` locked, execute
  revoked from `anon`); for a caller outside that organization it answers `true`, so it reveals nothing about another
  company's machines. The owner deletes any machine. Everything else is archived (0009), which keeps it all.
- **History rows:** only the platform owner deletes a single scan, submission, renter acknowledgement or rental session
  directly (restrictive owner-only delete rules, as G2 did for QR rows). Members still read and add them as before.
- **What a refusal looks like:** 0 rows and no error. The dashboard checks first and says why: only Administrators see
  **Delete permanently**, and only for an asset with no history, documents or page (`lib/assets/delete-actions.ts`,
  `requireCustomerAdmin()`); otherwise "This asset has … Archive it instead to keep its history."
- **Unchanged:** the service role and `postgres` (the onboarding batch rollback, the Phase E archive, restore and
  reset tools, test clean-up) and foreign-key actions, so deleting an organization still removes its machines and their
  history. No table, column, key, check, unique index or trigger (the catalog stays 27); `scan_events_asset_id_idx`
  serves the check and the cascade.
- **Known limits:** row level security is checked before the row is locked, so a history row written in the same instant
  as an Administrator's delete of a machine that has none can go with it. Editing scans, renter
  acknowledgements, submissions and rentals through the API is limited by 0047 ("History rows", below).
- **Tests:** `tests/security/rls/asset-delete.test.ts` (who deletes which machine, each kind of history, the owner, the
  service role, an organization's deletion, archive and restore, direct history-row deletes, the history check, the
  catalog), `tests/security/rls/launch.test.ts` (staff get 0 rows on a held machine; Administrators still meet the
  gate), `lib/assets/delete-actions.test.ts`, `lib/assets/list.test.ts`, `tests/e2e/admin/asset-lifecycle.spec.ts`.

## History rows (migration 0047)

Until 0047, `scan_events`, `asset_acknowledgements`, `form_submissions` and `asset_rental_sessions` each had one policy
for every command (0001, 0013, 0014) and every table privilege, so any signed-in member of an organization, staff
included, could use the API to rewrite its history: a scan, a renter's acknowledgement, the words, contact details,
photos, origin, author, time or rental link of a renter's report, a rental's start, machine, creator or returner. They
could also reopen a closed rental, or add history that never happened: scans, acknowledgements, a "renter" report typed
in by a member, a backdated or already-returned rental (found while building 0046). Since 0047 **a machine's history
stays as written**:

- **Scans and renter acknowledgements:** only the platform owner edits or adds one as a signed-in user
  (`scan_events_update_owner_only`, `scan_events_insert_owner_only` and the two `asset_acknowledgements_*_owner_only`
  rules, restrictive), by the operator's decision of 2026-12-07. The scan page and the acknowledgement form write as
  `anon` through a client that never carries the visitor's session (`lib/supabase/public.ts`), so they are unchanged,
  for signed-in visitors too.
- **Submissions:** signed-in users, the owner included, change only `status` (triage; a column privilege). A member
  adds only a staff submission (`form_submissions_insert_staff_only`, restrictive), which the insert trigger (0028)
  attributes to the caller, as the outbound and return flows already did; a "renter" report typed in by a member is
  refused, while the owner may still add one. Insert columns stay open, because those flows send their own id and
  capture time.
- **Rentals:** signed-in users insert only `organization_id`, `asset_id`, `status`, `rental_reference`, `renter_label`
  and `created_by_profile_id`, so the id and the start, return and record times come from the database, and update only
  `status`, `returned_at`, `returned_by_profile_id`, `renter_label` and `rental_reference`. A member's new rental must be
  active and name the caller as its creator (`asset_rental_sessions_insert_own`); only an active rental changes, so a
  returned or cancelled one is closed to members, and a return must name the caller as returner
  (`asset_rental_sessions_update_open`). Both rules are restrictive and let the owner through, within the same columns.
- **What a refusal looks like:** an edit of a protected column is an error (42501, permission denied); a member's edit
  of a scan, an acknowledgement or a closed rental changes 0 rows without an error; a member's refused insert, and a
  return naming someone else, are row level security errors. No screen offers any of these.
- **Unchanged:** reads; `anon`'s insert policies; deletes (0046); the service role and `postgres` (the seeders, the
  Phase E archive, restore and reset tools, the presenter reset, test clean-up), which bypass row level security and
  keep every privilege; foreign-key actions. No table, column, key, check, index or trigger (the catalog stays 27).
  Nothing in the app changed: status triage (`lib/submissions/actions.ts`), **Mark rented** and **Mark returned**
  (`lib/rentals/actions.ts`) and the SECURITY INVOKER functions `mark_return_and_resolve`, `complete_staff_return` and
  `start_outbound_rental` already write only these columns, and so does the code serving Production (`ef9808b`).
- **Known limits:** members still set a submission's status freely, fill or change the label and reference of an
  active rental, and close it as returned or cancelled. A staff submission still carries the id and capture time its
  device sent, so a member can still choose that time; the submission is attributed to them. The owner, too, can't
  change a submission's details or a rental's machine, creator or times through the API: a column privilege can't
  single out one user without a trigger, so those corrections go through the service role.
- **Local parity:** the column privileges sit in a `local-parity` block, re-applied after the local harness's blanket
  grant (`scripts/lib/local-stack.mjs`).
- **Tests:** `tests/security/rls/history-rows.test.ts` (members' edits and inserts refused with the rows intact, the
  owner's powers, the public pages' inserts, the app's own writes, the three functions as staff, the service role, the
  catalog and column privileges), `tests/e2e/staff/rental-session.spec.ts` (**Mark rented**, then **Mark returned**,
  from the Assets list).

## Known security gaps (Phase A1 record — status updated in A3.1)

Recorded accurately for Phase A hardening. **Cross-tenant isolation is enforced in Postgres (RLS): every tenant
policy is `is_platform_owner() or organization_id = current_org_id()`, and `current_org_id()` returns NULL for a
disabled profile or suspended org. None of the items below is a cross-tenant leak** — they are intra-tenant /
defense-in-depth items scoped to a single organization's own data. Details + severities in
`docs/PILOT_LIMITATIONS.md`.

1. **Route guards enforce the approved admin/staff navigation policy.** The `customer_admin` vs `customer_staff`
   split is enforced at the Next route/server-action layer (`requireCustomerAdminOrgId`), and nav visibility matches.
2. ~~Same-organization write policies do not distinguish admin from staff.~~ **FIXED in A3.1** (migration 0032 —
   role-aware write policies + admin guards on every administrative server action). **Both layers are live:** 0032 is
   applied on the linked remote (operator-verified).
3. **Team/user management uses a sanctioned server-only service-role path with TypeScript authorization.**
   **Narrowed in A3.1:** an explicit owner/admin gate runs before any service-role client is created, privileged
   profile lookups are org-scoped for non-owners, `setUserRole` no longer uses the service role at all, and a
   half-created invite is now compensated. Service role remains only for the two `auth.admin.generateLink` calls and
   the deliberately cross-tenant email-collision probe. **Remaining for A3.2:** a caller-aware SECURITY DEFINER RPC
   for the customer-admin profile insert/status writes (`profiles_insert` is owner-only, so they cannot yet use the
   RLS client).
4. ~~`/dashboard/submissions/export` bypasses the export flags.~~ **FIXED in A3.1** — the inbox CSV is now
   customer-admin-only and requires `customer_exports_enabled` AND `export_submissions_enabled`; the button is hidden
   unless both hold. Note: it returns a richer, PII-bearing payload than the 6-column `submissions` export while
   sharing one flag — converging the two payloads is a product follow-up.
5. **`public-assets` bucket objects are public by URL.** Cover images are readable by anyone with the (UUID) object
   path regardless of the owning asset's `public_status`/`archived_at` (the bucket is declared public; unlike
   `documents`, its read policy does not join to asset visibility). **Accepted pilot limitation — do not place
   sensitive information in `public-assets`.** **A3.2 confirms this is safe by construction:** an executed storage
   test asserts `public-assets` is the only public bucket (submissions/documents stay private), and a structural
   test (`lib/security/service-role.test.ts`) asserts the bucket name is referenced only by the cover-image and
   org-logo helpers — no submission or document media is ever written there.

## Executed verification (Phase A3.2)

The boundaries above are no longer only *asserted in source* — they are **executed against a real Postgres/Auth/
Storage stack**. `npm run test:security` signs in as each role and proves, through PostgREST, that: cross-tenant
reads return zero rows on every tenant table; `customer_staff` writes to config tables are denied while its
operational reads/writes still work; `profiles.role`/`organization_id`/`status` self-escalation is coerced away
(the 0032 trigger, executed); commercial/export flags cannot be mutated by a customer; disabled profiles and
suspended orgs are locked out; every privileged RPC refuses `anon` and a wrong-org caller; and the storage
policies keep submissions/documents private while `public-assets` is public by URL. The suite runs nightly and on
every PR (`.github/workflows/security.yml`), never against a hosted project (a loopback guard aborts otherwise).
See `docs/SECURITY_TESTING.md` for the executed/structural/manual split.

## Service-role inventory (Phase A3.2 audit)

The service-role client (`lib/supabase/admin.ts`, `import "server-only"`) bypasses RLS, so its reach is kept small
and audited. Only these modules may import it — enforced by `scripts/verify-production-config.mjs`
(`service-role-allowlist`) and `lib/security/service-role.test.ts`; a new importer fails CI until reviewed here.

| Module / function | Trusted context | Authorization before the call | Row scope | Why RLS is insufficient | Failure / rollback | Narrowable? |
|---|---|---|---|---|---|---|
| `lib/notifications/notify.ts` — `notifySubmission`, `notifyTagRequestStatus` | Triggered by public (anon) submission intake and by status changes | The triggering event already happened; these only READ | The `organizations` row by id (notification settings); since D1 the committed submission by id, checked against the scheduled organization/asset/form type, and its asset scoped to the organization; since D4, read-only `info`/`download` of at most three of **that submission's own** image objects in the private `submissions` bucket (strict path re-checked against the row immediately before each read — no signed URL, no write, no delete); for a tag status change, the tag request by id scoped to the organization (`status`, and since D5.1 `created_at` for the requested date — no request details) | The anon intake context cannot read the private notification columns, the submission back, or private storage; no user session exists | Swallows its own errors (a notification must never break the write that triggered it); any preview failure leaves a text-only email | No — read-only, single records and a bounded object set |
| `lib/team/actions.ts` — `inviteUser`, `regenerateInvite`, `setUserStatus` | `"use server"` actions | Explicit `isTeamManager(actor.role)` gate BEFORE any admin client; `canManageMember`; org-suspension gate; lookups org-scoped for non-owners | `auth.admin.generateLink` (the invited user); a deliberately cross-tenant email-collision probe; the invited/updated `profiles` row | Creating an `auth.users` row is impossible under RLS; `profiles_insert` is owner-only, so a customer admin's invite/status write cannot use the RLS client yet | Half-created invite is compensated (`auth.admin.deleteUser`) | Partially — see A3.2 note below |
| `lib/ratelimit/limiter.ts` — `checkRateLimit` | Public-intake server actions/cores | Runs after the honeypot, before any resolve/upload/insert; keys are server-derived (salted IP + short-code hash), never client input | Calls `rate_limit_touch` on a private counter table; no tenant rows touched | The limiter table + RPC are execute-granted to `service_role` only, so anon/authenticated can neither read counters nor probe/poison another key | Fail-open on infra error (a limiter hiccup must never block a real renter); logged | No — the private counter is the minimal footprint |
| `lib/forms/upload-intake.ts` — `publicSubmissionBucket` | Public damage/support/return prepare and submit cores (`lib/forms/upload-prepare.ts`, `lib/forms/submit.ts`, `lib/inspections/submit.ts`) | Prepare: honeypot, rate limiter, live public tag resolution and declared caps, all before the handle is created. Submit: the organization and asset come from the resolved tag and the submission id is validated — client paths are only claims to verify | `submissions` objects under exactly **one** `org/{org}/asset/{asset}/submission/{id}/` prefix: every path is asserted against it (`lib/forms/media-verify.ts`) before a signed upload is minted or an object is listed, head-read (60 s signed read of 12 bytes), uploaded (no-JavaScript path, no overwrite) or removed. No table rows | Since 0037 anon has no storage policy at all, yet the public flow must mint signed uploads, verify the stored bytes and delete invalid or failed objects | Only objects that fail verification are deleted before the insert; unclaimed ones only after the row commits; nothing on a duplicate, a missing object or a storage error; abandoned uploads fall to the 48 h orphan tool | No — one submission prefix per request |
| `lib/supabase/admin.ts` | Defines the client | n/a | n/a | n/a | n/a | n/a |
| `lib/notifications/digest-store.ts` — daily return-exceptions summary (D3B) | Only from `app/api/cron/return-digest/route.ts`, after the route verified Production and the `CRON_SECRET` bearer (constant-time) | The cron invocation is the authorization; there is no user session, and the ledger is readable by no client role | Active organizations with a return mode other than `off` (id, name, notification address, mode); that organization's return checklists in the summary window (since D5.1 also `rental_session_id`, used only to mark returns from the same rental session, never rendered); asset code/name for those, organization-scoped; the private `notification_digest_runs` ledger | No user session exists; the ledger is service-role-only by design (migration 0036) | Per-organization isolation; a failed send never advances the cursor; route refusals are a bare 401 | Writes only the private run ledger (claim + completion) |

**Still queued (not this slice):** a caller-aware SECURITY DEFINER RPC that would take the customer-admin
profile insert/status writes off the service role entirely (`profiles_insert` is owner-only today). That is a
behavior change with its own migration; the guardrails above keep the current path safe in the meantime.
`setUserRole` was already moved off the service role in A3.1 (platform-owner-only; `is_platform_owner()` satisfies
`profiles_update`).

## Environment isolation (Phase B1 — in progress)

**The finding (A7):** every Vercel environment variable is a single row scoped `Production, Preview`, so
a preview deployment receives the **production Supabase URL, anon key, and service-role key**. Any
preview, from any branch, can read and write real data with full RLS bypass. Current blast radius is
demo data only (no customers yet), which is why this is a scheduled fix rather than an incident — but it
must land before broader preview QA, demos, or external pilot use.

**B1A (done, repo-side):** the target a destructive script may touch is now resolved by one tested
module, `scripts/lib/env-target.mjs`:

- classification is by **project ref / host only** — never by a human-readable project name;
- the live production ref is a committed constant, so staging tooling refuses production **by name**
  (a Supabase project ref is public by construction — it is the hostname inside
  `NEXT_PUBLIC_SUPABASE_URL`, compiled into the browser bundle);
- **ambiguity fails closed to production** — an unrecognised remote ref is treated as real, not safe;
- staging requires an explicitly declared `STAGING_SUPABASE_REF`; without one, nothing is staging;
- errors carry host and ref only. The module never accepts key material, so it cannot leak any.

Enforced by `npm run verify:{local,staging,production}-target`, the Supabase CLI linked-project guard
(`scripts/check-linked-project.mjs`), and an explicit `MULEMARK_TARGET` precondition on both the A6.3 QA
scripts and the staging seeder. `db reset` is pinned to `--local`; `db reset --linked` and
`migration repair` are documented as forbidden.

**B1B (operator):** create the staging Supabase project and re-scope the Vercel Preview variables —
[`STAGING_ENVIRONMENT_SETUP.md`](STAGING_ENVIRONMENT_SETUP.md). Until then, preview still shares
production.

## Things explicitly NOT in the MVP security scope

No SSO/SAML, no granular custom permission roles beyond the three above, no field-level encryption beyond Supabase defaults, no automated link/file virus scanning (basic type/size checks only), and no formal compliance certification work. These are noted for future consideration, not MVP commitments.
