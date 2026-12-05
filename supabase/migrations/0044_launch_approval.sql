-- 0044_launch_approval.sql — Engineering Phase E5A: customer review, versioned approval and controlled go-live.
--
-- WHY: an onboarding batch (0043) prepares a customer's machines as drafts, but nothing controlled when they go live:
-- any signed-in member of the organization, the platform owner, the dashboard importer or the service role could make
-- a draft public, publish its page or give it a tag code. E5A adds the control (docs/phase-e/LAUNCH_APPROVAL.md):
--   1. the operator prepares a version of the launch (which machines, their content, the tag order);
--   2. an active Administrator of the customer reviews it in the app and asks for changes, or approves exactly that
--      version; the platform owner may record either on the customer's instruction, labelled as such;
--   3. only then does the operator's release publish the pages and create one tag code per machine that needs one.
-- It records an approval of content. It is not an electronic signature.
--
-- WHAT:
--   * Six tables: launch_ack_texts (the approval wording, by version; seeded with `pilot-1`), launch_holds,
--     launch_reviews (versions), launch_review_items (one stored snapshot per machine), launch_review_events
--     (append-only history) and launch_approvals (append-only, one per version).
--   * The gate, three triggers that bind every role, the service role included (catalog 24 -> 27):
--       assets_launch_gate           a held machine cannot be made public, have its id or organization changed, or be
--                                    deleted by a signed-in member (the owner, the batch rollback and an organization
--                                    deletion still can). On insert, a machine whose id the onboarding ledger plans to
--                                    create is held: the database places the hold, whichever tool inserts the row.
--       equipment_pages_launch_gate  a held machine's page cannot be published;
--       qr_links_launch_gate         no QR row can be inserted for a held machine, moved onto one, or re-activated.
--     The page and QR triggers lock the machine row first. The error has its own code (MH001) so the app can say
--     "This machine goes live when its launch approval is released."
--   * Functions: snapshots built in SQL from explicit lists of what renters see (lib/launch/fields.ts keeps them equal
--     to lib/public/resolve.ts and the preview); hashing only in SQL with TimeZone UTC; prepare, status, ask for
--     changes, approve, withdraw, start release, release one machine, finish release.
--   * Backfill: existing batch drafts are held, after the triggers exist (writers wait for this transaction). Drafts
--     that are already public, published or coded are reported and left as they are.
--   * Hardening every organization relies on (no screen changes):
--       G1 pages and QR links must belong to their machine's organization (composite keys, like documents in 0042);
--       G2 a signed-in member who is not the owner cannot change a QR row's code, machine, organization or URL, and
--          only the owner can delete a QR row;
--       G3 the coverage trigger locks the organization row, so two requests cannot both take the last covered slot;
--       G4 the public-assets bucket can no longer be listed anonymously, nor across organizations (public links are
--          served without the rules and keep working);
--       G5 anonymous reads never return a held machine, even if its flags were somehow set (a restore that skips
--          triggers): asset_publicly_eligible() and the assets anon rule check the hold.
--   * The ledger lookup the insert trigger needs is served by onboarding_batch_items_target_idx (0043).
--
-- SECURITY: RLS is enabled on every new table. Reads: the platform owner and the organization's active
-- Administrators (holds: every member, for the "Waiting for launch approval" label). Nobody writes the tables
-- directly, the service role included: every change goes through a SECURITY DEFINER function that checks its caller.
-- Customer and owner actions need a signed-in user; operator actions refuse any signed-in or anonymous caller
-- (the same claims test as documents_content_link_guard, 0042).
--
-- COMPATIBILITY: the code still serving Production (ef9808b) never creates holds, so with no holds the gate changes
-- nothing for it; G1-G5 match how its write paths already behave.
--
-- APPLY: read-only preflight (G1 mismatch counts, the trigger catalog, the drafts to back-fill, Storage readability),
-- then the operator's approval of this file by its SHA-256 (staging, then Production with a manual dump first);
-- `npm run db:<target> -- dry-run` must list only 0044. The tenant graph changes, so a fresh Production archive is
-- taken right after (docs/phase-e/DEMO_RECOVERY_RUNBOOK.md).

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------------------------------

-- The approval wording, by version. Placeholders are filled on the server (launch_render_ack).
create table public.launch_ack_texts (
  version     text primary key check (version ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  body        text not null check (char_length(body) between 100 and 8000),
  body_sha256 text not null check (body_sha256 = encode(sha256(convert_to(body, 'UTF8')), 'hex')),
  review_note text not null check (char_length(review_note) between 1 and 1000),
  is_current  boolean not null default false,
  created_at  timestamptz not null default now()
);
create unique index launch_ack_texts_one_current on public.launch_ack_texts (is_current) where is_current;

comment on table public.launch_ack_texts is
  'E5A: the launch approval wording, by version (pilot-1 first). Read-only outside migrations.';

-- One version of a launch.
create table public.launch_reviews (
  id                     uuid primary key default gen_random_uuid(),
  organization_id        uuid not null references public.organizations(id) on delete cascade,
  version                integer not null check (version between 1 and 10000),
  previous_review_id     uuid,
  status                 text not null check (status in (
                           'open', 'changes_requested', 'approved', 'superseded', 'withdrawn',
                           'releasing', 'released', 'partly_released')),
  label                  text not null check (label ~ '^v[0-9]{1,5}-[0-9a-f]{8}$'),
  content_sha256         text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  org_snapshot           jsonb not null check (jsonb_typeof(org_snapshot) = 'object'),
  org_sha256             text not null check (org_sha256 ~ '^[0-9a-f]{64}$'),
  included_count         integer not null check (included_count between 1 and 1000),
  included_codes_summary text not null check (char_length(included_codes_summary) between 1 and 2000),
  excluded               jsonb not null default '[]'::jsonb check (jsonb_typeof(excluded) = 'array'),
  excluded_note          text not null default '' check (char_length(excluded_note) <= 2000),
  warnings               jsonb not null default '[]'::jsonb check (jsonb_typeof(warnings) = 'array'),
  groups                 jsonb not null default '[]'::jsonb check (jsonb_typeof(groups) = 'array'),
  tag_order              jsonb not null default '{}'::jsonb check (jsonb_typeof(tag_order) = 'object'),
  company_name           text not null check (char_length(company_name) between 1 and 200),
  prepared_by            text not null check (char_length(prepared_by) between 1 and 120),
  storage_origin         text not null check (storage_origin ~ '^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?$'),
  batch_ref              jsonb not null default '{}'::jsonb check (jsonb_typeof(batch_ref) = 'object'),
  lease_holder           text check (lease_holder is null or char_length(lease_holder) between 1 and 120),
  lease_expires_at       timestamptz,
  release_started_at     timestamptz,
  release_finished_at    timestamptz,
  created_at             timestamptz not null default now(),
  status_changed_at      timestamptz not null default now(),
  constraint launch_reviews_version_key unique (organization_id, version),
  constraint launch_reviews_id_org_key unique (id, organization_id),
  constraint launch_reviews_previous_fkey foreign key (previous_review_id, organization_id)
    references public.launch_reviews (id, organization_id)
);

-- One version in play per organization: open, waiting for changes, approved or releasing.
create unique index launch_reviews_one_active_per_org
  on public.launch_reviews (organization_id)
  where status in ('open', 'changes_requested', 'approved', 'releasing');

comment on table public.launch_reviews is
  'E5A: one version of a customer launch (what is included, left out, warned about, and the tag order).';

-- One machine of one version, with the stored snapshot of what renters will see. Its own id, like every tenant table:
-- the Phase E archive, restore and audit tools read and sort tenant rows by id.
create table public.launch_review_items (
  id              uuid primary key default gen_random_uuid(),
  review_id       uuid not null,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  asset_id        uuid not null,
  ordinal         integer not null check (ordinal between 1 and 1000),
  asset_code      text not null,
  asset_name      text not null,
  group_key       text not null check (char_length(group_key) between 1 and 200),
  state           text not null check (state in ('READY', 'READY_WITH_WARNINGS')),
  tag_kind        text not null check (tag_kind in ('new', 'none')),
  warnings        jsonb not null default '[]'::jsonb check (jsonb_typeof(warnings) = 'array'),
  snapshot        jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  snapshot_sha256 text not null check (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  release_status  text check (release_status is null or release_status in ('released', 'skipped_changed', 'stopped')),
  released_at     timestamptz,
  qr_link_id      uuid,
  short_code      text,
  constraint launch_review_items_review_asset_key unique (review_id, asset_id),
  constraint launch_review_items_review_fkey foreign key (review_id, organization_id)
    references public.launch_reviews (id, organization_id) on delete cascade
);

comment on table public.launch_review_items is
  'E5A: one machine of a launch version: its stored renter-visible snapshot, hash, tag intent and release outcome.';

-- Append-only history of a version.
create table public.launch_review_events (
  id              uuid primary key default gen_random_uuid(),
  review_id       uuid not null,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind            text not null check (kind in (
                    'prepared', 'superseded', 'changes_requested', 'approved', 'withdrawn', 'release_started',
                    'asset_released', 'asset_skipped_changed', 'asset_stopped', 'release_finished')),
  asset_id        uuid,
  actor_kind      text not null check (actor_kind in ('customer', 'owner', 'operator')),
  actor_user_id   uuid,
  actor_name      text check (actor_name is null or char_length(actor_name) <= 200),
  instructed      jsonb check (instructed is null or jsonb_typeof(instructed) = 'object'),
  details         jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  created_at      timestamptz not null default clock_timestamp(),
  constraint launch_review_events_review_fkey foreign key (review_id, organization_id)
    references public.launch_reviews (id, organization_id) on delete cascade
);
create index launch_review_events_review_idx on public.launch_review_events (review_id, created_at);

comment on table public.launch_review_events is
  'E5A: append-only history of a launch version (prepared, changes asked for, approved, withdrawn, released).';

-- The approval of one version (append-only; a withdrawal is an event and a status, never an edit).
create table public.launch_approvals (
  id                   uuid primary key default gen_random_uuid(),
  review_id            uuid not null unique,
  organization_id      uuid not null references public.organizations(id) on delete cascade,
  approver_kind        text not null check (approver_kind in ('customer', 'owner_on_instruction')),
  approver_user_id     uuid not null,
  approver_profile_id  uuid not null,
  -- The customer's person who approved and their title (for the owner's kind: the person who instructed Mulemark).
  typed_name           text not null check (char_length(typed_name) between 1 and 120),
  typed_title          text not null check (char_length(typed_title) between 1 and 120),
  -- Owner's kind only: who at Mulemark recorded it, and how and when the customer instructed it.
  recorded_by_name     text check (recorded_by_name is null or char_length(recorded_by_name) between 1 and 200),
  instructed_channel   text check (instructed_channel is null or instructed_channel in ('email', 'phone', 'in_person', 'other')),
  instructed_at        timestamptz,
  instructed_reference text check (instructed_reference is null or char_length(instructed_reference) <= 300),
  ack_version          text not null references public.launch_ack_texts(version),
  ack_text             text not null,
  ack_sha256           text not null check (ack_sha256 = encode(sha256(convert_to(ack_text, 'UTF8')), 'hex')),
  content_sha256       text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  review_label         text not null,
  created_at           timestamptz not null default now(),
  constraint launch_approvals_review_fkey foreign key (review_id, organization_id)
    references public.launch_reviews (id, organization_id) on delete cascade,
  constraint launch_approvals_kind_fields check (
    (approver_kind = 'customer'
      and recorded_by_name is null and instructed_channel is null and instructed_at is null
      and instructed_reference is null)
    or (approver_kind = 'owner_on_instruction'
      and recorded_by_name is not null and instructed_channel is not null and instructed_at is not null)
  )
);

comment on table public.launch_approvals is
  'E5A: the approval of one launch version: who, which wording (rendered text and hash), which content hash, when.';

-- A held machine: created by assets_launch_gate when an onboarding batch inserts a machine it planned; released by
-- the launch release. No key to assets, so the history outlives a deleted draft (and a re-created draft is held
-- again by the same active row).
create table public.launch_holds (
  id                   uuid primary key default gen_random_uuid(),
  asset_id             uuid not null,
  organization_id      uuid not null references public.organizations(id) on delete cascade,
  batch_id             uuid,
  created_at           timestamptz not null default now(),
  released_at          timestamptz,
  released_review_id   uuid,
  released_approval_id uuid,
  qr_link_id           uuid,
  short_code           text,
  constraint launch_holds_batch_fkey foreign key (batch_id, organization_id)
    references public.onboarding_batches (id, organization_id),
  constraint launch_holds_review_fkey foreign key (released_review_id, organization_id)
    references public.launch_reviews (id, organization_id),
  constraint launch_holds_release_fields check ((released_at is null) = (released_review_id is null))
);
create unique index launch_holds_one_active_per_asset on public.launch_holds (asset_id) where released_at is null;
create index launch_holds_org_idx on public.launch_holds (organization_id, released_at);

comment on table public.launch_holds is
  'E5A: machines held until their launch release (placed by the database when an onboarding batch creates them).';

alter table public.launch_ack_texts enable row level security;
alter table public.launch_reviews enable row level security;
alter table public.launch_review_items enable row level security;
alter table public.launch_review_events enable row level security;
alter table public.launch_approvals enable row level security;
alter table public.launch_holds enable row level security;

insert into public.launch_ack_texts (version, body, body_sha256, review_note, is_current)
select 'pilot-1', b, encode(sha256(convert_to(b, 'UTF8')), 'hex'),
       'Reviewed by the operator on 2026-12-04: sufficient for a pilot level deployment; may need to be updated '
       || 'once Mulemark fully goes to market.',
       true
from (select
  'Content approval: {{company_name}}, content version {{content_version}}. Included: {{asset_count}} machines '
  || '({{included_codes_summary}}).{{excluded_note}}'
  || E'\n\n'
  || 'I confirm, as {{approver_title}}, that I have reviewed the content in this preview. To the best of my '
  || 'knowledge, the equipment facts and files our company supplied are accurate. The content may be published on '
  || 'the public equipment pages for the included machines, and tags may be produced for them.'
  || E'\n\n'
  || 'Mulemark does not author operating or safety instructions. Guidance shown here cites its sources, and our '
  || 'company remains responsible for its equipment, rental terms and safety obligations.'
  || E'\n\n'
  || 'This approval records a division of responsibility for this content version. It does not waive Mulemark''s '
  || 'responsibility for defects in its service, or our company''s remedies. It is not a rental agreement, a '
  || 'contract amendment or an electronic signature. Commercial and legal terms are agreed separately.' as b) s;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. Helpers: hashing, callers, holds, Storage identity
-- ---------------------------------------------------------------------------------------------------------------------

create or replace function public.launch_sha256(p jsonb)
returns text
language sql
immutable
set search_path = public
as $$
  select encode(sha256(convert_to(p::text, 'UTF8')), 'hex');
$$;

-- The operator: no signed-in user and not an anonymous request (service role, or a direct database session).
create or replace function public.launch_is_operator()
returns boolean
language sql
stable
set search_path = public
as $$
  select auth.uid() is null and coalesce(auth.jwt() ->> 'role', '') not in ('anon', 'authenticated');
$$;

-- The caller's organization when they are an ACTIVE Administrator of an active organization; null otherwise
-- (staff, invited, disabled, a suspended organization, the owner, anonymous).
create or replace function public.launch_admin_org()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select p.organization_id
  from public.profiles p
  join public.organizations o on o.id = p.organization_id and o.status = 'active'
  where p.auth_user_id = auth.uid()
    and p.role = 'customer_admin'
    and p.status = 'active';
$$;

-- 'owner', 'customer' (an active Administrator of p_org) or null.
create or replace function public.launch_caller_kind(p_org uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when auth.uid() is null then null
    when public.is_platform_owner() then 'owner'
    when public.launch_admin_org() = p_org then 'customer'
  end;
$$;

create or replace function public.launch_hold_active(p_asset_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.launch_holds h where h.asset_id = p_asset_id and h.released_at is null);
$$;

-- A stored object's identity, or {missing: true}. The version changes whenever the object is replaced.
create or replace function public.launch_storage_object(p_bucket text, p_name text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select jsonb_build_object(
              'bucket', o.bucket_id, 'name', o.name, 'id', o.id, 'version', o.version,
              'etag', o.metadata ->> 'eTag', 'size', o.metadata ->> 'size', 'mimetype', o.metadata ->> 'mimetype')
       from storage.objects o
      where o.bucket_id = p_bucket and o.name = p_name),
    jsonb_build_object('bucket', p_bucket, 'name', p_name, 'missing', true)
  );
$$;

-- The machine's tag intent from the newest live onboarding batch that planned it: 'new' or 'none'.
create or replace function public.launch_tag_intent(p_asset_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case when (
    select i.desired -> 'tag' ->> 'kind'
    from public.onboarding_batch_items i
    join public.onboarding_batches b on b.id = i.batch_id
    where i.organization_id = (select a.organization_id from public.assets a where a.id = p_asset_id)
      and i.target_id = p_asset_id
      and i.kind = 'asset'
      and b.status in ('applying', 'partial', 'applied')
    order by b.created_at desc, b.version desc
    limit 1
  ) = 'new' then 'new' else 'none' end;
$$;

-- Text a person typed: trimmed, 1..p_max characters, no control characters (p_multiline allows line breaks and tabs).
create or replace function public.launch_clean_text(p text, p_max integer, p_multiline boolean, p_what text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  v text := btrim(coalesce(p, ''), E' \t\r\n');
begin
  if char_length(v) < 1 or char_length(v) > p_max then
    raise exception 'launch_invalid: % must be 1 to % characters', p_what, p_max using errcode = '22023';
  end if;
  if (p_multiline and v ~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]') or (not p_multiline and v ~ '[[:cntrl:]]') then
    raise exception 'launch_invalid: % contains a control character', p_what using errcode = '22023';
  end if;
  return v;
end;
$$;

-- How the customer instructed the owner: {channel, at, reference} (+ {person, title} when p_need_person).
create or replace function public.launch_instruction(p jsonb, p_need_person boolean)
returns jsonb
language plpgsql
stable
set search_path = public
set timezone to 'UTC'
as $$
declare
  v_channel text;
  v_at timestamptz;
  v_ref text;
  v_out jsonb;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'launch_invalid: record how the customer gave this instruction' using errcode = '22023';
  end if;
  v_channel := p ->> 'channel';
  if v_channel is null or v_channel not in ('email', 'phone', 'in_person', 'other') then
    raise exception 'launch_invalid: the instruction channel must be email, phone, in_person or other'
      using errcode = '22023';
  end if;
  begin
    v_at := (p ->> 'at')::timestamptz;
  exception when others then
    v_at := null;
  end;
  if v_at is null or v_at > now() + interval '1 day' or v_at < now() - interval '400 days' then
    raise exception 'launch_invalid: the instruction date is missing or not believable' using errcode = '22023';
  end if;
  v_ref := nullif(btrim(coalesce(p ->> 'reference', '')), '');
  if v_ref is not null then
    v_ref := public.launch_clean_text(v_ref, 300, false, 'the reference');
  end if;
  v_out := jsonb_build_object('channel', v_channel, 'at', v_at, 'reference', v_ref);
  if p_need_person then
    v_out := v_out || jsonb_build_object(
      'person', public.launch_clean_text(p ->> 'person', 120, false, 'the customer''s name'),
      'title', public.launch_clean_text(p ->> 'title', 120, false, 'the customer''s title'));
  end if;
  return v_out;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. Snapshots: exactly what renters see (kept equal to lib/public/resolve.ts and the preview by lib/launch/fields.ts)
-- ---------------------------------------------------------------------------------------------------------------------

-- One machine. `problems` are errors (a version with any is refused); `warnings` are shown to the customer.
create or replace function public.launch_asset_snapshot(p_asset_id uuid, p_storage_origin text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
set timezone to 'UTC'
as $$
declare
  a public.assets%rowtype;
  pg public.equipment_pages%rowtype;
  v_page jsonb;
  v_docs jsonb;
  v_doc jsonb;
  v_cover jsonb;
  v_template jsonb;
  v_prefix text;
  v_problems text[] := '{}';
  v_warnings text[] := '{}';
begin
  select * into a from public.assets where id = p_asset_id;
  if not found then
    return jsonb_build_object('machine', jsonb_build_object('id', p_asset_id), 'problems', jsonb_build_array('machine_missing'),
                              'warnings', '[]'::jsonb);
  end if;

  select * into pg from public.equipment_pages where asset_id = p_asset_id;
  if found then
    v_page := jsonb_build_object(
      'exists', true,
      'headline', pg.headline,
      'quick_start_text', pg.quick_start_text,
      'safety_notes', pg.safety_notes,
      'fuel_power_notes', pg.fuel_power_notes,
      'return_notes', pg.return_notes,
      'troubleshooting_notes', pg.troubleshooting_notes,
      'emergency_notes', pg.emergency_notes);
  else
    v_page := jsonb_build_object('exists', false);
    v_problems := v_problems || 'page_missing'::text;
  end if;

  -- Public documents in the Manual button's order (type, created, id).
  select coalesce(jsonb_agg(s.entry order by s.document_type, s.created_at, s.id), '[]'::jsonb)
    into v_docs
  from (
    select d.document_type, d.created_at, d.id,
      jsonb_build_object(
        'id', d.id,
        'title', d.title,
        'document_type', d.document_type,
        'link_status', d.link_status,
        'created_at', d.created_at,
        'url', d.url,
        'stored', case when d.storage_path is not null
                       then public.launch_storage_object('documents', d.storage_path) end,
        'library', case when d.content_revision_id is not null then (
          select jsonb_build_object(
            'revision_id', r.id,
            'review_status', r.review_status,
            'delivery', r.delivery,
            'source_url', case when r.delivery = 'link' then r.source_url end,
            'redistribution', r.redistribution,
            'edition', r.edition,
            'language', r.language,
            'version_label', r.version_label,
            'attribution', r.attribution,
            'rights_status', r.rights_status,
            'license_url', r.license_url,
            'file', case when f.id is not null then jsonb_build_object(
                      'id', f.id, 'sha256', f.sha256, 'status', f.status, 'content_type', f.content_type,
                      'byte_size', f.byte_size,
                      'object', public.launch_storage_object('content-library', f.object_path)) end,
            'served', coalesce(r.review_status = 'approved' and (
                        (r.delivery = 'hosted' and r.redistribution = 'public-host' and f.status = 'active')
                        or (r.delivery = 'link' and r.redistribution in ('link-only', 'public-host'))), false))
          from public.content_revisions r
          left join public.content_files f on f.id = coalesce(r.presentation_file_id, r.source_file_id)
          where r.id = d.content_revision_id) end
      ) as entry
    from public.documents d
    where d.asset_id = p_asset_id and d.visibility = 'public'
  ) s;

  for v_doc in select value from jsonb_array_elements(v_docs) loop
    if jsonb_typeof(v_doc -> 'stored') = 'object' and (v_doc -> 'stored') ? 'missing' then
      v_problems := v_problems || ('document_file_missing:' || (v_doc ->> 'id'));
    end if;
    if jsonb_typeof(v_doc -> 'library') = 'object' then
      if (v_doc -> 'library' ->> 'delivery') = 'hosted'
         and (jsonb_typeof(v_doc -> 'library' -> 'file') <> 'object'
              or (v_doc -> 'library' -> 'file' -> 'object') ? 'missing') then
        v_problems := v_problems || ('document_file_missing:' || (v_doc ->> 'id'));
      end if;
      if not (v_doc -> 'library' ->> 'served')::boolean then
        v_warnings := v_warnings || ('document_not_shown:' || (v_doc ->> 'id'));
      end if;
    end if;
    if (v_doc ->> 'link_status') = 'broken' then
      v_warnings := v_warnings || ('document_link_broken:' || (v_doc ->> 'id'));
    end if;
  end loop;

  -- The cover photo: bound to its stored object when it is in this project's public-assets bucket.
  v_prefix := rtrim(coalesce(p_storage_origin, ''), '/') || '/storage/v1/object/public/public-assets/';
  if a.cover_image_url is null or btrim(a.cover_image_url) = '' then
    v_cover := jsonb_build_object('kind', 'none');
    v_warnings := v_warnings || 'no_photo'::text;
  elsif p_storage_origin is not null and left(a.cover_image_url, char_length(v_prefix)) = v_prefix then
    v_cover := jsonb_build_object('kind', 'stored', 'object', public.launch_storage_object(
      'public-assets', split_part(substr(a.cover_image_url, char_length(v_prefix) + 1), '?', 1)));
    if (v_cover -> 'object') ? 'missing' then
      v_problems := v_problems || 'photo_file_missing'::text;
    end if;
  else
    v_cover := jsonb_build_object('kind', 'external');
    v_warnings := v_warnings || 'photo_external'::text;
  end if;

  if a.return_inspection_template_id is not null then
    select jsonb_build_object(
             'id', t.id, 'status', t.status, 'version', t.version, 'name', t.name, 'family_key', t.family_key,
             'definition_sha256', public.launch_sha256(t.definition_json))
      into v_template
      from public.inspection_templates t
     where t.id = a.return_inspection_template_id;
    if v_template is null or (v_template ->> 'status') <> 'published' then
      v_warnings := v_warnings || 'return_template_not_published'::text;
    end if;
  end if;

  return jsonb_build_object(
    'machine', jsonb_build_object(
      'id', a.id,
      'organization_id', a.organization_id,
      'asset_code', a.asset_code,
      'asset_name', a.asset_name,
      'category', a.category,
      'make', a.make,
      'model', a.model,
      'cover_image_url', a.cover_image_url,
      'support_phone_override', a.support_phone_override,
      'support_email_override', a.support_email_override,
      'return_inspection_template_key', a.return_inspection_template_key,
      'return_inspection_template_id', a.return_inspection_template_id,
      'archived', a.archived_at is not null),
    'page', v_page,
    'documents', v_docs,
    'cover', v_cover,
    'return_template', v_template,
    'tag', public.launch_tag_intent(p_asset_id),
    'problems', to_jsonb(v_problems),
    'warnings', to_jsonb(v_warnings));
end;
$$;

-- The organization's renter-visible details (recorded and shown; a later change does not block the release).
create or replace function public.launch_org_snapshot(p_org uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
set timezone to 'UTC'
as $$
  select jsonb_build_object(
    'name', o.name,
    'logo_url', o.logo_url,
    'primary_color', o.primary_color,
    'support_phone', o.support_phone,
    'support_email', o.support_email,
    'powered_by_label', o.powered_by_label,
    'category_defaults', coalesce((
      select jsonb_agg(jsonb_build_object(
               'category', c.normalized_category_value,
               'return_template_key', c.return_template_key,
               'return_template_id', c.return_template_id)
             order by c.normalized_category_value)
      from public.inspection_category_defaults c
      where c.organization_id = o.id), '[]'::jsonb))
  from public.organizations o
  where o.id = p_org;
$$;

-- The version hash, from the stored rows: id and number, the ordered machine/hash pairs, the left-out list, the
-- warnings, the tag order and the organization snapshot's hash.
create or replace function public.launch_version_hash(p_review_id uuid)
returns text
language sql
stable
security definer
set search_path = public
set timezone to 'UTC'
as $$
  select public.launch_sha256(jsonb_build_object(
    'review_id', r.id,
    'version', r.version,
    'items', coalesce((
      select jsonb_agg(jsonb_build_array(i.asset_id, i.snapshot_sha256, i.group_key, i.state, i.warnings)
                       order by i.ordinal, i.asset_id)
      from public.launch_review_items i
      where i.review_id = r.id), '[]'::jsonb),
    'excluded', r.excluded,
    'warnings', r.warnings,
    'tag_order', r.tag_order,
    'org_sha256', r.org_sha256))
  from public.launch_reviews r
  where r.id = p_review_id;
$$;

-- The approval wording for one version, filled in on the server. p_title null renders "[your title]" (the form).
create or replace function public.launch_render_ack(p_review_id uuid, p_title text)
returns table (ack_version text, ack_text text, ack_sha256 text)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  r public.launch_reviews%rowtype;
  t public.launch_ack_texts%rowtype;
  v text;
  v_title text;
begin
  select * into r from public.launch_reviews where id = p_review_id;
  if not found or not (public.launch_is_operator() or public.launch_caller_kind(r.organization_id) is not null) then
    raise exception 'launch_forbidden: you cannot see this launch version' using errcode = '42501';
  end if;
  select * into t from public.launch_ack_texts where is_current;
  v_title := case when p_title is null then '[your title]'
                  else public.launch_clean_text(p_title, 120, false, 'the title') end;
  -- Values never carry a placeholder into the text.
  v := replace(t.body, '{{company_name}}', replace(replace(r.company_name, '{{', '{ {'), '}}', '} }'));
  v := replace(v, '{{content_version}}', r.label);
  v := replace(v, '{{asset_count}}', r.included_count::text);
  v := replace(v, '{{included_codes_summary}}', replace(replace(r.included_codes_summary, '{{', '{ {'), '}}', '} }'));
  v := replace(v, '{{excluded_note}}', replace(replace(r.excluded_note, '{{', '{ {'), '}}', '} }'));
  v := replace(v, '{{approver_title}}', replace(replace(v_title, '{{', '{ {'), '}}', '} }'));
  return query select t.version, v, encode(sha256(convert_to(v, 'UTF8')), 'hex');
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. Preparing a version (operator)
-- ---------------------------------------------------------------------------------------------------------------------

-- p_payload: {items: [{asset_id, group_key, state, warnings}], excluded: [{code, reason}], warnings: [text],
-- groups: [{key, label, ...}], tag_order: {...}, included_codes_summary, excluded_note, prepared_by, storage_origin,
-- batch_ref: {...}}. Supersedes an open version; refused while an approved version awaits release.
create or replace function public.launch_prepare(p_org uuid, p_payload jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
set timezone to 'UTC'
as $$
declare
  v_org public.organizations%rowtype;
  v_prev public.launch_reviews%rowtype;
  v_has_prev boolean;
  v_review_id uuid := gen_random_uuid();
  v_version integer;
  v_items jsonb;
  v_item jsonb;
  v_asset public.assets%rowtype;
  v_asset_id uuid;
  v_seen uuid[] := '{}';
  v_snapshot jsonb;
  v_state text;
  v_group text;
  v_warn jsonb;
  v_ord integer := 0;
  v_problems text[] := '{}';
  v_hash text;
  v_org_snapshot jsonb;
  v_origin text;
  v_prepared_by text;
  v_summary text;
  v_excluded_note text;
begin
  if not public.launch_is_operator() then
    raise exception 'launch_forbidden: only the operator prepares a launch version' using errcode = '42501';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'launch_invalid: the version payload is missing' using errcode = '22023';
  end if;

  select * into v_org from public.organizations where id = p_org for no key update;
  if not found then
    raise exception 'launch_invalid: no such organization' using errcode = '22023';
  end if;
  if v_org.status <> 'active' then
    raise exception 'launch_not_open: the organization is suspended' using errcode = 'ML002';
  end if;
  if exists (select 1 from public.launch_reviews
             where organization_id = p_org and status in ('approved', 'releasing')) then
    raise exception 'launch_not_open: an approved version awaits release; release or withdraw it first'
      using errcode = 'ML002';
  end if;

  v_items := p_payload -> 'items';
  if v_items is null or jsonb_typeof(v_items) <> 'array' or jsonb_array_length(v_items) not between 1 and 1000 then
    raise exception 'launch_invalid: a version includes 1 to 1000 machines' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_payload -> 'excluded', '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(p_payload -> 'warnings', '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(p_payload -> 'groups', '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(p_payload -> 'tag_order', '{}'::jsonb)) <> 'object'
     or jsonb_typeof(coalesce(p_payload -> 'batch_ref', '{}'::jsonb)) <> 'object' then
    raise exception 'launch_invalid: the version payload has the wrong shape' using errcode = '22023';
  end if;
  v_origin := p_payload ->> 'storage_origin';
  if v_origin is null or v_origin !~ '^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?$' then
    raise exception 'launch_invalid: the storage origin is missing' using errcode = '22023';
  end if;
  v_prepared_by := public.launch_clean_text(p_payload ->> 'prepared_by', 120, false, 'the operator''s name');
  v_summary := public.launch_clean_text(p_payload ->> 'included_codes_summary', 2000, false, 'the code summary');
  v_excluded_note := coalesce(p_payload ->> 'excluded_note', '');
  if char_length(v_excluded_note) > 2000 or v_excluded_note ~ '[[:cntrl:]]' then
    raise exception 'launch_invalid: the left-out note is too long or has control characters' using errcode = '22023';
  end if;

  select * into v_prev from public.launch_reviews where organization_id = p_org order by version desc limit 1;
  v_has_prev := found;
  v_version := case when v_has_prev then v_prev.version + 1 else 1 end;
  if v_has_prev and v_prev.status in ('open', 'changes_requested') then
    update public.launch_reviews set status = 'superseded', status_changed_at = now() where id = v_prev.id;
    insert into public.launch_review_events (review_id, organization_id, kind, actor_kind, actor_name, details)
    values (v_prev.id, p_org, 'superseded', 'operator', v_prepared_by, jsonb_build_object('by_version', v_version));
  end if;

  v_org_snapshot := public.launch_org_snapshot(p_org);
  insert into public.launch_reviews (
    id, organization_id, version, previous_review_id, status, label, content_sha256, org_snapshot, org_sha256,
    included_count, included_codes_summary, excluded, excluded_note, warnings, groups, tag_order, company_name,
    prepared_by, storage_origin, batch_ref)
  values (
    v_review_id, p_org, v_version, case when v_has_prev then v_prev.id end, 'open',
    'v' || v_version || '-00000000', repeat('0', 64), v_org_snapshot, public.launch_sha256(v_org_snapshot),
    jsonb_array_length(v_items), v_summary, coalesce(p_payload -> 'excluded', '[]'::jsonb), v_excluded_note,
    coalesce(p_payload -> 'warnings', '[]'::jsonb), coalesce(p_payload -> 'groups', '[]'::jsonb),
    coalesce(p_payload -> 'tag_order', '{}'::jsonb), v_org.name, v_prepared_by, v_origin,
    coalesce(p_payload -> 'batch_ref', '{}'::jsonb));

  for v_item in select value from jsonb_array_elements(v_items) loop
    v_ord := v_ord + 1;
    begin
      v_asset_id := (v_item ->> 'asset_id')::uuid;
    exception when others then
      v_asset_id := null;
    end;
    if v_asset_id is null then
      v_problems := v_problems || ('item ' || v_ord || ': no machine id');
      continue;
    end if;
    if v_asset_id = any(v_seen) then
      v_problems := v_problems || ('item ' || v_ord || ': the same machine twice');
      continue;
    end if;
    v_seen := v_seen || v_asset_id;
    select * into v_asset from public.assets where id = v_asset_id and organization_id = p_org;
    if not found then
      v_problems := v_problems || ('item ' || v_ord || ': not a machine of this organization');
      continue;
    end if;
    if not public.launch_hold_active(v_asset_id) then
      v_problems := v_problems || (v_asset.asset_code || ': not held (only a draft an onboarding batch created can be launched)');
      continue;
    end if;
    v_state := v_item ->> 'state';
    if v_state is null or v_state not in ('READY', 'READY_WITH_WARNINGS') then
      v_problems := v_problems || (v_asset.asset_code || ': not ready');
      continue;
    end if;
    v_group := v_item ->> 'group_key';
    if v_group is null or char_length(v_group) not between 1 and 200 then
      v_problems := v_problems || (v_asset.asset_code || ': no model group');
      continue;
    end if;
    v_warn := coalesce(v_item -> 'warnings', '[]'::jsonb);
    if jsonb_typeof(v_warn) <> 'array' then
      v_problems := v_problems || (v_asset.asset_code || ': warnings must be a list');
      continue;
    end if;
    v_snapshot := public.launch_asset_snapshot(v_asset_id, v_origin);
    if jsonb_array_length(v_snapshot -> 'problems') > 0 then
      v_problems := v_problems || (v_asset.asset_code || ': ' || (
        select string_agg(value, ', ') from jsonb_array_elements_text(v_snapshot -> 'problems')));
      continue;
    end if;
    insert into public.launch_review_items (
      review_id, organization_id, asset_id, ordinal, asset_code, asset_name, group_key, state, tag_kind, warnings,
      snapshot, snapshot_sha256)
    values (
      v_review_id, p_org, v_asset_id, v_ord, v_asset.asset_code, v_asset.asset_name, v_group, v_state,
      v_snapshot ->> 'tag', v_warn, v_snapshot, public.launch_sha256(v_snapshot));
  end loop;

  if cardinality(v_problems) > 0 then
    raise exception 'launch_invalid: % machine(s) cannot be included: %', cardinality(v_problems),
      array_to_string(v_problems[1:20], '; ') using errcode = '22023';
  end if;

  v_hash := public.launch_version_hash(v_review_id);
  update public.launch_reviews
     set content_sha256 = v_hash, label = 'v' || v_version || '-' || left(v_hash, 8)
   where id = v_review_id;

  insert into public.launch_review_events (review_id, organization_id, kind, actor_kind, actor_name, details)
  values (v_review_id, p_org, 'prepared', 'operator', v_prepared_by, jsonb_build_object(
    'included', jsonb_array_length(v_items),
    'excluded', jsonb_array_length(coalesce(p_payload -> 'excluded', '[]'::jsonb)),
    'batch_ref', coalesce(p_payload -> 'batch_ref', '{}'::jsonb)));

  return jsonb_build_object(
    'review_id', v_review_id, 'version', v_version, 'label', 'v' || v_version || '-' || left(v_hash, 8),
    'content_sha256', v_hash, 'previous_review_id', case when v_has_prev then v_prev.id end,
    'previous_status', case when v_has_prev then v_prev.status end);
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 5. Status, changes, approval and withdrawal (customer Administrator, or the owner on the customer's instruction)
-- ---------------------------------------------------------------------------------------------------------------------

-- Which machines no longer match their stored snapshot (before approval: stale; after release: drift).
create or replace function public.launch_status(p_review_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
set timezone to 'UTC'
as $$
declare
  r public.launch_reviews%rowtype;
  v_changed jsonb;
begin
  select * into r from public.launch_reviews where id = p_review_id;
  if not found or not (public.launch_is_operator() or public.launch_caller_kind(r.organization_id) is not null) then
    raise exception 'launch_forbidden: you cannot see this launch version' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(i.asset_id order by i.ordinal), '[]'::jsonb)
    into v_changed
    from public.launch_review_items i
   where i.review_id = r.id
     and public.launch_sha256(public.launch_asset_snapshot(i.asset_id, r.storage_origin)) <> i.snapshot_sha256;
  return jsonb_build_object(
    'review_id', r.id,
    'status', r.status,
    'label', r.label,
    'latest', not exists (select 1 from public.launch_reviews x
                          where x.organization_id = r.organization_id and x.version > r.version),
    'changed', v_changed,
    'org_changed', public.launch_sha256(public.launch_org_snapshot(r.organization_id)) <> r.org_sha256,
    'intact', public.launch_version_hash(r.id) = r.content_sha256);
end;
$$;

create or replace function public.launch_request_changes(
  p_review_id uuid, p_text text, p_groups jsonb default '[]'::jsonb, p_instructed jsonb default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
set timezone to 'UTC'
as $$
declare
  r public.launch_reviews%rowtype;
  v_kind text;
  v_text text;
  v_instructed jsonb;
  v_name text;
begin
  select * into r from public.launch_reviews where id = p_review_id for update;
  v_kind := case when found then public.launch_caller_kind(r.organization_id) end;
  if v_kind is null then
    raise exception 'launch_forbidden: only an active Administrator of this organization can ask for changes'
      using errcode = '42501';
  end if;
  if r.status <> 'open' or exists (select 1 from public.launch_reviews x
                                   where x.organization_id = r.organization_id and x.version > r.version) then
    raise exception 'launch_not_open: this version is no longer open for review' using errcode = 'ML002';
  end if;
  v_text := public.launch_clean_text(p_text, 4000, true, 'the requested changes');
  if p_groups is not null and (jsonb_typeof(p_groups) <> 'array' or jsonb_array_length(p_groups) > 500) then
    raise exception 'launch_invalid: the model groups must be a list' using errcode = '22023';
  end if;
  if v_kind = 'owner' then
    v_instructed := public.launch_instruction(p_instructed, true);
  elsif p_instructed is not null then
    raise exception 'launch_invalid: only the owner records an instruction' using errcode = '22023';
  end if;
  select coalesce(nullif(btrim(p.name), ''), p.email, 'unknown') into v_name
    from public.profiles p where p.auth_user_id = auth.uid();

  update public.launch_reviews set status = 'changes_requested', status_changed_at = now() where id = r.id;
  insert into public.launch_review_events (
    review_id, organization_id, kind, actor_kind, actor_user_id, actor_name, instructed, details)
  values (r.id, r.organization_id, 'changes_requested', v_kind, auth.uid(), v_name, v_instructed,
          jsonb_build_object('text', v_text, 'groups', coalesce(p_groups, '[]'::jsonb)));
  return jsonb_build_object('review_id', r.id, 'status', 'changes_requested');
end;
$$;

-- Approve exactly the version that was shown (p_content_sha256 echoes it). Two branches: an active Administrator of
-- the organization (their own approval), or the platform owner recording the customer's instruction.
create or replace function public.launch_approve(
  p_review_id uuid, p_content_sha256 text, p_typed_name text, p_typed_title text, p_checked boolean,
  p_instructed jsonb default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
set timezone to 'UTC'
as $$
declare
  r public.launch_reviews%rowtype;
  v_kind text;
  v_profile public.profiles%rowtype;
  v_name text;
  v_title text;
  v_instructed jsonb;
  v_changed integer;
  v_ack record;
  v_approval_id uuid;
begin
  select * into r from public.launch_reviews where id = p_review_id for update;
  v_kind := case when found then public.launch_caller_kind(r.organization_id) end;
  if v_kind is null then
    raise exception 'launch_forbidden: only an active Administrator of this organization can approve'
      using errcode = '42501';
  end if;
  if r.status = 'approved' or exists (select 1 from public.launch_approvals a where a.review_id = r.id) then
    raise exception 'launch_replay: this version is already approved' using errcode = 'ML003';
  end if;
  if r.status <> 'open' or exists (select 1 from public.launch_reviews x
                                   where x.organization_id = r.organization_id and x.version > r.version) then
    raise exception 'launch_not_open: this version is no longer open for approval' using errcode = 'ML002';
  end if;
  if p_content_sha256 is distinct from r.content_sha256 then
    raise exception 'launch_mismatch: the version you reviewed is not this one; reload it' using errcode = 'ML004';
  end if;
  if p_checked is not true then
    raise exception 'launch_invalid: confirm that you checked one page for each model and the list of machines'
      using errcode = '22023';
  end if;
  v_name := public.launch_clean_text(p_typed_name, 120, false, 'the name');
  v_title := public.launch_clean_text(p_typed_title, 120, false, 'the title');
  if v_kind = 'owner' then
    v_instructed := public.launch_instruction(p_instructed, false);
  elsif p_instructed is not null then
    raise exception 'launch_invalid: only the owner records an instruction' using errcode = '22023';
  end if;
  if not exists (select 1 from public.organizations o where o.id = r.organization_id and o.status = 'active') then
    raise exception 'launch_not_open: the organization is suspended' using errcode = 'ML002';
  end if;
  if public.launch_version_hash(r.id) <> r.content_sha256 then
    raise exception 'launch_stale: this version''s record does not match its hash' using errcode = 'ML001';
  end if;
  select count(*) into v_changed
    from public.launch_review_items i
   where i.review_id = r.id
     and public.launch_sha256(public.launch_asset_snapshot(i.asset_id, r.storage_origin)) <> i.snapshot_sha256;
  if v_changed > 0 then
    raise exception 'launch_stale: % machine(s) changed after this version was prepared; a new version is needed',
      v_changed using errcode = 'ML001';
  end if;

  select * into v_profile from public.profiles where auth_user_id = auth.uid();
  select * into v_ack from public.launch_render_ack(r.id, v_title);
  insert into public.launch_approvals (
    review_id, organization_id, approver_kind, approver_user_id, approver_profile_id, typed_name, typed_title,
    recorded_by_name, instructed_channel, instructed_at, instructed_reference, ack_version, ack_text, ack_sha256,
    content_sha256, review_label)
  values (
    r.id, r.organization_id, case when v_kind = 'owner' then 'owner_on_instruction' else 'customer' end,
    auth.uid(), v_profile.id, v_name, v_title,
    case when v_kind = 'owner' then coalesce(nullif(btrim(v_profile.name), ''), v_profile.email, 'Mulemark') end,
    v_instructed ->> 'channel', (v_instructed ->> 'at')::timestamptz, v_instructed ->> 'reference',
    v_ack.ack_version, v_ack.ack_text, v_ack.ack_sha256, r.content_sha256, r.label)
  returning id into v_approval_id;

  update public.launch_reviews set status = 'approved', status_changed_at = now() where id = r.id;
  insert into public.launch_review_events (
    review_id, organization_id, kind, actor_kind, actor_user_id, actor_name, instructed, details)
  values (r.id, r.organization_id, 'approved', v_kind, auth.uid(),
          coalesce(nullif(btrim(v_profile.name), ''), v_profile.email),
          case when v_kind = 'owner' then v_instructed || jsonb_build_object('person', v_name, 'title', v_title) end,
          jsonb_build_object('approval_id', v_approval_id, 'ack_version', v_ack.ack_version,
                             'content_sha256', r.content_sha256));
  return jsonb_build_object('review_id', r.id, 'approval_id', v_approval_id, 'label', r.label,
                            'ack_version', v_ack.ack_version, 'status', 'approved');
end;
$$;

-- Withdraw an approval before the release starts. A new version is then needed.
create or replace function public.launch_withdraw(p_review_id uuid, p_reason text, p_instructed jsonb default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
set timezone to 'UTC'
as $$
declare
  r public.launch_reviews%rowtype;
  v_kind text;
  v_reason text;
  v_instructed jsonb;
  v_name text;
begin
  select * into r from public.launch_reviews where id = p_review_id for update;
  v_kind := case when found then public.launch_caller_kind(r.organization_id) end;
  if v_kind is null then
    raise exception 'launch_forbidden: only an active Administrator of this organization can withdraw an approval'
      using errcode = '42501';
  end if;
  if r.status <> 'approved' or r.release_started_at is not null then
    raise exception 'launch_not_open: only an approval whose release has not started can be withdrawn'
      using errcode = 'ML002';
  end if;
  v_reason := public.launch_clean_text(p_reason, 2000, true, 'the reason');
  if v_kind = 'owner' then
    v_instructed := public.launch_instruction(p_instructed, true);
  elsif p_instructed is not null then
    raise exception 'launch_invalid: only the owner records an instruction' using errcode = '22023';
  end if;
  select coalesce(nullif(btrim(p.name), ''), p.email, 'unknown') into v_name
    from public.profiles p where p.auth_user_id = auth.uid();

  update public.launch_reviews set status = 'withdrawn', status_changed_at = now() where id = r.id;
  insert into public.launch_review_events (
    review_id, organization_id, kind, actor_kind, actor_user_id, actor_name, instructed, details)
  values (r.id, r.organization_id, 'withdrawn', v_kind, auth.uid(), v_name, v_instructed,
          jsonb_build_object('reason', v_reason));
  return jsonb_build_object('review_id', r.id, 'status', 'withdrawn');
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 6. Release (operator)
-- ---------------------------------------------------------------------------------------------------------------------

-- Check everything before anything changes, then take (or renew) the release lease on the database clock.
create or replace function public.launch_start_release(p_review_id uuid, p_holder text, p_seconds integer default 600)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
set timezone to 'UTC'
as $$
declare
  r public.launch_reviews%rowtype;
  v_org public.organizations%rowtype;
  v_approval public.launch_approvals%rowtype;
  v_holder text;
  v_resume boolean;
  v_covered integer;
  v_need integer;
  v_items jsonb;
begin
  if not public.launch_is_operator() then
    raise exception 'launch_forbidden: only the operator releases a launch' using errcode = '42501';
  end if;
  v_holder := public.launch_clean_text(p_holder, 120, false, 'the lease holder');
  select * into r from public.launch_reviews where id = p_review_id for update;
  if not found then
    raise exception 'launch_invalid: no such launch version' using errcode = '22023';
  end if;
  if r.status not in ('approved', 'releasing') then
    raise exception 'launch_not_open: this version is %, not approved', r.status using errcode = 'ML002';
  end if;
  if exists (select 1 from public.launch_reviews x where x.organization_id = r.organization_id and x.version > r.version) then
    raise exception 'launch_not_open: a newer version exists' using errcode = 'ML002';
  end if;
  select * into v_approval from public.launch_approvals where review_id = r.id;
  if not found or v_approval.content_sha256 <> r.content_sha256 or public.launch_version_hash(r.id) <> r.content_sha256 then
    raise exception 'launch_stale: the approval does not match this version''s record' using errcode = 'ML001';
  end if;
  select * into v_org from public.organizations where id = r.organization_id for no key update;
  if v_org.status <> 'active' then
    raise exception 'launch_not_open: the organization is suspended' using errcode = 'ML002';
  end if;
  if r.lease_holder is not null and r.lease_holder <> v_holder and r.lease_expires_at > now() then
    raise exception 'launch_lease: another release of this version is running (until %)', r.lease_expires_at
      using errcode = 'ML006';
  end if;
  if v_org.asset_limit is not null then
    select count(*) into v_covered
      from public.assets a
     where a.organization_id = r.organization_id
       and a.archived_at is null
       and exists (select 1 from public.qr_links q where q.asset_id = a.id);
    select count(*) into v_need
      from public.launch_review_items i
     where i.review_id = r.id and i.tag_kind = 'new' and i.release_status is null;
    if v_covered + v_need > v_org.asset_limit then
      raise exception 'launch_capacity: the plan covers % machines; % are covered and this release adds %',
        v_org.asset_limit, v_covered, v_need using errcode = 'ML005';
    end if;
  end if;

  v_resume := r.status = 'releasing';
  update public.launch_reviews
     set status = 'releasing',
         status_changed_at = case when v_resume then status_changed_at else now() end,
         lease_holder = v_holder,
         lease_expires_at = now() + make_interval(secs => greatest(30, least(coalesce(p_seconds, 600), 3600))),
         release_started_at = coalesce(release_started_at, now())
   where id = r.id;
  if r.lease_holder is distinct from v_holder or r.lease_expires_at is null or r.lease_expires_at <= now() then
    insert into public.launch_review_events (review_id, organization_id, kind, actor_kind, actor_name, details)
    values (r.id, r.organization_id, 'release_started', 'operator', v_holder,
            jsonb_build_object('resume', v_resume, 'approval_id', v_approval.id));
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'asset_id', i.asset_id, 'asset_code', i.asset_code, 'tag_kind', i.tag_kind,
           'release_status', i.release_status, 'short_code', i.short_code) order by i.ordinal), '[]'::jsonb)
    into v_items
    from public.launch_review_items i
   where i.review_id = r.id;
  return jsonb_build_object(
    'review_id', r.id, 'label', r.label, 'organization_id', r.organization_id, 'approval_id', v_approval.id,
    'resume', v_resume, 'items', v_items,
    'org_changed', public.launch_sha256(public.launch_org_snapshot(r.organization_id)) <> r.org_sha256);
end;
$$;

-- Release one machine in one transaction. Idempotent: a released machine returns its code, never a second one.
-- p_short_code / p_public_url: the operator's freshly generated code (lib/qr/short-code.ts); a collision fails the
-- call (23505) and the operator retries with another code.
create or replace function public.launch_release_asset(
  p_review_id uuid, p_asset_id uuid, p_holder text, p_short_code text, p_public_url text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
set timezone to 'UTC'
as $$
declare
  r public.launch_reviews%rowtype;
  i public.launch_review_items%rowtype;
  h public.launch_holds%rowtype;
  v_approval_id uuid;
  v_hash text;
  v_qr_id uuid;
begin
  if not public.launch_is_operator() then
    raise exception 'launch_forbidden: only the operator releases a launch' using errcode = '42501';
  end if;
  select * into r from public.launch_reviews where id = p_review_id;
  if not found or r.status <> 'releasing' then
    raise exception 'launch_not_open: this version is not releasing' using errcode = 'ML002';
  end if;
  if r.lease_holder is distinct from p_holder or r.lease_expires_at is null or r.lease_expires_at <= now() then
    raise exception 'launch_lease: this release does not hold the lease' using errcode = 'ML006';
  end if;

  -- Lock order: organization, item, hold, machine, page, documents.
  perform 1 from public.organizations o where o.id = r.organization_id for no key update;
  select * into i from public.launch_review_items where review_id = r.id and asset_id = p_asset_id for update;
  if not found then
    raise exception 'launch_invalid: this machine is not in the version' using errcode = '22023';
  end if;
  if i.release_status = 'released' then
    return jsonb_build_object('asset_id', p_asset_id, 'status', 'already_released', 'short_code', i.short_code,
                              'qr_link_id', i.qr_link_id);
  end if;
  if i.release_status is not null then
    return jsonb_build_object('asset_id', p_asset_id, 'status', i.release_status);
  end if;
  if i.tag_kind = 'new' and (
       p_short_code is null or p_short_code !~ '^[23456789abcdefghjkmnpqrstuvwxyz]{8}$'
       or p_public_url is null or p_public_url !~ ('^https?://[A-Za-z0-9.:-]+/t/' || p_short_code || '$')) then
    raise exception 'launch_invalid: a release needs a fresh short code and its public URL' using errcode = '22023';
  end if;

  select * into h from public.launch_holds where asset_id = p_asset_id and released_at is null for update;
  perform 1 from public.assets a where a.id = p_asset_id for update;
  perform 1 from public.equipment_pages p where p.asset_id = p_asset_id for update;
  perform 1 from public.documents d where d.asset_id = p_asset_id for update;

  if h.id is null or exists (select 1 from public.qr_links q where q.asset_id = p_asset_id) then
    update public.launch_review_items set release_status = 'stopped' where review_id = r.id and asset_id = p_asset_id;
    insert into public.launch_review_events (review_id, organization_id, kind, asset_id, actor_kind, actor_name, details)
    values (r.id, r.organization_id, 'asset_stopped', p_asset_id, 'operator', p_holder,
            jsonb_build_object('reason', case when h.id is null then 'not_held' else 'unexpected_qr_row' end));
    return jsonb_build_object('asset_id', p_asset_id, 'status', 'stopped',
                              'reason', case when h.id is null then 'not_held' else 'unexpected_qr_row' end);
  end if;

  v_hash := public.launch_sha256(public.launch_asset_snapshot(p_asset_id, r.storage_origin));
  if v_hash <> i.snapshot_sha256 then
    update public.launch_review_items set release_status = 'skipped_changed'
     where review_id = r.id and asset_id = p_asset_id;
    insert into public.launch_review_events (review_id, organization_id, kind, asset_id, actor_kind, actor_name, details)
    values (r.id, r.organization_id, 'asset_skipped_changed', p_asset_id, 'operator', p_holder,
            jsonb_build_object('approved_sha256', i.snapshot_sha256, 'live_sha256', v_hash));
    return jsonb_build_object('asset_id', p_asset_id, 'status', 'skipped_changed');
  end if;

  select a.id into v_approval_id from public.launch_approvals a where a.review_id = r.id;
  update public.launch_holds
     set released_at = now(), released_review_id = r.id, released_approval_id = v_approval_id
   where id = h.id;

  if i.tag_kind = 'new' then
    insert into public.qr_links (organization_id, asset_id, short_code, public_url, status)
    values (r.organization_id, p_asset_id, p_short_code, p_public_url, 'active')
    returning id into v_qr_id;
  end if;

  update public.equipment_pages set is_published = true where asset_id = p_asset_id;
  update public.assets set public_status = 'public' where id = p_asset_id;
  update public.launch_holds set qr_link_id = v_qr_id, short_code = case when v_qr_id is not null then p_short_code end
   where id = h.id;
  update public.launch_review_items
     set release_status = 'released', released_at = now(), qr_link_id = v_qr_id,
         short_code = case when v_qr_id is not null then p_short_code end
   where review_id = r.id and asset_id = p_asset_id;
  insert into public.launch_review_events (review_id, organization_id, kind, asset_id, actor_kind, actor_name, details)
  values (r.id, r.organization_id, 'asset_released', p_asset_id, 'operator', p_holder,
          jsonb_build_object('short_code', case when v_qr_id is not null then p_short_code end,
                             'qr_link_id', v_qr_id));
  return jsonb_build_object('asset_id', p_asset_id, 'status', 'released',
                            'short_code', case when v_qr_id is not null then p_short_code end, 'qr_link_id', v_qr_id);
end;
$$;

-- Close the release when every machine has an outcome (released, or partly released), and give up the lease.
create or replace function public.launch_finish_release(p_review_id uuid, p_holder text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
set timezone to 'UTC'
as $$
declare
  r public.launch_reviews%rowtype;
  v_pending integer;
  v_released integer;
  v_other integer;
  v_status text;
begin
  if not public.launch_is_operator() then
    raise exception 'launch_forbidden: only the operator releases a launch' using errcode = '42501';
  end if;
  select * into r from public.launch_reviews where id = p_review_id for update;
  if not found or r.status <> 'releasing' then
    raise exception 'launch_not_open: this version is not releasing' using errcode = 'ML002';
  end if;
  if r.lease_holder is distinct from p_holder then
    raise exception 'launch_lease: this release does not hold the lease' using errcode = 'ML006';
  end if;
  select count(*) filter (where release_status is null),
         count(*) filter (where release_status = 'released'),
         count(*) filter (where release_status in ('skipped_changed', 'stopped'))
    into v_pending, v_released, v_other
    from public.launch_review_items where review_id = r.id;
  v_status := case when v_pending > 0 then 'releasing' when v_other = 0 then 'released' else 'partly_released' end;
  update public.launch_reviews
     set status = v_status,
         status_changed_at = case when v_status <> 'releasing' then now() else status_changed_at end,
         release_finished_at = case when v_status <> 'releasing' then now() end,
         lease_holder = null, lease_expires_at = null
   where id = r.id;
  if v_status <> 'releasing' then
    insert into public.launch_review_events (review_id, organization_id, kind, actor_kind, actor_name, details)
    values (r.id, r.organization_id, 'release_finished', 'operator', p_holder,
            jsonb_build_object('released', v_released, 'not_released', v_other));
  end if;
  return jsonb_build_object('review_id', r.id, 'status', v_status, 'released', v_released,
                            'not_released', v_other, 'pending', v_pending);
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 7. The gate (three triggers; they bind every role, the service role included)
-- ---------------------------------------------------------------------------------------------------------------------

create or replace function public.launch_gate_assets()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    -- A machine the onboarding ledger plans to create is held from its first row.
    if exists (select 1 from public.onboarding_batch_items i
               where i.organization_id = new.organization_id and i.target_id = new.id
                 and i.kind = 'asset' and i.desired ->> 'action' = 'create') then
      insert into public.launch_holds (asset_id, organization_id, batch_id)
      select new.id, new.organization_id, (
        select i.batch_id
        from public.onboarding_batch_items i
        join public.onboarding_batches b on b.id = i.batch_id
        where i.organization_id = new.organization_id and i.target_id = new.id and i.kind = 'asset'
        order by b.created_at desc, b.version desc
        limit 1)
      on conflict (asset_id) where released_at is null do nothing;
    end if;
    if new.public_status = 'public' and public.launch_hold_active(new.id) then
      raise exception 'launch_hold_active: this machine goes live when its launch approval is released'
        using errcode = 'MH001';
    end if;
    return new;
  elsif tg_op = 'UPDATE' then
    if public.launch_hold_active(old.id)
       and (new.id is distinct from old.id
            or new.organization_id is distinct from old.organization_id
            or new.public_status = 'public') then
      raise exception 'launch_hold_active: this machine goes live when its launch approval is released'
        using errcode = 'MH001';
    end if;
    return new;
  else
    -- The owner, the batch rollback (no signed-in user) and a whole organization's deletion may remove a draft.
    if auth.uid() is not null
       and not public.is_platform_owner()
       and public.launch_hold_active(old.id)
       and exists (select 1 from public.organizations o where o.id = old.organization_id) then
      raise exception 'launch_hold_active: this machine is waiting for its launch approval and cannot be deleted'
        using errcode = 'MH001';
    end if;
    return old;
  end if;
end;
$$;

create or replace function public.launch_gate_pages()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.is_published then
    perform 1 from public.assets a where a.id = new.asset_id for key share;
    if not found then
      raise exception 'launch_hold_active: this page''s machine is not available' using errcode = 'MH001';
    end if;
    if public.launch_hold_active(new.asset_id) then
      raise exception 'launch_hold_active: this machine goes live when its launch approval is released'
        using errcode = 'MH001';
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.launch_gate_qr()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT'
     or new.asset_id is distinct from old.asset_id
     or (new.status = 'active' and old.status is distinct from 'active') then
    perform 1 from public.assets a where a.id = new.asset_id for key share;
    if not found then
      raise exception 'launch_hold_active: this tag''s machine is not available' using errcode = 'MH001';
    end if;
    if public.launch_hold_active(new.asset_id) then
      raise exception 'launch_hold_active: this machine goes live when its launch approval is released'
        using errcode = 'MH001';
    end if;
  end if;
  return new;
end;
$$;

create trigger assets_launch_gate
  before insert or update or delete on public.assets
  for each row execute function public.launch_gate_assets();

create trigger equipment_pages_launch_gate
  before insert or update on public.equipment_pages
  for each row execute function public.launch_gate_pages();

create trigger qr_links_launch_gate
  before insert or update on public.qr_links
  for each row execute function public.launch_gate_qr();

-- ---------------------------------------------------------------------------------------------------------------------
-- 8. Backfill: hold the existing batch drafts (after the triggers, so writers wait for this transaction)
-- ---------------------------------------------------------------------------------------------------------------------

do $$
declare
  v_held integer;
  v_skipped integer;
begin
  with planned as (
    select distinct on (i.target_id) i.target_id as asset_id, i.organization_id, i.batch_id
    from public.onboarding_batch_items i
    join public.onboarding_batches b on b.id = i.batch_id
    where i.kind = 'asset' and i.desired ->> 'action' = 'create' and i.target_id is not null
    order by i.target_id, b.created_at desc, b.version desc
  ), eligible as (
    select p.*
    from planned p
    join public.assets a on a.id = p.asset_id and a.organization_id = p.organization_id
    where a.public_status = 'private'
      and not exists (select 1 from public.equipment_pages e where e.asset_id = a.id and e.is_published)
      and not exists (select 1 from public.qr_links q where q.asset_id = a.id)
  ), inserted as (
    insert into public.launch_holds (asset_id, organization_id, batch_id)
    select asset_id, organization_id, batch_id from eligible
    on conflict (asset_id) where released_at is null do nothing
    returning 1
  )
  select count(*) into v_held from inserted;

  select count(distinct a.id) into v_skipped
  from public.onboarding_batch_items i
  join public.assets a on a.id = i.target_id and a.organization_id = i.organization_id
  where i.kind = 'asset' and i.desired ->> 'action' = 'create'
    and not public.launch_hold_active(a.id);

  raise notice '0044 backfill: % batch draft(s) held; % batch machine(s) left as they are (already public, published or coded)',
    v_held, v_skipped;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 9. Hardening (G1-G5)
-- ---------------------------------------------------------------------------------------------------------------------

-- G1: a page and a QR link belong to their machine's organization (the preflight counts 0 mismatches first).
alter table public.equipment_pages
  add constraint equipment_pages_asset_same_org_fkey foreign key (asset_id, organization_id)
    references public.assets (id, organization_id) on delete cascade;
alter table public.qr_links
  add constraint qr_links_asset_same_org_fkey foreign key (asset_id, organization_id)
    references public.assets (id, organization_id) on delete cascade;

-- G2: printed codes stay fixed. Recreates protect_qr_governance (0040) with one addition: a signed-in user who is not
-- the platform owner cannot change a QR row's code, machine, organization or URL. Everything else is unchanged.
create or replace function public.protect_qr_governance()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_platform_owner() then
    if tg_op = 'INSERT' then
      new.is_production_primary := false;
      new.supersedes_qr_link_id := null;
    else
      if auth.uid() is not null
         and old.is_production_primary
         and old.status = 'active'
         and new.status is distinct from 'active'
      then
        raise exception 'qr_primary_disable_forbidden: only the platform owner can disable a production-primary QR link'
          using errcode = '42501';
      end if;
      if auth.uid() is not null
         and (new.short_code is distinct from old.short_code
              or new.asset_id is distinct from old.asset_id
              or new.organization_id is distinct from old.organization_id
              or new.public_url is distinct from old.public_url)
      then
        raise exception 'qr_code_fixed: only the platform owner can change a printed QR code'
          using errcode = '42501';
      end if;
      new.is_production_primary := old.is_production_primary;
      new.supersedes_qr_link_id := old.supersedes_qr_link_id;
    end if;
  end if;
  return new;
end;
$$;

-- G2: only the platform owner deletes a QR row directly (deleting a machine still removes its rows by cascade).
create policy qr_links_delete_owner_only on public.qr_links as restrictive for delete to authenticated
  using (public.is_platform_owner());

-- G3: the coverage limit holds under concurrency. Recreates enforce_qr_coverage_limit (0016) with one change: the
-- organization row is locked first, so two requests cannot both take the last covered slot.
create or replace function public.enforce_qr_coverage_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit int;
  v_archived timestamptz;
  v_has_link boolean;
  v_covered int;
begin
  if public.is_platform_owner() then
    return new;
  end if;

  select asset_limit into v_limit
    from public.organizations where id = new.organization_id
    for no key update;
  if v_limit is null then
    return new; -- unlimited / custom / unset
  end if;

  -- Asset already covered (has a link) → no new coverage consumed.
  select exists (select 1 from public.qr_links where asset_id = new.asset_id)
    into v_has_link;
  if v_has_link then
    return new;
  end if;

  -- Archived assets never count toward coverage.
  select archived_at into v_archived from public.assets where id = new.asset_id;
  if v_archived is not null then
    return new;
  end if;

  -- Current covered count = non-archived assets with >= 1 qr link.
  select count(*) into v_covered
    from public.assets a
    where a.organization_id = new.organization_id
      and a.archived_at is null
      and exists (select 1 from public.qr_links q where q.asset_id = a.id);

  if v_covered >= v_limit then
    raise exception
      'Covered asset limit reached (% of %). Contact AssetTag QR to add more covered assets.',
      v_covered, v_limit
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

-- G4: the public-assets bucket is served by public URL without these rules; listing it is limited to the owner and
-- the members of the organization whose folder it is (it held anyone's draft photos for anyone to list).
drop policy "public-assets read" on storage.objects;
create policy "public-assets read" on storage.objects for select to authenticated
  using (
    bucket_id = 'public-assets'
    and (
      public.is_platform_owner()
      or (storage.foldername(name))[2] = public.current_org_id()::text
    )
  );

-- G5: the read-side backstop. Unchanged from 0042 except the hold.
create or replace function public.asset_publicly_eligible(p_asset_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.assets a
    join public.organizations o on o.id = a.organization_id and o.status = 'active'
    join public.equipment_pages p on p.asset_id = a.id and p.is_published
    where a.id = p_asset_id
      and a.public_status = 'public'
      and a.archived_at is null
      and exists (select 1 from public.qr_links q where q.asset_id = a.id and q.status = 'active')
      and not exists (select 1 from public.launch_holds h where h.asset_id = a.id and h.released_at is null)
  );
$$;

drop policy assets_public_select on public.assets;
create policy assets_public_select on public.assets for select to anon
  using (public_status = 'public' and archived_at is null and not public.launch_hold_active(id));

-- ---------------------------------------------------------------------------------------------------------------------
-- 10. Read rules and grants (written out in full: hosted default privileges must not decide them)
-- ---------------------------------------------------------------------------------------------------------------------

create policy launch_ack_texts_read on public.launch_ack_texts for select to authenticated using (true);
create policy launch_holds_read on public.launch_holds for select to authenticated
  using ((select public.is_platform_owner()) or organization_id = (select public.current_org_id()));
create policy launch_reviews_read on public.launch_reviews for select to authenticated
  using ((select public.is_platform_owner()) or organization_id = (select public.launch_admin_org()));
create policy launch_review_items_read on public.launch_review_items for select to authenticated
  using ((select public.is_platform_owner()) or organization_id = (select public.launch_admin_org()));
create policy launch_review_events_read on public.launch_review_events for select to authenticated
  using ((select public.is_platform_owner()) or organization_id = (select public.launch_admin_org()));
create policy launch_approvals_read on public.launch_approvals for select to authenticated
  using ((select public.is_platform_owner()) or organization_id = (select public.launch_admin_org()));

-- The block between the markers is re-applied verbatim by the local test harness after its blanket grant
-- (scripts/lib/local-stack.mjs, LOCAL_PARITY_MIGRATIONS), so the local stack ends with the hosted privileges. Nobody
-- writes these tables directly, the service role included; the functions above are the only writers.
-- local-parity:begin
revoke all on public.launch_ack_texts from anon, authenticated, service_role;
revoke all on public.launch_reviews from anon, authenticated, service_role;
revoke all on public.launch_review_items from anon, authenticated, service_role;
revoke all on public.launch_review_events from anon, authenticated, service_role;
revoke all on public.launch_approvals from anon, authenticated, service_role;
revoke all on public.launch_holds from anon, authenticated, service_role;
grant select on public.launch_ack_texts to authenticated, service_role;
grant select on public.launch_reviews to authenticated, service_role;
grant select on public.launch_review_items to authenticated, service_role;
grant select on public.launch_review_events to authenticated, service_role;
grant select on public.launch_approvals to authenticated, service_role;
grant select on public.launch_holds to authenticated, service_role;

-- The hold check: the anon read rule and asset_publicly_eligible() need it.
revoke execute on function public.launch_hold_active(uuid) from public;
grant execute on function public.launch_hold_active(uuid) to anon, authenticated, service_role;
-- Used by the read rules.
revoke execute on function public.launch_admin_org() from public, anon;
grant execute on function public.launch_admin_org() to authenticated, service_role;

-- Internal helpers (called inside the functions above, which run as their owner).
revoke execute on function public.launch_sha256(jsonb) from public, anon, authenticated;
revoke execute on function public.launch_is_operator() from public, anon, authenticated;
revoke execute on function public.launch_caller_kind(uuid) from public, anon, authenticated;
revoke execute on function public.launch_storage_object(text, text) from public, anon, authenticated;
revoke execute on function public.launch_tag_intent(uuid) from public, anon, authenticated;
revoke execute on function public.launch_clean_text(text, integer, boolean, text) from public, anon, authenticated;
revoke execute on function public.launch_instruction(jsonb, boolean) from public, anon, authenticated;
revoke execute on function public.launch_asset_snapshot(uuid, text) from public, anon, authenticated;
revoke execute on function public.launch_org_snapshot(uuid) from public, anon, authenticated;
revoke execute on function public.launch_version_hash(uuid) from public, anon, authenticated;
grant execute on function public.launch_sha256(jsonb) to service_role;
grant execute on function public.launch_is_operator() to service_role;
grant execute on function public.launch_caller_kind(uuid) to service_role;
grant execute on function public.launch_storage_object(text, text) to service_role;
grant execute on function public.launch_tag_intent(uuid) to service_role;
grant execute on function public.launch_clean_text(text, integer, boolean, text) to service_role;
grant execute on function public.launch_instruction(jsonb, boolean) to service_role;
grant execute on function public.launch_asset_snapshot(uuid, text) to service_role;
grant execute on function public.launch_org_snapshot(uuid) to service_role;
grant execute on function public.launch_version_hash(uuid) to service_role;

-- Reading a version (each checks its caller: an active Administrator of the organization, the owner, the operator).
revoke execute on function public.launch_render_ack(uuid, text) from public, anon;
revoke execute on function public.launch_status(uuid) from public, anon;
grant execute on function public.launch_render_ack(uuid, text) to authenticated, service_role;
grant execute on function public.launch_status(uuid) to authenticated, service_role;

-- Customer and owner actions: a signed-in user only.
revoke execute on function public.launch_request_changes(uuid, text, jsonb, jsonb) from public, anon, service_role;
revoke execute on function public.launch_approve(uuid, text, text, text, boolean, jsonb) from public, anon, service_role;
revoke execute on function public.launch_withdraw(uuid, text, jsonb) from public, anon, service_role;
grant execute on function public.launch_request_changes(uuid, text, jsonb, jsonb) to authenticated;
grant execute on function public.launch_approve(uuid, text, text, text, boolean, jsonb) to authenticated;
grant execute on function public.launch_withdraw(uuid, text, jsonb) to authenticated;

-- Operator actions: the service role only.
revoke execute on function public.launch_prepare(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.launch_start_release(uuid, text, integer) from public, anon, authenticated;
revoke execute on function public.launch_release_asset(uuid, uuid, text, text, text) from public, anon, authenticated;
revoke execute on function public.launch_finish_release(uuid, text) from public, anon, authenticated;
grant execute on function public.launch_prepare(uuid, jsonb) to service_role;
grant execute on function public.launch_start_release(uuid, text, integer) to service_role;
grant execute on function public.launch_release_asset(uuid, uuid, text, text, text) to service_role;
grant execute on function public.launch_finish_release(uuid, text) to service_role;

-- Trigger functions are never called directly.
revoke execute on function public.launch_gate_assets() from public, anon, authenticated;
revoke execute on function public.launch_gate_pages() from public, anon, authenticated;
revoke execute on function public.launch_gate_qr() from public, anon, authenticated;
-- local-parity:end

comment on function public.launch_hold_active(uuid) is
  'E5A: true while the machine is held for its launch approval. Used by the gate and the anonymous backstop.';
comment on function public.launch_asset_snapshot(uuid, text) is
  'E5A: what renters will see for one machine (explicit field lists; files bound by object id and version).';
comment on function public.launch_prepare(uuid, jsonb) is
  'E5A: prepare the next launch version of an organization from held drafts. Operator (service role) only.';
comment on function public.launch_approve(uuid, text, text, text, boolean, jsonb) is
  'E5A: approve exactly the version shown: an active Administrator, or the owner on the customer''s instruction.';
comment on function public.launch_release_asset(uuid, uuid, text, text, text) is
  'E5A: release one held machine of an approved version (publish; one code if a tag is wanted). Idempotent.';
