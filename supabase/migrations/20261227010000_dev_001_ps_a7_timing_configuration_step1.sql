-- DEV-001 engineering program (DEC-20261125-DEV-001-ENGINEERING-PROGRAM): PS-A7 (consultation timing configuration),
-- step 1 of 2 (additive). GMP v1.1 section 7.1, capability E, grant DEV-001. No policy value is introduced.
--
-- This step changes no offering, no reader result and no existing commitment. It makes the Talk Now joining terms
-- configuration instead of constants in the engine:
-- 1. public.consultation_timings gains five nullable frozen columns (PS-A7 section 4.1): talk_now_grace_seconds,
--    talk_now_arrival_seconds, talk_now_second_opportunity_seconds, talk_now_client_cutoff_seconds and
--    talk_now_capture_verification_seconds. A row frozen before this step has them null and keeps the figures it was
--    made under (120, 600, 120, 600 and 600 seconds): every reader below reads coalesce(column, that figure).
-- 2. public.scheduling_talk_now_keys_valid(jsonb) (internal): the four new scheduling keys (PS-A7 section 2.3), each
--    optional at approval, each within its range, the grace no later than the arrival deadline.
-- 3. public.consultation_talk_now_terms(p_policy_version) (internal): the terms a Talk Now row freezes, read from the
--    scheduling version the consultation's jurisdiction selected; capture verification is the existing
--    capture_verification_seconds key (the single source). A key that is absent answers the figure that applied before
--    this step, so no jurisdiction changes behaviour until it configures the keys. Step 2 (the gate) retires that
--    answer for new commitments.
-- Replaced forward (create or replace; the same signatures, results, languages, volatilities, security modes,
-- search_paths, owners and privileges; each body copied from its latest definition with only the marked changes):
-- policy_parameters_approvable (latest 20261224010000), consultation_timing_guard (20261222010000),
-- consultation_timing_create and consultation_apply_start (20261222060000), consultation_timing_advance and
-- consultation_reference_span (20261222020000).
--
-- Replaced (drop and create; a column is added, so create or replace cannot change the result):
-- consultation_timing_view and consultation_timing_views (20261222050000) answer client_cutoff_seconds, the Talk Now
-- client cutoff the row froze (600 on a row frozen before it, null on the scheduled path); the privileges (authenticated
-- only) and the comments are restored.
--
-- Anti-duplication: no relation is added; the columns freeze the governing values on the row that already records
-- them (PS-A7 section 6). The columns inherit the table's row level security and its revoked grants.
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies.

alter table public.consultation_timings
  add column talk_now_grace_seconds integer,
  add column talk_now_arrival_seconds integer,
  add column talk_now_second_opportunity_seconds integer,
  add column talk_now_client_cutoff_seconds integer,
  add column talk_now_capture_verification_seconds integer;

alter table public.consultation_timings
  add constraint consultation_timings_talk_now_terms_check check (
    num_nonnulls(
      talk_now_grace_seconds, talk_now_arrival_seconds, talk_now_second_opportunity_seconds,
      talk_now_client_cutoff_seconds, talk_now_capture_verification_seconds
    ) in (0, 5)
    and (request_path = 'instant' or talk_now_grace_seconds is null)
    and (talk_now_grace_seconds is null or (
      talk_now_grace_seconds between 0 and 3600
      and talk_now_arrival_seconds between 1 and 86400
      and talk_now_second_opportunity_seconds between 0 and 3600
      and talk_now_client_cutoff_seconds between 1 and 86400
      and talk_now_capture_verification_seconds between 60 and 3600
      and talk_now_grace_seconds <= talk_now_arrival_seconds
    ))
  );

create function public.scheduling_talk_now_keys_valid(p_parameters jsonb)
returns boolean
language sql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select public.policy_optional_whole_within(p_parameters, 'talk_now_grace_seconds', 0, 3600)
    and public.policy_optional_whole_within(p_parameters, 'talk_now_arrival_seconds', 1, 86400)
    and public.policy_optional_whole_within(p_parameters, 'talk_now_second_opportunity_seconds', 0, 3600)
    and public.policy_optional_whole_within(p_parameters, 'talk_now_client_cutoff_seconds', 1, 86400)
    and (
      jsonb_typeof(p_parameters -> 'talk_now_grace_seconds') is distinct from 'number'
      or jsonb_typeof(p_parameters -> 'talk_now_arrival_seconds') is distinct from 'number'
      or (p_parameters -> 'talk_now_grace_seconds') <= (p_parameters -> 'talk_now_arrival_seconds')
    );
$function$;

create function public.consultation_talk_now_terms(p_policy_version uuid)
returns table (
  grace_seconds integer,
  arrival_seconds integer,
  second_opportunity_seconds integer,
  client_cutoff_seconds integer,
  capture_verification_seconds integer
)
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select
    case when public.pricing_integer_within(v.parameters -> 'talk_now_grace_seconds', 0, 3600)
      then (v.parameters ->> 'talk_now_grace_seconds')::numeric::integer else 120 end,
    case when public.pricing_integer_within(v.parameters -> 'talk_now_arrival_seconds', 1, 86400)
      then (v.parameters ->> 'talk_now_arrival_seconds')::numeric::integer else 600 end,
    case when public.pricing_integer_within(v.parameters -> 'talk_now_second_opportunity_seconds', 0, 3600)
      then (v.parameters ->> 'talk_now_second_opportunity_seconds')::numeric::integer else 120 end,
    case when public.pricing_integer_within(v.parameters -> 'talk_now_client_cutoff_seconds', 1, 86400)
      then (v.parameters ->> 'talk_now_client_cutoff_seconds')::numeric::integer else 600 end,
    case when public.pricing_integer_within(v.parameters -> 'capture_verification_seconds', 60, 3600)
      then (v.parameters ->> 'capture_verification_seconds')::numeric::integer else 600 end
  from public.policy_versions as v
  where v.id = p_policy_version;
$function$;


create or replace function public.consultation_timing_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_old jsonb;
  v_new jsonb;
  v_key text;
begin
  if tg_op in ('DELETE', 'TRUNCATE') then
    raise exception 'consultation timings are never deleted' using errcode = '55000';
  end if;
  if tg_op = 'INSERT' then
    new.created_at := clock_timestamp();
    new.updated_at := new.created_at;
    return new;
  end if;
  v_old := to_jsonb(old);
  v_new := to_jsonb(new);
  -- Identity and frozen values never change.
  foreach v_key in array array[
    'consultation_id', 'request_path', 'model', 'scheduling_policy_version_id', 'duration_seconds',
    'join_window_seconds', 'room_closing_grace_seconds', 'presence_window_seconds', 'auto_start_seconds',
    'absence_report_seconds', 'client_absence_evidence_seconds', 'first_join_cutoff_seconds',
    'waiting_tolerance_seconds', 'scheduled_start_at', 'availability_end_at', 'accepted_at',
    'verification_deadline_at', 'created_at', 'talk_now_grace_seconds', 'talk_now_arrival_seconds',
    'talk_now_second_opportunity_seconds', 'talk_now_client_cutoff_seconds',
    'talk_now_capture_verification_seconds'
  ] loop
    if v_old -> v_key is distinct from v_new -> v_key then
      raise exception 'a consultation timing keeps its frozen value %', v_key using errcode = '55000';
    end if;
  end loop;
  -- Every recorded fact is recorded once.
  foreach v_key in array array[
    'joinable_at', 'grace_end_at', 'arrival_deadline_at', 'readiness_at', 'wait_kind', 'wait_until_at',
    'second_opportunity_end_at', 'attorney_observation', 'attorney_observed_at', 'absence_reported_at',
    'paid_start_at', 'start_kind', 'fixed_end_at', 'first_join_cutoff_at', 'client_first_joined_at',
    'client_absence_recorded_at', 'opportunity_ended_at', 'opportunity_end_reason', 'recovery_choice_at',
    'refund_review_requested_at', 'refund_review_exception_id', 'session_ended_at', 'session_end_reason',
    'review_flagged_at', 'review_rule', 'review_exception_id'
  ] loop
    if jsonb_typeof(v_old -> v_key) is distinct from 'null' and v_old -> v_key is distinct from v_new -> v_key then
      raise exception 'a consultation timing fact is recorded once: %', v_key using errcode = '55000';
    end if;
  end loop;
  -- The recovery choice is recorded once, except that a refund review may follow another choice once.
  if old.recovery_choice is not null and new.recovery_choice is distinct from old.recovery_choice
     and not (new.recovery_choice = 'refund_review' and old.recovery_choice <> 'refund_review') then
    raise exception 'a consultation timing fact is recorded once: recovery_choice' using errcode = '55000';
  end if;
  if old.absence_report_superseded and not new.absence_report_superseded then
    raise exception 'a superseded report stays superseded' using errcode = '55000';
  end if;
  -- The latest full start and the ready-by bound only decrease.
  if new.latest_full_start_at is distinct from old.latest_full_start_at
     and (new.latest_full_start_at is null or new.latest_full_start_at > old.latest_full_start_at) then
    raise exception 'the latest full start only decreases' using errcode = '55000';
  end if;
  if new.ready_by_at is distinct from old.ready_by_at
     and (old.ready_by_at is null or new.ready_by_at is null or new.ready_by_at > old.ready_by_at) then
    raise exception 'the ready-by bound only decreases' using errcode = '55000';
  end if;
  new.updated_at := clock_timestamp();
  return new;
end;
$function$;

create or replace function public.policy_parameters_approvable(
  p_policy_type_code text,
  p_jurisdiction_id uuid,
  p_parameters jsonb
)
returns boolean
language sql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select case p_policy_type_code
    when 'fee' then
      case
        when p_jurisdiction_id is null then public.pricing_platform_parameters_valid(p_parameters)
        else public.pricing_fee_parameters_valid(p_parameters)
      end
    when 'referral' then
      coalesce(
        jsonb_typeof(p_parameters) = 'object'
        and (
          not (p_parameters ? 'request_message_maximum_characters')
          or public.pricing_integer_within(p_parameters -> 'request_message_maximum_characters', 1, 20000)
        )
        and (
          not (p_parameters ? 'outcome_codes')
          or (
            jsonb_typeof(p_parameters -> 'outcome_codes') = 'array'
            and jsonb_array_length(p_parameters -> 'outcome_codes') between 1 and 100
            and not exists (
              select 1 from jsonb_array_elements(p_parameters -> 'outcome_codes') as c
              where jsonb_typeof(c) <> 'string' or (c #>> '{}') collate "C" !~ '^[a-z][a-z0-9_]{1,63}$'
            )
            and (select count(distinct c) from jsonb_array_elements_text(p_parameters -> 'outcome_codes') as c)
                = jsonb_array_length(p_parameters -> 'outcome_codes')
          )
        ),
        false)
    when 'payment_flow' then public.payment_flow_parameters_valid(p_parameters)
    when 'engagement' then public.engagement_parameters_valid(p_parameters)
    when 'scheduling' then
      coalesce(
        jsonb_typeof(p_parameters) is distinct from 'object'
        or (
          (
            not (p_parameters ? 'consultation_join_window_seconds')
            or public.pricing_integer_within(p_parameters -> 'consultation_join_window_seconds', 0, 86400)
          )
          and (
            not (p_parameters ? 'consultation_overrun_seconds')
            or public.pricing_integer_within(p_parameters -> 'consultation_overrun_seconds', 0, 86400)
          )
          and public.policy_optional_whole_within(p_parameters, 'hold_response_window_seconds', 1, 2592000)
          and public.policy_optional_whole_within(p_parameters, 'hold_pre_slot_interval_seconds', 0, 2592000)
          and public.policy_optional_whole_within(p_parameters, 'pending_hold_cap', 1, 10000)
          and public.policy_optional_whole_within(p_parameters, 'minimum_notice_seconds', 0, 31536000)
          and public.policy_optional_whole_within(
            p_parameters, 'instant_request_response_window_seconds', 1, 2592000)
          and public.policy_optional_whole_within(
            p_parameters, 'scheduled_request_response_window_seconds', 1, 2592000)
          -- DEV-001 release 6 staging fixes (reconciliation corrections): the optional reservation, minimum response
          -- time and booking horizon keys.
          and public.policy_optional_whole_within(
            p_parameters, 'scheduled_payment_reservation_seconds', 1, 2592000)
          and public.policy_optional_whole_within(
            p_parameters, 'instant_payment_reservation_seconds', 1, 2592000)
          and public.policy_optional_whole_within(
            p_parameters, 'scheduled_minimum_response_seconds', 1, 2592000)
          and public.policy_optional_whole_within(p_parameters, 'booking_horizon_days', 1, 56)
          -- DEV-001 release 6 staging fixes (P3): the optional least time an attorney is given to answer a
          -- time change.
          and public.policy_optional_whole_within(p_parameters, 'reschedule_minimum_response_seconds', 1, 86400)
          -- DEV-001 release 6 staging fixes (P4, the scheduling model): buffers, grid, capture verification, the
          -- response hours and the Model S values, and the attorneys' option sets, each optional.
          and public.policy_optional_whole_within(p_parameters, 'preparation_buffer_seconds', 0, 3600)
          and public.policy_optional_whole_within(p_parameters, 'recovery_buffer_seconds', 0, 3600)
          and (
            not (p_parameters ? 'start_grid_minutes')
            or (
              public.pricing_integer_within(p_parameters -> 'start_grid_minutes', 15, 60)
              and (p_parameters -> 'start_grid_minutes') in ('15'::jsonb, '30'::jsonb, '60'::jsonb)
            )
          )
          and public.policy_optional_whole_within(p_parameters, 'capture_verification_seconds', 60, 3600)
          and (
            not (p_parameters ? 'scheduled_response_hours')
            or public.scheduling_response_hours_valid(p_parameters -> 'scheduled_response_hours')
          )
          and public.policy_optional_whole_within(p_parameters, 'model_s_target_share_percent', 1, 100)
          and public.policy_optional_whole_within(p_parameters, 'model_s_overnight_floor_seconds', 0, 86400)
          and public.policy_optional_whole_within(p_parameters, 'model_s_overnight_working_cap_seconds', 60, 86400)
          and (
            not (p_parameters ? 'attorney_preparation_buffer_options_seconds')
            or public.policy_whole_number_set_valid(
              p_parameters -> 'attorney_preparation_buffer_options_seconds', 0, 3600, 10)
          )
          and (
            not (p_parameters ? 'attorney_recovery_buffer_options_seconds')
            or public.policy_whole_number_set_valid(
              p_parameters -> 'attorney_recovery_buffer_options_seconds', 0, 3600, 10)
          )
          and (
            not (p_parameters ? 'attorney_minimum_notice_options_seconds')
            or public.policy_whole_number_set_valid(
              p_parameters -> 'attorney_minimum_notice_options_seconds', 0, 31536000, 10)
          )
          -- Cross-field (hard): the time kept before a held time is never longer than the minimum notice (compared
          -- as JSON numbers when both are numbers; any other value is refused by its own check above).
          and (
            jsonb_typeof(p_parameters -> 'hold_pre_slot_interval_seconds') is distinct from 'number'
            or jsonb_typeof(p_parameters -> 'minimum_notice_seconds') is distinct from 'number'
            or (p_parameters -> 'hold_pre_slot_interval_seconds') <= (p_parameters -> 'minimum_notice_seconds')
          )
          -- DEV-001 release 6 staging fixes (P2, the consultation timing): the five reference keys, each optional,
          -- all five or none, the +5 report no later than the automatic start and the absence evidence no later than
          -- the first-join cutoff (compared as JSON numbers once each is valid).
          and public.policy_optional_whole_within(p_parameters, 'consultation_auto_start_seconds', 1, 86400)
          and public.policy_optional_whole_within(p_parameters, 'consultation_absence_report_seconds', 0, 86400)
          and public.policy_optional_whole_within(
            p_parameters, 'consultation_client_absence_evidence_seconds', 0, 86400)
          and public.policy_optional_whole_within(p_parameters, 'consultation_first_join_cutoff_seconds', 1, 86400)
          and public.policy_optional_whole_within(p_parameters, 'consultation_waiting_tolerance_seconds', 0, 86400)
          and (
            (
              p_parameters ? 'consultation_auto_start_seconds'
              and p_parameters ? 'consultation_absence_report_seconds'
              and p_parameters ? 'consultation_client_absence_evidence_seconds'
              and p_parameters ? 'consultation_first_join_cutoff_seconds'
              and p_parameters ? 'consultation_waiting_tolerance_seconds'
            )
            or not (
              p_parameters ? 'consultation_auto_start_seconds'
              or p_parameters ? 'consultation_absence_report_seconds'
              or p_parameters ? 'consultation_client_absence_evidence_seconds'
              or p_parameters ? 'consultation_first_join_cutoff_seconds'
              or p_parameters ? 'consultation_waiting_tolerance_seconds'
            )
          )
          and (
            jsonb_typeof(p_parameters -> 'consultation_absence_report_seconds') is distinct from 'number'
            or jsonb_typeof(p_parameters -> 'consultation_auto_start_seconds') is distinct from 'number'
            or (p_parameters -> 'consultation_absence_report_seconds')
               <= (p_parameters -> 'consultation_auto_start_seconds')
          )
          and (
            jsonb_typeof(p_parameters -> 'consultation_client_absence_evidence_seconds') is distinct from 'number'
            or jsonb_typeof(p_parameters -> 'consultation_first_join_cutoff_seconds') is distinct from 'number'
            or (p_parameters -> 'consultation_client_absence_evidence_seconds')
               <= (p_parameters -> 'consultation_first_join_cutoff_seconds')
          )
          -- PS-A7 (section 2.3): the Talk Now timing keys, each optional here (completeness is decided where the
          -- configuration is used), each valid, and the grace no later than the arrival deadline.
          and public.scheduling_talk_now_keys_valid(p_parameters)
          -- Cross-field (hard): the Model S group is all or nothing.
          and (
            (
              p_parameters ? 'scheduled_response_hours'
              and p_parameters ? 'model_s_target_share_percent'
              and p_parameters ? 'model_s_overnight_floor_seconds'
              and p_parameters ? 'model_s_overnight_working_cap_seconds'
              and p_parameters ? 'scheduled_minimum_response_seconds'
            )
            or not (
              p_parameters ? 'scheduled_response_hours'
              or p_parameters ? 'model_s_target_share_percent'
              or p_parameters ? 'model_s_overnight_floor_seconds'
              or p_parameters ? 'model_s_overnight_working_cap_seconds'
            )
          )
        ),
        false)
    when 'notification' then
      coalesce(
        jsonb_typeof(p_parameters) is distinct from 'object'
        or (
          public.notification_parameters_valid(p_parameters)
          -- DEV-001 release 6 staging fixes (P4): the optional reminder offsets.
          and (
            not (p_parameters ? 'consultation_reminder_offsets_seconds')
            or public.policy_whole_number_set_valid(
              p_parameters -> 'consultation_reminder_offsets_seconds', 60, 604800, 4)
          )
        ),
        false)
    when 'eligibility' then coalesce(public.eligibility_parameters_valid(p_parameters), false)
    when 'bookability' then
      coalesce(
        jsonb_typeof(p_parameters) = 'object'
        and public.pricing_integer_within(p_parameters -> 'presence_window_seconds', 1, 86400),
        false)
    when 'complaint' then coalesce(public.complaint_parameters_valid(p_parameters), false)
    when 'practice_area_request' then coalesce(public.practice_area_request_parameters_valid(p_parameters), false)
    when 'profile_photo' then coalesce(public.profile_photo_parameters_valid(p_parameters), false)
    else true
  end;
$function$;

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
    select p.outcome, p.policy_version_id, p.join_window_seconds, p.overrun_seconds, p.auto_start_seconds,
      p.absence_report_seconds, p.client_absence_evidence_seconds, p.first_join_cutoff_seconds,
      p.waiting_tolerance_seconds, p.presence_window_seconds
    into v_policy
    from public.consultation_reference_policy(v_context.jurisdiction_id, p_as_of) as p;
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

create or replace function public.consultation_apply_start(
  p_consultation_id uuid,
  p_paid_start_at timestamptz,
  p_actor uuid,
  p_actor_type text,
  p_start_kind text
)
returns table (outcome text, problem text, started_at timestamptz)
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_consultation public.consultations;
  v_request public.consultation_requests;
  v_room public.media_rooms;
  v_payment public.payment_transactions;
  v_timing_row public.consultation_timings;
  v_latest_state text;
  v_check record;
  v_capture_answer text;
  v_engagement_id uuid;
  v_cutoff timestamptz;
begin
  select c.* into v_consultation from public.consultations as c where c.id = p_consultation_id for update;
  select t.* into v_timing_row from public.consultation_timings as t where t.consultation_id = p_consultation_id;
  if v_consultation.id is null or v_timing_row.consultation_id is null or p_paid_start_at is null then
    return query select 'not_found'::text, null::text, null::timestamptz;
    return;
  end if;
  if v_consultation.state in ('completed', 'cancelled', 'no_show', 'technical_failure') then
    return query select 'ended'::text, v_consultation.state, null::timestamptz;
    return;
  end if;
  if v_consultation.state = 'live' then
    return query select 'already_started'::text, null::text, v_consultation.started_at;
    return;
  end if;
  if v_consultation.state is distinct from 'ready' then
    return query select 'not_ready'::text, v_consultation.state, null::timestamptz;
    return;
  end if;
  select m.* into v_room from public.media_rooms as m where m.consultation_id = p_consultation_id for update;
  select pt.* into v_payment
  from public.payment_transactions as pt
  where pt.consultation_request_id = v_consultation.consultation_request_id
    and pt.state not in ('failed', 'cancelled', 'authorization_released')
  order by pt.created_at desc, pt.id desc
  limit 1
  for update;
  if v_payment.id is null then
    select pt.state into v_latest_state
    from public.payment_transactions as pt
    where pt.consultation_request_id = v_consultation.consultation_request_id
    order by pt.created_at desc, pt.id desc
    limit 1;
  end if;
  select r.* into v_request from public.consultation_requests as r where r.id = v_consultation.consultation_request_id;
  begin
    -- DEV-001 release 6 staging fixes (P2 step 6): S9 steps 2 and 4 to 8, the one shared copy (no window step: the
    -- reference model's start instants are its own).
    select k.* into v_check
    from public.consultation_start_checks(
      p_consultation_id, v_payment.id, v_latest_state, false, p_actor, p_actor_type, p_start_kind, clock_timestamp()
    ) as k;
    if v_check.outcome is distinct from 'eligible' then
      return query select v_check.outcome, v_check.problem, null::timestamptz;
      return;
    end if;
    update public.consultations as c
    set state = 'live',
        started_at = p_paid_start_at
    where c.id = p_consultation_id
    returning c.* into v_consultation;
    v_cutoff := case
      when v_timing_row.request_path = 'scheduled'
        then p_paid_start_at + make_interval(secs => v_timing_row.first_join_cutoff_seconds)
      -- PS-A7: the Talk Now client cutoff is readiness plus the frozen term (600 s on a row frozen before it).
      else coalesce(v_timing_row.readiness_at, p_paid_start_at)
        + make_interval(secs => coalesce(v_timing_row.talk_now_client_cutoff_seconds, 600))
    end;
    update public.consultation_timings as t
    set paid_start_at = p_paid_start_at,
        start_kind = p_start_kind,
        fixed_end_at = p_paid_start_at + make_interval(secs => t.duration_seconds),
        first_join_cutoff_at = v_cutoff,
        absence_report_superseded = t.absence_report_superseded
          or (t.absence_reported_at is not null and p_start_kind in ('on_time', 'auto_late'))
    where t.consultation_id = p_consultation_id
    returning t.* into v_timing_row;
    if v_check.capture = 'at_consultation_start' then
      v_capture_answer := public.payment_request_capture(v_payment.id);
      if v_capture_answer is distinct from 'capture_requested' then
        raise exception 'the capture could not be requested' using errcode = 'RS901';
      end if;
    end if;
    if v_check.engagement ->> 'engagement_effective' = 'at_consultation_start' then
      v_engagement_id := public.decision_record_engagement_if_due(
        v_consultation, v_check.engagement, v_request, null, v_check.jurisdiction_id
      );
    end if;
    if v_room.state = 'open' then
      perform public.job_enqueue('media.room_update', 'media_room', v_room.id, clock_timestamp(), 8);
    end if;
    select pt.* into v_payment from public.payment_transactions as pt where pt.id = v_payment.id;
    perform public.decision_audit(
      p_actor, p_actor_type, 'consultation.started', 'consultation', p_consultation_id,
      jsonb_build_object('state', 'ready'),
      jsonb_build_object(
        'state', 'live',
        'started_at', v_consultation.started_at,
        'start_kind', p_start_kind,
        'fixed_end_at', v_timing_row.fixed_end_at,
        'first_join_cutoff_at', v_timing_row.first_join_cutoff_at,
        'eligibility_evaluation_id', v_check.evaluation_id,
        'payment_transaction_id', v_payment.id,
        'payment_state', v_payment.state,
        'capture_timing', v_check.capture,
        'capture_requested', v_capture_answer is not null,
        'engagement_id', v_engagement_id,
        'engagement_effective', v_check.engagement ->> 'engagement_effective',
        'media_room_id', v_room.id
      ),
      p_start_kind, v_check.policy_references, v_check.jurisdiction_id
    );
  exception
    when sqlstate 'RS901' then
      return query select 'conflict'::text, null::text, null::timestamptz;
      return;
    when sqlstate 'RS902' then
      return query select 'eligibility_unavailable'::text, null::text, null::timestamptz;
      return;
  end;
  return query select 'started'::text, null::text, v_consultation.started_at;
end;
$function$;

create or replace function public.consultation_timing_advance(
  p_consultation_id uuid,
  p_as_of timestamptz,
  p_actor uuid,
  p_actor_type text,
  p_event text
)
returns text
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_at timestamptz := coalesce(p_as_of, clock_timestamp());
  v_attorney uuid;
  v_request uuid;
  v_jurisdiction uuid;
  v_c public.consultations;
  v_t public.consultation_timings;
  v_room public.media_rooms;
  v_payment public.payment_transactions;
  v_changed boolean := false;
  v_l interval;
  v_w interval;
  v_g interval;
  v_s timestamptz;
  v_auto timestamptz;
  v_limit record;
  v_r timestamptz;
  v_pay_ready timestamptz;
  v_opened timestamptz;
  v_j0 timestamptz;
  v_x timestamptz;
  v_p timestamptz;
  v_kind text;
  v_op timestamptz;
  v_start record;
  v_presence text;
  v_client uuid;
  v_attorney_user uuid;
  v_answer record;
begin
  select c.attorney_id, c.consultation_request_id into v_attorney, v_request
  from public.consultations as c where c.id = p_consultation_id;
  if v_attorney is null then
    return 'not_found';
  end if;
  if not exists (select 1 from public.consultation_timings as t where t.consultation_id = p_consultation_id) then
    return 'legacy';
  end if;
  if not public.consultation_timing_due(p_consultation_id, v_at) then
    return 'unchanged';
  end if;
  if p_event = 'sweep' then
    if not pg_try_advisory_xact_lock(hashtext(v_attorney::text), 7007) then
      return 'busy';
    end if;
  else
    perform public.scheduling_lock_attorney(v_attorney);
  end if;
  perform public.request_expire_if_due(v_request, false);
  if p_event = 'sweep' then
    select c.* into v_c from public.consultations as c where c.id = p_consultation_id for update skip locked;
    if v_c.id is null then
      return 'busy';
    end if;
  else
    select c.* into v_c from public.consultations as c where c.id = p_consultation_id for update;
  end if;
  perform public.consultation_lock_booking(p_consultation_id);
  select m.* into v_room from public.media_rooms as m where m.consultation_id = p_consultation_id for update;
  v_payment := public.consultation_lock_live_payment(v_request);
  select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id for update;
  select f.jurisdiction_id into v_jurisdiction
  from public.consultation_requests as q join public.referrals as f on f.id = q.referral_id
  where q.id = v_request;
  select cp.user_id into v_client from public.client_profiles as cp where cp.id = v_c.client_id;
  select ap.user_id into v_attorney_user from public.attorney_profiles as ap where ap.id = v_c.attorney_id;
  v_l := make_interval(secs => v_t.duration_seconds);
  v_w := make_interval(secs => v_t.presence_window_seconds);
  v_g := make_interval(secs => v_t.room_closing_grace_seconds);

  -- ---- Before the paid start: the scheduled path (spec 2.3 steps 3, 4, 6, 8, 9). ----
  if v_c.state = 'ready' and v_t.paid_start_at is null and v_t.opportunity_ended_at is null
     and v_t.request_path = 'scheduled' and v_at >= v_t.scheduled_start_at then
    v_s := v_t.scheduled_start_at;
    v_auto := v_s + make_interval(secs => v_t.auto_start_seconds);
    -- R(t), recomputed under the attorney's lock, only ever lowered.
    select l.* into v_limit from public.consultation_full_start_limit(p_consultation_id, v_at) as l;
    v_r := greatest(v_s, coalesce(v_limit.b, v_t.availability_end_at) - v_l);
    if v_r < v_t.latest_full_start_at then
      update public.consultation_timings as t set latest_full_start_at = v_r
      where t.consultation_id = p_consultation_id
      returning t.* into v_t;
      perform public.decision_audit(
        null, 'system', 'consultation.full_start_lowered', 'consultation', p_consultation_id,
        null, jsonb_build_object('latest_full_start_at', v_r, 'basis', v_limit.basis), v_limit.basis, null,
        v_jurisdiction
      );
      v_changed := true;
    end if;
    v_r := v_t.latest_full_start_at;
    -- The automatic start: the first instant from S, before S + AUTO (exclusive), with the attorney confirmed and the
    -- payment ready; applied at a full fit only (P <= R).
    v_pay_ready := public.consultation_payment_ready_at(v_payment, 'scheduled');
    if v_pay_ready is not null then
      select min(greatest(v_s, s.first_seen_at, v_pay_ready)) into v_x
      from public.consultation_presence_spans as s
      where s.consultation_id = p_consultation_id
        and s.party = 'attorney'
        and greatest(v_s, s.first_seen_at, v_pay_ready) <= s.last_seen_at + v_w
        and greatest(v_s, s.first_seen_at, v_pay_ready) < v_auto
        and greatest(v_s, s.first_seen_at, v_pay_ready) <= v_at;
    end if;
    if v_x is not null and v_x <= v_r then
      -- Busy at the candidate (another Consultation ran then) but free now: the start is now, while still confirmed
      -- and before S + AUTO.
      if exists (
        select 1
        from public.consultations as o
        left join public.consultation_timings as ot on ot.consultation_id = o.id
        where o.attorney_id = v_attorney
          and o.id <> p_consultation_id
          and o.started_at is not null
          and o.started_at <= v_x
          and coalesce(o.ended_at, ot.session_ended_at, 'infinity'::timestamptz) > v_x
      ) then
        if v_at < v_auto and v_at <= v_r
           and public.consultation_party_presence(p_consultation_id, 'attorney', v_at) = 'confirmed' then
          v_x := v_at;
        else
          v_x := null;
        end if;
      end if;
      if v_x is not null then
        select a.* into v_start
        from public.consultation_apply_start(
          p_consultation_id, v_x, null, 'system', case when v_x = v_s then 'on_time' else 'auto_late' end
        ) as a;
        if v_start.outcome = 'started' then
          v_changed := true;
          if public.consultation_party_presence(p_consultation_id, 'client', v_x) <> 'confirmed' then
            perform public.notification_emit(v_client, 'consultation_started', 'consultation.started', p_consultation_id);
          end if;
        elsif v_start.outcome = 'not_eligible' then
          update public.consultation_timings as t
          set opportunity_ended_at = v_x, opportunity_end_reason = 'attorney_ineligible'
          where t.consultation_id = p_consultation_id;
          perform public.decision_audit(
            null, 'system', 'consultation.opportunity_ended', 'consultation', p_consultation_id, null,
            jsonb_build_object('opportunity_ended_at', v_x, 'reason', 'attorney_ineligible'), 'attorney_ineligible',
            null, v_jurisdiction
          );
          v_changed := true;
        end if;
        select c.* into v_c from public.consultations as c where c.id = p_consultation_id;
        select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id;
      end if;
    end if;
    -- No full start is possible once R has passed (the opportunity ends at R).
    if v_t.paid_start_at is null and v_t.opportunity_ended_at is null and v_at > v_t.latest_full_start_at then
      update public.consultation_timings as t
      set opportunity_ended_at = t.latest_full_start_at, opportunity_end_reason = 'no_full_fit'
      where t.consultation_id = p_consultation_id
      returning t.* into v_t;
      perform public.decision_audit(
        null, 'system', 'consultation.opportunity_ended', 'consultation', p_consultation_id, null,
        jsonb_build_object('opportunity_ended_at', v_t.opportunity_ended_at, 'reason', 'no_full_fit'), 'no_full_fit',
        null, v_jurisdiction
      );
      v_changed := true;
    end if;
  end if;

  -- ---- The +10 observation and the start-not-made case (scheduled). ----
  if v_t.request_path = 'scheduled' and v_c.state in ('ready', 'live') then
    v_auto := v_t.scheduled_start_at + make_interval(secs => v_t.auto_start_seconds);
    if v_t.attorney_observation is null and v_at >= v_auto then
      v_presence := case
        when v_t.paid_start_at is not null and v_t.paid_start_at < v_auto then 'started'
        else case public.consultation_party_presence(p_consultation_id, 'attorney', v_auto)
          when 'confirmed' then 'present_not_started'
          when 'uncertain' then 'uncertain'
          else 'absent'
        end
      end;
      update public.consultation_timings as t
      set attorney_observation = v_presence, attorney_observed_at = v_auto
      where t.consultation_id = p_consultation_id
      returning t.* into v_t;
      perform public.decision_audit(
        null, 'system', 'consultation.attorney_observed', 'consultation', p_consultation_id, null,
        jsonb_build_object('observation', v_presence, 'observed_at', v_auto), v_presence, null, v_jurisdiction
      );
      v_changed := true;
    end if;
    if v_c.state = 'ready' and v_t.paid_start_at is null and v_t.review_flagged_at is null
       and v_at >= greatest(v_auto, v_t.latest_full_start_at) then
      perform public.consultation_flag_review(
        p_consultation_id, 'start_not_made', greatest(v_auto, v_t.latest_full_start_at)
      );
      select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id;
      v_changed := true;
    end if;
  end if;

  -- ---- Before the paid start: Talk Now (TN-S1 FINAL; spec 2.4). ----
  if v_c.state = 'ready' and v_t.paid_start_at is null and v_t.opportunity_ended_at is null
     and v_t.request_path = 'instant' then
    -- J0 = the later of the payment's ready instant and the room's recorded opening (both recorded facts).
    if v_t.joinable_at is null then
      v_pay_ready := public.consultation_payment_ready_at(v_payment, 'instant');
      select min(a.occurred_at) into v_opened
      from public.audit_events as a
      where v_room.id is not null
        and a.resource_type = 'media_room'
        and a.resource_id = v_room.id
        and a.action_code = 'media_room.opened';
      v_j0 := greatest(v_pay_ready, v_opened);
      if v_pay_ready is not null and v_opened is not null and v_j0 < v_t.verification_deadline_at then
        update public.consultation_timings as t
        set joinable_at = v_j0,
            -- PS-A7: the frozen grace and arrival terms (120 s and 600 s on a row frozen before them); the arrival
            -- deadline is never beyond ready-by.
            grace_end_at = v_j0 + make_interval(secs => coalesce(t.talk_now_grace_seconds, 120)),
            arrival_deadline_at = least(v_j0 + make_interval(secs => coalesce(t.talk_now_arrival_seconds, 600)),
              coalesce(t.ready_by_at, 'infinity'::timestamptz))
        where t.consultation_id = p_consultation_id
        returning t.* into v_t;
        perform public.decision_audit(
          null, 'system', 'consultation.joinable', 'consultation', p_consultation_id, null,
          jsonb_build_object('joinable_at', v_j0, 'grace_end_at', v_t.grace_end_at,
            'arrival_deadline_at', v_t.arrival_deadline_at),
          'talk_now_joinable', null, v_jurisdiction
        );
        if v_room.state = 'open' then
          perform public.job_enqueue('media.room_update', 'media_room', v_room.id, clock_timestamp(), 8);
        end if;
        perform public.notification_emit(v_client, 'consultation_joinable', 'consultation.joinable', p_consultation_id);
        perform public.notification_emit(
          v_attorney_user, 'consultation_joinable', 'consultation.joinable', p_consultation_id
        );
        v_changed := true;
      elsif v_at >= v_t.verification_deadline_at then
        update public.consultation_timings as t
        set opportunity_ended_at = t.verification_deadline_at,
            opportunity_end_reason = case
              when t.ready_by_at is not null and t.verification_deadline_at = t.ready_by_at then 'ready_by_passed'
              else 'verification_timeout'
            end
        where t.consultation_id = p_consultation_id
        returning t.* into v_t;
        perform public.decision_audit(
          null, 'system', 'consultation.opportunity_ended', 'consultation', p_consultation_id, null,
          jsonb_build_object('opportunity_ended_at', v_t.opportunity_ended_at, 'reason', v_t.opportunity_end_reason),
          v_t.opportunity_end_reason, null, v_jurisdiction
        );
        perform public.consultation_flag_review(p_consultation_id, 'talk_now_not_ready', v_t.opportunity_ended_at);
        select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id;
        v_changed := true;
      end if;
    end if;
    -- Readiness: the first instant in [J0, AD] with the attorney confirmed.
    if v_t.joinable_at is not null and v_t.readiness_at is null and v_t.opportunity_ended_at is null then
      select min(greatest(v_t.joinable_at, s.first_seen_at)) into v_x
      from public.consultation_presence_spans as s
      where s.consultation_id = p_consultation_id
        and s.party = 'attorney'
        and greatest(v_t.joinable_at, s.first_seen_at) <= s.last_seen_at + v_w
        and greatest(v_t.joinable_at, s.first_seen_at) <= v_t.arrival_deadline_at
        and greatest(v_t.joinable_at, s.first_seen_at) <= v_at;
      if v_x is not null then
        if public.consultation_party_presence(p_consultation_id, 'client', v_x) = 'confirmed' then
          -- LA-1a: the client is here; the paid time starts at readiness.
          update public.consultation_timings as t set readiness_at = v_x
          where t.consultation_id = p_consultation_id returning t.* into v_t;
          v_p := v_x;
          v_kind := 'talk_now_readiness';
        elsif v_x < v_t.grace_end_at then
          -- LA-2a: within the grace, the client may join until G (never beyond ready-by).
          update public.consultation_timings as t
          set readiness_at = v_x,
              wait_kind = 'grace',
              wait_until_at = least(t.grace_end_at, coalesce(t.ready_by_at, 'infinity'::timestamptz))
          where t.consultation_id = p_consultation_id returning t.* into v_t;
        else
          -- LA-3b (PS-A7): the second opportunity, the frozen term (120 s on a row frozen before it), never beyond
          -- ready-by.
          v_op := least(v_x + make_interval(secs => coalesce(v_t.talk_now_second_opportunity_seconds, 120)),
            coalesce(v_t.ready_by_at, 'infinity'::timestamptz));
          update public.consultation_timings as t
          set readiness_at = v_x, wait_kind = 'second', wait_until_at = v_op, second_opportunity_end_at = v_op
          where t.consultation_id = p_consultation_id returning t.* into v_t;
          if v_op <= v_x then
            v_p := v_x;
            v_kind := 'talk_now_readiness';
          end if;
        end if;
        perform public.decision_audit(
          null, 'system', 'consultation.attorney_ready', 'consultation', p_consultation_id, null,
          jsonb_build_object('readiness_at', v_x, 'wait_kind', v_t.wait_kind, 'wait_until_at', v_t.wait_until_at),
          'talk_now_readiness', null, v_jurisdiction
        );
        if v_room.state = 'open' then
          perform public.job_enqueue('media.room_update', 'media_room', v_room.id, clock_timestamp(), 8);
        end if;
        v_changed := true;
      elsif v_at > v_t.arrival_deadline_at then
        update public.consultation_timings as t
        set opportunity_ended_at = t.arrival_deadline_at, opportunity_end_reason = 'arrival_deadline'
        where t.consultation_id = p_consultation_id
        returning t.* into v_t;
        perform public.decision_audit(
          null, 'system', 'consultation.opportunity_ended', 'consultation', p_consultation_id, null,
          jsonb_build_object('opportunity_ended_at', v_t.opportunity_ended_at, 'reason', 'arrival_deadline'),
          'arrival_deadline', null, v_jurisdiction
        );
        perform public.consultation_flag_review(p_consultation_id, 'talk_now_not_ready', v_t.opportunity_ended_at);
        select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id;
        v_changed := true;
      end if;
    end if;
    -- The wait: the client's first connection, else the wait's end.
    if v_p is null and v_t.wait_until_at is not null and v_t.opportunity_ended_at is null then
      select min(greatest(v_t.readiness_at, s.first_seen_at)) into v_x
      from public.consultation_presence_spans as s
      where s.consultation_id = p_consultation_id
        and s.party = 'client'
        and greatest(v_t.readiness_at, s.first_seen_at) <= s.last_seen_at + v_w
        and greatest(v_t.readiness_at, s.first_seen_at) <= v_t.wait_until_at
        and greatest(v_t.readiness_at, s.first_seen_at) <= v_at;
      if v_x is not null then
        v_p := v_x;
        v_kind := 'talk_now_client_join';
      elsif v_at >= v_t.wait_until_at then
        v_p := v_t.wait_until_at;
        v_kind := 'talk_now_wait_end';
      end if;
    end if;
    if v_p is not null then
      select a.* into v_start
      from public.consultation_apply_start(p_consultation_id, v_p, null, 'system', v_kind) as a;
      if v_start.outcome = 'started' then
        v_changed := true;
        if public.consultation_party_presence(p_consultation_id, 'client', v_p) <> 'confirmed' then
          perform public.notification_emit(v_client, 'consultation_started', 'consultation.started', p_consultation_id);
        end if;
      elsif v_start.outcome = 'not_eligible' then
        update public.consultation_timings as t
        set opportunity_ended_at = v_p, opportunity_end_reason = 'attorney_ineligible'
        where t.consultation_id = p_consultation_id;
        perform public.decision_audit(
          null, 'system', 'consultation.opportunity_ended', 'consultation', p_consultation_id, null,
          jsonb_build_object('opportunity_ended_at', v_p, 'reason', 'attorney_ineligible'), 'attorney_ineligible',
          null, v_jurisdiction
        );
        perform public.consultation_flag_review(p_consultation_id, 'talk_now_not_ready', v_p);
        v_changed := true;
      end if;
      select c.* into v_c from public.consultations as c where c.id = p_consultation_id;
      select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id;
    end if;
  end if;

  -- ---- Paid time running (both paths; spec 2.3 steps 11-12, 2.4 step 6). ----
  if v_c.state = 'live' and v_t.paid_start_at is not null and v_t.session_ended_at is null then
    -- The client's first join: the first instant at or after P with the client connected (connected at P: P).
    if v_t.client_first_joined_at is null then
      select min(greatest(v_t.paid_start_at, s.first_seen_at)) into v_x
      from public.consultation_presence_spans as s
      where s.consultation_id = p_consultation_id
        and s.party = 'client'
        and s.last_seen_at + v_w >= greatest(v_t.paid_start_at, s.first_seen_at)
        and greatest(v_t.paid_start_at, s.first_seen_at) < v_t.first_join_cutoff_at
        and greatest(v_t.paid_start_at, s.first_seen_at) <= v_at;
      if v_x is not null then
        update public.consultation_timings as t set client_first_joined_at = v_x
        where t.consultation_id = p_consultation_id returning t.* into v_t;
        perform public.decision_audit(
          null, 'system', 'consultation.client_joined', 'consultation', p_consultation_id, null,
          jsonb_build_object('client_first_joined_at', v_x), 'client_first_join', null, v_jurisdiction
        );
        v_changed := true;
      end if;
    end if;
    -- P + CEV without a first join by then (scheduled): the client's absence is recorded.
    if v_t.request_path = 'scheduled' and v_t.client_absence_recorded_at is null
       and v_at >= v_t.paid_start_at + make_interval(secs => v_t.client_absence_evidence_seconds)
       and (v_t.client_first_joined_at is null
            or v_t.client_first_joined_at > v_t.paid_start_at + make_interval(secs => v_t.client_absence_evidence_seconds)) then
      update public.consultation_timings as t
      set client_absence_recorded_at = t.paid_start_at + make_interval(secs => t.client_absence_evidence_seconds)
      where t.consultation_id = p_consultation_id returning t.* into v_t;
      perform public.decision_audit(
        null, 'system', 'consultation.client_absence_recorded', 'consultation', p_consultation_id, null,
        jsonb_build_object('client_absence_recorded_at', v_t.client_absence_recorded_at), 'client_absence', null,
        v_jurisdiction
      );
      v_changed := true;
    end if;
    -- The first-join cutoff without a first join: the review case.
    if v_t.client_first_joined_at is null and v_t.review_flagged_at is null and v_at >= v_t.first_join_cutoff_at then
      perform public.consultation_flag_review(p_consultation_id, 'first_join_missed', v_t.first_join_cutoff_at);
      select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id;
      v_changed := true;
    end if;
    -- E: the automatic completion when the client joined (no capture: spec A-1), else the session is over (A-4).
    if v_at >= v_t.fixed_end_at then
      if v_t.client_first_joined_at is not null then
        select a.* into v_answer
        from public.consultation_complete_with_record(
          p_consultation_id, 'system', 'fixed_end', null, null, v_t.fixed_end_at, 'normal', false, null, 'system',
          'fixed_end'
        ) as a;
      else
        perform public.consultation_end_session(p_consultation_id, v_t.fixed_end_at, 'fixed_end');
      end if;
      v_changed := true;
    end if;
  end if;
  return case when v_changed then 'advanced' else 'unchanged' end;
end;
$function$;

create or replace function public.consultation_reference_span(p_consultation uuid, p_as_of timestamptz)
returns table (interval_from timestamptz, interval_to timestamptz, busy_now boolean, busy_until timestamptz)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_t public.consultation_timings;
  v_state text;
  v_created timestamptz;
  v_l interval;
  v_g interval;
  v_latest timestamptz;
begin
  select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation;
  if v_t.consultation_id is null then
    return;
  end if;
  select c.state, c.created_at into v_state, v_created from public.consultations as c where c.id = p_consultation;
  v_l := make_interval(secs => v_t.duration_seconds);
  v_g := make_interval(secs => v_t.room_closing_grace_seconds);
  if v_state = 'live' and v_t.paid_start_at is not null then
    if v_t.session_ended_at is not null then
      return;
    end if;
    return query select
      case when v_t.request_path = 'scheduled' then greatest(v_t.scheduled_start_at + v_l, v_t.paid_start_at)
        else v_t.paid_start_at end,
      v_t.fixed_end_at + v_g,
      p_as_of < v_t.fixed_end_at + v_g,
      v_t.fixed_end_at + v_g;
    return;
  end if;
  if v_state <> 'ready' or v_t.paid_start_at is not null or v_t.opportunity_ended_at is not null then
    return;
  end if;
  if v_t.request_path = 'scheduled' then
    -- Waiting-priority protection (F8): from S, while the client is connected or away for less than the tolerance.
    return query select
      v_t.scheduled_start_at + v_l,
      case
        when p_as_of >= v_t.scheduled_start_at and exists (
          select 1
          from public.consultation_presence_spans as s
          where s.consultation_id = p_consultation
            and s.party = 'client'
            and s.first_seen_at <= p_as_of
            and s.last_seen_at >= p_as_of
              - make_interval(secs => v_t.presence_window_seconds + coalesce(v_t.waiting_tolerance_seconds, 0))
        ) then v_t.latest_full_start_at + v_l + v_g
      end,
      p_as_of >= v_t.scheduled_start_at,
      greatest(v_t.scheduled_start_at + make_interval(secs => v_t.auto_start_seconds), v_t.latest_full_start_at);
    return;
  end if;
  -- Talk Now: the latest possible paid start (PS-A7: the arrival deadline at most verification + the arrival term; then the second opportunity).
  v_latest := coalesce(
    v_t.wait_until_at,
    least(
      coalesce(v_t.ready_by_at, 'infinity'::timestamptz),
      coalesce(
        v_t.arrival_deadline_at + make_interval(secs => coalesce(v_t.talk_now_second_opportunity_seconds, 120)),
        v_t.verification_deadline_at + make_interval(secs => coalesce(v_t.talk_now_arrival_seconds, 600)
          + coalesce(v_t.talk_now_second_opportunity_seconds, 120))
      )
    )
  );
  return query select
    v_created,
    v_latest + v_l + v_g,
    true,
    coalesce(v_t.wait_until_at, v_t.arrival_deadline_at, v_t.verification_deadline_at);
end;
$function$;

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

revoke all on function public.scheduling_talk_now_keys_valid(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.consultation_talk_now_terms(uuid) from public, anon, authenticated, service_role;

comment on function public.scheduling_talk_now_keys_valid(jsonb) is
  'PS-A7 step 1 (internal): the optional Talk Now timing keys of a scheduling version are each within range and the grace is no later than the arrival deadline.';
comment on function public.consultation_talk_now_terms(uuid) is
  'PS-A7 step 1 (internal): the Talk Now terms a row freezes, from the scheduling version selected; a key that is absent answers the figure that applied before the configuration existed (retired for new commitments by step 2).';

revoke all on function public.consultation_timing_view(uuid) from public, anon, authenticated, service_role;
revoke all on function public.consultation_timing_views(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.consultation_timing_view(uuid) to authenticated;
grant execute on function public.consultation_timing_views(uuid[]) to authenticated;
comment on function public.consultation_timing_view(uuid) is
  'DEV-001 release 6 staging fixes (P2; PS-A7 adds client_cutoff_seconds): the reference timing facts of the caller''s own Consultation (the client, or the attorney at aal2); the Talk Now client cutoff term is the frozen one.';
comment on function public.consultation_timing_views(uuid[]) is
  'DEV-001 release 6 staging fixes (P2): consultation_timing_view for 1..200 distinct ids (more answer none).';
