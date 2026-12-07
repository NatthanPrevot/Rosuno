-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, phase P2 (consultation timing, joining and ending), step 3: the participants' joining commands, the
-- Talk Now cancellation rule and the one-open-Talk-Now rule for a Talk Now that could not go ahead. GMP v1.1 section
-- 7.1, capability E, grant DEV-001. No policy value is introduced.
--
-- Caller resolution (every command): the client by lock_current_client() at any assurance; the attorney by
-- lock_current_attorney_profile(false), approved, at aal2. Another person's Consultation, an unknown id, a malformed id
-- and an attorney at aal1 all answer not_found. Every command evaluates the Consultation first (the advance of
-- 20261222020000) and audits its own fact. A Consultation without a reference row is unchanged (legacy).
--
-- Added commands (security definer, the pinned search_path pg_catalog, pg_temp, lock_timeout 3s, executable by
-- authenticated only):
-- 1. public.consultation_join(p_consultation_id) -> (outcome, state, problem): opens or reopens the caller's presence
--    span, then advances. Outcomes: present (before S), waiting (the start is pending), started (this join started the
--    paid time), live, not_open_yet, ended, join_closed (the client after the first-join cutoff), legacy, not_found,
--    denied, configuration_unavailable.
-- 2. public.consultation_presence_tick(p_consultation_id) -> (outcome, state, changed): extends the open span (no open
--    span: not_joined), then advances. Outcomes: ok, not_joined, ended, not_found.
-- 3. public.consultation_report_absence(p_consultation_id) -> outcome: the client's +5 report (scheduled, from S + REP,
--    before P, the attorney not confirmed, the opportunity open), once. Outcomes: recorded, already_recorded,
--    too_early, attorney_present, not_applicable, not_found.
-- 4. public.consultation_client_start(p_consultation_id) -> (outcome, problem, started_at): the client starts late
--    (S + AUTO <= now <= R, the client connected, the attorney confirmed). Outcomes: started, too_early,
--    attorney_not_present, no_full_fit (the opportunity ends), opportunity_ended, already_started, not_applicable,
--    not_found, and every consultation_apply_start outcome.
-- 5. public.consultation_stop_waiting(p_consultation_id) -> outcome: the client stops waiting (scheduled, from
--    S + AUTO, before P, the opportunity open): the opportunity ends and the review case opens at once. Outcomes:
--    stopped, too_early, already_ended, already_started, not_applicable, not_found.
-- 6. public.consultation_record_recovery_choice(p_consultation_id, p_choice) -> outcome: the client's choice after the
--    opportunity ended (new_time, another_attorney, refund_review), recorded once (a refund review may follow another
--    choice once). A refund review (payment captured or authorized only) opens one medium refund_review_request
--    (financial; evidence: the choice and the payment state; no amount, no entitlement, spec A-5). Outcomes: recorded,
--    already_recorded, not_applicable, not_found.
--
-- Added internal function (security invoker, executable by no API role):
-- 7. public.consultation_caller(p_consultation_id): the caller's role and user with their own rows locked first.
--
-- Replaced forward (create or replace; the same signatures, results, languages, volatilities, security modes,
-- search_paths, owners and privileges; each body copied from its latest definition with only the marked changes):
-- 8. public.consultation_cancel (latest 20261220130000): the client of a reference-model Talk Now is refused with the
--    new outcome talk_now_joining while it is not terminal (spec 2.9, A-6); the attorney's cancellation and every legacy
--    path are unchanged.
-- 9. public.request_create (latest 20261221050000): a live reference-model Talk Now whose session is over no longer
--    counts as the client's open Talk Now (one that could not go ahead already does not: its window has closed).
--
-- The CS 11 consultation_conflict interval needs no change here: scheduling_slot_problem and
-- scheduling_offered_windows read P4's protected intervals, which carry the reference spans since 20261222020000.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies and revoke the
-- commands; the facts recorded stay.

-- ---------------------------------------------------------------------------
-- The caller (internal).
-- ---------------------------------------------------------------------------

create function public.consultation_caller(p_consultation_id uuid)
returns table (
  outcome text,
  role text,
  user_id uuid,
  attorney_id uuid,
  consultation_request_id uuid,
  jurisdiction_id uuid
)
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_user uuid;
  v_locked uuid;
  v_context record;
  v_profile public.attorney_profiles;
begin
  if p_consultation_id is null then
    return query select 'not_found'::text, null::text, null::uuid, null::uuid, null::uuid, null::uuid;
    return;
  end if;
  select u.id into v_user
  from public.users as u
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active';
  select x.* into v_context from public.consultation_context(p_consultation_id) as x;
  if v_user is null or v_context.consultation_id is null then
    return query select 'not_found'::text, null::text, null::uuid, null::uuid, null::uuid, null::uuid;
    return;
  end if;
  if v_user = v_context.client_user_id then
    select l.user_id into v_locked from public.lock_current_client() as l;
    if v_locked is distinct from v_user then
      return query select 'not_found'::text, null::text, null::uuid, null::uuid, null::uuid, null::uuid;
      return;
    end if;
    return query select 'ok'::text, 'client'::text, v_user, v_context.attorney_id, v_context.consultation_request_id,
      v_context.jurisdiction_id;
    return;
  end if;
  if v_user = v_context.attorney_user_id then
    v_profile := public.lock_current_attorney_profile(false);
    if v_profile.id is distinct from v_context.attorney_id or public.current_session_aal2() is not true then
      return query select 'not_found'::text, null::text, null::uuid, null::uuid, null::uuid, null::uuid;
      return;
    end if;
    if v_profile.profile_state is distinct from 'approved' then
      return query select 'denied'::text, 'attorney'::text, v_user, v_context.attorney_id,
        v_context.consultation_request_id, v_context.jurisdiction_id;
      return;
    end if;
    return query select 'ok'::text, 'attorney'::text, v_user, v_context.attorney_id, v_context.consultation_request_id,
      v_context.jurisdiction_id;
    return;
  end if;
  return query select 'not_found'::text, null::text, null::uuid, null::uuid, null::uuid, null::uuid;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Joining and presence.
-- ---------------------------------------------------------------------------

create function public.consultation_join(p_consultation_id uuid)
returns table (outcome text, state text, problem text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_caller record;
  v_now timestamptz;
  v_before text;
  v_c public.consultations;
  v_t public.consultation_timings;
  v_timing record;
begin
  if public.rosuno_environment_status() <> 'ok' then
    return query select 'configuration_unavailable'::text, null::text, public.rosuno_environment_status();
    return;
  end if;
  select x.* into v_caller from public.consultation_caller(p_consultation_id) as x;
  if v_caller.outcome = 'denied' then
    return query select 'denied'::text, null::text, null::text;
    return;
  end if;
  if v_caller.outcome is distinct from 'ok' then
    return query select 'not_found'::text, null::text, null::text;
    return;
  end if;
  perform public.scheduling_lock_attorney(v_caller.attorney_id);
  perform public.consultation_ready_if_due(p_consultation_id, false);
  select c.* into v_c from public.consultations as c where c.id = p_consultation_id;
  select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id;
  if v_t.consultation_id is null then
    if v_c.state in ('created', 'scheduled') then
      return query select 'not_open_yet'::text, v_c.state, null::text;
    else
      return query select 'legacy'::text, v_c.state, null::text;
    end if;
    return;
  end if;
  v_before := v_c.state;
  if v_c.state in ('completed', 'cancelled', 'no_show', 'technical_failure') or v_t.session_ended_at is not null then
    return query select 'ended'::text, v_c.state, null::text;
    return;
  end if;
  v_now := clock_timestamp();
  select t.* into v_timing from public.consultation_timing(p_consultation_id, v_now) as t;
  if v_now < v_timing.opens_at then
    return query select 'not_open_yet'::text, v_c.state, null::text;
    return;
  end if;
  perform public.consultation_presence_touch(p_consultation_id, v_caller.role, v_now, true);
  perform public.consultation_timing_advance(p_consultation_id, v_now, v_caller.user_id, v_caller.role, 'join');
  select c.* into v_c from public.consultations as c where c.id = p_consultation_id;
  select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id;
  perform public.decision_audit(
    v_caller.user_id, v_caller.role, 'consultation.joined', 'consultation', p_consultation_id,
    null, jsonb_build_object('participant_role', v_caller.role, 'joined_at', v_now, 'state', v_c.state),
    'participant_joined', null, v_caller.jurisdiction_id
  );
  if v_c.state in ('completed', 'cancelled', 'no_show', 'technical_failure') or v_t.session_ended_at is not null then
    return query select 'ended'::text, v_c.state, null::text;
  elsif v_c.state = 'live' and v_caller.role = 'client' and v_t.client_first_joined_at is null
        and v_now >= v_t.first_join_cutoff_at then
    return query select 'join_closed'::text, v_c.state, null::text;
  elsif v_c.state = 'live' and v_before = 'ready' then
    return query select 'started'::text, v_c.state, null::text;
  elsif v_c.state = 'live' then
    return query select 'live'::text, v_c.state, null::text;
  elsif v_t.opportunity_ended_at is not null then
    return query select 'ended'::text, v_c.state, v_t.opportunity_end_reason;
  elsif v_t.request_path = 'scheduled' and v_now < v_t.scheduled_start_at then
    return query select 'present'::text, v_c.state, null::text;
  else
    return query select 'waiting'::text, v_c.state, null::text;
  end if;
end;
$function$;

create function public.consultation_presence_tick(p_consultation_id uuid)
returns table (outcome text, state text, changed boolean)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_caller record;
  v_now timestamptz;
  v_touch text;
  v_answer text;
  v_c public.consultations;
  v_t public.consultation_timings;
begin
  select x.* into v_caller from public.consultation_caller(p_consultation_id) as x;
  if v_caller.outcome is distinct from 'ok' then
    return query select 'not_found'::text, null::text, false;
    return;
  end if;
  select c.* into v_c from public.consultations as c where c.id = p_consultation_id;
  if not exists (select 1 from public.consultation_timings as t where t.consultation_id = p_consultation_id) then
    return query select 'not_joined'::text, v_c.state, false;
    return;
  end if;
  perform public.scheduling_lock_attorney(v_caller.attorney_id);
  v_now := clock_timestamp();
  select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id;
  if v_c.state in ('completed', 'cancelled', 'no_show', 'technical_failure') or v_t.session_ended_at is not null then
    return query select 'ended'::text, v_c.state, false;
    return;
  end if;
  v_touch := public.consultation_presence_touch(p_consultation_id, v_caller.role, v_now, false);
  if v_touch = 'not_joined' then
    return query select 'not_joined'::text, v_c.state, false;
    return;
  end if;
  v_answer := public.consultation_timing_advance(p_consultation_id, v_now, v_caller.user_id, v_caller.role, 'tick');
  select c.* into v_c from public.consultations as c where c.id = p_consultation_id;
  select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id;
  if v_c.state in ('completed', 'cancelled', 'no_show', 'technical_failure') or v_t.session_ended_at is not null then
    return query select 'ended'::text, v_c.state, true;
    return;
  end if;
  return query select 'ok'::text, v_c.state, v_answer = 'advanced';
end;
$function$;

-- ---------------------------------------------------------------------------
-- The client's waiting-room commands.
-- ---------------------------------------------------------------------------

create function public.consultation_report_absence(p_consultation_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_caller record;
  v_now timestamptz;
  v_c public.consultations;
  v_t public.consultation_timings;
begin
  select x.* into v_caller from public.consultation_caller(p_consultation_id) as x;
  if v_caller.outcome is distinct from 'ok' or v_caller.role is distinct from 'client' then
    return 'not_found';
  end if;
  if not exists (
    select 1 from public.consultation_timings as t
    where t.consultation_id = p_consultation_id and t.request_path = 'scheduled'
  ) then
    return 'not_applicable';
  end if;
  perform public.scheduling_lock_attorney(v_caller.attorney_id);
  v_now := clock_timestamp();
  perform public.consultation_timing_advance(p_consultation_id, v_now, v_caller.user_id, 'client', 'command');
  select c.* into v_c from public.consultations as c where c.id = p_consultation_id for update;
  select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id for update;
  if v_t.absence_reported_at is not null then
    return 'already_recorded';
  end if;
  if v_c.state is distinct from 'ready' or v_t.paid_start_at is not null or v_t.opportunity_ended_at is not null then
    return 'not_applicable';
  end if;
  if v_now < v_t.scheduled_start_at + make_interval(secs => v_t.absence_report_seconds) then
    return 'too_early';
  end if;
  if public.consultation_party_presence(p_consultation_id, 'attorney', v_now) = 'confirmed' then
    return 'attorney_present';
  end if;
  update public.consultation_timings as t set absence_reported_at = v_now where t.consultation_id = p_consultation_id;
  perform public.decision_audit(
    v_caller.user_id, 'client', 'consultation.absence_reported', 'consultation', p_consultation_id,
    null,
    jsonb_build_object('absence_reported_at', v_now, 'provisional', true,
      'reconciliation_exception_id', v_t.review_exception_id),
    'attorney_not_joined', null, v_caller.jurisdiction_id
  );
  return 'recorded';
end;
$function$;

create function public.consultation_client_start(p_consultation_id uuid)
returns table (outcome text, problem text, started_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_caller record;
  v_now timestamptz;
  v_c public.consultations;
  v_t public.consultation_timings;
  v_start record;
begin
  if public.rosuno_environment_status() <> 'ok' then
    return query select 'configuration_unavailable'::text, public.rosuno_environment_status(), null::timestamptz;
    return;
  end if;
  select x.* into v_caller from public.consultation_caller(p_consultation_id) as x;
  if v_caller.outcome is distinct from 'ok' or v_caller.role is distinct from 'client' then
    return query select 'not_found'::text, null::text, null::timestamptz;
    return;
  end if;
  if not exists (
    select 1 from public.consultation_timings as t
    where t.consultation_id = p_consultation_id and t.request_path = 'scheduled'
  ) then
    return query select 'not_applicable'::text, null::text, null::timestamptz;
    return;
  end if;
  perform public.scheduling_lock_attorney(v_caller.attorney_id);
  v_now := clock_timestamp();
  -- The call itself is the client's presence.
  perform public.consultation_presence_touch(p_consultation_id, 'client', v_now, true);
  perform public.consultation_timing_advance(p_consultation_id, v_now, v_caller.user_id, 'client', 'command');
  perform public.request_expire_if_due(v_caller.consultation_request_id, false);
  select c.* into v_c from public.consultations as c where c.id = p_consultation_id for update;
  perform public.consultation_lock_booking(p_consultation_id);
  perform 1 from public.media_rooms as m where m.consultation_id = p_consultation_id for update;
  perform public.consultation_lock_live_payment(v_caller.consultation_request_id);
  select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id for update;
  if v_c.state = 'live' then
    return query select 'already_started'::text, null::text, v_c.started_at;
    return;
  end if;
  if v_c.state in ('completed', 'cancelled', 'no_show', 'technical_failure') then
    return query select 'opportunity_ended'::text, v_c.state, null::timestamptz;
    return;
  end if;
  if v_t.opportunity_ended_at is not null then
    return query select
      case when v_t.opportunity_end_reason = 'no_full_fit' then 'no_full_fit' else 'opportunity_ended' end,
      v_t.opportunity_end_reason, null::timestamptz;
    return;
  end if;
  if v_now < v_t.scheduled_start_at + make_interval(secs => v_t.auto_start_seconds) then
    return query select 'too_early'::text, null::text, null::timestamptz;
    return;
  end if;
  if v_now > v_t.latest_full_start_at then
    update public.consultation_timings as t
    set opportunity_ended_at = t.latest_full_start_at, opportunity_end_reason = 'no_full_fit'
    where t.consultation_id = p_consultation_id;
    perform public.decision_audit(
      null, 'system', 'consultation.opportunity_ended', 'consultation', p_consultation_id, null,
      jsonb_build_object('opportunity_ended_at', v_t.latest_full_start_at, 'reason', 'no_full_fit'), 'no_full_fit',
      null, v_caller.jurisdiction_id
    );
    return query select 'no_full_fit'::text, null::text, null::timestamptz;
    return;
  end if;
  if public.consultation_party_presence(p_consultation_id, 'attorney', v_now) <> 'confirmed' then
    return query select 'attorney_not_present'::text, null::text, null::timestamptz;
    return;
  end if;
  select a.* into v_start
  from public.consultation_apply_start(p_consultation_id, v_now, v_caller.user_id, 'client', 'client_late_start') as a;
  if v_start.outcome = 'not_eligible' then
    update public.consultation_timings as t
    set opportunity_ended_at = v_now, opportunity_end_reason = 'attorney_ineligible'
    where t.consultation_id = p_consultation_id;
    perform public.decision_audit(
      null, 'system', 'consultation.opportunity_ended', 'consultation', p_consultation_id, null,
      jsonb_build_object('opportunity_ended_at', v_now, 'reason', 'attorney_ineligible'), 'attorney_ineligible',
      null, v_caller.jurisdiction_id
    );
    -- The attorney's eligibility is never the client's to see.
    return query select 'opportunity_ended'::text, null::text, null::timestamptz;
    return;
  end if;
  return query select v_start.outcome, v_start.problem, v_start.started_at;
end;
$function$;

create function public.consultation_stop_waiting(p_consultation_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_caller record;
  v_now timestamptz;
  v_c public.consultations;
  v_t public.consultation_timings;
begin
  select x.* into v_caller from public.consultation_caller(p_consultation_id) as x;
  if v_caller.outcome is distinct from 'ok' or v_caller.role is distinct from 'client' then
    return 'not_found';
  end if;
  if not exists (
    select 1 from public.consultation_timings as t
    where t.consultation_id = p_consultation_id and t.request_path = 'scheduled'
  ) then
    return 'not_applicable';
  end if;
  perform public.scheduling_lock_attorney(v_caller.attorney_id);
  v_now := clock_timestamp();
  perform public.consultation_timing_advance(p_consultation_id, v_now, v_caller.user_id, 'client', 'command');
  select c.* into v_c from public.consultations as c where c.id = p_consultation_id for update;
  select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id for update;
  if v_c.state = 'live' or v_t.paid_start_at is not null then
    return 'already_started';
  end if;
  if v_c.state is distinct from 'ready' or v_t.opportunity_ended_at is not null then
    return 'already_ended';
  end if;
  if v_now < v_t.scheduled_start_at + make_interval(secs => v_t.auto_start_seconds) then
    return 'too_early';
  end if;
  update public.consultation_timings as t
  set opportunity_ended_at = v_now, opportunity_end_reason = 'client_stopped_waiting'
  where t.consultation_id = p_consultation_id;
  perform public.decision_audit(
    v_caller.user_id, 'client', 'consultation.opportunity_ended', 'consultation', p_consultation_id, null,
    jsonb_build_object('opportunity_ended_at', v_now, 'reason', 'client_stopped_waiting'), 'client_stopped_waiting',
    null, v_caller.jurisdiction_id
  );
  perform public.consultation_flag_review(p_consultation_id, 'start_not_made', v_now);
  return 'stopped';
end;
$function$;

create function public.consultation_record_recovery_choice(p_consultation_id uuid, p_choice text)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_caller record;
  v_now timestamptz;
  v_c public.consultations;
  v_t public.consultation_timings;
  v_payment public.payment_transactions;
  v_exception uuid;
begin
  select x.* into v_caller from public.consultation_caller(p_consultation_id) as x;
  if v_caller.outcome is distinct from 'ok' or v_caller.role is distinct from 'client' then
    return 'not_found';
  end if;
  if p_choice is null or p_choice not in ('new_time', 'another_attorney', 'refund_review') then
    return 'not_applicable';
  end if;
  if not exists (select 1 from public.consultation_timings as t where t.consultation_id = p_consultation_id) then
    return 'not_applicable';
  end if;
  perform public.scheduling_lock_attorney(v_caller.attorney_id);
  v_now := clock_timestamp();
  perform public.consultation_timing_advance(p_consultation_id, v_now, v_caller.user_id, 'client', 'command');
  select c.* into v_c from public.consultations as c where c.id = p_consultation_id for update;
  perform public.consultation_lock_booking(p_consultation_id);
  perform 1 from public.media_rooms as m where m.consultation_id = p_consultation_id for update;
  v_payment := public.consultation_lock_live_payment(v_caller.consultation_request_id);
  select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id for update;
  if v_t.opportunity_ended_at is null or v_c.state is distinct from 'ready' then
    return 'not_applicable';
  end if;
  if v_t.recovery_choice is not null
     and (p_choice <> 'refund_review' or v_t.refund_review_requested_at is not null) then
    return 'already_recorded';
  end if;
  if p_choice = 'refund_review' then
    if v_payment.id is null or v_payment.state not in ('captured', 'authorized') then
      return 'not_applicable';
    end if;
    -- Recorded only (spec A-5): one finance item, no amount, no entitlement, no outcome decided.
    v_exception := public.payment_open_exception(
      'consultation', p_consultation_id, v_payment.id, 'refund_review_request', 'medium',
      jsonb_build_object(
        'choice', 'refund_review',
        'earlier_choice', v_t.recovery_choice,
        'payment_state', v_payment.state,
        'opportunity_end_reason', v_t.opportunity_end_reason,
        'outcome', 'none_decided'
      )
    );
    update public.consultation_timings as t
    set recovery_choice = 'refund_review',
        recovery_choice_at = case when t.recovery_choice is null then v_now else t.recovery_choice_at end,
        refund_review_requested_at = v_now,
        refund_review_exception_id = v_exception
    where t.consultation_id = p_consultation_id;
  else
    update public.consultation_timings as t
    set recovery_choice = p_choice, recovery_choice_at = v_now
    where t.consultation_id = p_consultation_id;
  end if;
  perform public.decision_audit(
    v_caller.user_id, 'client', 'consultation.recovery_choice_recorded', 'consultation', p_consultation_id,
    jsonb_build_object('recovery_choice', v_t.recovery_choice),
    jsonb_build_object('recovery_choice', p_choice, 'recorded_at', v_now,
      'refund_review_exception_id', v_exception, 'reconciliation_exception_id', v_t.review_exception_id),
    p_choice, null, v_caller.jurisdiction_id
  );
  return 'recorded';
end;
$function$;

-- ---------------------------------------------------------------------------
-- Cancellation (latest 20261220130000): talk_now_joining.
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
  -- DEV-001 release 6 staging fixes (P2, spec 2.9 and A-6): the client does not cancel a reference-model Talk Now
  -- while its attorney can still join (the options panel only); the attorney's cancellation is unchanged.
  if v_role = 'client'
     and v_consultation.request_path = 'instant'
     and exists (select 1 from public.consultation_timings as t where t.consultation_id = p_consultation_id) then
    return query select 'talk_now_joining'::text, null::text, null::timestamptz;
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
-- Request creation (latest 20261221050000): a reference Talk Now whose session is over is not open.
-- ---------------------------------------------------------------------------

create or replace function public.request_create(
  p_referral_id uuid,
  p_path text,
  p_modality text,
  p_duration_minutes integer,
  p_slot_start timestamptz,
  p_client_message text
)
returns table (outcome text, request_id uuid, problem text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_user uuid;
  v_client uuid;
  v_intake uuid;
  v_state text;
  v_referral public.referrals;
  v_path text;
  v_area uuid;
  v_now timestamptz;
  v_refusal text;
  v_problem text;
  v_selection text;
  v_referral_policy uuid;
  v_limit record;
  v_window record;
  v_request uuid;
  v_evaluation uuid;
  v_area_evaluation uuid;
  v_result text;
  v_bookability uuid;
  v_bookability_result text;
  v_slot_end timestamptz;
  v_quote record;
  v_calculated timestamptz;
  v_fee uuid;
  v_hold_outcome text;
  v_hold uuid;
  v_hold_problem text;
  v_final_state text := 'created';
  v_policy_references jsonb;
  v_flow record;
  v_open uuid;
  v_reservation bigint;
  -- DEV-001 release 6 staging fixes (P4, Model S): the deadline at the creation under the at-acceptance flow.
  v_model_s_outcome text;
  v_model_s_deadline timestamptz;
begin
  if p_referral_id is null
     or p_path is null
     or p_path not in ('instant', 'scheduled')
     or p_modality is null
     or p_modality !~ '^[a-z][a-z0-9_]{1,31}$'
     or p_duration_minutes is null
     or p_duration_minutes not between 1 and 1440
     or (p_path = 'scheduled' and p_slot_start is null)
     or (p_path = 'instant' and p_slot_start is not null)
     or (p_client_message is not null and btrim(p_client_message) = '') then
    return query select 'invalid'::text, null::uuid, null::text;
    return;
  end if;
  -- Beyond the technical ceiling (PS-A1), longer than any configurable maximum.
  if p_client_message is not null and char_length(p_client_message) > 20000 then
    return query select 'message_too_long'::text, null::uuid, null::text;
    return;
  end if;
  select l.user_id, l.client_id into v_user, v_client from public.lock_current_client() as l;
  if v_client is null then
    return query select 'not_found'::text, null::uuid, null::text;
    return;
  end if;
  select r.intake_id into v_intake
  from public.referrals as r
  join public.intakes as i on i.id = r.intake_id
  where r.id = p_referral_id
    and i.client_id = v_client;
  if not found then
    return query select 'not_found'::text, null::uuid, null::text;
    return;
  end if;
  perform 1
  from public.intakes as i
  where i.id = v_intake
    and i.client_id = v_client
  for update;
  v_state := public.intake_expire_if_due(v_intake);
  if v_state is null or v_state not in ('submitted', 'active') then
    return query select 'intake_not_ready'::text, null::uuid, null::text;
    return;
  end if;
  select r.* into v_referral
  from public.referrals as r
  where r.id = p_referral_id
  for update;
  if exists (select 1 from public.consultation_requests as q where q.referral_id = p_referral_id) then
    return query select 'already_requested'::text, null::uuid, null::text;
    return;
  end if;
  if v_referral.outcome_code is not null or v_referral.attorney_id is null then
    return query select 'not_available'::text, null::uuid, 'referral_ended'::text;
    return;
  end if;
  -- DEV-001 release 5: no Request (scheduled or Talk Now) in a jurisdiction on the waitlist, restricted or suspended,
  -- read under a share lock on the jurisdiction so that a concurrent lifecycle change either waits for this Request or
  -- is seen here.
  perform 1
  from public.jurisdictions as j
  where j.id = v_referral.jurisdiction_id
  for share;
  if public.jurisdiction_marketplace_closed(v_referral.jurisdiction_id) then
    return query select 'not_available'::text, null::uuid, 'jurisdiction_closed'::text;
    return;
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): no Request (scheduled or Talk Now) for an attorney whose
  -- account has not recorded a verified second factor: the directory never lists one, and the marker is never
  -- cleared, so this refuses only a Referral made otherwise.
  if not exists (
    select 1
    from public.attorney_profiles as p
    join public.users as u on u.id = p.user_id
    where p.id = v_referral.attorney_id
      and u.mfa_enrolled_at is not null
      -- DEV-001 release 6 (pass 18a, owner decision register row 38): nor for one who has not gone live or has paused their listing.
      and public.attorney_marketplace_live(p.id)
  ) then
    return query select 'not_available'::text, null::uuid, 'not_listed'::text;
    return;
  end if;
  v_path := public.request_referral_path(p_referral_id);
  if v_path is distinct from p_path then
    return query select 'invalid'::text, null::uuid, null::text;
    return;
  end if;
  -- DEV-001 release 6 staging fixes (D-B): no Request (scheduled or Talk Now) unless the practice area of the latest
  -- saved version of the Referral's legal matter is one the attorney is approved for in the Referral's jurisdiction
  -- now (booking_matter_matches).
  if not public.booking_matter_matches(v_intake, v_referral.attorney_id, v_referral.jurisdiction_id, clock_timestamp()) then
    return query select 'not_available'::text, null::uuid, 'practice_area_mismatch'::text;
    return;
  end if;
  -- DEV-001 release 6 staging fixes (reconciliation A-A5): one unpaid reservation per client. Another Request of the
  -- client still in the payment step (created, payment_authorized or slot_held, not past its deadline, quote or Hold)
  -- is answered with its id, so the client can continue or withdraw it. The client is locked (lock_current_client).
  select q.id into v_open
  from public.consultation_requests as q
  where q.client_id = v_client
    and q.state in ('created', 'payment_authorized', 'slot_held')
    and not coalesce(public.request_expired_due(q.id), false)
  order by q.created_at desc, q.id desc
  limit 1;
  if v_open is not null then
    return query select 'payment_pending'::text, v_open, null::text;
    return;
  end if;
  -- DEV-001 release 6 staging fixes (reconciliation A-A6, TN-T02): one open Talk Now per client, until its
  -- Consultation is over.
  if p_path = 'instant' then
    select q.id into v_open
    from public.consultation_requests as q
    where q.client_id = v_client
      and q.request_path = 'instant'
      and (
        (q.state in ('created', 'payment_authorized', 'awaiting_attorney')
         and not coalesce(public.request_expired_due(q.id), false))
        or exists (
          select 1
          from public.consultations as c
          where c.consultation_request_id = q.id
            and c.state in ('created', 'ready', 'live')
            and c.ended_at is null
            and (
              -- DEV-001 release 6 staging fixes (P2): a live reference Talk Now still counts until its session is
              -- over (one that could not go ahead stops counting when its window closes).
              (c.started_at is not null
               and not exists (
                 select 1 from public.consultation_timings as x
                 where x.consultation_id = c.id and x.session_ended_at is not null
               ))
              or exists (
                select 1
                from public.consultation_timing(c.id, clock_timestamp()) as t
                where t.outcome = 'selected'
                  and t.closes_at > clock_timestamp()
              )
            )
        )
      )
    order by q.created_at desc, q.id desc
    limit 1;
    if v_open is not null then
      return query select 'talk_now_open'::text, v_open, null::text;
      return;
    end if;
  end if;
  -- DEV-001 release 6 staging fixes (reconciliation B-A2, S1b): no scheduled slot overlapping a confirmed Booking of
  -- the client or an active Hold of one of the client's undecided Requests (touching is allowed).
  if p_path = 'scheduled' and (
    exists (
      select 1
      from public.bookings as b
      join public.consultations as c on c.id = b.consultation_id
      where c.client_id = v_client
        and b.status = 'confirmed'
        and tstzrange(b.starts_at, b.ends_at, '[)')
            && tstzrange(p_slot_start, p_slot_start + make_interval(mins => p_duration_minutes), '[)')
    )
    or exists (
      select 1
      from public.slot_holds as h
      join public.consultation_requests as q on q.id = h.consultation_request_id
      where q.client_id = v_client
        and q.state in ('created', 'payment_authorized', 'slot_held', 'awaiting_attorney')
        and h.released_at is null
        and h.expires_at > clock_timestamp()
        and tstzrange(h.slot_start_at, h.slot_end_at, '[)')
            && tstzrange(p_slot_start, p_slot_start + make_interval(mins => p_duration_minutes), '[)')
    )
  ) then
    return query select 'not_available'::text, null::uuid, 'client_overlap'::text;
    return;
  end if;
  select case
    when p.client_filter_context ->> 'practice_area_id'
         ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then (p.client_filter_context ->> 'practice_area_id')::uuid
  end
  into v_area
  from public.referral_presentations as p
  where p.referral_id = p_referral_id
    and p.attorney_id = v_referral.attorney_id
  limit 1;
  -- The attorney's scheduling lock before any Request or Hold row (S4 lock order).
  perform public.scheduling_lock_attorney(v_referral.attorney_id);
  begin
    v_now := clock_timestamp();

    -- 1. The referral policy of the Referral's jurisdiction.
    select s.outcome, s.policy_version_id
    into v_selection, v_referral_policy
    from public.policy_select_version('referral', v_referral.jurisdiction_id, null, v_now) as s;
    if v_selection is distinct from 'selected' or v_referral_policy is null then
      v_refusal := 'policy_unavailable';
      raise exception 'request refused' using errcode = 'RS601';
    end if;

    -- 1a. The message limit of that referral policy (PS-A3 section 3.3), only when a message is given.
    if p_client_message is not null then
      select l.outcome, l.maximum_characters
      into v_limit
      from public.request_message_limit(v_referral_policy) as l;
      if v_limit.outcome = 'absent' then
        v_refusal := 'message_not_permitted';
        raise exception 'request refused' using errcode = 'RS601';
      end if;
      if v_limit.outcome is distinct from 'set' then
        v_refusal := 'policy_unavailable';
        raise exception 'request refused' using errcode = 'RS601';
      end if;
      if char_length(p_client_message) > v_limit.maximum_characters then
        v_refusal := 'message_too_long';
        raise exception 'request refused' using errcode = 'RS601';
      end if;
    end if;

    -- 2. The response window for the path.
    select w.outcome, w.policy_version_id, w.window_seconds
    into v_window
    from public.request_response_window(v_referral.jurisdiction_id, p_path, v_now) as w;
    if v_window.outcome is distinct from 'selected' then
      v_refusal := 'policy_unavailable';
      raise exception 'request refused' using errcode = 'RS601';
    end if;

    -- 2a. DEV-001 release 6 staging fixes (reconciliation A-A1, A-A2): the payment flow, read once; when it
    -- authorizes before the attorney decision and the path's reservation key is set, the unpaid Request (and so its
    -- Hold) is kept for the reservation, not the response window, which starts when the payment is confirmed.
    select f.* into v_flow
    from public.payment_flow_for_path(v_referral.jurisdiction_id, p_path, v_now) as f;
    if v_flow.outcome = 'selected' and v_flow.authorization_timing = 'before_attorney_decision' then
      v_reservation := public.scheduling_optional_parameter(
        v_referral.jurisdiction_id, p_path || '_payment_reservation_seconds', v_now
      );
    end if;

    -- 2b. DEV-001 release 6 staging fixes (P4, Model S): a scheduled Request authorized at the attorney's acceptance
    -- reaches the attorney now: with the response-hours model on and the start offered, its deadline is D now (never
    -- beyond the window), and the Hold's expiry follows it (scheduling_acquire_hold's earliest-of). A start not offered
    -- is refused at step 5 (scheduling_slot_problem).
    if p_path = 'scheduled'
       and v_flow.outcome = 'selected'
       and v_flow.authorization_timing = 'at_attorney_acceptance' then
      select m.outcome, m.deadline into v_model_s_outcome, v_model_s_deadline
      from public.scheduling_model_s(v_referral.attorney_id, v_referral.jurisdiction_id, v_now, p_slot_start, null) as m;
    end if;

    -- 3. The Request, with its duration and the client's message as given.
    insert into public.consultation_requests (
      intake_id, client_id, selected_attorney_id, referral_id, request_path,
      referral_policy_version_id, requested_modality, requested_duration_minutes, client_message,
      state, response_deadline_at
    ) values (
      v_intake, v_client, v_referral.attorney_id, p_referral_id, p_path,
      v_referral_policy, p_modality, p_duration_minutes, p_client_message,
      'created',
      -- DEV-001 release 6 staging fixes (P4, Model S): D when offered (2b).
      case
        when v_model_s_outcome = 'offered' then least(
          clock_timestamp() + make_interval(secs => coalesce(v_reservation, v_window.window_seconds)),
          v_model_s_deadline
        )
        else clock_timestamp() + make_interval(secs => coalesce(v_reservation, v_window.window_seconds))
      end
    )
    returning id into v_request;

    -- 4. Fresh eligibility (jurisdiction context, and the filtered practice-area context).
    select d.evaluation_id, d.result
    into v_evaluation, v_result
    from public.eligibility_record_decision_point(
      v_referral.attorney_id, v_referral.jurisdiction_id, null, v_now
    ) as d;
    if v_result is distinct from 'eligible' then
      v_refusal := 'not_available';
      v_problem := 'not_eligible';
      raise exception 'request refused' using errcode = 'RS601';
    end if;
    if v_area is not null then
      select d.evaluation_id, d.result
      into v_area_evaluation, v_result
      from public.eligibility_record_decision_point(
        v_referral.attorney_id, v_referral.jurisdiction_id, v_area, v_now
      ) as d;
      if v_result is distinct from 'eligible' then
        v_refusal := 'not_available';
        v_problem := 'not_eligible';
        raise exception 'request refused' using errcode = 'RS601';
      end if;
      v_evaluation := v_area_evaluation;
    end if;

    -- 5. Fresh Bookability for the Request.
    if p_path = 'scheduled' then
      v_slot_end := p_slot_start + make_interval(mins => p_duration_minutes);
    end if;
    select b.result, b.evaluation_id
    into v_bookability_result, v_bookability
    from public.scheduling_evaluate_bookability(
      v_referral.attorney_id, v_evaluation, 'consultation_request', v_request,
      p_modality, p_slot_start, v_slot_end
    ) as b;
    if v_bookability_result is distinct from 'bookable' then
      v_refusal := 'not_available';
      select f ->> 'reason' into v_problem
      from public.bookability_evaluations as e
      cross join lateral jsonb_array_elements(e.constraint_results) with ordinality as x(f, n)
      where e.id = v_bookability
        and (f ->> 'passed') is distinct from 'true'
      order by x.n
      limit 1;
      v_problem := coalesce(v_problem, 'not_bookable');
      raise exception 'request refused' using errcode = 'RS601';
    end if;

    -- 6. The quote from the attorney's current offer and the Fee Calculation.
    select q.* into v_quote
    from public.pricing_quote(
      v_referral.attorney_id, v_referral.jurisdiction_id, p_modality, p_duration_minutes, v_now
    ) as q;
    if v_quote.outcome is distinct from 'priced' then
      v_refusal := coalesce(v_quote.outcome, 'policy_unavailable');
      raise exception 'request refused' using errcode = 'RS601';
    end if;
    v_calculated := clock_timestamp();
    insert into public.fee_calculations (
      consultation_request_id, fee_policy_version_id, attorney_listed_price_minor,
      platform_fee_minor, client_fee_minor, tax_or_other_required_fee_minor,
      total_client_amount_minor, currency_code, quote_valid_until, calculated_at,
      supersedes_fee_calculation_id, calculation_snapshot
    ) values (
      v_request, v_quote.fee_policy_version_id, v_quote.attorney_listed_price_minor,
      v_quote.platform_fee_minor, v_quote.client_fee_minor, v_quote.tax_or_other_required_fee_minor,
      v_quote.total_client_amount_minor, v_quote.currency_code,
      v_calculated + make_interval(secs => v_quote.quote_validity_seconds), v_calculated,
      null, v_quote.calculation_snapshot
    )
    returning id into v_fee;

    -- 7. Scheduled: the Hold (exactly the offer's duration), then slot_held.
    if p_path = 'scheduled' then
      select a.outcome, a.hold_id, a.problem
      into v_hold_outcome, v_hold, v_hold_problem
      from public.scheduling_acquire_hold(v_request, p_slot_start, v_slot_end) as a;
      if v_hold_outcome is distinct from 'held' then
        v_refusal := case
          when v_hold_outcome in ('not_available', 'cap_reached', 'too_late', 'policy_unavailable')
            then v_hold_outcome
          else 'not_available'
        end;
        v_problem := v_hold_problem;
        raise exception 'request refused' using errcode = 'RS601';
      end if;
      -- DEV-001 release 6 staging fixes (M1): the response deadline becomes the Hold's expiry, which ends the
      -- scheduled Request when it passes (never later than the stored deadline: the Hold never outlives it).
      update public.consultation_requests as r
      set state = 'slot_held',
          response_deadline_at = least(
            r.response_deadline_at,
            (select h.expires_at from public.slot_holds as h where h.id = v_hold)
          )
      where r.id = v_request;
      v_final_state := 'slot_held';
    end if;

    -- 7a. MVP-001 S7 (G-3 seam): when the payment_flow policy selected for the Referral's jurisdiction and its
    -- single active Regulatory Mode authorizes the scheduled path at the attorney's acceptance (no authorization
    -- before the decision), the scheduled Request moves slot_held -> awaiting_attorney now (DM section 9). Anything
    -- else (no selectable flow, authorization before the decision, the instant path) leaves the state as it is.
    if p_path = 'scheduled' then
      -- (The flow was read at step 2a, for this path and instant.)
      if v_flow.outcome = 'selected' and v_flow.authorization_timing = 'at_attorney_acceptance' then
        update public.consultation_requests as r
        set state = 'awaiting_attorney'
        where r.id = v_request;
        v_final_state := 'awaiting_attorney';
      end if;
    end if;

    -- 8. One audit event.
    select case when jsonb_typeof(e.policy_references) = 'array' then e.policy_references else '[]'::jsonb end
    into v_policy_references
    from public.eligibility_evaluations as e
    where e.id = v_evaluation;
    v_policy_references := coalesce(v_policy_references, '[]'::jsonb) || jsonb_build_array(
      jsonb_build_object('policy_type_code', 'referral', 'policy_version_id', v_referral_policy),
      jsonb_build_object('policy_type_code', 'fee', 'policy_version_id', v_quote.fee_policy_version_id),
      jsonb_build_object(
        'policy_type_code', 'fee',
        'policy_version_id', v_quote.calculation_snapshot -> 'inputs' -> 'platform_fee_policy_version_id'
      ),
      jsonb_build_object('policy_type_code', 'scheduling', 'policy_version_id', v_window.policy_version_id)
    );
    if v_final_state = 'awaiting_attorney' then
      v_policy_references := v_policy_references || jsonb_build_array(
        jsonb_build_object('policy_type_code', 'payment_flow', 'policy_version_id', v_flow.policy_version_id)
      );
    end if;
    insert into public.audit_events (
      actor_user_id, actor_type, action_code, resource_type, resource_id,
      before_snapshot, after_snapshot, reason_code, policy_references,
      jurisdiction_id, occurred_at
    ) values (
      v_user, 'client', 'consultation_request.created', 'consultation_request', v_request,
      null,
      jsonb_build_object(
        'referral_id', p_referral_id,
        'intake_id', v_intake,
        'attorney_id', v_referral.attorney_id,
        'request_path', p_path,
        'requested_modality', p_modality,
        'duration_minutes', p_duration_minutes,
        'state', v_final_state,
        'eligibility_evaluation_id', v_evaluation,
        'bookability_evaluation_id', v_bookability,
        'fee_calculation_id', v_fee,
        'offer_id', v_quote.calculation_snapshot -> 'inputs' -> 'offer' -> 'id',
        'hold_id', v_hold,
        'attorney_listed_price_minor', v_quote.attorney_listed_price_minor,
        'platform_fee_minor', v_quote.platform_fee_minor,
        'client_fee_minor', v_quote.client_fee_minor,
        'tax_or_other_required_fee_minor', v_quote.tax_or_other_required_fee_minor,
        'total_client_amount_minor', v_quote.total_client_amount_minor,
        'currency_code', v_quote.currency_code,
        'quote_valid_until', v_calculated + make_interval(secs => v_quote.quote_validity_seconds),
        'payment_reservation_seconds', v_reservation
      ),
      null, v_policy_references, v_referral.jurisdiction_id, clock_timestamp()
    );
  exception
    when sqlstate 'RS601' then
      return query select v_refusal, null::uuid, v_problem;
      return;
    when unique_violation then
      return query select 'already_requested'::text, null::uuid, null::text;
      return;
    when foreign_key_violation then
      return query select 'not_available'::text, null::uuid, null::text;
      return;
  end;
  return query select 'created'::text, v_request, null::text;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.consultation_caller(uuid) from public, anon, authenticated, service_role;
revoke all on function public.consultation_join(uuid) from public, anon, authenticated, service_role;
revoke all on function public.consultation_presence_tick(uuid) from public, anon, authenticated, service_role;
revoke all on function public.consultation_report_absence(uuid) from public, anon, authenticated, service_role;
revoke all on function public.consultation_client_start(uuid) from public, anon, authenticated, service_role;
revoke all on function public.consultation_stop_waiting(uuid) from public, anon, authenticated, service_role;
revoke all on function public.consultation_record_recovery_choice(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.consultation_join(uuid) to authenticated;
grant execute on function public.consultation_presence_tick(uuid) to authenticated;
grant execute on function public.consultation_report_absence(uuid) to authenticated;
grant execute on function public.consultation_client_start(uuid) to authenticated;
grant execute on function public.consultation_stop_waiting(uuid) to authenticated;
grant execute on function public.consultation_record_recovery_choice(uuid, text) to authenticated;

comment on function public.consultation_caller(uuid) is
  'DEV-001 release 6 staging fixes (P2, internal): the caller of a Consultation command (client at any assurance; approved attorney at aal2), their own rows locked first; not_found for anyone else.';
comment on function public.consultation_join(uuid) is
  'DEV-001 release 6 staging fixes (P2): a participant joins a reference-model Consultation''s waiting room or room (presence span opened), then it is evaluated. Outcomes: present, waiting, started, live, not_open_yet, ended, join_closed, legacy, not_found, denied, configuration_unavailable.';
comment on function public.consultation_presence_tick(uuid) is
  'DEV-001 release 6 staging fixes (P2): a joined participant''s page is still open (the span extended), then the Consultation is evaluated. Outcomes: ok, not_joined, ended, not_found; changed when a fact changed.';
comment on function public.consultation_report_absence(uuid) is
  'DEV-001 release 6 staging fixes (P2): the client''s provisional +5 report that the attorney has not joined (scheduled reference model), once; superseded by an automatic start. Outcomes: recorded, already_recorded, too_early, attorney_present, not_applicable, not_found.';
comment on function public.consultation_client_start(uuid) is
  'DEV-001 release 6 staging fixes (P2): the client starts the full time late, from S + AUTO while now <= R, with the attorney confirmed (start kind client_late_start). Outcomes: started, too_early, attorney_not_present, no_full_fit, opportunity_ended, already_started, not_applicable, not_found and the start''s own outcomes.';
comment on function public.consultation_stop_waiting(uuid) is
  'DEV-001 release 6 staging fixes (P2): the client stops waiting from S + AUTO (the opportunity ends; the review case opens). Outcomes: stopped, too_early, already_ended, already_started, not_applicable, not_found.';
comment on function public.consultation_record_recovery_choice(uuid, text) is
  'DEV-001 release 6 staging fixes (P2, spec A-5): the client''s recovery choice after the opportunity ended (new_time, another_attorney, refund_review), recorded only; a refund review opens one medium refund_review_request with no amount and no outcome. Outcomes: recorded, already_recorded, not_applicable, not_found.';
