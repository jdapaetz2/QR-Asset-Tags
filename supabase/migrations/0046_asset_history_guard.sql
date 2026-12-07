-- 0046_asset_history_guard.sql — deleting a machine keeps its history.
--
-- WHY: assets_rw (0001) is `for all to authenticated`, so any signed-in member of an organization, staff included,
-- could delete a machine through the API. Every table that records a machine's history references it with
-- `on delete cascade`, so that one delete removed its QR rows (the printed codes stop resolving), its scans,
-- submissions, renter acknowledgements, rental sessions and tag-request lines, with its page and documents. 0044's G2
-- lets only the platform owner delete a QR row directly, but row level security never applies to a cascade, and
-- assets_launch_gate (0044) only protects machines held for launch. Archiving (0009) is the safe path: it hides the
-- machine and keeps everything. The dashboard already refused to delete a machine with QR links, scans, submissions,
-- documents or a page, but only in the app, for staff as well as Administrators, and it missed acknowledgements,
-- rental sessions and tag requests.
--
-- WHAT:
--   * asset_has_history(machine, organization): true when the machine has, within its own organization, a QR row of
--     any status, a scan, a submission, a renter acknowledgement, a rental session of any status or a tag-request
--     line. Scans are matched by machine, so scans left behind when the owner moved a tag to another machine count.
--     It fails closed: a caller who is neither the platform owner nor an active member of that organization gets
--     true, so it says nothing about another organization's machines. Anonymous callers cannot run it.
--   * scan_events_asset_id_idx: the history check and the cascade look scans up by machine; nothing indexed that.
--   * Two restrictive delete rules on assets. They add to assets_rw for deletes only; reading, adding and editing are
--     unchanged, so staff still edit, archive and restore:
--       assets_delete_admin_only        only the platform owner or an active Administrator deletes a machine;
--       assets_delete_without_history  only the platform owner deletes a machine that has history.
--   * Owner-only deletes (restrictive) for single scans, submissions, renter acknowledgements and rental sessions, as
--     G2 did for QR rows. No screen deletes them as a signed-in member.
--
-- LEFT AS IT IS: the service role and `postgres` sessions bypass row level security, and deleting an organization
-- cascades through foreign keys, so these keep working unchanged: the platform owner's deliberate deletes (allowed by
-- name), the onboarding batch rollback (lib/onboarding/batch/apply.ts), deleting a whole organization, and the
-- Phase E archive, restore and reset tools. No table, column, key, check, unique index or trigger changes: the trigger
-- catalog stays at 27, and the tenant graph stays compatible (0046 is listed in FUNCTION_ONLY_MIGRATIONS).
--
-- KNOWN LIMITS:
--   * A refused delete through the API removes 0 rows without an error, as with G2. The dashboard checks first and
--     says why: "Archive it instead to keep its history."
--   * Row level security is checked before the row is locked: the first history row written in the same instant as an
--     Administrator's delete of a machine that has none can still go with it.
--   * Members can still edit scans, acknowledgements and submission content through the API; that belongs with the
--     activity_log hardening.
--
-- COMPATIBILITY: the code serving Production (ef9808b) only offers to delete a machine with no QR links, scans,
-- submissions, documents or page. When this migration refuses one (a staff member's delete, or a machine with an
-- acknowledgement, a rental session or a tag request), it shows "Could not delete the asset." and nothing is removed.
--
-- APPLY: no local-parity block is needed (no table privilege changes; the local harness's grants leave the function's
-- anon revoke alone). The operator approves this file by its SHA-256 (docs/PRODUCTION_DEPLOYMENT_RUNBOOK.md §3):
-- staging, then Production with a manual dump first, after 0045; `npm run db:<target> -- dry-run` must list only 0046.
-- Scan writes wait for the index build, a moment at today's volume. No fresh archive is needed.

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. Does this machine have history?
-- ---------------------------------------------------------------------------------------------------------------------

create or replace function public.asset_has_history(p_asset_id uuid, p_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case
    when coalesce(public.is_platform_owner() or p_organization_id = public.current_org_id(), false) then
      exists (select 1 from public.qr_links q
               where q.asset_id = p_asset_id and q.organization_id = p_organization_id)
      or exists (select 1 from public.scan_events s
                  where s.asset_id = p_asset_id and s.organization_id = p_organization_id)
      or exists (select 1 from public.form_submissions f
                  where f.asset_id = p_asset_id and f.organization_id = p_organization_id)
      or exists (select 1 from public.asset_acknowledgements a
                  where a.asset_id = p_asset_id and a.organization_id = p_organization_id)
      or exists (select 1 from public.asset_rental_sessions r
                  where r.asset_id = p_asset_id and r.organization_id = p_organization_id)
      or exists (select 1 from public.tag_request_assets l
                   join public.tag_requests t on t.id = l.tag_request_id
                  where l.asset_id = p_asset_id and t.organization_id = p_organization_id)
    -- Neither the platform owner nor an active member of that organization: fail closed.
    else true
  end;
$$;

comment on function public.asset_has_history(uuid, uuid) is
  '0046: true when the machine has a QR row, scan, submission, renter acknowledgement, rental session or tag-request '
  'line in its organization, and for any caller outside that organization. Used by assets_delete_without_history.';

revoke execute on function public.asset_has_history(uuid, uuid) from public, anon;
grant execute on function public.asset_has_history(uuid, uuid) to authenticated, service_role;

-- Scans looked up by machine: the history check above and the cascade from a machine's deletion.
create index scan_events_asset_id_idx on public.scan_events (asset_id);

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. Deleting a machine: Administrators only, and only before it has history
-- ---------------------------------------------------------------------------------------------------------------------

create policy assets_delete_admin_only on public.assets as restrictive for delete to authenticated
  using ((select public.is_platform_owner()) or (select public.is_current_org_admin()));

create policy assets_delete_without_history on public.assets as restrictive for delete to authenticated
  using ((select public.is_platform_owner()) or not public.asset_has_history(id, organization_id));

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. A machine's history rows: only the platform owner deletes one directly (G2 did this for QR rows)
-- ---------------------------------------------------------------------------------------------------------------------

create policy scan_events_delete_owner_only on public.scan_events as restrictive for delete to authenticated
  using ((select public.is_platform_owner()));

create policy form_submissions_delete_owner_only on public.form_submissions as restrictive for delete to authenticated
  using ((select public.is_platform_owner()));

create policy asset_acknowledgements_delete_owner_only on public.asset_acknowledgements
  as restrictive for delete to authenticated
  using ((select public.is_platform_owner()));

create policy asset_rental_sessions_delete_owner_only on public.asset_rental_sessions
  as restrictive for delete to authenticated
  using ((select public.is_platform_owner()));
