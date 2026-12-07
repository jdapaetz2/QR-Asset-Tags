-- 0045_activity_log_append_only.sql — the audit trail becomes append-only for organization members.
--
-- WHY: 0001 gave activity_log one policy for every command (activity_log_rw) and authenticated full DML, so any
-- signed-in member of an organization, staff included, could edit or delete that organization's audit lines through
-- the Data API, and could add lines that name someone else as the actor or carry any time. Found during Engineering
-- Phase E5A (docs/phase-e/WORK_LOG.md, "E5A", open item 4).
--
-- WHAT (the operator's decisions of 2026-12-07):
--   * activity_log_rw is replaced by one policy per command:
--       activity_log_select   members read their organization's lines, the platform owner every organization's
--                             (unchanged);
--       activity_log_insert   members add lines to their own organization, the owner to any (unchanged), and the line
--                             must name the signed-in caller's own profile as actor_user_id;
--       activity_log_update,  the platform owner only, as before. Members (administrators and staff) can no longer
--       activity_log_delete   edit or delete any line, their own included.
--   * Privileges, in a local-parity block (the local harness re-applies it after its blanket grant,
--     scripts/lib/local-stack.mjs): everything is revoked from anon and authenticated; authenticated gets SELECT,
--     UPDATE and DELETE (the owner's; the policies keep members out) and INSERT on the six content columns only, so
--     the database sets id and created_at for every signed-in writer: no backdated line, no chosen id, no upsert onto
--     an existing line. anon never had a policy and now has no privilege either. TRUNCATE, REFERENCES and TRIGGER,
--     which the hosted default privileges give both roles, go too.
--   * A member's UPDATE or DELETE is not an error: RLS leaves every row out, so it changes nothing.
--
-- UNCHANGED: no table, column, key, check, index or trigger (the catalog stays at 27 triggers) and no data. The service
-- role (the onboarding batch's run lines, which name no actor; the Phase E audit, archive, reset and restore tools) and
-- the table owner keep every privilege and bypass RLS. Foreign-key actions run as the table owner, so deleting an
-- organization still removes its lines and deleting a profile still clears actor_user_id.
--
-- COMPATIBILITY: no app code reads or writes activity_log as a signed-in user (the only writer is the onboarding batch,
-- with the service role), and neither does the code Production serves (ef9808b). The Phase E tenant graph changes only
-- in its migration list, and 0045 is listed with the function-only migrations (scripts/lib/tenant-graph.mjs), so
-- packages taken under the 0044 graph, the Production rollback point included, restore as before.
--
-- APPLY: the operator's approval of this file by its SHA-256 (staging, then Production after a manual dump;
-- docs/PRODUCTION_DEPLOYMENT_RUNBOOK.md §3); `npm run db:<target> -- dry-run` must list only 0045. Post-check: the
-- verify queries in docs/MIGRATION_LEDGER.md.

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. Policies
-- ---------------------------------------------------------------------------------------------------------------------

drop policy activity_log_rw on public.activity_log;

-- Reads: unchanged.
create policy activity_log_select on public.activity_log for select to authenticated
  using ((select public.is_platform_owner()) or organization_id = (select public.current_org_id()));

-- Inserts: the organization rule as before, and the line names the signed-in caller. profiles.auth_user_id is unique,
-- and a caller can always read their own profile row (profiles_select, 0001).
create policy activity_log_insert on public.activity_log for insert to authenticated
  with check (
    ((select public.is_platform_owner()) or organization_id = (select public.current_org_id()))
    and actor_user_id = (select p.id from public.profiles p where p.auth_user_id = (select auth.uid()))
  );

-- Edits and deletes: the platform owner only (the operator kept the owner's powers).
create policy activity_log_update on public.activity_log for update to authenticated
  using ((select public.is_platform_owner()))
  with check ((select public.is_platform_owner()));
create policy activity_log_delete on public.activity_log for delete to authenticated
  using ((select public.is_platform_owner()));

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. Privileges
-- ---------------------------------------------------------------------------------------------------------------------
-- The revoke comes first: revoking a table privilege also removes that privilege's column grants (see 0035).

-- local-parity:begin
revoke all on public.activity_log from anon, authenticated;
grant select, update, delete on public.activity_log to authenticated;
grant insert (organization_id, actor_user_id, action, entity_type, entity_id, metadata_json)
  on public.activity_log to authenticated;
-- local-parity:end
