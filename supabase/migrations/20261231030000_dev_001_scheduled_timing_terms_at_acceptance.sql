-- DEV-001: the timing terms of a scheduled Consultation are recorded when it is accepted (the earliest binding
-- commitment), and govern from then on. Capability E, grant DEV-001. No policy value is introduced.
--
-- Before this migration a scheduled Consultation selected its scheduling terms when it became ready (the start of its
-- join window), so a scheduling version approved between acceptance and then could change the terms of a commitment
-- already made. A Talk Now Consultation already froze its terms in the transaction that accepted it (it is created
-- ready; the trigger consultations_a_timing_create runs in that transaction), so it is unchanged here.
--
-- 1. public.consultation_timing_terms: one append-only row per scheduled Consultation, written in the accepting
--    transaction, holding the outcome and values consultation_reference_policy answered at that instant. Written only
--    when the outcome is reference or legacy (a refusal such as a missing version is not recorded: the Consultation then
--    selects at ready, exactly as before). RLS enabled; every API role revoked; never updated or deleted.
-- 2. trigger consultations_a_timing_terms: after the state becomes scheduled, records the row.
-- 3. public.consultation_timing_create (latest 20261227010000): a scheduled Consultation with a recorded row takes its
--    terms from it; one without (accepted before this migration) selects at ready, as before. Nothing else changes.
--
-- No existing consultation, timing row, audit record or historical migration is altered and nothing is backfilled.
-- Rollback is forward-only.

create table public.consultation_timing_terms (
  consultation_id uuid primary key references public.consultations (id) on delete restrict,
  terms jsonb not null,
  frozen_at timestamptz not null default clock_timestamp(),
  constraint consultation_timing_terms_object_check check (jsonb_typeof(terms) = 'object')
);
alter table public.consultation_timing_terms enable row level security;
revoke all on table public.consultation_timing_terms from public, anon, authenticated, service_role;
comment on table public.consultation_timing_terms is
  'DEV-001: the scheduling terms (consultation_reference_policy at acceptance) of a scheduled Consultation, written once in the accepting transaction; they govern its timing row. Append-only; no API role.';

create function public.consultation_timing_terms_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $function$
begin
  raise exception 'consultation timing terms are recorded once and never changed or deleted' using errcode = '55000';
end;
$function$;

create trigger consultation_timing_terms_immutable
before update or delete on public.consultation_timing_terms
for each row
execute function public.consultation_timing_terms_guard();

create trigger consultation_timing_terms_no_truncate
before truncate on public.consultation_timing_terms
for each statement
execute function public.consultation_timing_terms_guard();

create function public.consultation_timing_terms_record()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_context record;
  v_policy record;
begin
  select x.* into v_context from public.consultation_context(new.id) as x;
  if v_context.consultation_id is null then
    return null;
  end if;
  select p.* into v_policy from public.consultation_reference_policy(v_context.jurisdiction_id, clock_timestamp()) as p;
  if v_policy.outcome in ('reference', 'legacy') then
    insert into public.consultation_timing_terms (consultation_id, terms)
    values (new.id, to_jsonb(v_policy))
    on conflict (consultation_id) do nothing;
  end if;
  return null;
end;
$function$;

create trigger consultations_a_timing_terms
after update of state on public.consultations
for each row
when (old.state is distinct from new.state and new.state = 'scheduled' and new.request_path = 'scheduled')
execute function public.consultation_timing_terms_record();

revoke all on function public.consultation_timing_terms_guard() from public, anon, authenticated, service_role;
revoke all on function public.consultation_timing_terms_record() from public, anon, authenticated, service_role;

create or replace function public.consultation_timing_create(p_consultation_id uuid, p_as_of timestamptz)
returns text
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_context record;
  v_policy record;
  v_terms record;
  v_frozen jsonb;
  v_request public.consultation_requests;
  v_booking public.bookings;
  v_l interval;
  v_available timestamptz;
  v_limit record;
  v_rec integer;
  v_nps timestamptz;
  v_ready_by timestamptz;
  v_row public.consultation_timings;
  -- DEV-001 release 6 staging fixes (P2 step 6): the availability horizon grows until the window is whole.
  v_day date;
  v_days integer;
begin
  if exists (select 1 from public.consultation_timings as t where t.consultation_id = p_consultation_id) then
    return 'exists';
  end if;
  select x.* into v_context from public.consultation_context(p_consultation_id) as x;
  if v_context.consultation_id is null then
    return 'not_found';
  end if;
  -- DEV-001 release 6 staging fixes (P2 step 6): each path's own model selection (the five keys are scheduled only).
  if v_context.request_path = 'scheduled' then
    -- DEV-001 timing terms at acceptance: the terms recorded when the Consultation was accepted govern; the selector
    -- is read here only for a Consultation accepted before they were recorded (it has no such row).
    select t.terms into v_frozen from public.consultation_timing_terms as t where t.consultation_id = p_consultation_id;
    if v_frozen is not null then
      select s.outcome, s.policy_version_id, s.join_window_seconds, s.overrun_seconds, s.auto_start_seconds,
        s.absence_report_seconds, s.client_absence_evidence_seconds, s.first_join_cutoff_seconds,
        s.waiting_tolerance_seconds, s.presence_window_seconds
      into v_policy
      from jsonb_to_record(v_frozen) as s(
        outcome text, policy_version_id uuid, join_window_seconds integer, overrun_seconds integer,
        auto_start_seconds integer, absence_report_seconds integer, client_absence_evidence_seconds integer,
        first_join_cutoff_seconds integer, waiting_tolerance_seconds integer, presence_window_seconds integer);
    else
      select p.outcome, p.policy_version_id, p.join_window_seconds, p.overrun_seconds, p.auto_start_seconds,
        p.absence_report_seconds, p.client_absence_evidence_seconds, p.first_join_cutoff_seconds,
        p.waiting_tolerance_seconds, p.presence_window_seconds
      into v_policy
      from public.consultation_reference_policy(v_context.jurisdiction_id, p_as_of) as p;
    end if;
  else
    select p.outcome, p.policy_version_id, p.join_window_seconds, p.overrun_seconds, p.presence_window_seconds
    into v_policy
    from public.consultation_talk_now_policy(v_context.jurisdiction_id, p_as_of) as p;
  end if;
  if v_policy.outcome = 'legacy' then
    return 'legacy';
  end if;
  if v_policy.outcome is distinct from 'reference' then
    return coalesce(v_policy.outcome, 'no_applicable_policy');
  end if;
  select r.* into v_request from public.consultation_requests as r where r.id = v_context.consultation_request_id;
  if v_request.requested_duration_minutes is null then
    return 'window_unavailable';
  end if;
  v_l := make_interval(mins => v_request.requested_duration_minutes);
  if v_context.request_path = 'scheduled' then
    select b.* into v_booking
    from public.bookings as b
    where b.consultation_id = p_consultation_id and b.status = 'confirmed'
    order by b.created_at, b.id
    limit 1;
    if v_booking.id is null then
      return 'window_unavailable';
    end if;
    -- The end of the attorney's offered time (their windows merged, less blackouts) containing [S, S + L), or S + L.
    -- DEV-001 release 6 staging fixes (P2 step 6): the local dates S - 1 to S + v_days, grown while the window could
    -- continue past the last expanded date (it ends at or after the earliest instant that date can begin, UTC + 14 h).
    v_day := (v_booking.starts_at at time zone 'UTC')::date;
    v_days := 2;
    loop
      v_available := null;
      select upper(f.segment) into v_available
      from (
        select
          coalesce(range_agg(tstzrange(w.window_start, w.window_end, '[)')), '{}'::tstzmultirange)
          - coalesce((
              select range_agg(tstzrange(k.starts_at, k.ends_at, '[)'))
              from public.blackouts as k
              where k.attorney_id = v_context.attorney_id
                and k.ends_at > v_booking.starts_at
                and k.starts_at < ((v_day + v_days + 2)::timestamp at time zone 'UTC')
            ), '{}'::tstzmultirange) as ranges
        from public.consultation_availability_windows(v_context.attorney_id, v_day - 1, v_day + v_days) as w
      ) as o
      cross join lateral unnest(o.ranges) as f(segment)
      where f.segment @> tstzrange(v_booking.starts_at, v_booking.starts_at + v_l, '[)')
      limit 1;
      exit when v_available is null
        or v_available < ((v_day + v_days)::timestamp at time zone 'UTC') - interval '14 hours'
        or v_days >= 61;
      v_days := least(v_days + 14, 61);
    end loop;
    v_available := coalesce(v_available, v_booking.starts_at + v_l);
    -- R0 = B(now) - L, never before S (a start at S is always a full start).
    select l.* into v_limit
    from public.consultation_full_start_bound(p_consultation_id, v_booking.starts_at, v_available, p_as_of) as l;
    insert into public.consultation_timings (
      consultation_id, request_path, model, scheduling_policy_version_id, duration_seconds, join_window_seconds,
      room_closing_grace_seconds, presence_window_seconds, auto_start_seconds, absence_report_seconds,
      client_absence_evidence_seconds, first_join_cutoff_seconds, waiting_tolerance_seconds, scheduled_start_at,
      availability_end_at, latest_full_start_at
    ) values (
      p_consultation_id, 'scheduled', 'reference_v1', v_policy.policy_version_id,
      v_request.requested_duration_minutes * 60, v_policy.join_window_seconds, v_policy.overrun_seconds,
      v_policy.presence_window_seconds, v_policy.auto_start_seconds, v_policy.absence_report_seconds,
      v_policy.client_absence_evidence_seconds, v_policy.first_join_cutoff_seconds, v_policy.waiting_tolerance_seconds,
      v_booking.starts_at, v_available, greatest(v_booking.starts_at, coalesce(v_limit.b, v_available) - v_l)
    );
  else
    -- Talk Now: the next protected start of a Booking or Hold after the acceptance (its preparation included), less
    -- the duration and this jurisdiction's recovery buffer (A-8, resolved by P4); no limit without one.
    select min(i.protected_from) into v_nps
    from public.scheduling_protected_intervals(
      v_context.attorney_id, v_request.accepted_at, null, null, p_consultation_id
    ) as i
    where i.kind in ('booking', 'hold')
      and i.starts_at >= v_request.accepted_at;
    select z.rec_s into v_rec
    from public.scheduling_attorney_buffers(v_context.attorney_id, v_context.jurisdiction_id, p_as_of) as z;
    v_ready_by := v_nps - v_l - make_interval(secs => coalesce(v_rec, 0));
    -- DEV-001 release 6 staging fixes (P2 step 6): the five keys are scheduled only (spec 3.1); none is frozen here.
    select x.* into v_terms from public.consultation_talk_now_terms(v_policy.policy_version_id) as x;
    insert into public.consultation_timings (
      consultation_id, request_path, model, scheduling_policy_version_id, duration_seconds, join_window_seconds,
      room_closing_grace_seconds, presence_window_seconds, accepted_at, ready_by_at, verification_deadline_at,
      talk_now_grace_seconds, talk_now_arrival_seconds, talk_now_second_opportunity_seconds,
      talk_now_client_cutoff_seconds, talk_now_capture_verification_seconds
    ) values (
      p_consultation_id, 'instant', 'reference_v1', v_policy.policy_version_id,
      v_request.requested_duration_minutes * 60, v_policy.join_window_seconds, v_policy.overrun_seconds,
      v_policy.presence_window_seconds,
      coalesce(v_request.accepted_at, v_context.created_at), v_ready_by,
      -- PS-A7: the capture verification term is the configured capture_verification_seconds (600 s while unset),
      -- never beyond the ready-by bound; the Talk Now terms are frozen with the row.
      least(coalesce(v_request.accepted_at, v_context.created_at)
              + make_interval(secs => v_terms.capture_verification_seconds),
            coalesce(v_ready_by, 'infinity'::timestamptz)),
      v_terms.grace_seconds, v_terms.arrival_seconds, v_terms.second_opportunity_seconds,
      v_terms.client_cutoff_seconds, v_terms.capture_verification_seconds
    );
  end if;
  select t.* into v_row from public.consultation_timings as t where t.consultation_id = p_consultation_id;
  perform public.decision_audit(
    null, 'system', 'consultation.timing_frozen', 'consultation', p_consultation_id,
    null,
    jsonb_build_object(
      'model', v_row.model,
      'request_path', v_row.request_path,
      'scheduled_start_at', v_row.scheduled_start_at,
      'availability_end_at', v_row.availability_end_at,
      'latest_full_start_at', v_row.latest_full_start_at,
      'accepted_at', v_row.accepted_at,
      'ready_by_at', v_row.ready_by_at,
      'verification_deadline_at', v_row.verification_deadline_at
    ),
    'reference_timing',
    jsonb_build_array(
      jsonb_build_object('policy_type_code', 'scheduling', 'policy_version_id', v_row.scheduling_policy_version_id)
    ),
    v_context.jurisdiction_id
  );
  return 'created';
end;
$function$;

revoke all on function public.consultation_timing_create(uuid, timestamptz) from public, anon, authenticated, service_role;
