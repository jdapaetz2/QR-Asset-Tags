-- Mulemark pilot baseline: read-only queries (kit 2.1). Observed numbers only.
-- Replace :org with the organization id, :since with the go-live time (release finished, UTC),
-- and :test_ids with the labelled test event's id(s) from the verification sheet (line 5).
-- Every statement is a SELECT: nothing here changes data.

-- launch_dates: each launch version's prepared, approved and released times.
select r.label, r.status, r.included_count, r.created_at as prepared_at,
       a.created_at as approved_at, a.approver_kind, r.release_finished_at as live_at
  from public.launch_reviews r
  left join public.launch_approvals a on a.review_id = r.id
 where r.organization_id = :org
 order by r.version;

-- machines_live: public, not archived, with an active tag.
select count(*) filter (where a.public_status = 'public' and a.archived_at is null) as machines_live,
       count(distinct q.asset_id) filter (where q.status = 'active') as machines_with_active_tag
  from public.assets a
  left join public.qr_links q on q.asset_id = a.id
 where a.organization_id = :org;

-- scans: scans since go-live, and live machines scanned at least once.
select count(*) as scans, count(distinct s.asset_id) as machines_scanned
  from public.scan_events s
 where s.organization_id = :org and s.scanned_at >= :since;

-- submissions: by kind and origin since go-live, the test event left out.
select f.form_type, f.submission_origin, count(*) as submissions
  from public.form_submissions f
 where f.organization_id = :org and f.created_at >= :since and not (f.id = any(:test_ids))
 group by f.form_type, f.submission_origin
 order by f.form_type, f.submission_origin;

-- open_reports: damage and support reports still new more than 2 days after they came in.
select count(*) as still_new_after_2_days
  from public.form_submissions f
 where f.organization_id = :org and f.created_at >= :since and not (f.id = any(:test_ids))
   and f.form_type in ('damage_report', 'support_request') and f.status = 'new'
   and f.created_at < now() - interval '2 days';
