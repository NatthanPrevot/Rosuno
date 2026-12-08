-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, phase P2 (consultation timing, joining and ending), step 6: the corrections of steps 1 to 5 found on
-- review before P3 (all five are unmerged on this branch; none is changed, each correction is forward). GMP v1.1
-- section 7.1, capability E, grant DEV-001. No policy value is introduced.
--
-- Anti-duplication: no relation is added. The S9 start checks (steps 2 and 4 to 8) existed twice, in
-- consultation_start (the legacy attorney Start) and consultation_apply_start (the reference paid start); they now
-- exist once, in consultation_start_checks, which both call (spec 3.2 and 9.2: "moves steps 2 and 4-8 verbatim").
--
-- Added internal functions (security invoker, executable by no API role):
-- 1. public.consultation_talk_now_policy(p_jurisdiction, p_as_of): the Talk Now path's model selection (spec 2.1:
--    "whenever consultation_timing_policy selects. TN-S1 needs no new keys"). The five reference keys are scheduled
--    only (spec 3.1); their values are not read, required or frozen on this path. The addendum (binding over the spec,
--    sections 7 and 9: "unset keeps today's behaviour"; spec 9.1 and 9.2: the S9 and S11 proofs pass unchanged) keeps a
--    version that carries none of them on the legacy model, so the version's reference opt-in is the presence of the
--    reference key set, not its completeness. Answers reference (the S9 timing values and the global presence window),
--    legacy (no reference key), or the refusal (the timing configuration's, or policy_incomplete without a valid
--    presence window). The scheduled path keeps consultation_reference_policy (all five keys, valid, or no row).
-- 2. public.consultation_start_checks(p_consultation_id, p_payment_id, p_latest_state, p_window, p_actor, p_actor_type,
--    p_start_kind, p_now): the one copy of the S9 start checks, in the S9 order: step 2 (the timing configuration and
--    its production gate), step 3 only for the legacy Start (p_window: the permitted window and the Talk Now Booking
--    overlap, reconciliation C-3), step 4 (the payment flow and the engagement version), step 5 (the four-way gate for
--    those versions), step 6 (the one busy predicate), step 7 (payment readiness) and step 8 (the decision-point
--    Eligibility Evaluation, persisted; an unavailable or undetermined result raises RS902 in the caller's block, so
--    the evaluation rolls back with it). Not eligible writes consultation.start_refused (the start kind only when one
--    is given: the legacy shape is unchanged). Answers eligible with the capture moment, the engagement parameters,
--    the evaluation and the policy references, or the first refusal (outcome and problem strings unchanged).
-- 2a. public.consultation_availability_windows(p_attorney, p_from, p_to): the attorney's windows for the local dates
--    p_from..p_to (at most 63) as scheduling_expand_availability answers them (the same rules, dates and order), except
--    that an ambiguous local start or end (the repeated hour when the clocks go back) is its first occurrence (spec
--    6.1 check 11: "a window ending 01:30 local on 2026-11-01 (fall back, the first occurrence) ... availability_end_at
--    = the correct absolute instant"); scheduling_expand_availability leaves such a window out, so the reference row
--    would have taken S + L. A nonexistent local time (the skipped hour) still leaves its window out. Only the
--    reference row's availability end reads it; the booking slots and the attorney's calendar are unchanged.
--
-- Replaced forward (create or replace; the same signatures, results, languages, volatilities, security modes,
-- search_paths, lock timeouts, owners and privileges; each body copied from its latest definition with only the marked
-- changes):
-- 3. public.consultation_timing_create (latest 20261222020000): the Talk Now branch selects through
--    consultation_talk_now_policy and freezes the five scheduled-only keys as null (the row's path-specific nullness,
--    consultation_timings_keys_check); the scheduled branch keeps consultation_reference_policy. The availability end
--    (spec 2.3 step 1: "the end of the scheduling_expand_availability window containing [S, S+L)") was read from a
--    fixed expansion of the local dates S - 1 to S + 2, so a window continuing past that horizon (an attorney available
--    across midnight for days) was cut at the horizon; the expansion now grows (by 14 local dates, up to the 63 dates
--    scheduling_expand_availability answers) until the window containing [S, S+L) ends before the last expanded date
--    can begin anywhere (UTC + 14 h), and the blackouts are read over the same horizon. The windows are read through
--    consultation_availability_windows (2a: an ambiguous local end is its first occurrence).
-- 4. public.consultation_apply_start (latest 20261222020000): steps 2 and 4 to 8 through consultation_start_checks
--    (step 2's environment refusal now answers the environment's own reason, as the legacy Start always has).
-- 5. public.consultation_start (latest 20261222020000): steps 2 to 8 through consultation_start_checks; the outcomes,
--    the audit shapes (consultation.started reason attorney_started, consultation.start_refused without a start
--    kind), started_at = clock_timestamp(), the capture at start and the Engagement rule are unchanged.
--
-- Replaced (drop and create; a column is added, so create or replace cannot change the result):
-- 6. public.client_consultation_parties() (latest 20261129010000): adds attorney_profile_id (the Request's selected
--    attorney: the public profile the client's "Pick a new time" opens; the same identifier the public directory
--    answers for a listed attorney). Every other column, the order, the bound and the authorization are unchanged;
--    the privileges (authenticated only) and the comment are restored.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies, drop the four
-- helpers and restore the earlier parties read.

-- ---------------------------------------------------------------------------
-- 1. The Talk Now model selection (internal).
-- ---------------------------------------------------------------------------

create function public.consultation_talk_now_policy(p_jurisdiction uuid, p_as_of timestamptz)
returns table (
  outcome text,
  policy_version_id uuid,
  join_window_seconds integer,
  overrun_seconds integer,
  presence_window_seconds integer
)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_timing record;
  v_raw jsonb;
  v_presence record;
begin
  select p.* into v_timing from public.consultation_timing_policy(p_jurisdiction, p_as_of) as p;
  if v_timing.outcome is distinct from 'selected' then
    return query select coalesce(v_timing.outcome, 'no_applicable_policy'), v_timing.policy_version_id,
      null::integer, null::integer, null::integer;
    return;
  end if;
  select v.parameters into v_raw from public.policy_versions as v where v.id = v_timing.policy_version_id;
  if not (
    v_raw ? 'consultation_auto_start_seconds'
    or v_raw ? 'consultation_absence_report_seconds'
    or v_raw ? 'consultation_client_absence_evidence_seconds'
    or v_raw ? 'consultation_first_join_cutoff_seconds'
    or v_raw ? 'consultation_waiting_tolerance_seconds'
  ) then
    return query select 'legacy'::text, v_timing.policy_version_id, v_timing.join_window_seconds,
      v_timing.overrun_seconds, null::integer;
    return;
  end if;
  select p.outcome, p.parameters into v_presence from public.scheduling_policy('bookability', null, p_as_of) as p;
  if v_presence.outcome is distinct from 'selected'
     or not coalesce(public.pricing_integer_within(v_presence.parameters -> 'presence_window_seconds', 1, 86400), false)
  then
    return query select 'policy_incomplete'::text, v_timing.policy_version_id, null::integer, null::integer,
      null::integer;
    return;
  end if;
  return query select
    'reference'::text,
    v_timing.policy_version_id,
    v_timing.join_window_seconds,
    v_timing.overrun_seconds,
    (v_presence.parameters ->> 'presence_window_seconds')::numeric::integer;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 2a. The attorney's windows for the reference availability end (internal).
-- ---------------------------------------------------------------------------

-- A local time in a zone: the one instant it names, the first of the two when it is repeated (the clocks go back), or
-- null when it does not exist (the clocks go forward).
create function public.consultation_local_instant_first(p_local timestamp, p_zone text)
returns timestamptz
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_probe timestamptz;
  v_first timestamptz;
  v_second timestamptz;
  v_first_ok boolean;
  v_second_ok boolean;
begin
  if p_local is null or p_zone is null then
    return null;
  end if;
  -- The same two candidates as scheduling_local_instant (the zone's offsets a day before and a day after).
  v_probe := p_local at time zone 'UTC';
  v_first := (p_local - (((v_probe - interval '1 day') at time zone p_zone)
                         - ((v_probe - interval '1 day') at time zone 'UTC'))) at time zone 'UTC';
  v_second := (p_local - (((v_probe + interval '1 day') at time zone p_zone)
                          - ((v_probe + interval '1 day') at time zone 'UTC'))) at time zone 'UTC';
  v_first_ok := (v_first at time zone p_zone) = p_local;
  v_second_ok := (v_second at time zone p_zone) = p_local;
  if v_first_ok and v_second_ok then
    return least(v_first, v_second);
  elsif v_first_ok then
    return v_first;
  elsif v_second_ok then
    return v_second;
  end if;
  return null;
end;
$function$;

create function public.consultation_availability_windows(p_attorney uuid, p_from date, p_to date)
returns table (window_start timestamptz, window_end timestamptz)
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select w.window_start, w.window_end
  from (
    select
      r.id as rule_id,
      public.consultation_local_instant_first(d.day + r.local_start_time, r.timezone_name) as window_start,
      public.consultation_local_instant_first(d.day + r.local_end_time, r.timezone_name) as window_end
    from public.availability_rules as r
    cross join lateral (
      select g::date as day
      from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') as g
    ) as d
    where p_attorney is not null
      and p_from is not null
      and p_to is not null
      and p_to >= p_from
      and p_to - p_from <= 62
      and r.attorney_id = p_attorney
      and r.active
      and (
        (r.rule_kind = 'recurring'
         and r.weekday = extract(isodow from d.day)::integer
         and d.day >= r.effective_from
         and (r.effective_until is null or d.day <= r.effective_until))
        or (r.rule_kind = 'one_time' and r.specific_date = d.day)
      )
  ) as w
  where w.window_start is not null
    and w.window_end is not null
    and w.window_start < w.window_end
  order by w.window_start, w.rule_id;
$function$;

-- ---------------------------------------------------------------------------
-- 3. Freezing the row (latest 20261222020000).
-- ---------------------------------------------------------------------------

-- Answers created, legacy (no row: the legacy model), exists, or the configuration's refusal (no row).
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
    insert into public.consultation_timings (
      consultation_id, request_path, model, scheduling_policy_version_id, duration_seconds, join_window_seconds,
      room_closing_grace_seconds, presence_window_seconds, accepted_at, ready_by_at, verification_deadline_at
    ) values (
      p_consultation_id, 'instant', 'reference_v1', v_policy.policy_version_id,
      v_request.requested_duration_minutes * 60, v_policy.join_window_seconds, v_policy.overrun_seconds,
      v_policy.presence_window_seconds,
      coalesce(v_request.accepted_at, v_context.created_at), v_ready_by,
      -- TN-S1 FINAL (R46, ACCEPTED): capture verification 600 s, never beyond the ready-by bound.
      least(coalesce(v_request.accepted_at, v_context.created_at) + interval '600 seconds',
            coalesce(v_ready_by, 'infinity'::timestamptz))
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

-- ---------------------------------------------------------------------------
-- 2. The S9 start checks, once (internal; the caller holds the attorney's lock and the Consultation's, room's and
-- payment's row locks, in that order, and calls this inside its RS901/RS902 block).
-- ---------------------------------------------------------------------------

create function public.consultation_start_checks(
  p_consultation_id uuid,
  p_payment_id uuid,
  p_latest_state text,
  p_window boolean,
  p_actor uuid,
  p_actor_type text,
  p_start_kind text,
  p_now timestamptz
)
returns table (
  outcome text,
  problem text,
  capture text,
  engagement jsonb,
  evaluation_id uuid,
  policy_references jsonb,
  jurisdiction_id uuid
)
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_consultation public.consultations;
  v_request public.consultation_requests;
  v_payment public.payment_transactions;
  v_jurisdiction uuid;
  v_timing record;
  v_flow jsonb;
  v_capture text;
  v_engagement jsonb;
  v_problem text;
  v_area uuid;
  v_evaluation uuid;
  v_area_evaluation uuid;
  v_result text;
  v_policy_references jsonb;
begin
  select c.* into v_consultation from public.consultations as c where c.id = p_consultation_id;
  select pt.* into v_payment from public.payment_transactions as pt where pt.id = p_payment_id;
  select r.* into v_request from public.consultation_requests as r where r.id = v_consultation.consultation_request_id;
  select f.jurisdiction_id into v_jurisdiction from public.referrals as f where f.id = v_request.referral_id;
  -- 2. The timing configuration and its production gate.
  select t.* into v_timing from public.consultation_timing(p_consultation_id, p_now) as t;
  if v_timing.outcome is distinct from 'selected' then
    return query select 'configuration_unavailable'::text,
      case
        when v_timing.outcome like 'environment_%' then v_timing.outcome
        else 'timing_' || coalesce(v_timing.outcome, 'no_applicable_policy')
      end,
      null::text, null::jsonb, null::uuid, null::jsonb, v_jurisdiction;
    return;
  end if;
  v_problem := public.media_production_problem(
    v_jurisdiction,
    jsonb_build_array(jsonb_build_object(
      'policy_type_code', 'scheduling', 'policy_version_id', v_timing.policy_version_id, 'regulatory_mode_id', null
    )),
    p_now
  );
  if v_problem is not null then
    return query select 'configuration_unavailable'::text, v_problem, null::text, null::jsonb, null::uuid, null::jsonb,
      v_jurisdiction;
    return;
  end if;
  -- 3. The permitted window (the legacy Start only; the reference model's start instants are its own).
  if p_window then
    if p_now < v_timing.opens_at then
      return query select 'not_open_yet'::text, null::text, null::text, null::jsonb, null::uuid, null::jsonb,
        v_jurisdiction;
      return;
    end if;
    if p_now >= v_timing.closes_at then
      return query select 'window_passed'::text, null::text, null::text, null::jsonb, null::uuid, null::jsonb,
        v_jurisdiction;
      return;
    end if;
    -- DEV-001 release 6 staging fixes (reconciliation C-3): a Talk Now's whole duration from now must end before the
    -- attorney's next confirmed Booking (no overlap).
    if v_consultation.request_path = 'instant' and exists (
      select 1
      from public.bookings as b
      where b.attorney_id = v_consultation.attorney_id
        and b.status = 'confirmed'
        and b.consultation_id is distinct from p_consultation_id
        and tstzrange(b.starts_at, b.ends_at, '[)')
            && tstzrange(p_now, p_now + make_interval(mins => v_request.requested_duration_minutes), '[)')
    ) then
      return query select 'window_passed'::text, 'booking_next'::text, null::text, null::jsonb, null::uuid,
        null::jsonb, v_jurisdiction;
      return;
    end if;
  end if;
  -- 4. The payment flow (the live attempt's recorded version, TA section 63) and the engagement version.
  if v_payment.id is null then
    return query select 'payment_not_ready'::text, coalesce(p_latest_state, 'no_payment'), null::text, null::jsonb,
      null::uuid, null::jsonb, v_jurisdiction;
    return;
  end if;
  select v.parameters into v_flow from public.policy_versions as v where v.id = v_payment.payment_flow_policy_version_id;
  if not public.payment_flow_parameters_valid(v_flow) then
    return query select 'configuration_unavailable'::text, 'payment_flow_policy_incomplete'::text, null::text,
      null::jsonb, null::uuid, null::jsonb, v_jurisdiction;
    return;
  end if;
  v_capture := v_flow -> v_consultation.request_path ->> 'capture';
  if v_consultation.engagement_policy_version_id is not null then
    v_engagement := public.decision_engagement_parameters(v_consultation.engagement_policy_version_id);
    if v_engagement is null then
      return query select 'configuration_unavailable'::text, 'engagement_policy_incomplete'::text, null::text,
        null::jsonb, null::uuid, null::jsonb, v_jurisdiction;
      return;
    end if;
  end if;
  -- 5. The four-way production gate for the payment_flow and engagement versions (production-class databases only;
  -- the scheduling version passed it with the timing configuration).
  v_problem := public.media_production_problem(
    v_jurisdiction,
    jsonb_build_array(
      jsonb_build_object(
        'policy_type_code', 'payment_flow', 'policy_version_id', v_payment.payment_flow_policy_version_id,
        'regulatory_mode_id', v_payment.regulatory_mode_id
      )
    ) || case
      when v_consultation.engagement_policy_version_id is null then '[]'::jsonb
      else jsonb_build_array(jsonb_build_object(
        'policy_type_code', 'engagement', 'policy_version_id', v_consultation.engagement_policy_version_id,
        'regulatory_mode_id', v_payment.regulatory_mode_id
      ))
    end,
    p_now
  );
  if v_problem is not null then
    return query select 'configuration_unavailable'::text, v_problem, null::text, null::jsonb, null::uuid, null::jsonb,
      v_jurisdiction;
    return;
  end if;
  -- 6. Not already in another Consultation (MB sections 32-33; the one busy predicate).
  if public.consultation_attorney_busy(v_consultation.attorney_id, p_consultation_id, p_now) then
    return query select 'attorney_in_consultation'::text, null::text, null::text, null::jsonb, null::uuid,
      null::jsonb, v_jurisdiction;
    return;
  end if;
  -- 7. Payment readiness per the configured capture moment.
  if not (
    (v_capture in ('at_authorization', 'at_attorney_acceptance') and v_payment.state = 'captured')
    or (v_capture in ('at_consultation_start', 'at_consultation_completion') and v_payment.state = 'authorized')
  ) then
    return query select 'payment_not_ready'::text, v_payment.state, null::text, null::jsonb, null::uuid, null::jsonb,
      v_jurisdiction;
    return;
  end if;
  select case
    when p.client_filter_context ->> 'practice_area_id'
         ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then (p.client_filter_context ->> 'practice_area_id')::uuid
  end
  into v_area
  from public.referral_presentations as p
  where p.referral_id = v_request.referral_id
    and p.attorney_id = v_request.selected_attorney_id
  limit 1;
  -- 8. The decision-point Eligibility Evaluation, persisted (PM INV-12); RS902 rolls back with the caller's block.
  select d.evaluation_id, d.result into v_evaluation, v_result
  from public.eligibility_record_decision_point(v_consultation.attorney_id, v_jurisdiction, null, p_now) as d;
  if v_evaluation is null then
    raise exception 'eligibility unavailable' using errcode = 'RS902';
  end if;
  if v_result = 'eligible' and v_area is not null then
    select d.evaluation_id, d.result into v_area_evaluation, v_result
    from public.eligibility_record_decision_point(v_consultation.attorney_id, v_jurisdiction, v_area, p_now) as d;
    if v_area_evaluation is null then
      raise exception 'eligibility unavailable' using errcode = 'RS902';
    end if;
    v_evaluation := v_area_evaluation;
  end if;
  if v_result is distinct from 'eligible' and v_result is distinct from 'not_eligible' then
    raise exception 'eligibility undetermined' using errcode = 'RS902';
  end if;
  select case when jsonb_typeof(e.policy_references) = 'array' then e.policy_references else '[]'::jsonb end
  into v_policy_references
  from public.eligibility_evaluations as e
  where e.id = v_evaluation;
  v_policy_references := coalesce(v_policy_references, '[]'::jsonb) || jsonb_build_array(
    jsonb_build_object('policy_type_code', 'scheduling', 'policy_version_id', v_timing.policy_version_id),
    jsonb_build_object('policy_type_code', 'payment_flow', 'policy_version_id', v_payment.payment_flow_policy_version_id),
    jsonb_build_object('policy_type_code', 'engagement', 'policy_version_id', v_consultation.engagement_policy_version_id)
  );
  if v_result = 'not_eligible' then
    perform public.decision_audit(
      p_actor, p_actor_type, 'consultation.start_refused', 'consultation', p_consultation_id,
      jsonb_build_object('state', v_consultation.state),
      jsonb_build_object(
        'state', v_consultation.state,
        'eligibility_evaluation_id', v_evaluation,
        'eligibility_result', v_result
      ) || case
        when p_start_kind is null then '{}'::jsonb
        else jsonb_build_object('start_kind', p_start_kind)
      end,
      'attorney_not_eligible', v_policy_references, v_jurisdiction
    );
    return query select 'not_eligible'::text, v_result, v_capture, v_engagement, v_evaluation, v_policy_references,
      v_jurisdiction;
    return;
  end if;
  return query select 'eligible'::text, null::text, v_capture, v_engagement, v_evaluation, v_policy_references,
    v_jurisdiction;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 4. The paid start (latest 20261222020000; internal; the caller holds the attorney's lock and the Consultation's,
-- room's, payment's and timing's row locks, in that order).
-- ---------------------------------------------------------------------------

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
      -- TN-S1 FINAL (R30): the Talk Now client cutoff is readiness + 600 s.
      else coalesce(v_timing_row.readiness_at, p_paid_start_at) + interval '600 seconds'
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

-- ---------------------------------------------------------------------------
-- 5. The attorney's Start (latest 20261222020000).
-- ---------------------------------------------------------------------------

create or replace function public.consultation_start(p_consultation_id uuid)
returns table (outcome text, problem text, started_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_environment text;
  v_profile public.attorney_profiles;
  v_request_id uuid;
  v_request public.consultation_requests;
  v_consultation public.consultations;
  v_room public.media_rooms;
  v_payment public.payment_transactions;
  v_latest_state text;
  v_check record;
  v_capture_answer text;
  v_engagement_id uuid;
begin
  if p_consultation_id is null then
    return query select 'invalid'::text, null::text, null::timestamptz;
    return;
  end if;
  v_environment := public.rosuno_environment_status();
  if v_environment <> 'ok' then
    return query select 'configuration_unavailable'::text, v_environment, null::timestamptz;
    return;
  end if;
  v_profile := public.lock_current_attorney_profile(false);
  if v_profile.id is null or v_profile.profile_state is distinct from 'approved' then
    return query select 'denied'::text, null::text, null::timestamptz;
    return;
  end if;
  select c.consultation_request_id into v_request_id
  from public.consultations as c
  where c.id = p_consultation_id
    and c.attorney_id = v_profile.id;
  if not found then
    return query select 'not_found'::text, null::text, null::timestamptz;
    return;
  end if;
  -- Lock order: the attorney's scheduling lock, the Hold and the Request, the Consultation, its Media Room, the payment.
  perform public.scheduling_lock_attorney(v_profile.id);
  perform public.request_expire_if_due(v_request_id, false);
  perform public.consultation_ready_if_due(p_consultation_id, false);
  -- DEV-001 release 6 staging fixes (P2): a reference-model Consultation starts automatically when both are present;
  -- the attorney joins instead, and nothing changes here.
  if exists (select 1 from public.consultation_timings as t where t.consultation_id = p_consultation_id) then
    return query select 'automatic_start'::text, null::text, null::timestamptz;
    return;
  end if;
  select c.* into v_consultation from public.consultations as c where c.id = p_consultation_id;
  select m.* into v_room from public.media_rooms as m where m.consultation_id = p_consultation_id for update;
  select pt.* into v_payment
  from public.payment_transactions as pt
  where pt.consultation_request_id = v_request_id
    and pt.state not in ('failed', 'cancelled', 'authorization_released')
  order by pt.created_at desc, pt.id desc
  limit 1
  for update;
  if v_payment.id is null then
    select pt.state into v_latest_state
    from public.payment_transactions as pt
    where pt.consultation_request_id = v_request_id
    order by pt.created_at desc, pt.id desc
    limit 1;
  end if;
  select r.* into v_request from public.consultation_requests as r where r.id = v_request_id;

  -- 1. State.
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

  begin
    -- DEV-001 release 6 staging fixes (P2 step 6): steps 2 to 8 (the timing configuration, the permitted window, the
    -- payment flow and engagement version, the gate, busy, payment readiness and the decision-point Eligibility
    -- Evaluation), the one shared copy; the refusal of not_eligible is audited there with the legacy shape.
    select k.* into v_check
    from public.consultation_start_checks(
      p_consultation_id, v_payment.id, v_latest_state, true, v_profile.user_id, 'attorney', null, clock_timestamp()
    ) as k;
    if v_check.outcome is distinct from 'eligible' then
      return query select v_check.outcome, v_check.problem, null::timestamptz;
      return;
    end if;
    update public.consultations as c
    set state = 'live',
        started_at = clock_timestamp()
    where c.id = p_consultation_id
    returning c.* into v_consultation;
    if v_check.capture = 'at_consultation_start' then
      v_capture_answer := public.payment_request_capture(v_payment.id);
      if v_capture_answer is distinct from 'capture_requested' then
        raise exception 'the capture could not be requested' using errcode = 'RS901';
      end if;
    end if;
    -- Only an Engagement whose governing version takes effect at the start is recorded here, effective at the start
    -- instant; an Engagement due at an earlier moment (at_request, at_attorney_acceptance, at_payment_capture) is
    -- never backfilled at the start with a past effective time.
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
      v_profile.user_id, 'attorney', 'consultation.started', 'consultation', p_consultation_id,
      jsonb_build_object('state', 'ready'),
      jsonb_build_object(
        'state', 'live',
        'started_at', v_consultation.started_at,
        'eligibility_evaluation_id', v_check.evaluation_id,
        'payment_transaction_id', v_payment.id,
        'payment_state', v_payment.state,
        'capture_timing', v_check.capture,
        'capture_requested', v_capture_answer is not null,
        'engagement_id', v_engagement_id,
        'engagement_effective', v_check.engagement ->> 'engagement_effective',
        'media_room_id', v_room.id
      ),
      'attorney_started', v_check.policy_references, v_check.jurisdiction_id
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

-- ---------------------------------------------------------------------------
-- 6. The client's parties read (latest 20261129010000): the attorney's profile id.
-- ---------------------------------------------------------------------------

drop function public.client_consultation_parties();

create function public.client_consultation_parties()
returns table (
  consultation_id uuid,
  consultation_request_id uuid,
  intake_id uuid,
  attorney_display_name text,
  practice_area_name text,
  attorney_profile_id uuid
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    c.id,
    r.id,
    r.intake_id,
    public.discovery_presentable_text(p.display_name),
    pa.name,
    -- DEV-001 release 6 staging fixes (P2 step 6): the Request's selected attorney (their public profile).
    r.selected_attorney_id
  from public.users as u
  join public.client_profiles as cp on cp.user_id = u.id
  join public.consultations as c on c.client_id = cp.id
  join public.consultation_requests as r on r.id = c.consultation_request_id and r.client_id = cp.id
  cross join lateral public.consultation_view(c.id) as v
  left join public.attorney_profiles as p on p.id = r.selected_attorney_id
  left join lateral (
    select x.practice_area_id
    from public.intake_revisions as x
    join public.intakes as i on i.id = x.intake_id
    where x.intake_id = r.intake_id
      and i.client_id = cp.id
    order by x.revision_number desc
    limit 1
  ) as l on true
  left join public.practice_areas as pa on pa.id = l.practice_area_id
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active'
  -- client_consultations' own order and bound, so both reads list the same Consultations.
  order by
    case
      when v.state = 'live' then 0
      when v.state in ('completed', 'cancelled', 'no_show', 'technical_failure') then 4
      when v.closes_at is not null and v.closes_at <= clock_timestamp() then 3
      when v.opens_at is not null and v.opens_at <= clock_timestamp() then 1
      else 2
    end,
    case
      when v.state in ('created', 'scheduled', 'ready')
           and not (v.closes_at is not null and v.closes_at <= clock_timestamp())
        then coalesce(v.booking_starts_at, c.created_at)
    end asc nulls last,
    coalesce(v.ended_at, v.booking_starts_at, c.created_at) desc,
    v.consultation_id
  limit 200;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.consultation_talk_now_policy(uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.consultation_start_checks(uuid, uuid, text, boolean, uuid, text, text, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.consultation_local_instant_first(timestamp, text)
  from public, anon, authenticated, service_role;
revoke all on function public.consultation_availability_windows(uuid, date, date)
  from public, anon, authenticated, service_role;
revoke all on function public.client_consultation_parties()
  from public, anon, authenticated, service_role;
grant execute on function public.client_consultation_parties() to authenticated;

comment on function public.consultation_talk_now_policy(uuid, timestamptz) is
  'DEV-001 release 6 staging fixes (P2, internal): the Talk Now path''s model selection: reference (the S9 timing values and the global presence window) when consultation_timing_policy selects a version that opts into the reference model (it carries the reference key set; the five scheduled-only values are not read), legacy without any reference key, or the refusal (the timing configuration''s, or policy_incomplete without a valid presence window).';
comment on function public.consultation_start_checks(uuid, uuid, text, boolean, uuid, text, text, timestamptz) is
  'DEV-001 release 6 staging fixes (P2, internal): the one copy of the S9 start checks used by consultation_start and consultation_apply_start: the timing configuration and its production gate, the permitted window (legacy Start only), the payment flow and engagement version, their four-way gate, the one busy predicate, payment readiness and the persisted decision-point Eligibility Evaluation (RS902 when unavailable; not_eligible audited consultation.start_refused). Answers eligible with the capture moment, engagement parameters, evaluation and policy references, or the first refusal.';
comment on function public.consultation_local_instant_first(timestamp, text) is
  'DEV-001 release 6 staging fixes (P2, internal): the instant a local time names in a zone, the first occurrence when it is repeated (the clocks go back), null when it does not exist.';
comment on function public.consultation_availability_windows(uuid, date, date) is
  'DEV-001 release 6 staging fixes (P2, internal): an attorney''s availability windows for local dates (at most 63) as scheduling_expand_availability answers them, an ambiguous local start or end taken at its first occurrence; read only for the reference row''s availability end.';
comment on function public.consultation_timing_create(uuid, timestamptz) is
  'DEV-001 release 6 staging fixes (P2, internal): freezes a Consultation''s reference timing row: scheduled when its scheduling version carries the five P2 keys (S, the availability end of the whole window containing [S, S + L), R0), Talk Now when consultation_talk_now_policy selects the reference model (acceptance, ready-by, the verification deadline; the five scheduled-only keys null); audited consultation.timing_frozen. Answers created, legacy, exists or the refusal.';
comment on function public.consultation_apply_start(uuid, timestamptz, uuid, text, text) is
  'DEV-001 release 6 staging fixes (P2, internal): the paid start of a reference-model Consultation at P: the S9 checks (consultation_start_checks), ready -> live with started_at = P, capture at start, the Engagement due at the start, the room update, E and the first-join cutoff, audited consultation.started with the start kind. Answers the S9 start outcomes.';
comment on function public.consultation_start(uuid) is
  'MVP-001 S9: the attorney starts one of their own ready Consultations inside its window (DEV-001 release 6 staging fixes: a Talk Now only when its whole duration from now overlaps no confirmed Booking of the attorney; a reference-model Consultation answers automatic_start and nothing changes) after the configuration, production gate, busy, payment readiness and fresh persisted eligibility checks (consultation_start_checks, shared with the reference start); live with started_at, the configured capture, an Engagement only when it takes effect at_consultation_start and the room expiry update; audited. Outcomes: started, invalid, denied, not_found, automatic_start, ended, already_started, not_ready, configuration_unavailable, not_open_yet, window_passed, attorney_in_consultation, payment_not_ready, not_eligible, eligibility_unavailable, conflict.';
comment on function public.client_consultation_parties() is
  'DEV-001 client workspace: for exactly the Consultations client_consultations lists the caller (same order, at most 200): the Consultation, Request and Intake ids, the presentable attorney name (client_request''s rule), the practice area name of the caller''s latest revision of that Intake and (DEV-001 release 6 staging fixes, P2) the selected attorney''s profile id (their public profile); nothing else of the attorney; an active User with a Client Profile only.';
