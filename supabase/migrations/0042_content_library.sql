-- 0042_content_library.sql — A small curated library of equipment documents (Engineering Phase E4A).
--
-- WHY: until now every asset carried its own documents row and its own stored copy of a file, with no hash, rights or
-- revision. E4A adds, additively:
--   * content_files: the exact stored bytes, immutable, deduplicated by sha256 within the library or within one
--     organization (never across that boundary);
--   * content_revisions: a catalog entry (what it is, what it applies to, where it came from, its rights and review),
--     frozen once approved;
--   * documents.content_revision_id: an asset's document pinned to one exact approved revision, never "the latest".
-- Only the operator tools (service role) write the new tables and the new private bucket. Members cannot link a
-- document to the library. Visitors read library documents only through public_asset_content().
--
-- It also closes three gaps in the existing documents rules (docs/phase-e/CONTENT_LIBRARY.md, "Security"):
--   1. anon reads of public documents skipped the scan page's checks (org active, page published, an active tag);
--   2. a member could attach a document row to another organization's asset (the asset foreign key ignores RLS);
--   3. the anon file rule (0006) matched on path alone, whatever organization's folder the file sits in.
-- The new constraints are checked against existing rows when they are added, so a violation fails this migration.
-- Run the read-only preflight in CONTENT_LIBRARY.md on the target first; it must return zeros.
--
-- Compatible with the previous app code: it never reads the new objects, its documents writes already satisfy the new
-- constraints, and the scan page already applied the tightened public checks before reading documents.
-- Production: staging first, then a separate approval naming this file and its SHA-256, after a manual dump.

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. content_files: exact stored bytes
-- ---------------------------------------------------------------------------------------------------------------------

create table public.content_files (
  id              uuid primary key default gen_random_uuid(),
  scope           text not null check (scope in ('library', 'tenant')),
  organization_id uuid references public.organizations(id) on delete cascade,
  object_path     text not null unique,
  sha256          text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  byte_size       bigint not null check (byte_size > 0 and byte_size <= 52428800),
  content_type    text not null check (content_type in ('application/pdf', 'image/png', 'image/jpeg', 'image/webp')),
  status          text not null default 'pending' check (status in ('pending', 'active')),
  created_at      timestamptz not null default now(),
  constraint content_files_scope_org check ((scope = 'library') = (organization_id is null)),
  -- The object name comes from the row's own random id, so a path never reveals a hash.
  constraint content_files_path_layout check (
    object_path = (case when scope = 'library' then 'library/' else 'org/' || organization_id::text || '/content/' end)
      || id::text || '.'
      || (case content_type
            when 'application/pdf' then 'pdf' when 'image/png' then 'png'
            when 'image/jpeg' then 'jpg' when 'image/webp' then 'webp' end)
  )
);
alter table public.content_files enable row level security;
-- Deduplication happens only inside one class: the library, or one organization.
create unique index content_files_library_sha256_key on public.content_files (sha256) where scope = 'library';
create unique index content_files_tenant_sha256_key on public.content_files (organization_id, sha256) where scope = 'tenant';
create index content_files_organization_id_idx on public.content_files (organization_id);

comment on table public.content_files is
  'E4A: exact stored bytes of a content-library file (bucket content-library). Immutable apart from pending -> active. '
  'Unique sha256 within the library and within each organization. Service role only.';

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. content_revisions: the catalog
-- ---------------------------------------------------------------------------------------------------------------------

create table public.content_revisions (
  id                       uuid primary key default gen_random_uuid(),
  scope                    text not null check (scope in ('library', 'tenant')),
  organization_id          uuid references public.organizations(id) on delete cascade,
  -- What the document is, and what it applies to
  manufacturer             text not null check (length(btrim(manufacturer)) between 1 and 120),
  model                    text check (model is null or length(btrim(model)) between 1 and 120),
  configuration            text check (configuration is null or length(configuration) <= 200),
  serial_from              text check (serial_from is null or length(serial_from) <= 60),
  serial_to                text check (serial_to is null or length(serial_to) <= 60),
  model_years              text check (model_years is null or length(model_years) <= 60),
  applicability_notes      text check (applicability_notes is null or length(applicability_notes) <= 2000),
  document_type            text not null check (document_type in
                             ('manual', 'startup_guide', 'safety_sheet', 'video', 'return_checklist', 'other')),
  title                    text not null check (length(btrim(title)) between 1 and 200),
  edition                  text check (edition is null or length(edition) <= 120),
  language                 text not null default 'en' check (language ~ '^[a-z]{2,3}(-[A-Z]{2})?$'),
  part_number              text check (part_number is null or length(part_number) <= 120),
  version_label            text check (version_label is null or length(version_label) <= 120),
  -- Where it came from (the source's own revision and date are recorded, never rewritten)
  source_url               text check (source_url is null or source_url ~* '^https://'),
  retrieved_at             timestamptz,
  source_last_modified     text check (source_last_modified is null or length(source_last_modified) <= 120),
  -- Rights: recorded per revision, never inferred from availability or from a matching hash
  rights_status            text not null check (rights_status in
                             ('owned', 'cc0', 'cc-by', 'cc-by-sa', 'oem-permission', 'customer-supplied',
                              'purchased-private', 'unknown')),
  redistribution           text not null check (redistribution in ('public-host', 'link-only', 'private-only', 'blocked')),
  shareable_across_orgs    boolean not null default false,
  license_url              text check (license_url is null or license_url ~* '^https://'),
  attribution              text check (attribution is null or length(btrim(attribution)) between 1 and 200),
  permission_ref           text check (permission_ref is null or length(permission_ref) <= 300),
  -- Delivery: the exact source bytes and an optional derived presentation copy are separate files
  delivery                 text not null check (delivery in ('hosted', 'link')),
  source_file_id           uuid references public.content_files(id),
  presentation_file_id     uuid references public.content_files(id),
  derivation_note          text check (derivation_note is null or length(derivation_note) <= 500),
  derived_from_revision_id uuid references public.content_revisions(id),
  supersedes_revision_id   uuid references public.content_revisions(id),
  -- Review
  review_status            text not null default 'review_required' check (review_status in
                             ('draft', 'review_required', 'approved', 'withdrawn')),
  reviewed_by              text check (reviewed_by is null or length(btrim(reviewed_by)) between 1 and 120),
  reviewed_at              timestamptz,
  review_note              text check (review_note is null or length(review_note) <= 2000),
  ingest_key               text not null unique check (ingest_key ~ '^[0-9a-f]{64}$'),
  created_at               timestamptz not null default now(),

  constraint content_revisions_scope_org check ((scope = 'library') = (organization_id is null)),
  constraint content_revisions_shareable_library check (not shareable_across_orgs or scope = 'library'),
  -- Library content is either hosted with clearance or only linked.
  constraint content_revisions_library_rights check (scope <> 'library' or redistribution in ('public-host', 'link-only')),
  constraint content_revisions_hosted_library check (delivery <> 'hosted' or scope <> 'library' or redistribution = 'public-host'),
  constraint content_revisions_public_host_basis check
    (redistribution <> 'public-host' or rights_status not in ('unknown', 'purchased-private')),
  constraint content_revisions_cc_attribution check
    (rights_status not in ('cc-by', 'cc-by-sa') or (attribution is not null and license_url is not null)),
  constraint content_revisions_permission_ref check (rights_status <> 'oem-permission' or permission_ref is not null),
  constraint content_revisions_blocked_never_approved check
    (redistribution <> 'blocked' or review_status in ('draft', 'review_required')),
  -- Hosted: a source file; link: an official URL and no files.
  constraint content_revisions_hosted_file check ((delivery = 'hosted') = (source_file_id is not null)),
  constraint content_revisions_link_target check
    (delivery <> 'link' or (source_url is not null and presentation_file_id is null)),
  constraint content_revisions_presentation_distinct check
    (presentation_file_id is null or presentation_file_id <> source_file_id),
  constraint content_revisions_derivation_note check (presentation_file_id is null or derivation_note is not null),
  constraint content_revisions_reviewed check
    (review_status not in ('approved', 'withdrawn') or (reviewed_by is not null and reviewed_at is not null)),
  constraint content_revisions_not_self check
    (derived_from_revision_id is distinct from id and supersedes_revision_id is distinct from id)
);
alter table public.content_revisions enable row level security;
create index content_revisions_organization_id_idx on public.content_revisions (organization_id);
create index content_revisions_source_file_id_idx on public.content_revisions (source_file_id);
create index content_revisions_presentation_file_id_idx on public.content_revisions (presentation_file_id);
create index content_revisions_derived_from_idx on public.content_revisions (derived_from_revision_id);
create index content_revisions_supersedes_idx on public.content_revisions (supersedes_revision_id);

comment on table public.content_revisions is
  'E4A: catalog entry for one exact document revision (applicability, edition, source, rights, review). Frozen once '
  'approved; the only later change is approved -> withdrawn. Service role only; visitors read it through '
  'public_asset_content().';

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. Immutability guards
-- ---------------------------------------------------------------------------------------------------------------------

create or replace function public.content_files_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    if new.id is distinct from old.id or new.scope is distinct from old.scope
       or new.organization_id is distinct from old.organization_id or new.object_path is distinct from old.object_path
       or new.sha256 is distinct from old.sha256 or new.byte_size is distinct from old.byte_size
       or new.content_type is distinct from old.content_type or new.created_at is distinct from old.created_at then
      raise exception 'content files are immutable' using errcode = '55000';
    end if;
    if old.status = 'active' and new.status <> 'active' then
      raise exception 'an active content file cannot return to pending' using errcode = '55000';
    end if;
    return new;
  end if;
  -- DELETE: E4A never purges. Only a pending file (an unfinished ingest) may go, or a tenant's files when the
  -- organization itself is being deleted (its row is already gone inside the cascade).
  if old.status = 'active'
     and (old.scope = 'library' or exists (select 1 from public.organizations o where o.id = old.organization_id)) then
    raise exception 'an active content file is never deleted' using errcode = '55000';
  end if;
  return old;
end;
$$;

create trigger content_files_guard
  before update or delete on public.content_files
  for each row execute function public.content_files_guard();

create or replace function public.content_revisions_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_bad_file boolean;
begin
  if tg_op = 'DELETE' then
    if old.review_status in ('approved', 'withdrawn')
       and (old.scope = 'library' or exists (select 1 from public.organizations o where o.id = old.organization_id)) then
      raise exception 'an approved or withdrawn revision is never deleted' using errcode = '55000';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    -- Approval is always a separate, later step: matching bytes never skip the metadata review.
    if new.review_status not in ('draft', 'review_required') then
      raise exception 'a revision starts as draft or review_required' using errcode = '23514';
    end if;
  else
    if old.review_status in ('approved', 'withdrawn') then
      -- Frozen: the only later change is approved -> withdrawn (with its note).
      if old.review_status = 'withdrawn' or new.review_status <> 'withdrawn'
         or (to_jsonb(new) - 'review_status' - 'review_note') is distinct from (to_jsonb(old) - 'review_status' - 'review_note') then
        raise exception 'an approved revision is frozen; supersede it with a new revision' using errcode = '55000';
      end if;
      return new;
    end if;
    if new.review_status = 'withdrawn' then
      raise exception 'only an approved revision can be withdrawn' using errcode = '23514';
    end if;
    if new.id is distinct from old.id or new.ingest_key is distinct from old.ingest_key
       or new.created_at is distinct from old.created_at then
      raise exception 'a revision keeps its id, ingest key and creation time' using errcode = '55000';
    end if;
  end if;

  -- Files: same class as the revision, and active.
  select exists (
    select 1 from public.content_files f
    where f.id in (new.source_file_id, new.presentation_file_id)
      and (f.scope <> new.scope or f.organization_id is distinct from new.organization_id or f.status <> 'active')
  ) into v_bad_file;
  if v_bad_file then
    raise exception 'a revision uses only active files of its own library or organization' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger content_revisions_guard
  before insert or update or delete on public.content_revisions
  for each row execute function public.content_revisions_guard();

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. documents: the pinned link, and the three gaps
-- ---------------------------------------------------------------------------------------------------------------------

alter table public.documents add column content_revision_id uuid references public.content_revisions(id);
create index documents_content_revision_id_idx on public.documents (content_revision_id)
  where content_revision_id is not null;

-- Gap 2: a document belongs to its asset's organization.
alter table public.assets add constraint assets_id_organization_id_key unique (id, organization_id);
alter table public.documents
  add constraint documents_asset_same_org_fkey foreign key (asset_id, organization_id)
    references public.assets (id, organization_id) on delete cascade;
-- Gap 3: a hosted file sits under its own organization's folder, and one file backs at most one row.
alter table public.documents
  add constraint documents_storage_path_in_org
    check (storage_path is null or storage_path like 'org/' || organization_id::text || '/%');
create unique index documents_storage_path_key on public.documents (storage_path) where storage_path is not null;
-- Exactly one target: an external link, the asset's own file, or a library revision.
alter table public.documents
  add constraint documents_exactly_one_target check (num_nonnulls(url, storage_path, content_revision_id) = 1);

create or replace function public.documents_content_link_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rev public.content_revisions%rowtype;
  v_changed boolean;
  v_becomes_public boolean;
begin
  if new.content_revision_id is null then
    return new;
  end if;
  v_changed := tg_op = 'INSERT' or new.content_revision_id is distinct from old.content_revision_id;
  v_becomes_public := new.visibility = 'public' and (tg_op = 'INSERT' or old.visibility <> 'public' or v_changed);

  -- Only the operator tools (service role, or a direct trusted session) link documents to the library. Every signed-in
  -- member, the platform owner included, and anon are refused (the same claims test as 0032 and 0035).
  if v_changed and (auth.uid() is not null or coalesce(auth.jwt() ->> 'role', '') = 'anon') then
    raise exception 'documents are linked to the content library by the operator only' using errcode = '42501';
  end if;
  if not v_changed and not v_becomes_public then
    return new; -- title edits and making a document private are always allowed
  end if;

  select * into v_rev from public.content_revisions r where r.id = new.content_revision_id;
  if v_changed then
    if v_rev.review_status <> 'approved' then
      raise exception 'only an approved revision can be linked' using errcode = '23514';
    end if;
    if v_rev.scope = 'tenant' and v_rev.organization_id is distinct from new.organization_id then
      raise exception 'a tenant revision is linked only within its own organization' using errcode = '42501';
    end if;
  end if;
  if v_becomes_public then
    if v_rev.review_status <> 'approved'
       or not (v_rev.redistribution = 'public-host' or (v_rev.delivery = 'link' and v_rev.redistribution = 'link-only')) then
      raise exception 'this revision''s rights do not allow a public document' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

create trigger documents_content_link_guard
  before insert or update on public.documents
  for each row execute function public.documents_content_link_guard();

-- ---------------------------------------------------------------------------------------------------------------------
-- 5. Public eligibility (gap 1) and the anon rules
-- ---------------------------------------------------------------------------------------------------------------------

-- The scan page's own test (lib/public/resolve.ts): public, not archived, page published, organization active, and at
-- least one active tag.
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
  );
$$;

drop policy documents_public_select on public.documents;
create policy documents_public_select on public.documents for select to anon
  using (visibility = 'public' and content_revision_id is null and public.asset_publicly_eligible(asset_id));

-- Replaces 0006: the row must also belong to the organization whose folder holds the file.
drop policy "documents public read" on storage.objects;
create policy "documents public read" on storage.objects for select to anon
  using (
    bucket_id = 'documents'
    and exists (
      select 1
      from public.documents d
      where d.storage_path = storage.objects.name
        and d.organization_id::text = (storage.foldername(storage.objects.name))[2]
        and d.visibility = 'public'
        and public.asset_publicly_eligible(d.asset_id)
    )
  );

-- ---------------------------------------------------------------------------------------------------------------------
-- 6. The content-library bucket and its read rules (nobody but the service role writes it)
-- ---------------------------------------------------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'content-library', 'content-library', false,
  52428800, -- 50 MB
  array['application/pdf', 'image/png', 'image/jpeg', 'image/webp']
)
on conflict (id) do nothing;

-- The one file a public library document serves: its presentation copy if it has one, otherwise its source.
create or replace function public.content_object_publicly_servable(p_object_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.content_files f
    join public.content_revisions r on f.id = coalesce(r.presentation_file_id, r.source_file_id)
    join public.documents d on d.content_revision_id = r.id
    where f.object_path = p_object_name
      and f.status = 'active'
      and r.review_status = 'approved'
      and r.delivery = 'hosted'
      and r.redistribution = 'public-host'
      and d.visibility = 'public'
      and public.asset_publicly_eligible(d.asset_id)
  );
$$;

-- A member may read the files of approved revisions linked from their own organization's documents, and their own
-- organization's files.
create or replace function public.content_object_member_readable(p_object_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.current_org_id() is not null and (
    exists (
      select 1
      from public.content_files f
      join public.content_revisions r on f.id in (r.source_file_id, r.presentation_file_id)
      join public.documents d on d.content_revision_id = r.id
      where f.object_path = p_object_name
        and f.status = 'active'
        and r.review_status = 'approved'
        and d.organization_id = public.current_org_id()
    )
    or exists (
      select 1
      from public.content_files f
      where f.object_path = p_object_name
        and f.scope = 'tenant'
        and f.status = 'active'
        and f.organization_id = public.current_org_id()
    )
  );
$$;

create policy "content library public read" on storage.objects for select to anon
  using (bucket_id = 'content-library' and public.content_object_publicly_servable(name));

create policy "content library member read" on storage.objects for select to authenticated
  using (bucket_id = 'content-library' and public.content_object_member_readable(name));

-- ---------------------------------------------------------------------------------------------------------------------
-- 7. Read functions for the app
-- ---------------------------------------------------------------------------------------------------------------------

-- Visitors: the eligible public library documents of one asset, with what the scan page shows and the one object to
-- sign. Visitors never read the new tables themselves.
create or replace function public.public_asset_content(p_asset_id uuid)
returns table (
  document_id uuid,
  title text,
  document_type text,
  delivery text,
  url text,
  object_path text,
  byte_size bigint,
  content_type text,
  edition text,
  language text,
  version_label text,
  attribution text,
  rights_status text,
  license_url text,
  derived boolean,
  link_status text,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select
    d.id,
    d.title,
    d.document_type,
    r.delivery,
    case when r.delivery = 'link' then r.source_url end,
    case when r.delivery = 'hosted' then f.object_path end,
    case when r.delivery = 'hosted' then f.byte_size end,
    case when r.delivery = 'hosted' then f.content_type end,
    r.edition,
    r.language,
    r.version_label,
    r.attribution,
    r.rights_status,
    r.license_url,
    r.presentation_file_id is not null,
    d.link_status,
    d.created_at
  from public.documents d
  join public.content_revisions r on r.id = d.content_revision_id
  left join public.content_files f on f.id = coalesce(r.presentation_file_id, r.source_file_id)
  where d.asset_id = p_asset_id
    and d.visibility = 'public'
    and public.asset_publicly_eligible(p_asset_id)
    and r.review_status = 'approved'
    and (
      (r.delivery = 'hosted' and r.redistribution = 'public-host' and f.status = 'active')
      or (r.delivery = 'link' and r.redistribution in ('link-only', 'public-host'))
    );
$$;

-- Members: their own organization's library-linked documents on one asset, withdrawn ones included, so the dashboard
-- can label them.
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
    and public.current_org_id() is not null
    and d.organization_id = public.current_org_id();
$$;

-- The platform owner's production sheet (and an organization's own members): which of an organization's documents
-- point at a revision that is no longer approved, so they don't count as an available manual.
create or replace function public.org_unservable_library_documents(p_organization_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select d.id
  from public.documents d
  join public.content_revisions r on r.id = d.content_revision_id
  where d.organization_id = p_organization_id
    and (public.is_platform_owner() or p_organization_id = public.current_org_id())
    and r.review_status <> 'approved';
$$;

-- Operator ingest: claim the one row for these bytes in their class, or return the existing one. Two concurrent
-- claims of the same bytes converge on one row; the object name always comes from the row's random id.
create or replace function public.content_claim_file(
  p_scope text,
  p_organization_id uuid,
  p_sha256 text,
  p_byte_size bigint,
  p_content_type text
)
returns table (file_id uuid, object_path text, status text, claimed boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := gen_random_uuid();
  v_ext text;
  v_row public.content_files%rowtype;
begin
  v_ext := case p_content_type
             when 'application/pdf' then 'pdf' when 'image/png' then 'png'
             when 'image/jpeg' then 'jpg' when 'image/webp' then 'webp' end;
  if v_ext is null or p_scope not in ('library', 'tenant') or ((p_scope = 'library') <> (p_organization_id is null)) then
    raise exception 'invalid content file claim' using errcode = '22023';
  end if;
  if p_scope = 'library' then
    insert into public.content_files (id, scope, organization_id, object_path, sha256, byte_size, content_type)
    values (v_id, 'library', null, 'library/' || v_id::text || '.' || v_ext, p_sha256, p_byte_size, p_content_type)
    on conflict (sha256) where scope = 'library' do nothing;
  else
    insert into public.content_files (id, scope, organization_id, object_path, sha256, byte_size, content_type)
    values (v_id, 'tenant', p_organization_id,
            'org/' || p_organization_id::text || '/content/' || v_id::text || '.' || v_ext, p_sha256, p_byte_size,
            p_content_type)
    on conflict (organization_id, sha256) where scope = 'tenant' do nothing;
  end if;
  select * into v_row from public.content_files f
   where f.sha256 = p_sha256 and f.scope = p_scope and f.organization_id is not distinct from p_organization_id;
  if v_row.byte_size <> p_byte_size or v_row.content_type <> p_content_type then
    raise exception 'these bytes are already recorded with a different size or type' using errcode = '23505';
  end if;
  return query select v_row.id, v_row.object_path, v_row.status, v_row.id = v_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 8. Grants (written out in full: hosted default privileges must not decide them)
-- ---------------------------------------------------------------------------------------------------------------------

-- The block between the markers is re-applied verbatim by the local test harness after its blanket grant
-- (scripts/lib/local-stack.mjs, LOCAL_PARITY_MIGRATIONS).
-- local-parity:begin
revoke all on public.content_files from anon, authenticated;
revoke all on public.content_revisions from anon, authenticated;
-- local-parity:end
grant select, insert, update, delete on public.content_files to service_role;
grant select, insert, update, delete on public.content_revisions to service_role;

revoke execute on function public.content_files_guard() from public, anon, authenticated;
revoke execute on function public.content_revisions_guard() from public, anon, authenticated;
revoke execute on function public.documents_content_link_guard() from public, anon, authenticated;

revoke execute on function public.asset_publicly_eligible(uuid) from public;
grant execute on function public.asset_publicly_eligible(uuid) to anon, authenticated, service_role;
revoke execute on function public.content_object_publicly_servable(text) from public;
grant execute on function public.content_object_publicly_servable(text) to anon, authenticated, service_role;
revoke execute on function public.content_object_member_readable(text) from public, anon;
grant execute on function public.content_object_member_readable(text) to authenticated, service_role;
revoke execute on function public.public_asset_content(uuid) from public;
grant execute on function public.public_asset_content(uuid) to anon, authenticated, service_role;
revoke execute on function public.org_document_content(uuid) from public, anon;
grant execute on function public.org_document_content(uuid) to authenticated, service_role;
revoke execute on function public.org_unservable_library_documents(uuid) from public, anon;
grant execute on function public.org_unservable_library_documents(uuid) to authenticated, service_role;
revoke execute on function public.content_claim_file(text, uuid, text, bigint, text) from public, anon, authenticated;
grant execute on function public.content_claim_file(text, uuid, text, bigint, text) to service_role;

comment on function public.asset_publicly_eligible(uuid) is
  'E4A: the scan page''s public test for an asset (public, not archived, page published, organization active, an '
  'active tag). Used by the anon documents rules and the content library.';
comment on function public.public_asset_content(uuid) is
  'E4A: eligible public library documents of one asset, with display fields and the one object to sign.';
comment on function public.content_claim_file(text, uuid, text, bigint, text) is
  'E4A operator ingest: claim or return the one content_files row for these bytes in their class. service_role only.';
