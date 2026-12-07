-- 0047_history_rows_guard.sql — a machine's history stays as written.
--
-- WHY: 0001, 0013 and 0014 gave scan_events, asset_acknowledgements, form_submissions and asset_rental_sessions one
-- `for all to authenticated` policy each, with full table privileges. Any signed-in member of an organization, staff
-- included, could therefore use the API to rewrite that organization's history: a scan, a renter's acknowledgement,
-- the words, contact details, photos, origin, author, time or rental link of a submission, and a rental's start, machine,
-- creator or returner, or reopen a closed rental. They could also add history that never happened: scans,
-- acknowledgements, a "renter" report typed in by a member, or a backdated or already-returned rental. Found while
-- building 0046 (docs/phase-e/WORK_LOG.md, "Machine deletion guard", open item 4).
--
-- WHAT (the operator's decisions of 2026-12-07: the owner keeps editing scans and acknowledgements; forged rows stop):
--   * Scans and acknowledgements: restrictive rules let only the platform owner edit or add one as a signed-in user.
--     The public pages keep adding them as anon, unchanged.
--   * Submissions: signed-in users, the owner included, change only `status` (a column privilege). A member's new
--     submission must be a staff one (restrictive); the insert trigger (0028) attributes it to the caller, as the outbound
--     and return flows already do. Insert columns stay open: those flows send their own id and capture time.
--   * Rentals: signed-in users insert only the six columns the app and start_outbound_rental send, so the start, return
--     and record times come from the database, and update only the return fields, the renter label and the reference
--     (column privileges). A member's new rental must be active and name the caller as its creator; a returned or
--     cancelled rental is closed to members; a return must name the caller as returner (restrictive rules).
--   * The privileges are in a local-parity block: the local harness re-applies it after its blanket grant
--     (scripts/lib/local-stack.mjs).
--
-- LEFT AS IT IS: reads; anon's insert policies; deletes (0046); the service role and `postgres` sessions (the seeders,
-- the Phase E archive, restore and reset tools, the presenter reset, test clean-up), which bypass row level security and
-- keep every privilege; foreign-key actions. No table, column, key, check, index or trigger changes: the trigger catalog
-- stays at 27, and the tenant graph stays compatible (0047 is listed in FUNCTION_ONLY_MIGRATIONS).
--
-- KNOWN LIMITS:
--   * Members still set a submission's status freely (triage) and fill or change the label and reference of an active
--     rental; they close an active rental as returned or cancelled.
--   * A staff submission still carries the id and capture time its device sent (the outbound and return flows), so a
--     member can still choose that time; the submission is attributed to them.
--   * How a refusal shows: an edit of a protected column is an error (42501); an edit of a scan, an acknowledgement or a
--     closed rental changes 0 rows without an error; a member's refused insert, and a return naming someone else, are
--     row level security errors.
--
-- COMPATIBILITY: every signed-in write fits: lib/submissions/actions.ts (status), lib/rentals/actions.ts (start: the six
-- columns, the caller as creator; close: status, returned_at, the caller as returner), and the SECURITY INVOKER functions
-- mark_return_and_resolve (0022), complete_staff_return (0029) and start_outbound_rental (0030). The code serving
-- Production (ef9808b) makes the same writes, so no promotion is tied to this migration.
--
-- APPLY: the operator approves this file by its SHA-256 (docs/PRODUCTION_DEPLOYMENT_RUNBOOK.md §3): staging, then
-- Production with a manual dump first, after 0046; `npm run db:<target> -- dry-run` must list only 0047. Post-check: the
-- verify queries in docs/MIGRATION_LEDGER.md. No fresh archive is needed.

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. Scans and renter acknowledgements: only the platform owner edits or adds one as a signed-in user
-- ---------------------------------------------------------------------------------------------------------------------

create policy scan_events_update_owner_only on public.scan_events as restrictive for update to authenticated
  using ((select public.is_platform_owner()))
  with check ((select public.is_platform_owner()));

create policy scan_events_insert_owner_only on public.scan_events as restrictive for insert to authenticated
  with check ((select public.is_platform_owner()));

create policy asset_acknowledgements_update_owner_only on public.asset_acknowledgements
  as restrictive for update to authenticated
  using ((select public.is_platform_owner()))
  with check ((select public.is_platform_owner()));

create policy asset_acknowledgements_insert_owner_only on public.asset_acknowledgements
  as restrictive for insert to authenticated
  with check ((select public.is_platform_owner()));

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. Submissions: a member adds only staff submissions (the insert trigger names the caller as their author)
-- ---------------------------------------------------------------------------------------------------------------------

create policy form_submissions_insert_staff_only on public.form_submissions as restrictive for insert to authenticated
  with check ((select public.is_platform_owner()) or submission_origin = 'staff');

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. Rentals: a member starts an active rental in their own name, and only an active one changes
-- ---------------------------------------------------------------------------------------------------------------------

create policy asset_rental_sessions_insert_own on public.asset_rental_sessions as restrictive for insert to authenticated
  with check (
    (select public.is_platform_owner())
    or (
      status = 'active'
      and created_by_profile_id = (select p.id from public.profiles p where p.auth_user_id = (select auth.uid()))
    )
  );

-- The explicit WITH CHECK matters: without it, USING (an active rental) would also be applied to the new row and
-- refuse the closing update itself.
create policy asset_rental_sessions_update_open on public.asset_rental_sessions as restrictive for update to authenticated
  using ((select public.is_platform_owner()) or status = 'active')
  with check (
    (select public.is_platform_owner())
    or returned_by_profile_id is null
    or returned_by_profile_id = (select p.id from public.profiles p where p.auth_user_id = (select auth.uid()))
  );

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. Privileges: which columns a signed-in user may set
-- ---------------------------------------------------------------------------------------------------------------------
-- Each revoke comes first: revoking a table privilege also removes that privilege's column grants (see 0035).
-- local-parity:begin
revoke update on public.form_submissions from authenticated;
grant update (status) on public.form_submissions to authenticated;

revoke insert, update on public.asset_rental_sessions from authenticated;
grant insert (organization_id, asset_id, status, rental_reference, renter_label, created_by_profile_id)
  on public.asset_rental_sessions to authenticated;
grant update (status, returned_at, returned_by_profile_id, renter_label, rental_reference)
  on public.asset_rental_sessions to authenticated;
-- local-parity:end
