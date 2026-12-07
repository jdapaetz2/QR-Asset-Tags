# Data Model — Mulemark (MVP)

Postgres on Supabase. Every tenant-scoped table carries `organization_id` and is protected by row-level security from the first migration (see `docs/SECURITY_MODEL.md`). All tables use a UUID primary key and `created_at`/`updated_at` timestamps unless noted.

## Entity relationships

```
organizations 1──* profiles
organizations 1──* assets
organizations 1──* qr_links        assets 1──* qr_links
organizations 1──* documents       assets 1──* documents
organizations 1──* form_submissions assets 1──* form_submissions
organizations 1──* scan_events     assets 1──* scan_events   qr_links 1──* scan_events
organizations 1──* activity_log
assets 1──1 equipment_pages
```

An asset may have more than one `qr_link` over its life, so QR routing is kept in its own table rather than on `assets`.

## Tables (MVP baseline)

> **Reconciliation note (Phase A1).** The table definitions in this section are the **MVP baseline** (migrations
> 0001–0002). Waves 2–3 added tables and columns via migrations 0008–0031 — see **"Schema additions since MVP"**
> below and, for the authoritative per-migration column list, `docs/MIGRATION_LEDGER.md`. Where this section and the
> ledger differ, the ledger + the migration SQL win.

### organizations
Represents each customer company.

| Field | Type | Notes |
|---|---|---|
| id | uuid (pk) | |
| name | text | |
| slug | text | unique; used in URLs/admin |
| logo_url | text | nullable |
| primary_color | text | hex; branding placeholder |
| support_phone | text | nullable |
| support_email | text | nullable |
| website_url | text | nullable |
| powered_by_label | text | temporary/generic branding |
| status | text | e.g. active / suspended |
| plan_name | text | manual billing (no Stripe in MVP) |
| monthly_fee | numeric | manual billing |
| asset_limit | int | soft cap |
| created_at / updated_at | timestamptz | |

### profiles
Extends Supabase auth users.

| Field | Type | Notes |
|---|---|---|
| id | uuid (pk) | |
| auth_user_id | uuid | FK → auth.users |
| organization_id | uuid | FK → organizations (nullable for platform_owner) |
| name | text | |
| email | text | |
| role | text | `platform_owner` / `customer_admin` / `customer_staff` |
| created_at / updated_at | timestamptz | |

Roles: **platform_owner** (manages all orgs), **customer_admin** (manages own org), **customer_staff** (own org, limited).

### assets
Each physical rental asset.

| Field | Type | Notes |
|---|---|---|
| id | uuid (pk) | |
| organization_id | uuid | FK → organizations |
| asset_code | text | e.g. EXCAVATOR-017; unique per org |
| asset_name | text | |
| category | text | e.g. Mini Excavator |
| make | text | nullable |
| model | text | nullable |
| serial_number | text | nullable |
| year | int | nullable |
| public_status | text | controls public visibility |
| cover_image_url | text | nullable |
| support_phone_override | text | nullable; falls back to org |
| support_email_override | text | nullable; falls back to org |
| internal_notes | text | **private — never public** |
| created_at / updated_at | timestamptz | |

**Retiring an asset (0009, 0046).** Archiving (`archived_at`) hides an asset from lists and its public page and keeps
everything. Its history (`qr_links`, `scan_events`, `form_submissions`, `asset_acknowledgements`,
`asset_rental_sessions`, `tag_request_assets`) and its page and documents all reference it `on delete cascade`, so
deleting it erases them. Since 0046 only the platform owner deletes an asset that has history; an active Administrator
deletes one that has none (`asset_has_history`, indexed through `scan_events_asset_id_idx`), and staff do not delete
assets. The service role, `postgres` and an organization's own deletion are unaffected
(`docs/SECURITY_MODEL.md`, "Machine deletion and history").

### qr_links
Permanent QR routing layer. The QR encodes the platform URL, not a third-party link.

| Field | Type | Notes |
|---|---|---|
| id | uuid (pk) | |
| organization_id | uuid | FK → organizations |
| asset_id | uuid | FK → assets |
| short_code | text | unique; used in `/t/{short_code}` |
| public_url | text | full permanent URL, e.g. https://example.com/t/demo-ex017 |
| status | text | active / disabled |
| last_scanned_at | timestamptz | nullable |
| created_at / updated_at | timestamptz | |

### equipment_pages
Public page content for each asset (1:1 with asset).

| Field | Type | Notes |
|---|---|---|
| id | uuid (pk) | |
| asset_id | uuid | FK → assets (unique) |
| headline | text | |
| quick_start_text | text | |
| safety_notes | text | |
| fuel_power_notes | text | |
| return_notes | text | |
| troubleshooting_notes | text | |
| emergency_notes | text | |
| is_published | bool | only published content is public |
| created_at / updated_at | timestamptz | |

### documents
Manuals, videos, OEM links, hosted files, startup/safety/return content.

| Field | Type | Notes |
|---|---|---|
| id | uuid (pk) | |
| organization_id | uuid | FK → organizations |
| asset_id | uuid | FK → assets |
| title | text | |
| document_type | text | `manual` / `startup_guide` / `safety_sheet` / `video` / `return_checklist` / `other` |
| url | text | external link (nullable if hosted) |
| storage_path | text | Supabase storage path (nullable if external) |
| visibility | text | `public` / `private` |
| link_status | text | `unknown` / `ok` / `broken` / `needs_review` |
| last_checked_at | timestamptz | nullable; manual check in MVP |
| created_at / updated_at | timestamptz | |

Supports both hosted files and external links. Host as little as practical, but support uploads when a reliable link isn't available.

### form_submissions
Damage reports, support requests, return checklists, pre-use inspections.

| Field | Type | Notes |
|---|---|---|
| id | uuid (pk) | |
| organization_id | uuid | FK → organizations |
| asset_id | uuid | FK → assets |
| form_type | text | `damage_report` / `support_request` / `return_checklist` / `pre_use_inspection` |
| submitted_by_name | text | |
| submitted_by_email | text | nullable |
| submitted_by_phone | text | nullable |
| submission_data_json | jsonb | form-specific fields |
| media_urls | text[] / jsonb | uploaded media references |
| status | text | `new` / `reviewed` / `resolved` / `archived` |
| created_at | timestamptz | |

Public users may **insert** rows but never select/list them. Field shapes per form are in `submission_data_json`; see the form requirements in `docs/PROJECT_CONTEXT.md`.

**History stays as written (migration 0047):** signed-in users, the platform owner included, change only `status`; a
member adds only staff submissions, which the insert trigger (0028) attributes to them. Renters' submissions come from
the public pages as `anon`, unchanged. The service role is unaffected (`docs/SECURITY_MODEL.md`, "History rows
(migration 0047)").

### scan_events
Basic scan analytics.

| Field | Type | Notes |
|---|---|---|
| id | uuid (pk) | |
| organization_id | uuid | FK → organizations |
| asset_id | uuid | FK → assets |
| qr_link_id | uuid | FK → qr_links |
| scanned_at | timestamptz | |
| user_agent | text | |
| ip_hash | text | **hash or truncate — do not store raw IP** |
| referrer | text | nullable |
| device_type | text | derived |

Added by the public scan page as `anon`. Since 0047 only the platform owner edits or adds a scan as a signed-in user;
members read their organization's scans.

### activity_log
Internal audit trail.

| Field | Type | Notes |
|---|---|---|
| id | uuid (pk) | set by the database for signed-in writers (0045) |
| organization_id | uuid | FK → organizations (on delete cascade) |
| actor_user_id | uuid | FK → profiles (on delete set null); a signed-in writer must name themselves (0045); the onboarding batch's run lines (service role) leave it empty |
| action | text | |
| entity_type | text | |
| entity_id | uuid | |
| metadata_json | jsonb | |
| created_at | timestamptz | set by the database for signed-in writers (0045) |

**Append-only for members (migration 0045):** members read their organization's lines and add new ones, but never
edit or delete a line; the platform owner reads every organization's lines and can still edit and delete them. The
service role (the onboarding batch, the Phase E tools) is unchanged. Rules and tests: `docs/SECURITY_MODEL.md`,
"Activity log (migration 0045)".

## Schema additions since MVP (migrations 0008–0031)

Added after the MVP baseline above. Authoritative column details + verify queries: `docs/MIGRATION_LEDGER.md`.

**New tables**

| Table | Migration | Purpose |
|---|---|---|
| `equipment_page_templates` | 0008 | Org-custom equipment-page templates (system rows read-only to customers) |
| `tag_requests`, `tag_request_assets` | 0010 (+0011 viewed cols) | Customer requests for physical QR tags; owner-only status writes |
| `asset_acknowledgements` | 0013 (+0014 `rental_session_id`) | Public, insert-only renter acknowledgements (not an e-signature) |
| `asset_rental_sessions` | 0014 | Rental sessions (outbound → renter → staff), auth-only |
| `inspection_category_defaults` | 0025 | Org category → return-template default map (no anon) |
| `inspection_templates` | 0026 | Versioned, immutable return-inspection templates + `get_asset_return_template` RPC |

**Rentals and acknowledgements since 0047:** a renter acknowledgement is edited or added as a signed-in user only by
the platform owner (the scan page adds them as `anon`). A member starts only an active rental in their own name (the
database sets its id and times), changes only an active one (status, return time and returner, renter label,
reference) and records a return in their own name (`docs/SECURITY_MODEL.md`, "History rows (migration 0047)").

**New columns (existing tables)**

| Table | Columns (migration) |
|---|---|
| `organizations` | notification email settings (0012); export flags incl. `customer_exports_enabled` (0015); plan/commercial fields (0016) |
| `assets` | `archived_at` (0009); `active_rental_session_id` (0014); `return_inspection_template_key` (0024); `return_inspection_template_id` (0026) |
| `profiles` | `status` = active/invited/disabled (0017) |
| `qr_links` | `is_production_primary`, `supersedes_qr_link_id` (0023) |
| `form_submissions` | `submission_origin` (public/staff), `submitted_by_profile_id`, `created_by_profile_id`, `rental_session_id` (0024/0027/0028) |

**Key RPCs / helpers added:** `mark_return_and_resolve` (0022), `start_outbound_rental` (0027→0028→**0030**),
`complete_staff_return` (0028→**0029**), `set_qr_production_primary` (0023), the 4 analytics RPCs (0020/0021), and
the disabled-/suspension-aware `current_org_id()` (0018→**0019**). See the ledger's supersession chains.

## Content library (migration 0042, Engineering Phase E4A)

A small curated library of equipment documents, stored once and reused by many assets. Full rules:
`docs/phase-e/CONTENT_LIBRARY.md`.

```
content_files 1──* content_revisions   (source_file_id; optional presentation_file_id)
content_revisions 1──* documents       (documents.content_revision_id, optional, on delete restrict)
content_revisions 1──* content_revisions (derived_from_revision_id, supersedes_revision_id)
```

| Table / column | Purpose |
|---|---|
| `content_files` | Exact stored bytes in the private `content-library` bucket: `scope` (`library` / `tenant`), `organization_id` (tenant only), `object_path` (from the row's random id), `sha256` (unique within the library and within each organization), `byte_size`, `content_type` (PDF/PNG/JPEG/WebP), `status` (`pending` → `active`). Immutable apart from that one step |
| `content_revisions` | The catalog: what the document is and what it applies to (manufacturer, model, configuration, serial range, model years, notes), document type, title, edition, language, part number, version label; source URL, retrieval date, source last-modified; rights (`rights_status`, `redistribution`, `shareable_across_orgs`, licence URL, attribution, `permission_ref`); `delivery` (`hosted` / `link`); `review_status` (`draft` → `review_required` → `approved` → `withdrawn`), reviewer, date, note; `ingest_key` (unique). Rights are CHECK constraints; approved revisions are frozen and never deleted |
| `documents.content_revision_id` | Pins one asset's document to one exact approved revision. Every document has exactly one target: `url`, `storage_path` or `content_revision_id` |

Also in 0042: documents reference `assets (id, organization_id)` (a document always belongs to its asset's
organization); a document's `storage_path` sits under its own `org/<organization_id>/` folder and is unique. Neither new
table is readable by anon or authenticated; the operator tools (service role) write them. Read functions:
`public_asset_content(asset)` for visitors, `org_document_content(asset)` and `org_unservable_library_documents(org)`
for members.

## Onboarding batch ledger (migration 0043, Engineering Phase E4B)

The operator's resumable draft import (`docs/phase-e/ONBOARDING_BATCH.md`). Service role only (RLS on, no policies).

- **`onboarding_batches`**: one applied version of an intake batch for one organization: `intake_ref`
  (`<company slug>/batch-<n>`), `version`, `package_sha256`, `plan_sha256` (the approved plan), `commit_sha`, `status`
  (`applying`, `partial`, `applied`, `aborted`, `rolled_back`, `superseded`), a lease (`lease_holder`,
  `lease_expires_at`, taken on the database clock by `onboarding_take_lease`), `counts`. Unique per organization by
  intake reference and version; at most one live (`applying`, `partial`, `applied` or `aborted`) batch per plan hash,
  so a rolled-back or superseded plan can run again as a new version; at most one open (`applying` or `partial`) batch
  per organization.
- **`onboarding_batch_items`**: one planned item (`asset`, `page`, `cover`, `document`, `model`) keyed `item_key`
  within its batch: `target_id` (a deterministic UUIDv5 for rows the batch creates), `desired`, `last_written` (what
  the batch itself last wrote, so a customer's edit is told apart and never overwritten), `source_ref`, the
  `review_state` (READY / READY_WITH_WARNINGS / CUSTOMER_INPUT_REQUIRED / MULEMARK_REVIEW, separate from the asset's
  lifecycle) and `reasons`, `status`, `attempts`, `last_error`, `result`. `(batch_id, organization_id)` references the
  batch, so an item can never belong to another organization's batch.
- The batch writes only drafts (private assets, unpublished pages, documents linked to approved library revisions) and
  no `qr_links`; one `activity_log` line per apply or rollback.

## Launch approval (migration 0044, Engineering Phase E5A)

A customer's review and approval of a launch version, and the hold that keeps batch drafts off the public site until
it is released (`docs/phase-e/LAUNCH_APPROVAL.md`). RLS on every table; select-only grants; the launch functions are
the only writers. Every table cascades with its organization only; none references `assets`, so the history outlives
a deleted draft.

- **`launch_ack_texts`**: the approval wording by `version` (`pilot-1` first): `body` (with `{{…}}` placeholders),
  `body_sha256` (checked against the body), `review_note`, `is_current` (one current). Written only by migrations;
  every environment has the same rows (a shared table in the tenant graph, never archived or restored).
- **`launch_holds`**: one row per held machine (`asset_id`, `organization_id`, `batch_id`), placed by the database when
  a batch inserts a planned machine; one active hold per machine. Released with `released_at`, `released_review_id`,
  `released_approval_id`, and the code made at release (`qr_link_id`, `short_code`).
- **`launch_reviews`**: one version per organization and `version` number: `previous_review_id`, `status` (`open`,
  `changes_requested`, `approved`, `superseded`, `withdrawn`, `releasing`, `released`, `partly_released`; at most one
  of the first four plus `releasing` per organization), `label` (`v<k>-<8 hex>`), `content_sha256`, `org_snapshot` and
  `org_sha256` (the company details), `included_count`, `included_codes_summary`, `excluded` (code, reason, why),
  `excluded_note`, `warnings`, `groups` (per model: label, make, model, count, codes, preview machine, manual, who
  reviewed it), `tag_order` (size, material, mounting, ship-to, contact), `company_name`, `prepared_by`,
  `storage_origin`, `batch_ref`, the release lease (`lease_holder`, `lease_expires_at`) and `release_started_at` /
  `release_finished_at`.
- **`launch_review_items`**: one machine of a version (`id`; unique `review_id`, `asset_id`): `ordinal`, `asset_code`,
  `asset_name`, `group_key`, `state` (READY or READY_WITH_WARNINGS), `tag_kind` (`new` or `none`), `warnings`, the
  renter-visible `snapshot` and its `snapshot_sha256`, and the release outcome (`release_status`: `released`,
  `skipped_changed` or `stopped`; `released_at`, `qr_link_id`, `short_code`).
- **`launch_review_events`**: the append-only history: `kind` (`prepared`, `superseded`, `changes_requested`,
  `approved`, `withdrawn`, `release_started`, `asset_released`, `asset_skipped_changed`, `asset_stopped`,
  `release_finished`), `actor_kind` (`customer`, `owner`, `operator`), `actor_user_id`, `actor_name`, `instructed` (the
  owner's record of the customer's instruction), `details` (the change text and groups, counts, reasons).
- **`launch_approvals`**: at most one per version: `approver_kind` (`customer` or `owner_on_instruction`),
  `approver_user_id`, `approver_profile_id`, `typed_name`, `typed_title`, and for the owner `recorded_by_name`,
  `instructed_channel` (`email`, `phone`, `in_person`, `other`), `instructed_at`, `instructed_reference`; the wording
  (`ack_version`, `ack_text`, `ack_sha256`), `content_sha256` and `review_label`.
- **Also in 0044:** composite keys from `equipment_pages` and `qr_links` to `assets(id, organization_id)`; the gate
  triggers `assets_launch_gate`, `equipment_pages_launch_gate`, `qr_links_launch_gate` (the insert trigger's ledger lookup uses
  0043's `onboarding_batch_items_target_idx`; no new index); `asset_publicly_eligible()` and the assets anon read rule
  check the hold.

## Enum reference (string-typed in MVP)

- **role:** platform_owner, customer_admin, customer_staff
- **organization status:** active, suspended (account-level; owner-controlled — see below)
- **profile status:** active, invited, disabled (per-user lifecycle)
- **document_type:** manual, startup_guide, safety_sheet, video, return_checklist, other
- **visibility:** public, private
- **link_status:** unknown, ok, broken, needs_review
- **form_type:** damage_report, support_request, return_checklist, pre_use_inspection
- **submission status:** new, reviewed, resolved, archived

## Organization status & RLS helper behavior (Wave 5E.1)

`organizations.status` is `active` | `suspended`. **Suspension is a data-preserving,
owner-controlled pause** — no rows are deleted. Its effect is enforced through the SECURITY
DEFINER helper `current_org_id()`, which (migration 0019) returns the caller's org id **only when
`profiles.status <> 'disabled'` AND `organizations.status = 'active'`**. Because every
authenticated tenant policy is `organization_id = current_org_id()` (or `is_platform_owner()`), a
suspended org's customers lose scope on **all** tenant tables at once, even with a live session.
`is_platform_owner()` is org-independent, so the platform owner still manages a suspended org.
`organizations.status` is writable **only by the platform owner** — the `protect_commercial_fields`
trigger coerces it back for any other caller, so customers cannot self-reactivate. This is
distinct from per-user `profiles.status` (disable), and is **not** the seasonal "pause coverage"
billing concept.

## Analytics aggregation RPCs (Wave G.2, migration 0020)

The customer analytics page (`/dashboard/analytics`) does **not** fetch raw `scan_events` /
`form_submissions` rows and bucket them in JavaScript. It calls four read-only Postgres functions
that aggregate server-side and return compact results. This fixed two bugs: (a) PostgREST's 1000-row
cap silently truncated busy orgs' history, and (b) JS bucketed by **UTC day** while the yard's real
"today" is **America/Vancouver**, so a scan at Vancouver-evening (= next UTC day) fell outside the
window and vanished from the charts.

**Yard-local day buckets.** Every function derives its window from `America/Vancouver`, written as
`coalesce(<future org tz>, 'America/Vancouver')`. There is **no `organizations.timezone` column yet**
— it is deferred; when added, it slots into that `coalesce` without touching callers. There is no
timezone settings UI in this pass. `p_days` is clamped to `{7, 30, 90}`.

| Function (all take `p_days integer`) | Returns | Window |
|---|---|---|
| `analytics_daily_activity` | `(day date, scan_count bigint, new_submission_count bigint)` — exactly `p_days` local-day rows, zero-filled, ascending; `new_submission_count` = submissions created that local day with `status='new'` | range |
| `analytics_scans_by_category` | `(category text, scan_count bigint)` — `coalesce(nullif(btrim(category),''),'Uncategorized')`, desc | range |
| `analytics_submission_breakdown` | `(breakdown_type text, key text, count bigint)` — `status` rows + `form_type` rows, unioned | range |
| `analytics_asset_activity` | one row per **non-archived** asset: `scan_count` / `submission_count` / `damage_count` / `support_count` / `return_count` (range) + `last_scanned_at` and `open_submission_count` (unresolved = `new`+`reviewed`) — **all-time** | mixed |

**Count semantics (honest labels):** charts, category, breakdown, and per-asset scan/submission
counts are **range-scoped**. `last_scanned_at` is the genuine most-recent scan and
`open_submission_count` is the current operational backlog — both **all-time**, labeled as such in the
UI (the amber "N open" chip). The analytics "New" headline is range-scoped and is intentionally
distinct from the all-time nav badge. Readiness stays app-derived (it needs `qr_links` /
`equipment_pages` joins), so it is not returned by the RPC.

**Security.** All four are `SECURITY INVOKER` (not `DEFINER`), so RLS on `scan_events` /
`form_submissions` stays in force and the caller's identity is intact — anon has **no SELECT** on
those tables and cannot read anything. Tenant isolation is explicit: `organization_id =
current_org_id()` (NULL for a platform owner / suspended org / disabled profile → no rows), with RLS
as the defense-in-depth backstop. `search_path` is locked to `public` and every object is
schema-qualified. **No `ip_hash` / `user_agent` / `referrer` is ever selected or returned.** Execute
is **revoked from `public` and from `anon`, and granted only to `authenticated`** (migration 0021 —
Supabase's default privileges grant EXECUTE directly to `anon`, which a `revoke … from public` alone
does not remove, so `anon` is revoked explicitly), so anon/public cannot run them. No service-role is
used anywhere in the analytics path. Supporting indexes: `scan_events (organization_id, scanned_at)`
and `form_submissions (organization_id, created_at)`. `seed.sql` is unchanged.

**Author note (plpgsql):** because these are `RETURNS TABLE(...)` functions, the output column names
(`asset_id`, `scan_count`, …) are OUT variables. Inside aggregate subqueries, always **table-qualify**
column references (`se.asset_id`, `fs.created_at`) — a bare identifier that matches an OUT column name
raises `column reference … is ambiguous` at run time under plpgsql's default `variable_conflict = error`
(this was the 0021 fix for `analytics_asset_activity`).

## Privacy / data-handling rules

`internal_notes`, private documents, billing fields, and all submissions are never exposed on public pages. `scan_events.ip_hash` must store a hashed or truncated value, never a raw IP. Uploaded media lives in organization-scoped storage paths and is not publicly listable. See `docs/SECURITY_MODEL.md` for the RLS policies that enforce all of this.
