-- DEV-001 engineering program (DEC-20261125-DEV-001-ENGINEERING-PROGRAM): PS-A7 (consultation timing configuration),
-- the participants' timing view. GMP v1.1 section 7.1, capability E, grant DEV-001. No policy value is introduced.
--
-- Replaced (drop and create; a column is added, so create or replace cannot change the result):
-- consultation_timing_view and consultation_timing_views (20261222050000) answer client_cutoff_seconds, the Talk Now
-- client cutoff the row froze (600 on a row frozen before it, null on the scheduled path). The privileges
-- (authenticated only) and the comments are restored.
--
-- Rollout: this is the one migration an application that predates PS-A7 cannot read (it reads the view's columns
-- exactly). The application that reads the view with or without the column is deployed first; this migration is
-- applied after it. The other two PS-A7 migrations do not depend on the application.
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier definitions.


drop function public.consultation_timing_views(uuid[]);
drop function public.consultation_timing_view(uuid);

create function public.consultation_timing_view(p_consultation_id uuid)
returns table (
  consultation_id uuid,
  model text,
  request_path text,
  server_now timestamptz,
  state text,
  duration_minutes integer,
  scheduled_start_at timestamptz,
  opens_at timestamptz,
  latest_full_start_at timestamptz,
  auto_start_until_at timestamptz,
  report_from_at timestamptz,
  review_at timestamptz,
  joinable_at timestamptz,
  grace_end_at timestamptz,
  arrival_deadline_at timestamptz,
  ready_by_at timestamptz,
  verification_deadline_at timestamptz,
  readiness_at timestamptz,
  wait_kind text,
  wait_until_at timestamptz,
  second_opportunity_end_at timestamptz,
  paid_start_at timestamptz,
  start_kind text,
  fixed_end_at timestamptz,
  room_closes_at timestamptz,
  first_join_cutoff_at timestamptz,
  client_absence_recorded_at timestamptz,
  client_first_joined_at timestamptz,
  attorney_presence text,
  client_presence text,
  attorney_ever_present boolean,
  attorney_arrived_at timestamptz,
  absence_reported_at timestamptz,
  absence_report_superseded boolean,
  opportunity_ended_at timestamptz,
  opportunity_end_reason text,
  recovery_choice text,
  refund_review_requested boolean,
  flagged_for_review boolean,
  session_ended_at timestamptz,
  ended_at timestamptz,
  ended_by text,
  end_mode text,
  used_seconds integer,
  remaining_seconds integer,
  before_first_join boolean,
  reason_code text,
  proposal_id uuid,
  proposed_by text,
  proposed_at timestamptz,
  proposed_by_me boolean,
  viewer_role text,
  client_cutoff_seconds integer
)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_user uuid;
  v_context record;
  v_role text;
  v_now timestamptz := clock_timestamp();
  v_t public.consultation_timings;
  v_e public.consultation_end_records;
  v_p public.consultation_end_proposals;
  v_state text;
  v_arrived timestamptz;
begin
  if p_consultation_id is null then
    return;
  end if;
  select u.id into v_user
  from public.users as u
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active';
  select x.* into v_context from public.consultation_context(p_consultation_id) as x;
  if v_user is null or v_context.consultation_id is null then
    return;
  end if;
  if v_user = v_context.client_user_id then
    v_role := 'client';
  elsif v_user = v_context.attorney_user_id and public.current_session_aal2() is true then
    v_role := 'attorney';
  else
    return;
  end if;
  select c.state into v_state from public.consultations as c where c.id = p_consultation_id;
  select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id;
  if v_t.consultation_id is null then
    return query select
      p_consultation_id, 'legacy'::text, v_context.request_path, v_now, v_state, v_context.duration_minutes,
      null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz,
      null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz,
      null::text, null::timestamptz, null::timestamptz,
      null::timestamptz, null::text, null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz,
      null::timestamptz,
      null::text, null::text, null::boolean, null::timestamptz,
      null::timestamptz, null::boolean,
      null::timestamptz, null::text,
      null::text, null::boolean, null::boolean, null::timestamptz,
      null::timestamptz, null::text, null::text, null::integer, null::integer, null::boolean, null::text,
      null::uuid, null::text, null::timestamptz, null::boolean, v_role, null::integer;
    return;
  end if;
  select e.* into v_e from public.consultation_end_records as e where e.consultation_id = p_consultation_id;
  select p.* into v_p
  from public.consultation_end_proposals as p
  where p.consultation_id = p_consultation_id and p.status = 'open';
  select min(s.first_seen_at) into v_arrived
  from public.consultation_presence_spans as s
  where s.consultation_id = p_consultation_id and s.party = 'attorney'
    and s.last_seen_at >= coalesce(v_t.scheduled_start_at, v_t.joinable_at, v_t.accepted_at, s.last_seen_at);
  return query select
    p_consultation_id,
    v_t.model,
    v_t.request_path,
    v_now,
    v_state,
    (v_t.duration_seconds / 60)::integer,
    v_t.scheduled_start_at,
    case when v_t.request_path = 'scheduled'
      then v_t.scheduled_start_at - make_interval(secs => v_t.join_window_seconds)
      else v_t.joinable_at end,
    v_t.latest_full_start_at,
    case when v_t.request_path = 'scheduled' then least(
      v_t.scheduled_start_at + make_interval(secs => v_t.auto_start_seconds), v_t.latest_full_start_at) end,
    case when v_t.request_path = 'scheduled' then
      v_t.scheduled_start_at + make_interval(secs => v_t.absence_report_seconds) end,
    case when v_t.request_path = 'scheduled' then greatest(
      v_t.scheduled_start_at + make_interval(secs => v_t.auto_start_seconds), v_t.latest_full_start_at) end,
    v_t.joinable_at,
    v_t.grace_end_at,
    v_t.arrival_deadline_at,
    v_t.ready_by_at,
    v_t.verification_deadline_at,
    v_t.readiness_at,
    v_t.wait_kind,
    v_t.wait_until_at,
    v_t.second_opportunity_end_at,
    v_t.paid_start_at,
    v_t.start_kind,
    v_t.fixed_end_at,
    v_t.fixed_end_at + make_interval(secs => v_t.room_closing_grace_seconds),
    v_t.first_join_cutoff_at,
    v_t.client_absence_recorded_at,
    v_t.client_first_joined_at,
    public.consultation_party_presence(p_consultation_id, 'attorney', v_now),
    public.consultation_party_presence(p_consultation_id, 'client', v_now),
    exists (
      select 1 from public.consultation_presence_spans as s
      where s.consultation_id = p_consultation_id and s.party = 'attorney'
    ),
    v_arrived,
    v_t.absence_reported_at,
    v_t.absence_report_superseded,
    v_t.opportunity_ended_at,
    case when v_t.opportunity_end_reason = 'attorney_ineligible' then 'attorney_unavailable'
      else v_t.opportunity_end_reason end,
    v_t.recovery_choice,
    v_t.refund_review_requested_at is not null,
    v_t.review_flagged_at is not null,
    v_t.session_ended_at,
    v_e.ended_at,
    v_e.ended_by,
    v_e.mode,
    v_e.used_seconds,
    v_e.remaining_seconds,
    case when v_role = 'attorney' and v_e.ended_by = 'attorney' then v_e.before_first_join end,
    case when v_role = 'attorney' and v_e.ended_by = 'attorney' then v_e.reason_code end,
    v_p.id,
    v_p.proposed_by,
    v_p.proposed_at,
    case when v_p.id is not null then v_p.proposed_by = v_role end,
    v_role,
    -- PS-A7: the Talk Now client cutoff term frozen with the row (600 s on a row frozen before it).
    case when v_t.request_path = 'instant' then coalesce(v_t.talk_now_client_cutoff_seconds, 600) end;
end;
$function$;

create function public.consultation_timing_views(p_consultation_ids uuid[])
returns table (
  consultation_id uuid,
  model text,
  request_path text,
  server_now timestamptz,
  state text,
  duration_minutes integer,
  scheduled_start_at timestamptz,
  opens_at timestamptz,
  latest_full_start_at timestamptz,
  auto_start_until_at timestamptz,
  report_from_at timestamptz,
  review_at timestamptz,
  joinable_at timestamptz,
  grace_end_at timestamptz,
  arrival_deadline_at timestamptz,
  ready_by_at timestamptz,
  verification_deadline_at timestamptz,
  readiness_at timestamptz,
  wait_kind text,
  wait_until_at timestamptz,
  second_opportunity_end_at timestamptz,
  paid_start_at timestamptz,
  start_kind text,
  fixed_end_at timestamptz,
  room_closes_at timestamptz,
  first_join_cutoff_at timestamptz,
  client_absence_recorded_at timestamptz,
  client_first_joined_at timestamptz,
  attorney_presence text,
  client_presence text,
  attorney_ever_present boolean,
  attorney_arrived_at timestamptz,
  absence_reported_at timestamptz,
  absence_report_superseded boolean,
  opportunity_ended_at timestamptz,
  opportunity_end_reason text,
  recovery_choice text,
  refund_review_requested boolean,
  flagged_for_review boolean,
  session_ended_at timestamptz,
  ended_at timestamptz,
  ended_by text,
  end_mode text,
  used_seconds integer,
  remaining_seconds integer,
  before_first_join boolean,
  reason_code text,
  proposal_id uuid,
  proposed_by text,
  proposed_at timestamptz,
  proposed_by_me boolean,
  viewer_role text,
  client_cutoff_seconds integer
)language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select v.*
  from (select distinct i.id from unnest(p_consultation_ids) as i (id) where i.id is not null) as d
  cross join lateral public.consultation_timing_view(d.id) as v
  where coalesce(cardinality(p_consultation_ids), 0) between 1 and 200;
$function$;


revoke all on function public.consultation_timing_view(uuid) from public, anon, authenticated, service_role;
revoke all on function public.consultation_timing_views(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.consultation_timing_view(uuid) to authenticated;
grant execute on function public.consultation_timing_views(uuid[]) to authenticated;
comment on function public.consultation_timing_view(uuid) is
  'DEV-001 release 6 staging fixes (P2; PS-A7 adds client_cutoff_seconds): the reference timing facts of the caller''s own Consultation (the client, or the attorney at aal2); the Talk Now client cutoff term is the frozen one.';
comment on function public.consultation_timing_views(uuid[]) is
  'DEV-001 release 6 staging fixes (P2): consultation_timing_view for 1..200 distinct ids (more answer none).';
