-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, the consultation corrections of the UI/UX reconciliation (CORRECTIONS-SPEC items 14 to 16). No timing
-- value is introduced.
--
-- Replaced forward (create or replace; the same signatures, results, languages, volatilities, security modes,
-- search_paths, owners and privileges; each body copied from its latest definition with only the marked changes):
-- 1. public.consultation_end (latest 20261127180000_mvp_001_s11_review_corrections), reconciliation C-1: before the
--    Consultation's nominal end (consultation_nominal_end) the attorney's declaration is an early end, which
--    consultation_end_early records (completion reason early_by_agreement); consultation_end now refuses it with the
--    new outcome early and changes nothing, the mirror of consultation_end_early's not_early at or after that end.
--    At or after the nominal end (with consultation_overrun_seconds 0 the room closes exactly then) it records the
--    normal completion as before.
-- 2. public.consultation_cancel (latest 20261127180000), reconciliation C-2: a scheduled Consultation with a confirmed
--    Booking can no longer be cancelled by a participant once the booked start has passed: the new outcome
--    start_passed, after the existing time_passed (the nominal end), changes nothing; the client keeps Report a
--    problem and staff record the outcome. The instant (Talk Now) path is unchanged.
-- 3. public.consultation_timing (latest 20261125020000_mvp_001_s9_consultation_media), reconciliation C-3: the window
--    of an instant (Talk Now) Consultation closes no later than the start of the attorney's next confirmed Booking
--    starting at or after the Consultation's creation (another Consultation's). The scheduled window is unchanged.
--    Every reader (the start, the room's expiry, the busy intervals of scheduled availability, the open Talk Now of
--    request creation) follows.
-- 4. public.consultation_start (latest 20261125020000), reconciliation C-3: a Talk Now is refused with the existing
--    outcome window_passed when its whole duration from now would overlap a confirmed Booking of the attorney (now
--    plus the duration later than the next Booking's start). The scheduled path is unchanged.
--
-- No relation, column, constraint, index, trigger, policy, type, capability code, seed or default is added or changed.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies; nothing is
-- stored.

-- ---------------------------------------------------------------------------
-- The attorney's End (latest 20261127180000): early.
-- ---------------------------------------------------------------------------

create or replace function public.consultation_end(p_consultation_id uuid)
returns table (outcome text, problem text, ended_at timestamptz)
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
  v_jurisdiction uuid;
  v_now timestamptz;
  v_flow jsonb;
  v_capture text;
  v_problem text;
  v_capture_answer text;
  v_exception uuid;
  v_nominal timestamptz;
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
  perform public.scheduling_lock_attorney(v_profile.id);
  perform public.request_expire_if_due(v_request_id, false);
  perform public.consultation_ready_if_due(p_consultation_id, false);
  select c.* into v_consultation from public.consultations as c where c.id = p_consultation_id;
  select m.* into v_room from public.media_rooms as m where m.consultation_id = p_consultation_id for update;
  select pt.* into v_payment
  from public.payment_transactions as pt
  where pt.consultation_request_id = v_request_id
    and pt.state not in ('failed', 'cancelled', 'authorization_released')
  order by pt.created_at desc, pt.id desc
  limit 1
  for update;
  select r.* into v_request from public.consultation_requests as r where r.id = v_request_id;
  select f.jurisdiction_id into v_jurisdiction from public.referrals as f where f.id = v_request.referral_id;
  if v_consultation.state in ('completed', 'cancelled', 'no_show', 'technical_failure') then
    return query select 'ended'::text, v_consultation.state, null::timestamptz;
    return;
  end if;
  if v_consultation.state is distinct from 'live' then
    return query select 'not_started'::text, v_consultation.state, null::timestamptz;
    return;
  end if;
  -- DEV-001 release 6 staging fixes (reconciliation C-1): before the nominal end the end is early, recorded by
  -- consultation_end_early (the mirror of its not_early).
  v_nominal := public.consultation_nominal_end(p_consultation_id);
  if v_nominal is not null and clock_timestamp() < v_nominal then
    return query select 'early'::text, null::text, null::timestamptz;
    return;
  end if;
  v_now := clock_timestamp();
  if v_payment.id is not null then
    select v.parameters into v_flow from public.policy_versions as v where v.id = v_payment.payment_flow_policy_version_id;
    if not public.payment_flow_parameters_valid(v_flow) then
      return query select 'configuration_unavailable'::text, 'payment_flow_policy_incomplete'::text, null::timestamptz;
      return;
    end if;
    v_capture := v_flow -> v_consultation.request_path ->> 'capture';
  end if;
  -- Ending is protective (it closes media access): it needs no timing configuration and, in a production-class
  -- database, the four-way gate only when the governing flow captures at completion (the end then requests a capture
  -- or surfaces why it cannot). MVP-001 S11 review correction R5: the gate covers every version the payment recorded
  -- (payment_capture_gate_problem, as D3), not only the payment_flow version: the earlier check is kept and widened,
  -- and its refusal is unchanged.
  if v_capture = 'at_consultation_completion' then
    v_problem := coalesce(
      public.media_production_problem(
        v_jurisdiction,
        jsonb_build_array(jsonb_build_object(
          'policy_type_code', 'payment_flow', 'policy_version_id', v_payment.payment_flow_policy_version_id,
          'regulatory_mode_id', v_payment.regulatory_mode_id
        )),
        v_now
      ),
      public.payment_capture_gate_problem(v_payment)
    );
    if v_problem is not null then
      return query select 'configuration_unavailable'::text, v_problem, null::timestamptz;
      return;
    end if;
  end if;
  begin
    update public.consultations as c
    set state = 'completed',
        ended_at = clock_timestamp(),
        outcome_code = 'normal'
    where c.id = p_consultation_id
    returning c.* into v_consultation;
    -- S11: the confirmed Booking is completed with the Consultation (DM section 2.7).
    perform public.consultation_complete_booking(p_consultation_id);
    if v_capture = 'at_consultation_completion' then
      if v_payment.state = 'authorized' then
        v_capture_answer := public.payment_request_capture(v_payment.id);
        if v_capture_answer is distinct from 'capture_requested' then
          raise exception 'the capture could not be requested' using errcode = 'RS901';
        end if;
      else
        -- The configured capture cannot be requested from this state: surfaced for human resolution, never absorbed.
        v_exception := public.payment_open_exception(
          'consultation', p_consultation_id, v_payment.id, 'capture_unavailable_at_completion', 'high',
          jsonb_build_object('payment_state', v_payment.state, 'capture_timing', v_capture, 'consultation_state', 'completed')
        );
      end if;
    end if;
    select pt.* into v_payment from public.payment_transactions as pt where pt.id = v_payment.id;
    perform public.decision_audit(
      v_profile.user_id, 'attorney', 'consultation.completed', 'consultation', p_consultation_id,
      jsonb_build_object('state', 'live'),
      jsonb_build_object(
        'state', 'completed',
        'ended_at', v_consultation.ended_at,
        'outcome_code', 'normal',
        'payment_transaction_id', v_payment.id,
        'payment_state', v_payment.state,
        'capture_timing', v_capture,
        'capture_requested', v_capture_answer is not null,
        'reconciliation_exception_id', v_exception,
        'media_room_id', v_room.id
      ),
      'attorney_completed',
      case when v_payment.id is null then null else jsonb_build_array(
        jsonb_build_object('policy_type_code', 'payment_flow', 'policy_version_id', v_payment.payment_flow_policy_version_id)
      ) end,
      v_jurisdiction
    );
  exception
    when sqlstate 'RS901' then
      return query select 'conflict'::text, null::text, null::timestamptz;
      return;
  end;
  return query select 'completed'::text, null::text, v_consultation.ended_at;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Cancellation (latest 20261127180000): start_passed.
-- ---------------------------------------------------------------------------

create or replace function public.consultation_cancel(p_consultation_id uuid)
returns table (outcome text, problem text, cancelled_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_environment text;
  v_user uuid;
  v_locked uuid;
  v_context record;
  v_profile public.attorney_profiles;
  v_role text;
  v_consultation public.consultations;
  v_before_state text;
  v_booking public.bookings;
  v_room public.media_rooms;
  v_payment public.payment_transactions;
  v_now timestamptz;
  v_code text;
  v_seconds bigint;
  v_exception uuid;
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
  select u.id into v_user
  from public.users as u
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active';
  select x.* into v_context from public.consultation_context(p_consultation_id) as x;
  if v_user is null or v_context.consultation_id is null then
    return query select 'not_found'::text, null::text, null::timestamptz;
    return;
  end if;
  -- The caller's own rows first: another User, an attorney at aal1 and an unknown id answer alike.
  if v_user = v_context.client_user_id then
    select l.user_id into v_locked from public.lock_current_client() as l;
    if v_locked is distinct from v_user then
      return query select 'not_found'::text, null::text, null::timestamptz;
      return;
    end if;
    v_role := 'client';
  elsif v_user = v_context.attorney_user_id then
    v_profile := public.lock_current_attorney_profile(false);
    if v_profile.id is distinct from v_context.attorney_id then
      return query select 'not_found'::text, null::text, null::timestamptz;
      return;
    end if;
    if v_profile.profile_state is distinct from 'approved' then
      return query select 'denied'::text, null::text, null::timestamptz;
      return;
    end if;
    v_role := 'attorney';
  else
    return query select 'not_found'::text, null::text, null::timestamptz;
    return;
  end if;
  perform public.scheduling_lock_attorney(v_context.attorney_id);
  perform public.request_expire_if_due(v_context.consultation_request_id, false);
  select c.* into v_consultation from public.consultations as c where c.id = p_consultation_id for update;
  select b.* into v_booking
  from public.bookings as b
  where b.consultation_id = p_consultation_id
    and b.status = 'confirmed'
  for update;
  select m.* into v_room from public.media_rooms as m where m.consultation_id = p_consultation_id for update;
  v_payment := public.consultation_lock_live_payment(v_context.consultation_request_id);
  if v_consultation.state = 'cancelled' then
    return query select 'already_cancelled'::text, v_consultation.outcome_code, null::timestamptz;
    return;
  end if;
  if v_consultation.state in ('completed', 'no_show', 'technical_failure') then
    return query select 'ended'::text, v_consultation.state, null::timestamptz;
    return;
  end if;
  if v_consultation.state = 'live' then
    return query select 'in_progress'::text, null::text, null::timestamptz;
    return;
  end if;
  -- MVP-001 S11 review correction R2 (fail-closed): at or after the Consultation's nominal end (the booked slot's end;
  -- an instant Consultation's creation plus its duration) a cancellation would turn an unattended Consultation (PM rows
  -- 14 to 16) into a cancellation (rows 11 to 13): it is refused and the outcome stays with staff.
  if clock_timestamp() >= public.consultation_nominal_end(p_consultation_id) then
    return query select 'time_passed'::text, null::text, null::timestamptz;
    return;
  end if;
  -- DEV-001 release 6 staging fixes (reconciliation C-2): a scheduled Consultation is not cancelled by a participant
  -- from its booked start.
  if v_consultation.request_path = 'scheduled'
     and v_booking.id is not null
     and clock_timestamp() >= v_booking.starts_at then
    return query select 'start_passed'::text, null::text, null::timestamptz;
    return;
  end if;
  v_before_state := v_consultation.state;
  v_now := clock_timestamp();
  v_code := case v_role when 'client' then 'client_cancelled' else 'attorney_cancelled' end;
  update public.consultations as c
  set state = 'cancelled',
      ended_at = v_now,
      outcome_code = v_code
  where c.id = p_consultation_id
  returning c.* into v_consultation;
  if v_booking.id is not null then
    -- The slot is free again: S4 counts only confirmed Bookings.
    update public.bookings as b
    set status = 'cancelled',
        cancelled_at = v_now
    where b.id = v_booking.id;
    v_seconds := floor(extract(epoch from (v_booking.starts_at - v_now)))::bigint;
  end if;
  if v_payment.id is not null then
    -- PM rows 11 to 13 are policy-gated: nothing is released, refunded or captured here. One review item for a human.
    v_exception := public.payment_open_exception(
      'consultation', p_consultation_id, v_payment.id, 'cancellation_payment_review', 'high',
      jsonb_build_object(
        'payment_matrix_rows', case v_role when 'client' then jsonb_build_array(11, 12) else jsonb_build_array(13) end,
        'cancelled_by', v_role,
        'outcome_code', v_code,
        'consultation_state_before', v_before_state,
        'request_path', v_consultation.request_path,
        'seconds_before_scheduled_start', v_seconds,
        'payment_state', v_payment.state,
        'cancellation_policy_version_id', v_payment.cancellation_policy_version_id,
        'refund_policy_version_id', v_payment.refund_policy_version_id
      )
    );
  end if;
  perform public.decision_audit(
    v_user, v_role, 'consultation.cancelled', 'consultation', p_consultation_id,
    jsonb_build_object('state', v_before_state),
    jsonb_build_object(
      'state', 'cancelled',
      'outcome_code', v_code,
      'ended_at', v_consultation.ended_at,
      'booking_id', v_booking.id,
      'seconds_before_scheduled_start', v_seconds,
      'media_room_id', v_room.id,
      'payment_transaction_id', v_payment.id,
      'payment_state', v_payment.state,
      'reconciliation_exception_id', v_exception
    ),
    v_code,
    public.consultation_unwind_policy_references(v_payment),
    v_context.jurisdiction_id
  );
  return query select 'cancelled'::text, null::text, v_consultation.ended_at;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The Consultation window (latest 20261125020000): a Talk Now closes at the next Booking.
-- ---------------------------------------------------------------------------

create or replace function public.consultation_timing(p_consultation_id uuid, p_as_of timestamptz)
returns table (outcome text, policy_version_id uuid, opens_at timestamptz, closes_at timestamptz)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_context record;
  v_policy record;
  v_window record;
  v_next_booking timestamptz;
begin
  select x.* into v_context from public.consultation_context(p_consultation_id) as x;
  if v_context.consultation_id is null then
    return query select 'not_found'::text, null::uuid, null::timestamptz, null::timestamptz;
    return;
  end if;
  select p.* into v_policy from public.consultation_timing_policy(v_context.jurisdiction_id, p_as_of) as p;
  if v_policy.outcome is distinct from 'selected' then
    return query select v_policy.outcome, v_policy.policy_version_id, null::timestamptz, null::timestamptz;
    return;
  end if;
  select w.* into v_window
  from public.consultation_window(
    v_context.request_path, v_context.created_at, v_context.started_at, v_context.duration_minutes,
    v_context.slot_start_at, v_context.slot_end_at, v_policy.join_window_seconds, v_policy.overrun_seconds
  ) as w;
  if v_window.opens_at is null or v_window.closes_at is null then
    return query select 'window_unavailable'::text, v_policy.policy_version_id, null::timestamptz, null::timestamptz;
    return;
  end if;
  -- DEV-001 release 6 staging fixes (reconciliation C-3): a Talk Now window closes no later than the attorney's next
  -- confirmed Booking.
  if v_context.request_path = 'instant' then
    select min(b.starts_at) into v_next_booking
    from public.bookings as b
    where b.attorney_id = v_context.attorney_id
      and b.status = 'confirmed'
      and b.consultation_id is distinct from p_consultation_id
      and b.starts_at >= v_context.created_at;
  end if;
  return query select 'selected'::text, v_policy.policy_version_id, v_window.opens_at,
    least(v_window.closes_at, coalesce(v_next_booking, 'infinity'::timestamptz));
end;
$function$;

-- ---------------------------------------------------------------------------
-- The start (latest 20261125020000): a Talk Now never runs into a Booking.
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
  v_jurisdiction uuid;
  v_now timestamptz;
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
  v_capture_answer text;
  v_engagement_id uuid;
  v_outcome text;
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
  select f.jurisdiction_id into v_jurisdiction from public.referrals as f where f.id = v_request.referral_id;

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
  -- 2. The timing configuration; 3. the permitted window.
  v_now := clock_timestamp();
  select t.* into v_timing from public.consultation_timing(p_consultation_id, v_now) as t;
  if v_timing.outcome is distinct from 'selected' then
    return query select 'configuration_unavailable'::text,
      case
        when v_timing.outcome like 'environment_%' then v_timing.outcome
        else 'timing_' || coalesce(v_timing.outcome, 'no_applicable_policy')
      end,
      null::timestamptz;
    return;
  end if;
  v_problem := public.media_production_problem(
    v_jurisdiction,
    jsonb_build_array(jsonb_build_object(
      'policy_type_code', 'scheduling', 'policy_version_id', v_timing.policy_version_id, 'regulatory_mode_id', null
    )),
    v_now
  );
  if v_problem is not null then
    return query select 'configuration_unavailable'::text, v_problem, null::timestamptz;
    return;
  end if;
  if v_now < v_timing.opens_at then
    return query select 'not_open_yet'::text, null::text, null::timestamptz;
    return;
  end if;
  if v_now >= v_timing.closes_at then
    return query select 'window_passed'::text, null::text, null::timestamptz;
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
          && tstzrange(v_now, v_now + make_interval(mins => v_request.requested_duration_minutes), '[)')
  ) then
    return query select 'window_passed'::text, 'booking_next'::text, null::timestamptz;
    return;
  end if;
  -- 4. The payment flow (the live attempt's recorded version, TA section 63) and the engagement version.
  if v_payment.id is null then
    return query select 'payment_not_ready'::text, coalesce(v_latest_state, 'no_payment'), null::timestamptz;
    return;
  end if;
  select v.parameters into v_flow from public.policy_versions as v where v.id = v_payment.payment_flow_policy_version_id;
  if not public.payment_flow_parameters_valid(v_flow) then
    return query select 'configuration_unavailable'::text, 'payment_flow_policy_incomplete'::text, null::timestamptz;
    return;
  end if;
  v_capture := v_flow -> v_consultation.request_path ->> 'capture';
  if v_consultation.engagement_policy_version_id is not null then
    v_engagement := public.decision_engagement_parameters(v_consultation.engagement_policy_version_id);
    if v_engagement is null then
      return query select 'configuration_unavailable'::text, 'engagement_policy_incomplete'::text, null::timestamptz;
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
    v_now
  );
  if v_problem is not null then
    return query select 'configuration_unavailable'::text, v_problem, null::timestamptz;
    return;
  end if;
  -- 6. Not already in another Consultation (MB sections 32-33).
  if exists (
    select 1
    from public.consultations as c
    where c.attorney_id = v_profile.id
      and c.state = 'live'
      and c.id <> p_consultation_id
  ) then
    return query select 'attorney_in_consultation'::text, null::text, null::timestamptz;
    return;
  end if;
  -- 7. Payment readiness per the configured capture moment.
  if not (
    (v_capture in ('at_authorization', 'at_attorney_acceptance') and v_payment.state = 'captured')
    or (v_capture in ('at_consultation_start', 'at_consultation_completion') and v_payment.state = 'authorized')
  ) then
    return query select 'payment_not_ready'::text, v_payment.state, null::timestamptz;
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

  begin
    -- 8. The decision-point Eligibility Evaluation, persisted (PM INV-12).
    select d.evaluation_id, d.result into v_evaluation, v_result
    from public.eligibility_record_decision_point(v_profile.id, v_jurisdiction, null, v_now) as d;
    if v_evaluation is null then
      raise exception 'eligibility unavailable' using errcode = 'RS902';
    end if;
    if v_result = 'eligible' and v_area is not null then
      select d.evaluation_id, d.result into v_area_evaluation, v_result
      from public.eligibility_record_decision_point(v_profile.id, v_jurisdiction, v_area, v_now) as d;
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
        v_profile.user_id, 'attorney', 'consultation.start_refused', 'consultation', p_consultation_id,
        jsonb_build_object('state', v_consultation.state),
        jsonb_build_object(
          'state', v_consultation.state,
          'eligibility_evaluation_id', v_evaluation,
          'eligibility_result', v_result
        ),
        'attorney_not_eligible', v_policy_references, v_jurisdiction
      );
      v_outcome := 'not_eligible';
    else
      update public.consultations as c
      set state = 'live',
          started_at = clock_timestamp()
      where c.id = p_consultation_id
      returning c.* into v_consultation;
      if v_capture = 'at_consultation_start' then
        v_capture_answer := public.payment_request_capture(v_payment.id);
        if v_capture_answer is distinct from 'capture_requested' then
          raise exception 'the capture could not be requested' using errcode = 'RS901';
        end if;
      end if;
      -- Only an Engagement whose governing version takes effect at the start is recorded here, effective at the start
      -- instant; an Engagement due at an earlier moment (at_request, at_attorney_acceptance, at_payment_capture) is
      -- never backfilled at the start with a past effective time.
      if v_engagement ->> 'engagement_effective' = 'at_consultation_start' then
        v_engagement_id := public.decision_record_engagement_if_due(
          v_consultation, v_engagement, v_request, null, v_jurisdiction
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
          'eligibility_evaluation_id', v_evaluation,
          'payment_transaction_id', v_payment.id,
          'payment_state', v_payment.state,
          'capture_timing', v_capture,
          'capture_requested', v_capture_answer is not null,
          'engagement_id', v_engagement_id,
          'engagement_effective', v_engagement ->> 'engagement_effective',
          'media_room_id', v_room.id
        ),
        'attorney_started', v_policy_references, v_jurisdiction
      );
      v_outcome := 'started';
    end if;
  exception
    when sqlstate 'RS901' then
      return query select 'conflict'::text, null::text, null::timestamptz;
      return;
    when sqlstate 'RS902' then
      return query select 'eligibility_unavailable'::text, null::text, null::timestamptz;
      return;
  end;
  return query select
    v_outcome,
    case when v_outcome = 'not_eligible' then v_result end,
    case when v_outcome = 'started' then v_consultation.started_at end;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Comments.
-- ---------------------------------------------------------------------------

comment on function public.consultation_end(uuid) is
  'MVP-001 S9, replaced forward by S11: the attorney declares normal completion of one of their own live Consultations at or after its nominal end (DEV-001 release 6 staging fixes: before it, early, the end being consultation_end_early''s) (completed, completion reason normal, PM row 20); its confirmed Booking is completed; the production gate only when the flow captures at completion; the configured capture at completion; the Media Room closes; audited. Outcomes: completed, invalid, denied, not_found, not_started, ended, early, configuration_unavailable, conflict.';
comment on function public.consultation_cancel(uuid) is
  'MVP-001 S11: the Consultation''s own client (any aal) or attorney (approved, aal2) cancels it while created, scheduled or ready and before its nominal end (R2) and, scheduled with a confirmed Booking, before the booked start (DEV-001 release 6 staging fixes) (cancelled, client_cancelled | attorney_cancelled, PM rows 11 to 13): the confirmed Booking is cancelled, the Media Room closes, the payment is not moved and a live attempt opens one high cancellation_payment_review exception; audited. Outcomes: cancelled, invalid, denied, not_found, already_cancelled, ended, in_progress, time_passed, start_passed, configuration_unavailable.';
comment on function public.consultation_timing(uuid, timestamptz) is
  'MVP-001 S9 (internal): the governing scheduling version and the permitted window of a Consultation at an instant (DEV-001 release 6 staging fixes: a Talk Now window closes no later than the attorney''s next confirmed Booking), or the configuration''s refusal.';
comment on function public.consultation_start(uuid) is
  'MVP-001 S9: the attorney starts one of their own ready Consultations inside its window (DEV-001 release 6 staging fixes: a Talk Now only when its whole duration from now overlaps no confirmed Booking of the attorney) after the configuration, production gate, busy, payment readiness and fresh persisted eligibility checks; live with started_at, the configured capture, an Engagement only when it takes effect at_consultation_start and the room expiry update; audited. Outcomes: started, invalid, denied, not_found, ended, already_started, not_ready, configuration_unavailable, not_open_yet, window_passed, attorney_in_consultation, payment_not_ready, not_eligible, eligibility_unavailable, conflict.';
