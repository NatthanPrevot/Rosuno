-- DEV-001 engineering program (DEC-20261125-DEV-001-ENGINEERING-PROGRAM): PS-A7 (consultation timing configuration),
-- step 2 of 2 (the gate). GMP v1.1 section 7.1, capability E, grant DEV-001. No policy value is introduced.
--
-- PS-A7 section 3.2: a consultation of either path is offered only where the jurisdiction's timing configuration is
-- complete; where it is not, nothing new is offered and no Slot Hold, scheduled Request or Talk Now Request is
-- created. Section 5: a commitment that already exists is never refused, shortened or re-timed for it.
-- Added (internal, security invoker, executable by no API role):
-- 1. public.consultation_timing_configured(p_jurisdiction, p_as_of): true when the scheduling version selected for the
--    jurisdiction carries every key of section 2.1 to 2.3 (join window, overrun, the five scheduled keys, the four
--    Talk Now keys and capture_verification_seconds), each valid and ordered, and the platform bookability version
--    carries a valid presence window.
-- Replaced forward (create or replace; same signatures, results, languages, volatilities, security modes,
-- search_paths, owners and privileges; bodies copied from their latest definitions with only the marked changes):
-- 2. scheduling_evaluate_bookability (latest 20261222020000): adds the factor timing_configuration, applied to a
--    referral and to a Request's first evaluation only. Every later evaluation of a Request (its payment, its
--    acceptance, a time change) is a commitment already admitted and is exempt; no instant or flag is needed, because
--    every Request that exists has been evaluated.
-- 3. talk_now_state (20261222020000): answers the new state not_configured for a jurisdiction that is not configured.
-- 4. discovery_available_now (20261222020000): false unless a licensed jurisdiction is configured.
-- 5. booking_slot_starts (20261224010000): no time is offered in a jurisdiction that is not configured, except for a
--    time change of an existing consultation.
-- The ready-time selectors (consultation_timing_create and its policy readers) are deliberately not changed: a
-- commitment that was admitted keeps being timed from the configuration in force when it becomes ready, so no
-- policy edit after admission can strand a paid commitment (section 5).
--
-- Anti-duplication: no relation is added. Rollback is forward-only: a separately authorized corrective migration may
-- restore the earlier bodies and drop the predicate.

create function public.consultation_timing_configured(p_jurisdiction uuid, p_as_of timestamptz)
returns boolean
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_scheduling record;
  v_bookability record;
  v_raw jsonb;
begin
  if p_jurisdiction is null or p_as_of is null then
    return false;
  end if;
  select p.outcome, p.policy_version_id into v_scheduling
  from public.scheduling_policy('scheduling', p_jurisdiction, p_as_of) as p;
  if v_scheduling.outcome is distinct from 'selected' then
    return false;
  end if;
  select p.outcome, p.parameters into v_bookability from public.scheduling_policy('bookability', null, p_as_of) as p;
  if v_bookability.outcome is distinct from 'selected'
     or not public.pricing_integer_within(v_bookability.parameters -> 'presence_window_seconds', 1, 86400) then
    return false;
  end if;
  select v.parameters into v_raw from public.policy_versions as v where v.id = v_scheduling.policy_version_id;
  return coalesce(
    public.pricing_integer_within(v_raw -> 'consultation_join_window_seconds', 0, 86400)
    and public.pricing_integer_within(v_raw -> 'consultation_overrun_seconds', 0, 86400)
    and public.pricing_integer_within(v_raw -> 'consultation_auto_start_seconds', 1, 86400)
    and public.pricing_integer_within(v_raw -> 'consultation_first_join_cutoff_seconds', 1, 86400)
    and public.pricing_integer_within(v_raw -> 'consultation_absence_report_seconds', 0, 86400)
    and public.pricing_integer_within(v_raw -> 'consultation_client_absence_evidence_seconds', 0, 86400)
    and public.pricing_integer_within(v_raw -> 'consultation_waiting_tolerance_seconds', 0, 86400)
    and (v_raw -> 'consultation_absence_report_seconds') <= (v_raw -> 'consultation_auto_start_seconds')
    and (v_raw -> 'consultation_client_absence_evidence_seconds') <= (v_raw -> 'consultation_first_join_cutoff_seconds')
    and public.pricing_integer_within(v_raw -> 'talk_now_grace_seconds', 0, 3600)
    and public.pricing_integer_within(v_raw -> 'talk_now_arrival_seconds', 1, 86400)
    and public.pricing_integer_within(v_raw -> 'talk_now_second_opportunity_seconds', 0, 3600)
    and public.pricing_integer_within(v_raw -> 'talk_now_client_cutoff_seconds', 1, 86400)
    and (v_raw -> 'talk_now_grace_seconds') <= (v_raw -> 'talk_now_arrival_seconds')
    and public.pricing_integer_within(v_raw -> 'capture_verification_seconds', 60, 3600),
    false);
end;
$function$;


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
  v_first boolean;
  v_timing_configured boolean;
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
  -- PS-A7 (section 3.2): a consultation is offered only where the timing configuration is complete. The test applies
  -- when a referral is shown and at a Request's first evaluation (its creation); a Request already admitted (a
  -- later evaluation of the same context: its payment, its acceptance, a time change) is a commitment and is never
  -- refused for it (section 5).
  v_first := p_context_type = 'referral' or not exists (
    select 1 from public.bookability_evaluations as b
    where b.context_type = p_context_type and b.context_id = p_context_id
  );
  if v_first then
    v_timing_configured := public.consultation_timing_configured(v_eligibility.jurisdiction_id, v_now);
    v_factors := v_factors || jsonb_build_array(jsonb_build_object(
      'factor', 'timing_configuration',
      'passed', v_timing_configured,
      'reason', case when v_timing_configured then 'configured' else 'timing_not_configured' end
    ));
    v_bookable := v_bookable and v_timing_configured;
  end if;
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
    -- DEV-001 release 6 staging fixes (P2): the one busy predicate.
    v_in_consultation := public.consultation_attorney_busy(p_attorney, null, clock_timestamp());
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

create or replace function public.talk_now_state(p_attorney uuid, p_jurisdiction uuid)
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
  -- PS-A7 (section 3.2): no Talk Now is offered where the timing configuration is incomplete.
  if p_jurisdiction is not null and not public.consultation_timing_configured(p_jurisdiction, v_now) then
    return query select 'not_configured'::text, null::timestamptz, null::timestamptz, '{}'::integer[];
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
  -- DEV-001 release 6 staging fixes (P2): the one busy predicate.
  if public.consultation_attorney_busy(p_attorney, null, v_now) then
    v_until := public.consultation_attorney_busy_until(p_attorney, null, v_now);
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
  -- PS-A7 (section 3.2): offered only where a licensed jurisdiction's timing configuration is complete.
  if not exists (
    select 1 from public.licenses as l
    where l.attorney_id = p_attorney and public.consultation_timing_configured(l.jurisdiction_id, clock_timestamp())
  ) then
    return false;
  end if;
  select pr.observed into v_observed from public.scheduling_presence(p_attorney) as pr;
  if not coalesce(v_observed, false) then
    return false;
  end if;
  -- DEV-001 release 6 staging fixes (P2): the one busy predicate.
  if public.consultation_attorney_busy(p_attorney, null, clock_timestamp()) then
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

create or replace function public.booking_slot_starts(
  p_attorney uuid,
  p_jurisdiction uuid,
  p_duration_minutes integer,
  p_from timestamptz,
  p_to timestamptz,
  p_limit integer,
  p_except_consultation uuid,
  p_time_change boolean
)
returns table (slot_start timestamptz, slot_end timestamptz)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
set jit = off
as $function$
#variable_conflict use_column
declare
  v_length interval;
  v_now timestamptz;
  v_to timestamptz;
  v_parameters jsonb;
  v_pre_slot interval;
  v_minimum bigint;
  v_reservation bigint := 0;
  v_earliest timestamptz;
  -- DEV-001 release 6 staging fixes (P4): the effective buffers, grid, notice and zone.
  v_buffers record;
  v_prep interval;
  v_rec interval;
  v_zone text;
  -- DEV-001 release 6 staging fixes (P4, Model S): the attorney's policy, the listing reach and the working spans.
  v_model record;
  v_reach timestamptz;
  v_spans tstzmultirange;
begin
  if p_attorney is null
     or p_jurisdiction is null
     or p_duration_minutes is null
     or p_duration_minutes not between 1 and 1440
     or p_from is null
     or p_to is null
     or p_from >= p_to
     or p_limit is null
     or p_limit not between 1 and 1000 then
    return;
  end if;
  v_length := make_interval(mins => p_duration_minutes);
  v_now := clock_timestamp();
  -- PS-A7 (section 3.2): no new time is offered where the timing configuration is incomplete; a time change of an
  -- existing consultation is a commitment and is not affected (section 5).
  if not coalesce(p_time_change, false) and p_except_consultation is null
     and not public.consultation_timing_configured(p_jurisdiction, v_now) then
    return;
  end if;
  -- DEV-001 release 6 staging fixes (owner decision of 2026-12-07): the booking horizon (14 days when unset).
  v_to := public.scheduling_booking_horizon_end(p_attorney, p_jurisdiction, v_now);
  -- Request creation's refusals that do not depend on the client (request_create, scheduling_acquire_hold): the
  -- jurisdiction's scheduling policy, referral policy and scheduled response window selected now (else
  -- policy_unavailable), and the attorney's active Holds below the pending Hold cap (else cap_reached).
  select p.parameters into v_parameters
  from public.scheduling_policy('scheduling', p_jurisdiction, v_now) as p
  where p.outcome = 'selected';
  if v_parameters is null
     or (
       select s.outcome
       from public.policy_select_version('referral', p_jurisdiction, null, v_now) as s
       where s.policy_version_id is not null
     ) is distinct from 'selected'
     or (
       select w.outcome
       from public.request_response_window(p_jurisdiction, 'scheduled', v_now) as w
     ) is distinct from 'selected'
     or (
       select count(*)
       from public.slot_holds as h
       where h.attorney_id = p_attorney
         and h.released_at is null
         and h.expires_at > v_now
     )
     -- DEV-001 release 6 staging fixes (P3): the cap counts active time changes too.
     + (
       select count(*)
       from public.consultation_time_changes as t
       where t.attorney_id = p_attorney
         and t.state = 'awaiting_attorney'
         and t.respond_by > v_now
     ) >= (v_parameters ->> 'pending_hold_cap')::bigint then
    return;
  end if;
  -- DEV-001 release 6 staging fixes (P4): a malformed P4 key offers nothing.
  select b.* into v_buffers from public.scheduling_attorney_buffers(p_attorney, p_jurisdiction, v_now) as b;
  if v_buffers.outcome is distinct from 'selected' then
    return;
  end if;
  -- The Hold request_create takes expires at the earliest of now plus the hold response window, the start minus the
  -- pre-slot interval and the response deadline (both of the others lie after now): a start whose pre-slot instant
  -- is not after now is refused too_late, so it is never offered.
  v_pre_slot := make_interval(secs => (v_parameters ->> 'hold_pre_slot_interval_seconds')::bigint);
  -- DEV-001 release 6 staging fixes (reconciliation A-A9): with a minimum response time configured, a start is kept
  -- only when its start less the pre-slot interval leaves the unpaid reservation plus that minimum after now.
  v_earliest := v_now;
  v_minimum := public.scheduling_optional_parameter(p_jurisdiction, 'scheduled_minimum_response_seconds', v_now);
  if v_minimum is not null then
    if (
      select f.authorization_timing
      from public.payment_flow_for_path(p_jurisdiction, 'scheduled', v_now) as f
      where f.outcome = 'selected'
    ) = 'before_attorney_decision' then
      v_reservation := coalesce(
        public.scheduling_optional_parameter(p_jurisdiction, 'scheduled_payment_reservation_seconds', v_now),
        (
          select w.window_seconds
          from public.request_response_window(p_jurisdiction, 'scheduled', v_now) as w
          where w.outcome = 'selected'
        ),
        0
      );
    end if;
    v_earliest := v_now + make_interval(secs => v_reservation + v_minimum);
  end if;
  -- DEV-001 release 6 staging fixes (P3): a time change has no payment step and its own minimum
  -- (reschedule_minimum_response_seconds, applied by its command and read).
  if coalesce(p_time_change, false) then
    v_earliest := v_now;
  end if;
  -- DEV-001 release 6 staging fixes (P4, Model S): with the response-hours model on, an attorney not receiving
  -- scheduled requests offers no start, and a start is kept only when the model offers it at the listing reach (the
  -- working spans read once, to the horizon).
  select a.* into v_model from public.scheduling_attorney_policy(p_attorney, p_jurisdiction, v_now) as a;
  if coalesce(v_model.model_s_enabled, false) then
    if not coalesce(v_model.receiving, false)
       or public.attorney_effective_zone(p_attorney) is null
       or v_model.scheduled_ceiling_s is null then
      return;
    end if;
    -- DEV-001 release 6 staging fixes (P3): a time change reaches the attorney now.
    v_reach := to_timestamp(floor(extract(epoch from
      case when coalesce(p_time_change, false) then v_now else public.scheduling_model_s_reach(p_jurisdiction, v_now) end
    )));
    v_spans := public.scheduling_working_spans(p_attorney, p_jurisdiction, v_reach, greatest(v_to, v_reach), null);
  end if;
  -- DEV-001 release 6 staging fixes (P4): with a buffer or the grid configured, the candidates come from the open parts
  -- (not truncated at the notice), the buffered slot inside one open part and one availability window.
  if v_buffers.buffered or v_buffers.grid_min is not null then
    v_prep := make_interval(secs => v_buffers.prep_s);
    v_rec := make_interval(secs => v_buffers.rec_s);
    v_zone := public.attorney_effective_zone(p_attorney);
    if v_buffers.grid_min is not null and v_zone is null then
      return;
    end if;
    return query
    with rule_windows as materialized (
      select w.window_start, w.window_end
      from public.scheduling_expand_availability(
        p_attorney,
        (v_now at time zone 'UTC')::date - 1,
        (v_to at time zone 'UTC')::date + 1
      ) as w
    ),
    parts as materialized (
      select o.part_start, o.part_end
      -- DEV-001 release 6 staging fixes (P3): one Consultation excepted.
      from public.scheduling_open_parts(p_attorney, p_jurisdiction, v_now, v_to, p_except_consultation) as o
    )
    select s.start_at, s.start_at + v_length
    from (
      select g as start_at
      from parts as o
      cross join lateral generate_series(
        to_timestamp(
          (
            ceil(extract(epoch from o.part_start + v_prep) / (case when v_buffers.grid_min is null then 1800 else 900 end))
            * (case when v_buffers.grid_min is null then 1800 else 900 end)
          )::double precision
        ),
        o.part_end - v_length - v_rec,
        case when v_buffers.grid_min is null then interval '30 minutes' else interval '15 minutes' end
      ) as g
    ) as s
    where s.start_at >= p_from
      and s.start_at < p_to
      and s.start_at >= v_now + make_interval(secs => v_buffers.notice_s)
      and s.start_at - v_pre_slot > v_now
      and s.start_at - v_pre_slot >= v_earliest
      and public.scheduling_start_on_grid(s.start_at, v_buffers.grid_min, v_zone)
      -- DEV-001 release 6 staging fixes (P4, Model S).
      and (
        v_spans is null
        or (
          select c.outcome
          from public.scheduling_model_s_compute(
            v_spans, v_reach, s.start_at, v_buffers.prep_s, v_model.pre_slot_s, v_model.scheduled_ceiling_s,
            v_model.minimum_response_s, v_model.share_pct, v_model.overnight_floor_s, v_model.overnight_cap_s
          ) as c
        ) = 'offered'
      )
      and exists (
        select 1
        from rule_windows as r
        where r.window_start <= s.start_at - v_prep
          and r.window_end >= s.start_at + v_length + v_rec
      )
    order by s.start_at
    limit p_limit;
    return;
  end if;
  return query
  with rule_windows as materialized (
    select w.window_start, w.window_end
    from public.scheduling_expand_availability(
      p_attorney,
      (v_now at time zone 'UTC')::date - 1,
      (v_to at time zone 'UTC')::date + 1
    ) as w
  )
  select s.start_at, s.start_at + v_length
  from (
    select g as start_at
    -- DEV-001 release 6 staging fixes (P3): one Consultation excepted.
    from public.scheduling_offered_windows(p_attorney, p_jurisdiction, 1000, p_except_consultation) as w
    cross join lateral generate_series(
      to_timestamp((ceil(extract(epoch from w.window_start) / 1800) * 1800)::double precision),
      w.window_end - v_length,
      interval '30 minutes'
    ) as g
  ) as s
  where s.start_at >= p_from
    and s.start_at < p_to
    and s.start_at - v_pre_slot > v_now
    and s.start_at - v_pre_slot >= v_earliest
    -- DEV-001 release 6 staging fixes (P4, Model S).
    and (
      v_spans is null
      or (
        select c.outcome
        from public.scheduling_model_s_compute(
          v_spans, v_reach, s.start_at, v_buffers.prep_s, v_model.pre_slot_s, v_model.scheduled_ceiling_s,
          v_model.minimum_response_s, v_model.share_pct, v_model.overnight_floor_s, v_model.overnight_cap_s
        ) as c
      ) = 'offered'
    )
    and exists (
      select 1
      from rule_windows as r
      where r.window_start <= s.start_at
        and r.window_end >= s.start_at + v_length
    )
  order by s.start_at
  limit p_limit;
end;
$function$;

revoke all on function public.consultation_timing_configured(uuid, timestamptz)
  from public, anon, authenticated, service_role;

comment on function public.consultation_timing_configured(uuid, timestamptz) is
  'PS-A7 step 2 (internal): the jurisdiction''s timing configuration is complete (every key of sections 2.1 to 2.3 valid and ordered, and a valid presence window); a consultation is offered only where it is.';
