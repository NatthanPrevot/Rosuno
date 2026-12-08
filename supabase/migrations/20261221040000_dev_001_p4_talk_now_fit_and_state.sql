-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, phase P4 (the complete scheduling model), step 4: the Talk Now fit and the attorney's derived Talk Now
-- state. No timing value is introduced: the fit reads the configured preparation, recovery and capture-verification
-- keys (20261221010000) and the attorney's own buffers (20261221020000). The fit applies in a jurisdiction only while
-- fit_enabled (one of those keys set there, or an attorney's own buffer applying); otherwise every answer below is
-- exactly today's: Available Now, every Bookability Evaluation (its factors included), every Consultation window and
-- the existing columns of attorney_instant_status.
--
-- Added (internal: security invoker, stable, the pinned search_path pg_catalog, pg_temp, executable by no API role):
-- 1. public.scheduling_next_protected_start(p_attorney, p_at) returns timestamptz: the earliest protected_from of the
--    attorney's protected intervals (scheduling_protected_intervals) whose protected time has not ended at p_at; at or
--    before p_at when one is in progress (nothing fits); null when there is none (no limit).
-- 2. public.scheduling_talk_now_fits(p_attorney, p_jurisdiction, p_at, p_duration_minutes, p_stage) returns boolean:
--    p_stage is display, send, authorization or acceptance. True when the fit does not apply in the jurisdiction
--    (fit_enabled false, or no selected scheduling policy: as today); false for a malformed P4 key (policy_incomplete)
--    or without an instant response window (fail closed), else
--    true iff there is no next protected start or p_at + lead + duration + recovery <= it, where lead is the instant
--    payment reservation (0 when unset) + the instant response window + the capture verification (0 when unset) at
--    display and send, and the response window + the capture verification at authorization and acceptance.
-- 3. public.scheduling_talk_now_any_fit(p_attorney) returns boolean: false only when the fit applies in every
--    jurisdiction the attorney is listed in (at least one) and no priced offer fits at display in any of them.
-- 4. public.talk_now_state(p_attorney, p_jurisdiction) returns table (state, until_at, next_protected_start,
--    fitting_minutes): the derived Talk Now state, the first that applies of offline (no live application session),
--    away (presence not observed), busy (a started, unended Consultation, until its nominal end, or a Talk Now held:
--    attorney_talk_now_engaged, until the open Request's deadline), recovery (an ended Consultation's configured
--    recovery in progress, until its end or the next protected start), schedule_only (not listed in the
--    jurisdiction), instant_off (no live Instant intent), no_fit (no priced offer fits at display, until the next
--    protected start) and available_now; fitting_minutes are the priced offer durations that fit at display.
--
-- Added (public reads: security definer, volatile, counted first by the public read rate limit public_read_admit,
-- executable by anon and authenticated; durations and booleans only, never an instant of a commitment, no personal
-- data, nothing persisted):
-- 5. public.public_attorney_talk_now_lengths(p_attorney_id, p_jurisdiction_id) returns table (duration_minutes,
--    fits_now, schedulable): for an attorney listed in the jurisdiction now, per distinct duration of the offers priced
--    there now: whether Talk Now can be requested for it now (talk_now_state available_now and the duration fitting)
--    and whether a bookable start exists for it (booking_slot_starts). Unknown and unlisted attorneys answer no row.
-- 6. public.public_jurisdiction_hold_period(p_jurisdiction_id) returns table (response_window_seconds,
--    payment_reservation_seconds): for a listed jurisdiction, the scheduled response window and, when the scheduled
--    payment is authorized before the attorney's decision, the scheduled payment reservation (the key, or the response
--    window when unset), exactly as client_referral_response_window answers them for a Referral there; null when not
--    configured. Any other jurisdiction answers no row.
--
-- Replaced forward (create or replace; the same signatures, results, languages, volatilities, security modes,
-- search_paths, owners and privileges; each body copied from its latest definition with only the marked changes):
-- 7. public.discovery_available_now (latest 20261220110000): also scheduling_talk_now_any_fit.
-- 8. public.scheduling_evaluate_bookability (latest 20261220110000): the instant branch appends the factor instant_fit
--    (reason fits, no_length_fits or protected_in_progress, with the next protected start) only where the fit applies
--    in the evaluation's jurisdiction: for a Referral, any priced offer fitting at display; for a Request, its duration
--    at send (its first evaluation), authorization (a later evaluation while it is created) or acceptance (after).
--    request_create, payment_advance_request (the not-sent path) and attorney_accept_request (not_bookable) refuse on
--    it through their existing handling of not_bookable.
-- 9. public.consultation_timing (latest 20261220130000): where the fit applies to an instant Consultation, its window
--    also closes no later than the next Booking's or Hold's protected start less the duration and the recovery (the
--    latest start that still ends, recovery included, before that protected time).
--
-- Dropped and recreated (a result column cannot be added in place; the same privileges, owner and comment, extended):
-- 10. public.attorney_instant_status() (latest 20261220050000): the same six columns and values, plus talk_now_state,
--    state_until and next_protected_start at aal2 (the state over the attorney's licensed jurisdictions:
--    available_now when so in any, otherwise the first of the precedence above among them).
--
-- Every instant path that can commit Talk Now time already takes scheduling_lock_attorney before its row locks
-- (request_create, attorney_accept_request, consultation_start; Holds and Bookings likewise), so a Hold and a Talk Now
-- acceptance serialize and each sees the other.
--
-- No relation, column, constraint, index, trigger, policy, type, capability code, seed or default is added or changed,
-- and nothing is written except the existing Bookability Evaluation rows.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies, recreate
-- attorney_instant_status with its six columns and drop the six added functions; nothing is stored.

-- ---------------------------------------------------------------------------
-- The fit (internal).
-- ---------------------------------------------------------------------------

create function public.scheduling_next_protected_start(p_attorney uuid, p_at timestamptz)
returns timestamptz
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select min(i.protected_from)
  from public.scheduling_protected_intervals(p_attorney, p_at, null, null) as i
  where p_attorney is not null
    and p_at is not null
    and i.protected_to > p_at;
$function$;

create function public.scheduling_talk_now_fits(
  p_attorney uuid,
  p_jurisdiction uuid,
  p_at timestamptz,
  p_duration_minutes integer,
  p_stage text
)
returns boolean
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  a record;
  v_lead bigint;
  v_next timestamptz;
begin
  if p_attorney is null
     or p_jurisdiction is null
     or p_at is null
     or p_duration_minutes is null
     or p_duration_minutes not between 1 and 1440
     or p_stage is null
     or p_stage not in ('display', 'send', 'authorization', 'acceptance') then
    return false;
  end if;
  select * into a from public.scheduling_attorney_policy(p_attorney, p_jurisdiction, p_at);
  if a.outcome is distinct from 'selected' then
    -- A malformed P4 key fails closed; an unselected policy answers as today (no fit is applied).
    return a.outcome is distinct from 'policy_incomplete';
  end if;
  if not coalesce(a.fit_enabled, false) then
    return true;
  end if;
  if a.instant_window_s is null then
    return false;
  end if;
  v_lead := a.instant_window_s::bigint + coalesce(a.verification_s, 0);
  if p_stage in ('display', 'send') then
    v_lead := v_lead + coalesce(a.instant_reservation_s, 0);
  end if;
  v_next := public.scheduling_next_protected_start(p_attorney, p_at);
  return v_next is null
    or p_at + make_interval(secs => v_lead + p_duration_minutes * 60 + coalesce(a.rec_s, 0)) <= v_next;
end;
$function$;

-- The priced offer durations of an attorney in a jurisdiction now (the card's filter), distinct.
create function public.scheduling_priced_durations(p_attorney uuid, p_jurisdiction uuid, p_at timestamptz)
returns table (duration_minutes integer)
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select distinct o.duration_minutes
  from public.pricing_attorney_offers(p_attorney) as o
  where p_attorney is not null
    and p_jurisdiction is not null
    and (
      select q.outcome
      from public.pricing_quote(p_attorney, p_jurisdiction, o.modality, o.duration_minutes, p_at) as q
    ) = 'priced'
  order by o.duration_minutes;
$function$;

create function public.scheduling_talk_now_any_fit(p_attorney uuid)
returns boolean
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_jurisdiction uuid;
  v_fit_somewhere boolean := false;
begin
  if p_attorney is null then
    return false;
  end if;
  -- Without the fit applying in any licensed jurisdiction, Available Now is exactly as before.
  select bool_or(coalesce(a.fit_enabled, false) or a.outcome = 'policy_incomplete')
  into v_fit_somewhere
  from (select distinct l.jurisdiction_id from public.licenses as l where l.attorney_id = p_attorney) as x
  cross join lateral public.scheduling_attorney_policy(p_attorney, x.jurisdiction_id, v_now) as a;
  if not coalesce(v_fit_somewhere, false) then
    return true;
  end if;
  for v_jurisdiction in
    select distinct l.jurisdiction_id from public.licenses as l where l.attorney_id = p_attorney
  loop
    if public.discovery_attorney_listed(p_attorney, v_jurisdiction)
       and exists (
         select 1
         from public.scheduling_priced_durations(p_attorney, v_jurisdiction, v_now) as d
         where public.scheduling_talk_now_fits(p_attorney, v_jurisdiction, v_now, d.duration_minutes, 'display')
       ) then
      return true;
    end if;
  end loop;
  return false;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The derived Talk Now state (internal).
-- ---------------------------------------------------------------------------

create function public.talk_now_state(p_attorney uuid, p_jurisdiction uuid)
returns table (state text, until_at timestamptz, next_protected_start timestamptz, fitting_minutes integer[])
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_now timestamptz := clock_timestamp();
  v_user uuid;
  v_next timestamptz;
  v_until timestamptz;
  v_observed boolean;
  v_fitting integer[];
begin
  if p_attorney is null then
    return query select 'offline'::text, null::timestamptz, null::timestamptz, '{}'::integer[];
    return;
  end if;
  select p.user_id into v_user from public.attorney_profiles as p where p.id = p_attorney;
  v_next := public.scheduling_next_protected_start(p_attorney, v_now);
  if not exists (
    select 1
    from public.application_sessions as s
    where s.user_id = v_user
      and s.ended_at is null
      and s.revoked_at is null
      and s.expires_at > v_now
  ) then
    return query select 'offline'::text, null::timestamptz, v_next, '{}'::integer[];
    return;
  end if;
  select pr.observed into v_observed from public.scheduling_presence(p_attorney) as pr;
  if not coalesce(v_observed, false) then
    return query select 'away'::text, null::timestamptz, v_next, '{}'::integer[];
    return;
  end if;
  if exists (
    select 1 from public.consultations as c
    where c.attorney_id = p_attorney and c.started_at is not null and c.ended_at is null
  ) then
    select min(public.consultation_nominal_end(c.id)) into v_until
    from public.consultations as c
    where c.attorney_id = p_attorney
      and c.started_at is not null
      and c.ended_at is null;
    return query select 'busy'::text, v_until, v_next, '{}'::integer[];
    return;
  end if;
  if public.attorney_talk_now_engaged(p_attorney, null) then
    select min(r.response_deadline_at) into v_until
    from public.consultation_requests as r
    where r.selected_attorney_id = p_attorney
      and r.request_path = 'instant'
      and r.state in ('created', 'payment_authorized', 'awaiting_attorney')
      and not coalesce(public.request_expired_due(r.id), false);
    return query select 'busy'::text, v_until, v_next, '{}'::integer[];
    return;
  end if;
  select min(i.protected_to) into v_until
  from public.scheduling_protected_intervals(p_attorney, v_now, null, null) as i
  where i.kind = 'recovery'
    and i.protected_from <= v_now
    and i.protected_to > v_now;
  if v_until is not null then
    return query select
      'recovery'::text,
      least(
        v_until,
        (
          select min(i.protected_from)
          from public.scheduling_protected_intervals(p_attorney, v_now, null, null) as i
          where i.kind <> 'recovery'
            and i.protected_from > v_now
        )
      ),
      v_next,
      '{}'::integer[];
    return;
  end if;
  if not public.discovery_attorney_listed(p_attorney, p_jurisdiction) then
    return query select 'schedule_only'::text, null::timestamptz, v_next, '{}'::integer[];
    return;
  end if;
  if not exists (
    select 1
    from public.instant_availability_intents as i
    join public.application_sessions as s on s.id = i.application_session_id
    where i.attorney_id = p_attorney
      and i.revoked_at is null
      and i.enabled_at <= v_now
      and i.expires_at > v_now
      and s.ended_at is null
      and s.revoked_at is null
      and s.expires_at > v_now
  ) then
    return query select 'instant_off'::text, null::timestamptz, v_next, '{}'::integer[];
    return;
  end if;
  select coalesce(array_agg(d.duration_minutes order by d.duration_minutes), '{}'::integer[])
  into v_fitting
  from public.scheduling_priced_durations(p_attorney, p_jurisdiction, v_now) as d
  where public.scheduling_talk_now_fits(p_attorney, p_jurisdiction, v_now, d.duration_minutes, 'display');
  if cardinality(v_fitting) = 0 then
    return query select 'no_fit'::text, v_next, v_next, v_fitting;
    return;
  end if;
  return query select 'available_now'::text, null::timestamptz, v_next, v_fitting;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Available Now (latest 20261220110000): also the fit.
-- ---------------------------------------------------------------------------

create or replace function public.discovery_available_now(p_attorney uuid)
returns boolean
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_observed boolean;
begin
  if p_attorney is null then
    return false;
  end if;
  select pr.observed into v_observed from public.scheduling_presence(p_attorney) as pr;
  if not coalesce(v_observed, false) then
    return false;
  end if;
  if exists (
    select 1
    from public.consultations as c
    where c.attorney_id = p_attorney
      and c.started_at is not null
      and c.ended_at is null
  ) then
    return false;
  end if;
  -- DEV-001 release 6 staging fixes (owner decision of 2026-12-07): the attorney is engaged in a Talk Now (an
  -- instant Request in the payment step or awaiting their decision, or an accepted Talk Now not yet started whose
  -- window is open), exactly the rule request creation applies.
  if public.attorney_talk_now_engaged(p_attorney, null) then
    return false;
  end if;
  -- DEV-001 release 6 staging fixes (P4): where the fit applies, an offered length must fit now.
  return public.scheduling_talk_now_any_fit(p_attorney);
end;
$function$;

-- ---------------------------------------------------------------------------
-- Bookability (latest 20261220110000): the instant_fit factor where the fit applies.
-- ---------------------------------------------------------------------------

create or replace function public.scheduling_evaluate_bookability(
  p_attorney uuid,
  p_eligibility_evaluation_id uuid,
  p_context_type text,
  p_context_id uuid,
  p_modality text,
  p_slot_start timestamptz,
  p_slot_end timestamptz
)
returns table (result text, evaluation_id uuid)
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_eligibility record;
  v_factors jsonb := '[]'::jsonb;
  v_basis jsonb;
  v_bookable boolean;
  v_intent_id uuid;
  v_intent_expires timestamptz;
  v_presence_observed boolean;
  v_trust_method text;
  v_presence_reason text;
  v_presence_policy uuid;
  v_in_consultation boolean;
  v_engaged boolean;
  v_problem text;
  v_policy uuid;
  v_id uuid;
  v_fit_applies boolean;
  v_fit_outcome text;
  v_fits boolean;
  v_next timestamptz;
  v_stage text;
  v_request record;
begin
  if p_attorney is null
     or p_eligibility_evaluation_id is null
     or p_context_type is null
     or p_context_type not in ('referral', 'consultation_request')
     or p_context_id is null
     or p_modality is null
     or btrim(p_modality) = ''
     or char_length(p_modality) > 64
     or (p_slot_start is null) <> (p_slot_end is null) then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  select e.attorney_id, e.jurisdiction_id, e.result, e.as_of
  into v_eligibility
  from public.eligibility_evaluations as e
  where e.id = p_eligibility_evaluation_id;
  if not found or v_eligibility.attorney_id is distinct from p_attorney then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  v_bookable := v_eligibility.result = 'eligible';
  v_factors := v_factors || jsonb_build_array(jsonb_build_object(
    'factor', 'eligibility',
    'passed', v_bookable,
    'reason', case when v_bookable then 'eligible' else 'eligibility_' || v_eligibility.result end,
    'eligibility_evaluation_id', p_eligibility_evaluation_id,
    'eligibility_as_of', v_eligibility.as_of
  ));
  if p_slot_start is null then
    select i.id, i.expires_at
    into v_intent_id, v_intent_expires
    from public.instant_availability_intents as i
    join public.application_sessions as s on s.id = i.application_session_id
    where i.attorney_id = p_attorney
      and i.revoked_at is null
      and i.enabled_at <= v_now
      and i.expires_at > v_now
      and s.ended_at is null
      and s.revoked_at is null
      and s.expires_at > v_now
    order by i.expires_at desc, i.id
    limit 1;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object(
      'factor', 'instant_intent',
      'passed', v_intent_id is not null,
      'reason', case when v_intent_id is not null then 'intent_on' else 'intent_off' end
    ));
    select pr.observed, pr.trust_method, pr.reason, pr.policy_version_id
    into v_presence_observed, v_trust_method, v_presence_reason, v_presence_policy
    from public.scheduling_presence(p_attorney) as pr;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object(
      'factor', 'presence',
      'passed', v_presence_observed,
      'reason', v_presence_reason,
      'policy_version_id', v_presence_policy
    ));
    v_in_consultation := exists (
      select 1
      from public.consultations as c
      where c.attorney_id = p_attorney
        and c.started_at is not null
        and c.ended_at is null
    );
    v_factors := v_factors || jsonb_build_array(jsonb_build_object(
      'factor', 'consultation',
      'passed', not v_in_consultation,
      'reason', case when v_in_consultation then 'in_consultation' else 'not_in_consultation' end
    ));
    -- DEV-001 release 6 staging fixes (owner decision of 2026-12-07, S8 q5 / OD #46): one Talk Now at a time per
    -- attorney; the context Request itself is excepted.
    v_engaged := public.attorney_talk_now_engaged(
      p_attorney, case when p_context_type = 'consultation_request' then p_context_id end
    );
    v_factors := v_factors || jsonb_build_array(jsonb_build_object(
      'factor', 'talk_now',
      'passed', not v_engaged,
      'reason', case when v_engaged then 'talk_now_busy' else 'talk_now_free' end
    ));
    v_bookable := v_bookable and v_intent_id is not null and v_presence_observed and not v_in_consultation
      and not v_engaged;
    -- DEV-001 release 6 staging fixes (P4): the Talk Now fit, only where it applies in the jurisdiction.
    select a.outcome, coalesce(a.fit_enabled, false) or a.outcome = 'policy_incomplete'
    into v_fit_outcome, v_fit_applies
    from public.scheduling_attorney_policy(p_attorney, v_eligibility.jurisdiction_id, v_now) as a;
    if coalesce(v_fit_applies, false) then
      v_next := public.scheduling_next_protected_start(p_attorney, v_now);
      if p_context_type = 'referral' then
        v_stage := 'display';
        v_fits := exists (
          select 1
          from public.scheduling_priced_durations(p_attorney, v_eligibility.jurisdiction_id, v_now) as d
          where public.scheduling_talk_now_fits(
            p_attorney, v_eligibility.jurisdiction_id, v_now, d.duration_minutes, 'display'
          )
        );
      else
        select r.state, r.requested_duration_minutes into v_request
        from public.consultation_requests as r
        where r.id = p_context_id;
        v_stage := case
          when v_request.state = 'created' and not exists (
            select 1 from public.bookability_evaluations as e
            where e.context_type = 'consultation_request' and e.context_id = p_context_id
          ) then 'send'
          when v_request.state = 'created' then 'authorization'
          else 'acceptance'
        end;
        v_fits := public.scheduling_talk_now_fits(
          p_attorney, v_eligibility.jurisdiction_id, v_now, v_request.requested_duration_minutes, v_stage
        );
      end if;
      v_fits := coalesce(v_fits, false);
      v_factors := v_factors || jsonb_build_array(jsonb_build_object(
        'factor', 'instant_fit',
        'passed', v_fits,
        'reason', case
          when v_fits then 'fits'
          when v_next is not null and v_next <= v_now then 'protected_in_progress'
          else 'no_length_fits'
        end,
        'stage', v_stage,
        'next_protected_start', v_next
      ));
      v_bookable := v_bookable and v_fits;
    end if;
    v_basis := case
      when v_intent_id is not null
        then jsonb_build_object('instant_intent_id', v_intent_id, 'intent_expires_at', v_intent_expires)
    end;
  else
    v_problem := public.scheduling_slot_problem(
      p_attorney, p_slot_start, p_slot_end, v_eligibility.jurisdiction_id
    );
    select p.policy_version_id into v_policy
    from public.scheduling_policy('scheduling', v_eligibility.jurisdiction_id, v_now) as p;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object(
      'factor', 'slot',
      'passed', v_problem is null,
      'reason', coalesce(v_problem, 'slot_available'),
      'policy_version_id', v_policy
    ));
    v_bookable := v_bookable and v_problem is null;
    select jsonb_build_object(
             'rule_id', w.rule_id,
             'timezone_name', w.timezone_name,
             'local_date', w.local_date,
             'window_start', w.window_start,
             'window_end', w.window_end
           )
    into v_basis
    from public.scheduling_expand_availability(
      p_attorney,
      (p_slot_start at time zone 'UTC')::date - 1,
      (p_slot_end at time zone 'UTC')::date + 1
    ) as w
    where w.window_start <= p_slot_start
      and w.window_end >= p_slot_end
    order by w.window_start, w.rule_id
    limit 1;
  end if;
  insert into public.bookability_evaluations (
    attorney_id, eligibility_evaluation_id, context_type, context_id,
    evaluated_at, as_of, modality, presence_observed, presence_trust_method,
    instant_intent_observed, slot_start_at, slot_end_at, availability_basis,
    constraint_results, result
  ) values (
    p_attorney, p_eligibility_evaluation_id, p_context_type, p_context_id,
    v_now, v_now, p_modality,
    case when p_slot_start is null then v_presence_observed end,
    case when p_slot_start is null then v_trust_method end,
    case when p_slot_start is null then v_intent_id is not null end,
    p_slot_start, p_slot_end, v_basis,
    v_factors,
    case when v_bookable then 'bookable' else 'not_bookable' end
  )
  returning id into v_id;
  return query select case when v_bookable then 'bookable' else 'not_bookable' end, v_id;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The Consultation's window (latest 20261220130000): an instant window closes before the next protected time.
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
  v_fit record;
  v_ready_by timestamptz;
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
    -- DEV-001 release 6 staging fixes (P4): where the fit applies, the latest start is the next Booking's or Hold's
    -- protected start (its own jurisdiction's preparation) less the duration and the recovery.
    select a.fit_enabled, a.rec_s into v_fit
    from public.scheduling_attorney_policy(v_context.attorney_id, v_context.jurisdiction_id, p_as_of) as a
    where a.outcome = 'selected';
    if coalesce(v_fit.fit_enabled, false) and v_context.started_at is null then
      select min(n.s - make_interval(secs => coalesce(x.prep_s, 0))) into v_ready_by
      from (
        select b.starts_at as s, f.jurisdiction_id as j
        from public.bookings as b
        join public.consultations as c on c.id = b.consultation_id
        join public.consultation_requests as q on q.id = c.consultation_request_id
        join public.referrals as f on f.id = q.referral_id
        where b.attorney_id = v_context.attorney_id
          and b.status = 'confirmed'
          and b.consultation_id is distinct from p_consultation_id
          and b.starts_at >= v_context.created_at
        union all
        select h.slot_start_at, f.jurisdiction_id
        from public.slot_holds as h
        join public.consultation_requests as q on q.id = h.consultation_request_id
        join public.referrals as f on f.id = q.referral_id
        where h.attorney_id = v_context.attorney_id
          and h.released_at is null
          and h.expires_at > p_as_of
          and h.slot_start_at >= v_context.created_at
      ) as n
      cross join lateral public.scheduling_attorney_buffers(v_context.attorney_id, n.j, p_as_of) as x;
      v_ready_by := v_ready_by
        - make_interval(secs => v_context.duration_minutes * 60 + coalesce(v_fit.rec_s, 0));
    end if;
  end if;
  return query select 'selected'::text, v_policy.policy_version_id, v_window.opens_at,
    least(v_window.closes_at, coalesce(v_next_booking, 'infinity'::timestamptz),
          coalesce(v_ready_by, 'infinity'::timestamptz));
end;
$function$;

-- ---------------------------------------------------------------------------
-- The attorney's Instant status (latest 20261220050000): also the derived Talk Now state.
-- ---------------------------------------------------------------------------

drop function public.attorney_instant_status();

create function public.attorney_instant_status()
returns table (
  instant_on boolean,
  intent_expires_at timestamptz,
  session_active boolean,
  session_expires_at timestamptz,
  presence_configured boolean,
  other_sessions_on integer,
  talk_now_state text,
  state_until timestamptz,
  next_protected_start timestamptz
)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_attorney uuid;
  v_user uuid;
  v_reference text;
  v_now timestamptz := clock_timestamp();
  v_session public.application_sessions;
  v_live boolean := false;
  v_on boolean := false;
  v_expires timestamptz;
  v_configured boolean;
  v_others integer;
  v_state record;
begin
  if public.current_session_aal2() is not true then
    return;
  end if;
  select p.id, u.id into v_attorney, v_user
  from public.attorney_profiles as p
  join public.users as u on u.id = p.user_id
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active';
  if v_attorney is null then
    return;
  end if;
  select c.session_reference into v_reference from public.scheduling_session_claims() as c;
  if v_reference is not null then
    select s.* into v_session
    from public.application_sessions as s
    where s.auth_session_reference = v_reference
      and s.user_id = v_user;
    v_live := v_session.id is not null
      and v_session.ended_at is null
      and v_session.revoked_at is null
      and v_session.expires_at > v_now;
  end if;
  select p.outcome = 'selected' into v_configured
  from public.scheduling_policy('bookability', null, v_now) as p;
  select max(i.expires_at) into v_expires
  from public.instant_availability_intents as i
  join public.application_sessions as s on s.id = i.application_session_id
  where i.attorney_id = v_attorney
    and i.revoked_at is null
    and i.enabled_at <= v_now
    and i.expires_at > v_now
    and s.ended_at is null
    and s.revoked_at is null
    and s.expires_at > v_now;
  v_on := v_expires is not null and coalesce(v_configured, false);
  select count(*)::integer into v_others
  from public.instant_availability_intents as i
  join public.application_sessions as s on s.id = i.application_session_id
  where i.attorney_id = v_attorney
    and (v_session.id is null or s.id <> v_session.id)
    and i.revoked_at is null
    and i.expires_at > v_now
    and s.ended_at is null
    and s.revoked_at is null
    and s.expires_at > v_now;
  -- DEV-001 release 6 staging fixes (P4): the derived Talk Now state over the licensed jurisdictions (available_now
  -- when so in any, otherwise the first of the precedence among them).
  select t.state, t.until_at, t.next_protected_start into v_state
  from (
    select distinct l.jurisdiction_id from public.licenses as l where l.attorney_id = v_attorney
    union all
    select null::uuid where not exists (select 1 from public.licenses as l where l.attorney_id = v_attorney)
  ) as j
  cross join lateral public.talk_now_state(v_attorney, j.jurisdiction_id) as t
  order by case t.state
             when 'available_now' then 0
             when 'offline' then 1
             when 'away' then 2
             when 'busy' then 3
             when 'recovery' then 4
             when 'schedule_only' then 5
             when 'instant_off' then 6
             when 'no_fit' then 7
             else 8
           end,
           t.until_at nulls last
  limit 1;
  return query select
    v_on,
    case when v_on then v_expires end,
    v_live,
    case when v_live then v_session.expires_at end,
    coalesce(v_configured, false),
    v_others,
    v_state.state,
    v_state.until_at,
    v_state.next_protected_start;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Public reads.
-- ---------------------------------------------------------------------------

create function public.public_attorney_talk_now_lengths(p_attorney_id uuid, p_jurisdiction_id uuid)
returns table (duration_minutes integer, fits_now boolean, schedulable boolean)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set jit = off
as $function$
#variable_conflict use_column
declare
  v_now timestamptz;
  v_state record;
begin
  perform public.public_read_admit('public_attorney_talk_now_lengths'); -- DEV-001 release 6 staging fixes P4
  if p_attorney_id is null or p_jurisdiction_id is null then
    return;
  end if;
  if not public.discovery_attorney_listed(p_attorney_id, p_jurisdiction_id) then
    return;
  end if;
  v_now := clock_timestamp();
  select t.state, t.fitting_minutes into v_state from public.talk_now_state(p_attorney_id, p_jurisdiction_id) as t;
  return query
  select
    d.duration_minutes,
    v_state.state = 'available_now'
      and d.duration_minutes = any (v_state.fitting_minutes),
    exists (
      select 1
      from public.booking_slot_starts(
        p_attorney_id, p_jurisdiction_id, d.duration_minutes, '-infinity', 'infinity', 1
      ) as s
    )
  from public.scheduling_priced_durations(p_attorney_id, p_jurisdiction_id, v_now) as d
  order by d.duration_minutes;
end;
$function$;

create function public.public_jurisdiction_hold_period(p_jurisdiction_id uuid)
returns table (response_window_seconds integer, payment_reservation_seconds integer)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_now timestamptz;
  v_window integer;
  v_authorization text;
begin
  perform public.public_read_admit('public_jurisdiction_hold_period'); -- DEV-001 release 6 staging fixes P4
  if p_jurisdiction_id is null or not public.discovery_jurisdiction_listed(p_jurisdiction_id) then
    return;
  end if;
  v_now := clock_timestamp();
  select w.window_seconds into v_window
  from public.request_response_window(p_jurisdiction_id, 'scheduled', v_now) as w
  where w.outcome = 'selected';
  select g.authorization_timing into v_authorization
  from public.payment_flow_for_path(p_jurisdiction_id, 'scheduled', v_now) as g
  where g.outcome = 'selected';
  return query select
    v_window,
    case
      when v_authorization = 'before_attorney_decision' and v_window is not null then
        coalesce(
          public.scheduling_optional_parameter(p_jurisdiction_id, 'scheduled_payment_reservation_seconds', v_now)::integer,
          v_window
        )
    end;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.scheduling_next_protected_start(uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.scheduling_talk_now_fits(uuid, uuid, timestamptz, integer, text)
  from public, anon, authenticated, service_role;
revoke all on function public.scheduling_priced_durations(uuid, uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.scheduling_talk_now_any_fit(uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.talk_now_state(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.attorney_instant_status()
  from public, anon, authenticated, service_role;
grant execute on function public.attorney_instant_status() to authenticated;
revoke all on function public.public_attorney_talk_now_lengths(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.public_attorney_talk_now_lengths(uuid, uuid) to anon, authenticated;
revoke all on function public.public_jurisdiction_hold_period(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.public_jurisdiction_hold_period(uuid) to anon, authenticated;

comment on function public.scheduling_next_protected_start(uuid, timestamptz) is
  'DEV-001 release 6 staging fixes P4 (internal): the earliest protected start of the attorney''s protected intervals whose protected time has not ended at p_at (at or before p_at while one is in progress), or null.';
comment on function public.scheduling_talk_now_fits(uuid, uuid, timestamptz, integer, text) is
  'DEV-001 release 6 staging fixes P4 (internal): the Talk Now fit at a stage (display, send, authorization, acceptance): true where the fit does not apply (fit_enabled false or no selected scheduling policy); false for a malformed P4 key or without an instant response window; otherwise p_at + lead + duration + recovery no later than the next protected start (lead: the instant reservation at display and send, the instant response window and the capture verification).';
comment on function public.scheduling_priced_durations(uuid, uuid, timestamptz) is
  'DEV-001 release 6 staging fixes P4 (internal): the distinct durations of the attorney''s offers priced in the jurisdiction at p_at (pricing_quote priced).';
comment on function public.scheduling_talk_now_any_fit(uuid) is
  'DEV-001 release 6 staging fixes P4 (internal): false only when the fit applies in a licensed jurisdiction and no listed jurisdiction has a priced offer that fits at display; true where the fit applies nowhere (Available Now as before).';
comment on function public.talk_now_state(uuid, uuid) is
  'DEV-001 release 6 staging fixes P4 (internal): the derived Talk Now state (offline, away, busy, recovery, schedule_only, instant_off, no_fit, available_now; the first that applies), its end where known, the next protected start and the priced durations that fit at display. Never stored.';
comment on function public.discovery_available_now(uuid) is
  'MVP-001 S5 (internal), DEV-001 release 6 pass 18b and staging fixes: Available Now is S4 Presence observed, no started unended Consultation and the attorney not engaged in a Talk Now (attorney_talk_now_engaged: the rule request creation applies). Display only. DEV-001 release 6 staging fixes P4: where the Talk Now fit applies, also an offered length that fits now (scheduling_talk_now_any_fit).';
comment on function public.scheduling_evaluate_bookability(uuid, uuid, text, uuid, text, timestamptz, timestamptz) is
  'MVP-001 S4 (internal): appends one immutable Bookability Evaluation recording each factor and its reason (instant: eligibility, intent, presence, not in a consultation and, DEV-001 release 6 staging fixes, not engaged in another Talk Now; scheduled: eligibility and the slot) and answers bookable or not_bookable with its id, or invalid. DEV-001 release 6 staging fixes P4: where the Talk Now fit applies, the instant factor instant_fit (a Referral: any priced length at display; a Request: its duration at send, authorization or acceptance).';
comment on function public.consultation_timing(uuid, timestamptz) is
  'MVP-001 S9 (internal): the governing scheduling version and the permitted window of a Consultation at an instant (DEV-001 release 6 staging fixes: a Talk Now window closes no later than the attorney''s next confirmed Booking), or the configuration''s refusal. DEV-001 release 6 staging fixes P4: where the fit applies, an unstarted Talk Now window closes no later than the next Booking''s or Hold''s protected start less the duration and the recovery.';
comment on function public.attorney_instant_status() is
  'MVP-001 S4: the caller''s Instant mode as the server sees it (aal2): current-session intent and its server expiry, session liveness and expiry, policy configured, other live sessions with Instant mode on. DEV-001 release 6: instant_on and intent_expires_at answer for the attorney (any live intent on a live session, with a complete policy; the latest expiry), so every signed-in session shows the one state the directory reads. DEV-001 release 6 staging fixes P4: also the derived Talk Now state over the licensed jurisdictions (talk_now_state, state_until, next_protected_start).';
comment on function public.public_attorney_talk_now_lengths(uuid, uuid) is
  'DEV-001 release 6 staging fixes P4 (public): for an attorney listed in the jurisdiction now, per distinct duration of the offers priced there now, whether Talk Now can be requested for it now (the derived state available_now and the duration fitting) and whether a bookable start exists for it; durations and booleans only, never a commitment''s time; unknown and unlisted attorneys answer no row. Persists nothing. Volatile, and counted first by the public read rate limit (public_read_admit; over the limit SQLSTATE PT429, HTTP 429).';
comment on function public.public_jurisdiction_hold_period(uuid) is
  'DEV-001 release 6 staging fixes P4 (public): for a listed jurisdiction, the scheduled response window and, when the scheduled payment is authorized before the attorney''s decision, the scheduled payment reservation (the key, or the response window when unset), as client_referral_response_window answers them; null when not configured; any other jurisdiction answers no row. Durations only. Persists nothing. Volatile, and counted first by the public read rate limit (public_read_admit; over the limit SQLSTATE PT429, HTTP 429).';
