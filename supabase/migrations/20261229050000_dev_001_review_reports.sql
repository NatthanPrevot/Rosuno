-- DEV-001: an attorney's report of a published review about them, and staff's queue of reported reviews.
--
-- A review exists only for a completed consultation of its own client (review_submit, unchanged) and is published only
-- by staff (staff_moderate_review, unchanged). This migration adds the attorney's way to ask staff to look again:
--   review_reports (append-only): one report per review and attorney, with a fixed reason code (no free text, so no
--     personal or confidential content is stored). A report changes nothing about the review: only a staff
--     moderator, who holds moderate_reviews for the review's jurisdiction, can take a published review down.
--   attorney_published_reviews(): the calling attorney's published reviews with their identifier and whether the
--     attorney reported them (the existing attorney_reviews() answers no identifier and is left as it is).
--   attorney_report_review(review, reason): outcomes reported, unchanged (already reported), invalid, not_found.
--     Audited (review.reported). Only the attorney of the consultation, approved, at aal2, on a published review.
--   staff_reported_reviews(offset): the reviews with at least one report, for staff holding moderate_reviews in the
--     review's jurisdiction, oldest first, with the number of reports and the reason codes.
-- Row level security on with every API role stripped of table privileges; each function is EXECUTE for authenticated
-- only; the guard is executable by no API role.

create table public.review_reports (
  id uuid primary key default gen_random_uuid(),
  review_id uuid not null references public.reviews (id),
  attorney_id uuid not null references public.attorney_profiles (id),
  reason_code text not null check (reason_code in ('inaccurate', 'abusive', 'not_a_client', 'confidential', 'other')),
  reported_at timestamptz not null default clock_timestamp(),
  unique (review_id, attorney_id)
);
alter table public.review_reports enable row level security;
revoke all on table public.review_reports from public, anon, authenticated, service_role;

create function public.review_reports_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $function$
begin
  raise exception 'public.review_reports rows are append-only' using errcode = '55000';
end;
$function$;
revoke all on function public.review_reports_guard() from public, anon, authenticated, service_role;
create trigger review_reports_append_only
before update or delete on public.review_reports
for each row execute function public.review_reports_guard();
create trigger review_reports_no_truncate
before truncate on public.review_reports
for each statement execute function public.review_reports_guard();

create function public.attorney_published_reviews()
returns table (review_id uuid, rating smallint, review_text text, published_at timestamptz, reported boolean)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select r.id, r.rating, r.review_text, r.published_at,
    exists (select 1 from public.review_reports as x where x.review_id = r.id and x.attorney_id = ap.id)
  from public.users as u
  join public.attorney_profiles as ap on ap.user_id = u.id
  join public.consultations as c on c.attorney_id = ap.id
  join public.reviews as r on r.consultation_id = c.id and r.state = 'published'
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active'
    and ap.profile_state = 'approved'
    and public.current_session_aal2() is true
  order by r.published_at desc, r.id
  limit 200;
$function$;

create function public.attorney_report_review(p_review_id uuid, p_reason text)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_user uuid;
  v_attorney uuid;
  v_jurisdiction uuid;
  v_inserted uuid;
begin
  if p_review_id is null or p_reason is null
     or p_reason not in ('inaccurate', 'abusive', 'not_a_client', 'confidential', 'other') then
    return 'invalid';
  end if;
  select u.id, ap.id into v_user, v_attorney
  from public.users as u
  join public.attorney_profiles as ap on ap.user_id = u.id
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active'
    and ap.profile_state = 'approved'
    and public.current_session_aal2() is true;
  if v_user is null then
    return 'not_found';
  end if;
  select f.jurisdiction_id into v_jurisdiction
  from public.reviews as r
  join public.consultations as c on c.id = r.consultation_id and c.attorney_id = v_attorney
  join public.consultation_requests as q on q.id = c.consultation_request_id
  join public.referrals as f on f.id = q.referral_id
  where r.id = p_review_id and r.state = 'published'
  for share of r;
  if not found then
    return 'not_found';
  end if;
  insert into public.review_reports (review_id, attorney_id, reason_code)
  values (p_review_id, v_attorney, p_reason)
  on conflict (review_id, attorney_id) do nothing
  returning id into v_inserted;
  if v_inserted is null then
    return 'unchanged';
  end if;
  perform public.decision_audit(
    v_user, 'attorney', 'review.reported', 'review', p_review_id,
    null, jsonb_build_object('reason_code', p_reason), null, null, v_jurisdiction
  );
  return 'reported';
end;
$function$;

create function public.staff_reported_reviews(p_offset integer)
returns table (
  review_id uuid, jurisdiction_id uuid, state text, rating smallint, review_text text,
  submitted_at timestamptz, published_at timestamptz, moderated_at timestamptz,
  report_count integer, reasons text
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select r.id, f.jurisdiction_id, r.state, r.rating, r.review_text, r.submitted_at, r.published_at, r.moderated_at,
    count(x.id)::integer,
    string_agg(distinct x.reason_code, ',' order by x.reason_code)
  from public.review_reports as x
  join public.reviews as r on r.id = x.review_id
  join public.consultations as c on c.id = r.consultation_id
  join public.consultation_requests as q on q.id = c.consultation_request_id
  join public.referrals as f on f.id = q.referral_id
  where p_offset between 0 and 100000
    and r.state = 'published'
    and public.has_staff_capability('moderate_reviews', f.jurisdiction_id, false)
  group by r.id, f.jurisdiction_id
  order by min(x.reported_at), r.id
  offset greatest(coalesce(p_offset, 0), 0)
  limit 26;
$function$;

revoke all on function public.attorney_published_reviews() from public, anon, authenticated, service_role;
revoke all on function public.attorney_report_review(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.staff_reported_reviews(integer) from public, anon, authenticated, service_role;
grant execute on function public.attorney_published_reviews() to authenticated;
grant execute on function public.attorney_report_review(uuid, text) to authenticated;
grant execute on function public.staff_reported_reviews(integer) to authenticated;
