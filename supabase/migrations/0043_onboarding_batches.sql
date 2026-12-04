-- 0043_onboarding_batches.sql — Engineering Phase E4B: the onboarding batch ledger.
--
-- WHY: the operator prepares a customer's 25–250 machines as drafts from the E3 intake package, in bounded chunks that
-- can stop at any point and resume. The ledger is what makes that safe: it records which package and approved plan a
-- batch applies, every item it plans (machine, page, cover photo, document link, model group), the values it last
-- wrote, what it created, and every failure and retry. A re-run continues from it and never creates anything twice.
-- See docs/phase-e/ONBOARDING_BATCH.md.
--
-- WHAT:
--   * onboarding_batches: one row per applied version of one intake batch for one organization. The approved plan's
--     hash identifies it: one live row per plan (applying, stopped partway, applied or aborted), while a plan that was
--     rolled back or superseded may be applied again as a new version. A lease (holder + expiry, taken on the
--     database clock) lets exactly one operator run apply at a time; only one batch per organization may be open
--     (applying or stopped partway).
--   * onboarding_batch_items: one row per planned item. `desired` is the target state from the plan; `last_written`
--     is what the batch itself last wrote, so a later version can tell a customer's edit (never overwritten) from its
--     own values. The composite foreign key keeps an item in its batch's organization.
--   * org_document_content() also answers the platform owner, for the owner's draft preview of a customer's asset.
--   * No QR rows, no publication and no triggers: tag codes are created at release (E5A); the trigger catalog stays 24.
--
-- SECURITY: private to the operator tool. RLS is enabled with no policies, anon and authenticated have no privileges,
-- and only the service role reads and writes, the same shape as notification_digest_runs (0036). Rows hold ids,
-- hashes, statuses and the draft values the batch writes; no passwords, signed URLs or file bytes.
--
-- APPLY: read-only preflight, then the operator's approval of this file by its SHA-256 (staging, then Production with
-- a manual dump first); `npm run db:<target> -- dry-run` must list only 0043. The tenant graph changes, so a fresh
-- Production archive is taken right after (docs/phase-e/DEMO_RECOVERY_RUNBOOK.md).

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. Batches
-- ---------------------------------------------------------------------------------------------------------------------

create table public.onboarding_batches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  -- '<company slug>/batch-<n>', the intake folder (scripts/phase-e/intake/onboard.mjs).
  intake_ref text not null check (intake_ref ~ '^[a-z0-9-]{1,60}/batch-[0-9]{1,6}$'),
  version integer not null check (version between 1 and 10000),
  package_sha256 text not null check (package_sha256 ~ '^[0-9a-f]{64}$'),
  plan_sha256 text not null check (plan_sha256 ~ '^[0-9a-f]{64}$'),
  commit_sha text check (commit_sha is null or commit_sha ~ '^[0-9a-f]{40}$'),
  status text not null check (status in ('applying', 'partial', 'applied', 'aborted', 'rolled_back', 'superseded')),
  lease_holder text check (lease_holder is null or char_length(lease_holder) between 1 and 120),
  lease_expires_at timestamptz,
  counts jsonb not null default '{}'::jsonb check (jsonb_typeof(counts) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint onboarding_batches_version_key unique (organization_id, intake_ref, version),
  constraint onboarding_batches_id_org_key unique (id, organization_id)
);

-- Only one open batch per organization: a second one cannot start while another is applying or stopped partway.
create unique index onboarding_batches_one_open_per_org
  on public.onboarding_batches (organization_id)
  where status in ('applying', 'partial');

-- One live batch per approved plan. A rolled-back (or superseded) plan may run again: the plan is deterministic, so
-- preparing it again gives the same hash, and the new run is a new version beside the closed one.
create unique index onboarding_batches_one_live_per_plan
  on public.onboarding_batches (organization_id, plan_sha256)
  where status in ('applying', 'partial', 'applied', 'aborted');

comment on table public.onboarding_batches is
  'E4B: one applied version of an intake batch for one organization (ledger; service role only).';

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. Items
-- ---------------------------------------------------------------------------------------------------------------------

create table public.onboarding_batch_items (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null,
  organization_id uuid not null,
  -- 'asset:<code key>', 'page:<code key>', 'cover:<code key>', 'document:<code key>:<revision>', 'model:<model key>'.
  item_key text not null check (char_length(item_key) between 3 and 400),
  kind text not null check (kind in ('asset', 'page', 'cover', 'document', 'model')),
  target_id uuid,
  desired jsonb not null default '{}'::jsonb check (jsonb_typeof(desired) = 'object'),
  last_written jsonb check (last_written is null or jsonb_typeof(last_written) = 'object'),
  source_ref jsonb not null default '{}'::jsonb check (jsonb_typeof(source_ref) = 'object'),
  review_state text check (
    review_state is null
    or review_state in ('READY', 'READY_WITH_WARNINGS', 'CUSTOMER_INPUT_REQUIRED', 'MULEMARK_REVIEW')
  ),
  reasons jsonb not null default '[]'::jsonb check (jsonb_typeof(reasons) = 'array'),
  status text not null check (status in ('pending', 'done', 'failed', 'skipped', 'conflict')),
  attempts integer not null default 0 check (attempts >= 0),
  last_error text check (last_error is null or char_length(last_error) <= 500),
  result jsonb not null default '{}'::jsonb check (jsonb_typeof(result) = 'object'),
  updated_at timestamptz not null default now(),
  constraint onboarding_batch_items_key unique (batch_id, item_key),
  constraint onboarding_batch_items_batch_org_fkey foreign key (batch_id, organization_id)
    references public.onboarding_batches (id, organization_id) on delete cascade
);

create index onboarding_batch_items_status_idx on public.onboarding_batch_items (batch_id, status);
create index onboarding_batch_items_target_idx on public.onboarding_batch_items (organization_id, target_id);

comment on table public.onboarding_batch_items is
  'E4B: one planned item of an onboarding batch, with desired and last-written values (ledger; service role only).';

alter table public.onboarding_batches enable row level security;
alter table public.onboarding_batch_items enable row level security;
-- No policies: nothing but the service role may touch these tables.

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. The lease (database clock, so two operator machines cannot disagree about expiry)
-- ---------------------------------------------------------------------------------------------------------------------

-- Take or renew the lease. True when the caller now holds it; false when someone else's lease is still running.
create or replace function public.onboarding_take_lease(p_batch_id uuid, p_holder text, p_seconds integer)
returns boolean
language sql
volatile
set search_path = public
as $$
  with taken as (
    update public.onboarding_batches
       set lease_holder = p_holder,
           lease_expires_at = now() + make_interval(secs => greatest(10, least(coalesce(p_seconds, 300), 3600))),
           updated_at = now()
     where id = p_batch_id
       and p_holder is not null
       and char_length(p_holder) between 1 and 120
       and (lease_holder is null or lease_expires_at is null or lease_expires_at < now() or lease_holder = p_holder)
    returning 1
  )
  select exists (select 1 from taken);
$$;

-- Release the caller's own lease (a no-op for anyone else's).
create or replace function public.onboarding_release_lease(p_batch_id uuid, p_holder text)
returns boolean
language sql
volatile
set search_path = public
as $$
  with released as (
    update public.onboarding_batches
       set lease_holder = null, lease_expires_at = null, updated_at = now()
     where id = p_batch_id and lease_holder = p_holder
    returning 1
  )
  select exists (select 1 from released);
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. The owner's draft preview: org_document_content() also answers the platform owner
-- ---------------------------------------------------------------------------------------------------------------------

-- Unchanged from 0042 except the last condition: members still see only their own organization's documents; the
-- platform owner (who has no organization) may read any asset's library document details for the preview.
create or replace function public.org_document_content(p_asset_id uuid)
returns table (
  document_id uuid,
  revision_id uuid,
  scope text,
  review_status text,
  delivery text,
  url text,
  source_object_path text,
  presentation_object_path text,
  byte_size bigint,
  content_type text,
  manufacturer text,
  model text,
  edition text,
  language text,
  version_label text,
  attribution text,
  rights_status text,
  redistribution text,
  license_url text
)
language sql
stable
security definer
set search_path = public
as $$
  select
    d.id,
    r.id,
    r.scope,
    r.review_status,
    r.delivery,
    case when r.delivery = 'link' then r.source_url end,
    fs.object_path,
    fp.object_path,
    coalesce(fp.byte_size, fs.byte_size),
    coalesce(fp.content_type, fs.content_type),
    r.manufacturer,
    r.model,
    r.edition,
    r.language,
    r.version_label,
    r.attribution,
    r.rights_status,
    r.redistribution,
    r.license_url
  from public.documents d
  join public.content_revisions r on r.id = d.content_revision_id
  left join public.content_files fs on fs.id = r.source_file_id
  left join public.content_files fp on fp.id = r.presentation_file_id
  where d.asset_id = p_asset_id
    and (
      public.is_platform_owner()
      or (public.current_org_id() is not null and d.organization_id = public.current_org_id())
    );
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 5. Grants (written out in full: hosted default privileges must not decide them)
-- ---------------------------------------------------------------------------------------------------------------------

-- The block between the markers is re-applied verbatim by the local test harness after its blanket grant
-- (scripts/lib/local-stack.mjs, LOCAL_PARITY_MIGRATIONS).
-- local-parity:begin
revoke all on public.onboarding_batches from anon, authenticated;
revoke all on public.onboarding_batch_items from anon, authenticated;
-- local-parity:end
grant select, insert, update, delete on public.onboarding_batches to service_role;
grant select, insert, update, delete on public.onboarding_batch_items to service_role;

revoke execute on function public.onboarding_take_lease(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.onboarding_take_lease(uuid, text, integer) to service_role;
revoke execute on function public.onboarding_release_lease(uuid, text) from public, anon, authenticated;
grant execute on function public.onboarding_release_lease(uuid, text) to service_role;

-- org_document_content keeps 0042's grants (create or replace preserves them); restated for the record.
revoke execute on function public.org_document_content(uuid) from public, anon;
grant execute on function public.org_document_content(uuid) to authenticated, service_role;

comment on function public.onboarding_take_lease(uuid, text, integer) is
  'E4B: take or renew one onboarding batch''s apply lease on the database clock. service_role only.';
comment on function public.onboarding_release_lease(uuid, text) is
  'E4B: release the caller''s own onboarding batch lease. service_role only.';
