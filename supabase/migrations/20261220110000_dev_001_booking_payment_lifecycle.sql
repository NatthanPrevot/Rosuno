-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, the booking and payment lifecycle corrections of the UI/UX reconciliation (CORRECTIONS-SPEC items 1
-- to 4, 6, 7 and 12, with the owner's decisions of 2026-12-07 on items 21 and 22: Talk Now one at a time per attorney,
-- and the attorney's presence checked again when the payment is confirmed). No timing value is introduced: every new
-- key is optional configuration of the jurisdiction's scheduling policy, and with every new key unset each function
-- behaves as before.
--
-- Added (internal: security invoker, the pinned search_path pg_catalog, pg_temp, executable by no API role):
-- 1. public.scheduling_optional_parameter(p_jurisdiction, p_key, p_as_of) returns bigint: one optional whole-number
--    key of the jurisdiction's selected scheduling policy now, or null when the policy is not selected, the key is
--    absent, or its value is not a whole number within the key's bounds. Exactly four keys are read, each optional:
--    scheduled_payment_reservation_seconds and instant_payment_reservation_seconds (1 to 2592000: how long an unpaid
--    Request and its Hold are kept while the client completes payment), scheduled_minimum_response_seconds (1 to
--    2592000: the least time a scheduled Request must leave the attorney once its payment is confirmed) and
--    booking_horizon_days (1 to 56, read by 20261220120000_dev_001_scheduling_corrections; the bound keeps the dates
--    it expands within scheduling_expand_availability's 62-day bound). Any other key answers null.
-- 2. public.attorney_talk_now_engaged(p_attorney, p_except_request) returns boolean (stable): whether the attorney
--    already holds a Talk Now other than the given Request: an instant Request of theirs in created,
--    payment_authorized or awaiting_attorney that is not past its deadline, quote or Hold (request_expired_due; an
--    unpaid reservation counts), or an accepted instant Consultation of theirs in created or ready that has not
--    started, ended or been cancelled and whose window has not closed (consultation_timing: the configured join window
--    and overrun; a Talk Now that can no longer start stops counting, so no time value is invented).
-- 3. public.request_expire_not_sent(p_request, p_reason, p_details) returns void (volatile): ends an undecided Request
--    that never reached the attorney as expired, now, releases its Hold, and writes one system audit event
--    consultation_request.expired with the reason and "not_sent": true. The S7 trigger releases its payment (release
--    requested in the same transaction); the attorney is never notified (the Request never entered awaiting_attorney).
--
-- Replaced forward (create or replace; the same signatures, results, languages, volatilities, security modes,
-- search_paths, owners and privileges; each body copied from its latest definition with only the marked changes):
-- 4. public.policy_parameters_approvable (latest 20261203050000_dev_001_attorney_profile_photos): the scheduling branch
--    also accepts the four optional keys above within those bounds (consultation_overrun_seconds already accepts 0).
-- 5. public.scheduling_evaluate_bookability (latest 20261120030000_mvp_001_s4_holds_bookability): the instant
--    evaluation records one more factor, talk_now (reason talk_now_busy or talk_now_free), and is not bookable while
--    the attorney is engaged in another Talk Now (attorney_talk_now_engaged, the context Request itself excepted).
--    Request creation, the attorney's acceptance and the payment confirmation read it under the attorney's scheduling
--    lock (scheduling_lock_attorney, the per-attorney transaction lock every command changing the attorney's Requests
--    takes first), so two clients racing for one attorney are serialized and the second is refused (not_available,
--    talk_now_busy), and a second acceptance is refused (not_bookable, talk_now_busy).
-- 6. public.discovery_available_now (latest 20261215010000_dev_001_booking_flow_reads): Available Now is false while
--    the attorney is engaged in a Talk Now (attorney_talk_now_engaged), the same rule request creation applies: an
--    unpaid Talk Now in created or payment_authorized now counts, and an accepted Talk Now not yet started counts until
--    its window closes (instead of until the attorney's Talk Now intent was turned on again).
-- 7. public.request_create (latest 20261220090000_dev_001_booking_matter_match):
--    - before any row is written, a client who has another Request in created, payment_authorized or slot_held that
--      is not past its deadline, quote or Hold is refused with the new outcome payment_pending and that Request's id
--      (one unpaid reservation per client);
--    - a Talk Now while the client has an instant Request in created, payment_authorized or awaiting_attorney (not
--      past due), or an accepted instant Consultation not ended or cancelled (live, or not started while its window is
--      open), is refused with the new outcome talk_now_open and that Request's id (one open Talk Now per client);
--    - a scheduled Request whose slot overlaps a confirmed Booking of the client, or an active Hold of one of the
--      client's undecided Requests, is refused not_available with the problem client_overlap (touching is allowed);
--    - the payment flow is read once before the Request is written; when it authorizes before the attorney decision
--      and the path's reservation key is set, the stored response deadline starts as now plus the reservation
--      instead of the response window, which also bounds the Hold (scheduling_acquire_hold: the earliest of the Hold
--      window, the slot start less the pre-slot interval, the deadline and the quote); unset, it is the response
--      window as before. The audit event records the reservation. Everything else is unchanged.
-- 8. public.payment_advance_request (latest 20261202010000_dev_001_talk_now_response_window):
--    - instant: before the Request reaches the attorney, instant Bookability is evaluated again (presence, intent,
--      not in a consultation, not engaged in another Talk Now; recorded); when it is not bookable the Request is ended
--      not sent (request_expire_not_sent, reason attorney_unavailable) and its authorization released at once;
--    - scheduled (slot_held -> awaiting_attorney): when scheduled_payment_reservation_seconds is set, the Hold's expiry
--      and the response deadline are extended once, later only, to the earliest of now plus the scheduled response
--      window, now plus the Hold window, the slot start less the pre-slot interval and the quote's validity (the
--      attorney's window runs from the payment confirmation), both recorded in the audit event; when
--      scheduled_minimum_response_seconds is set and the time left to the attorney (the earlier of that deadline and
--      the quote) is shorter, the Request is ended not sent (reason response_time_too_short) and its authorization
--      released. With both keys unset the scheduled path is unchanged. The at-acceptance flows are unchanged.
-- 9. public.payment_confirm_authorization (latest 20261127180000_mvp_001_s11_review_corrections): when the Request
--    was ended not sent by payment_advance_request, nothing more is done (no capture is requested; the release is
--    already requested). Everything else is unchanged.
-- 10. public.consultation_request_integrity (latest 20261220030000_dev_001_scheduled_response_deadline): one more
--    exception to "a response deadline is fixed once set": in the update of a scheduled Request from slot_held to
--    awaiting_attorney, while it has an authorized payment, the deadline may move later, to at most now plus the
--    scheduled response window and now plus the Hold window, no later than its own unreleased Hold's slot start less
--    the pre-slot interval and the quote's validity. It can never move twice (the Request never returns to slot_held).
-- 11. public.slot_hold_integrity (latest 20261120010000_mvp_001_s4_scheduling_integrity): besides ending once, an
--    active Hold's expiry may move later exactly once: only the expiry changes, to exactly its scheduled Request's
--    response deadline while that Request is awaiting_attorney with an authorized payment, never beyond the slot start
--    less the pre-slot interval (a second extension would need the deadline to move again, which the Request guard
--    refuses). enforce_scheduling_conflicts re-checks the extended Hold as before.
-- 12. public.client_request_decision (latest 20261124020000_mvp_001_s8_attorney_decision): an expired Request that
--    never reached the attorney (decision_request_offered false: its payment was not confirmed in time, or it was ended
--    not sent) answers the ended reason not_sent instead of expired.
-- Dropped and created again with one more result column (arguments, language, volatility, security mode,
-- search_path, owner, privileges and comment otherwise as before):
-- 13. public.attorney_requests and public.attorney_request (20261124020000): offered_at, the instant the Request
--    reached the attorney (the first audit event recording it entering awaiting_attorney: the payment confirmation, or
--    the creation under an at-acceptance flow), else its creation.
-- 14. public.client_referral_response_window (20261215010000): also payment_reservation_seconds (when the Referral's
--    payment flow authorizes before the attorney decision: the path's reservation key, or the response window when it
--    is unset; otherwise null) and hold_pre_slot_interval_seconds (the scheduled path only), for the Review's
--    "Complete payment within" and "ending no later than" lines.
--
-- No relation, column, constraint, index, trigger, policy, type, capability code, seed or default is added or changed.
-- Requests, Holds and payments recorded before this migration keep their stored values.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies of the
-- replaced functions, recreate the three dropped reads with their earlier results and drop the three added functions;
-- nothing they store is new.

-- ---------------------------------------------------------------------------
-- The optional scheduling keys (internal).
-- ---------------------------------------------------------------------------

create function public.scheduling_optional_parameter(p_jurisdiction uuid, p_key text, p_as_of timestamptz)
returns bigint
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_minimum numeric;
  v_maximum numeric;
  v_id uuid;
  v_value jsonb;
begin
  select b.minimum, b.maximum
  into v_minimum, v_maximum
  from (
    values
      ('scheduled_payment_reservation_seconds', 1, 2592000),
      ('instant_payment_reservation_seconds', 1, 2592000),
      ('scheduled_minimum_response_seconds', 1, 2592000),
      ('booking_horizon_days', 1, 56)
  ) as b(key, minimum, maximum)
  where b.key = p_key;
  if v_minimum is null or p_jurisdiction is null or p_as_of is null then
    return null;
  end if;
  select p.policy_version_id into v_id
  from public.scheduling_policy('scheduling', p_jurisdiction, p_as_of) as p
  where p.outcome = 'selected';
  if v_id is null then
    return null;
  end if;
  select v.parameters -> p_key into v_value from public.policy_versions as v where v.id = v_id;
  if v_value is null or not public.pricing_integer_within(v_value, v_minimum, v_maximum) then
    return null;
  end if;
  return (v_value #>> '{}')::numeric::bigint;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Approval validation (latest 20261203050000): the four optional scheduling keys.
-- ---------------------------------------------------------------------------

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
        ),
        false)
    when 'notification' then
      coalesce(
        jsonb_typeof(p_parameters) is distinct from 'object'
        or public.notification_parameters_valid(p_parameters),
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

-- ---------------------------------------------------------------------------
-- Talk Now, one at a time per attorney (internal).
-- ---------------------------------------------------------------------------

create function public.attorney_talk_now_engaged(p_attorney uuid, p_except_request uuid)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select p_attorney is not null
    and (
      exists (
        select 1
        from public.consultation_requests as r
        where r.selected_attorney_id = p_attorney
          and r.request_path = 'instant'
          and r.id is distinct from p_except_request
          and r.state in ('created', 'payment_authorized', 'awaiting_attorney')
          and not coalesce(public.request_expired_due(r.id), false)
      )
      or exists (
        select 1
        from public.consultations as c
        where c.attorney_id = p_attorney
          and c.request_path = 'instant'
          and c.consultation_request_id is distinct from p_except_request
          and c.state in ('created', 'ready')
          and c.started_at is null
          and c.ended_at is null
          and exists (
            select 1
            from public.consultation_timing(c.id, clock_timestamp()) as t
            where t.outcome = 'selected'
              and t.closes_at > clock_timestamp()
          )
      )
    );
$function$;

-- ---------------------------------------------------------------------------
-- Bookability (latest 20261120030000): the talk_now factor of the instant evaluation.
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
-- Available Now (latest 20261215010000): the request creation's own Talk Now rule.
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
  return not public.attorney_talk_now_engaged(p_attorney, null);
end;
$function$;

-- ---------------------------------------------------------------------------
-- Request creation (latest 20261220090000_dev_001_booking_matter_match.sql).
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
              c.started_at is not null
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

    -- 3. The Request, with its duration and the client's message as given.
    insert into public.consultation_requests (
      intake_id, client_id, selected_attorney_id, referral_id, request_path,
      referral_policy_version_id, requested_modality, requested_duration_minutes, client_message,
      state, response_deadline_at
    ) values (
      v_intake, v_client, v_referral.attorney_id, p_referral_id, p_path,
      v_referral_policy, p_modality, p_duration_minutes, p_client_message,
      'created', clock_timestamp() + make_interval(secs => coalesce(v_reservation, v_window.window_seconds))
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
-- A Request ended before it reached the attorney (internal).
-- ---------------------------------------------------------------------------

create function public.request_expire_not_sent(
  p_request public.consultation_requests,
  p_reason text,
  p_details jsonb
)
returns void
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_hold public.slot_holds;
  v_hold_answer text;
  v_jurisdiction uuid;
begin
  update public.consultation_requests as r
  set state = 'expired',
      expired_at = clock_timestamp()
  where r.id = p_request.id;
  select h.* into v_hold
  from public.slot_holds as h
  where h.consultation_request_id = p_request.id
    and h.released_at is null;
  if v_hold.id is not null then
    v_hold_answer := public.scheduling_release_hold(v_hold.id);
  end if;
  select f.jurisdiction_id into v_jurisdiction from public.referrals as f where f.id = p_request.referral_id;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    null, 'system', 'consultation_request.expired', 'consultation_request', p_request.id,
    jsonb_build_object('state', p_request.state, 'response_deadline_at', p_request.response_deadline_at),
    jsonb_build_object(
      'state', 'expired',
      'not_sent', true,
      'hold_id', v_hold.id,
      'hold_ended', v_hold_answer is not null
    ) || coalesce(p_details, '{}'::jsonb),
    p_reason, null, v_jurisdiction, clock_timestamp()
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- The payment confirmation (latest 20261202010000_dev_001_talk_now_response_window.sql).
-- ---------------------------------------------------------------------------

create or replace function public.payment_advance_request(p_payment public.payment_transactions)
returns boolean
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_request public.consultation_requests;
  v_parameters jsonb;
  v_before text;
  v_now timestamptz;
  v_jurisdiction uuid;
  v_window integer;
  v_deadline timestamptz;
  v_eligibility uuid;
  v_bookable text;
  v_bookability uuid;
  v_problem text;
  v_hold public.slot_holds;
  v_scheduling jsonb;
  v_quote_until timestamptz;
  v_minimum bigint;
  v_extended boolean := false;
begin
  select r.* into v_request from public.consultation_requests as r where r.id = p_payment.consultation_request_id;
  select v.parameters into v_parameters from public.policy_versions as v where v.id = p_payment.payment_flow_policy_version_id;
  if not public.payment_flow_parameters_valid(v_parameters)
     or (v_parameters -> v_request.request_path ->> 'authorization') is distinct from 'before_attorney_decision' then
    return false;
  end if;
  v_before := v_request.state;
  v_deadline := v_request.response_deadline_at;
  v_now := clock_timestamp();
  select f.jurisdiction_id into v_jurisdiction from public.referrals as f where f.id = v_request.referral_id;
  v_quote_until := (public.payment_current_fee_calculation(v_request.id)).quote_valid_until;
  if v_request.request_path = 'instant' and v_request.state = 'created' then
    -- DEV-001 release 6 staging fixes (owner decision of 2026-12-07): the attorney's instant Bookability again, now,
    -- before the Request reaches them (recorded); an attorney no longer bookable is never sent the Request.
    select e.eligibility_evaluation_id into v_eligibility
    from public.bookability_evaluations as e
    where e.context_type = 'consultation_request'
      and e.context_id = v_request.id
    order by e.evaluated_at desc, e.id desc
    limit 1;
    select b.result, b.evaluation_id into v_bookable, v_bookability
    from public.scheduling_evaluate_bookability(
      v_request.selected_attorney_id, v_eligibility, 'consultation_request', v_request.id,
      v_request.requested_modality, null, null
    ) as b;
    if v_bookable = 'not_bookable' then
      select f ->> 'reason' into v_problem
      from public.bookability_evaluations as e
      cross join lateral jsonb_array_elements(e.constraint_results) with ordinality as x(f, n)
      where e.id = v_bookability
        and (f ->> 'passed') is distinct from 'true'
      order by x.n
      limit 1;
      perform public.request_expire_not_sent(
        v_request, 'attorney_unavailable',
        jsonb_build_object(
          'payment_transaction_id', p_payment.id,
          'bookability_evaluation_id', v_bookability,
          'problem', coalesce(v_problem, 'not_bookable')
        )
      );
      return false;
    end if;
    -- DEV-001: the instant response window restarts now, when the Request reaches the attorney.
    select w.window_seconds into v_window
    from public.request_response_window(v_jurisdiction, 'instant', v_now) as w
    where w.outcome = 'selected';
    if v_window is not null then
      v_deadline := greatest(
        v_request.response_deadline_at,
        least(
          v_now + make_interval(secs => v_window),
          coalesce(v_quote_until, 'infinity'::timestamptz)
        )
      );
    end if;
    update public.consultation_requests as r set state = 'payment_authorized' where r.id = v_request.id;
    update public.consultation_requests as r
    set state = 'awaiting_attorney',
        response_deadline_at = v_deadline
    where r.id = v_request.id;
  elsif v_request.request_path = 'scheduled' and v_request.state = 'slot_held' then
    select h.* into v_hold
    from public.slot_holds as h
    where h.consultation_request_id = v_request.id
      and h.released_at is null;
    -- DEV-001 release 6 staging fixes (reconciliation A-A1): with a scheduled reservation configured, the attorney's
    -- window runs from now, once, later only: the earliest of now plus the scheduled response window, now plus the
    -- Hold window, the slot start less the pre-slot interval and the quote's validity.
    if v_hold.id is not null
       and public.scheduling_optional_parameter(v_jurisdiction, 'scheduled_payment_reservation_seconds', v_now) is not null then
      select w.window_seconds into v_window
      from public.request_response_window(v_jurisdiction, 'scheduled', v_now) as w
      where w.outcome = 'selected';
      select p.parameters into v_scheduling
      from public.scheduling_policy('scheduling', v_jurisdiction, v_now) as p
      where p.outcome = 'selected';
      if v_window is not null and v_scheduling is not null then
        v_deadline := greatest(
          v_request.response_deadline_at,
          least(
            v_now + make_interval(secs => v_window),
            v_now + make_interval(secs => (v_scheduling ->> 'hold_response_window_seconds')::bigint),
            v_hold.slot_start_at - make_interval(secs => (v_scheduling ->> 'hold_pre_slot_interval_seconds')::bigint),
            coalesce(v_quote_until, 'infinity'::timestamptz)
          )
        );
        v_extended := v_deadline > v_request.response_deadline_at and v_deadline > v_hold.expires_at;
      end if;
    end if;
    -- DEV-001 release 6 staging fixes (reconciliation A-A9): a configured minimum response time; a Request that would
    -- leave the attorney less is never sent and its authorization is released.
    v_minimum := public.scheduling_optional_parameter(v_jurisdiction, 'scheduled_minimum_response_seconds', v_now);
    if v_minimum is not null
       and least(v_deadline, coalesce(v_quote_until, 'infinity'::timestamptz)) - v_now
           < make_interval(secs => v_minimum) then
      perform public.request_expire_not_sent(
        v_request, 'response_time_too_short',
        jsonb_build_object(
          'payment_transaction_id', p_payment.id,
          'minimum_response_seconds', v_minimum,
          'response_deadline_at', v_deadline
        )
      );
      return false;
    end if;
    update public.consultation_requests as r
    set state = 'awaiting_attorney',
        response_deadline_at = v_deadline
    where r.id = v_request.id;
    if v_extended then
      update public.slot_holds as h
      set expires_at = v_deadline
      where h.id = v_hold.id;
    end if;
  else
    return false;
  end if;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    null, 'system', 'consultation_request.payment_authorized', 'consultation_request', v_request.id,
    jsonb_build_object(
      'state', v_before,
      'response_deadline_at', v_request.response_deadline_at,
      'hold_expires_at', v_hold.expires_at
    ),
    jsonb_build_object(
      'state', 'awaiting_attorney',
      'payment_transaction_id', p_payment.id,
      'response_deadline_at', v_deadline,
      'hold_expires_at', case when v_extended then v_deadline else v_hold.expires_at end,
      'bookability_evaluation_id', v_bookability
    ),
    'payment_authorized',
    jsonb_build_array(
      jsonb_build_object('policy_type_code', 'payment_flow', 'policy_version_id', p_payment.payment_flow_policy_version_id)
    ),
    p_payment.jurisdiction_id, clock_timestamp()
  );
  return true;
end;
$function$;
create or replace function public.payment_confirm_authorization(
  p_payment public.payment_transactions,
  p_reference text,
  p_amount bigint,
  p_currency text,
  p_source_type text,
  p_source_id uuid,
  p_actor_type text
)
returns text
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_fee public.fee_calculations;
  v_after public.payment_transactions;
  v_parameters jsonb;
  v_request public.consultation_requests;
  v_problem text;
  v_consultation public.consultations;
begin
  select c.* into v_fee from public.fee_calculations as c where c.id = p_payment.fee_calculation_id;
  if p_amount is distinct from v_fee.total_client_amount_minor or p_currency is distinct from p_payment.currency_code::text then
    update public.payment_transactions as pt
    set state = 'release_pending',
        authorized_at = clock_timestamp(),
        amount_authorized_minor = p_amount,
        provider_payment_reference = p_reference
    where pt.id = p_payment.id
    returning pt.* into v_after;
    perform public.payment_audit(null, p_actor_type, 'payment.release_requested', p_payment, v_after, 'amount_mismatch');
    perform public.payment_enqueue('payment.release', 'payment_transaction', p_payment.id);
    perform public.payment_open_exception(
      p_source_type, p_source_id, p_payment.id, 'amount_mismatch', 'critical',
      jsonb_build_object(
        'expected_amount_minor', v_fee.total_client_amount_minor,
        'expected_currency_code', p_payment.currency_code,
        'observed_amount_minor', p_amount,
        'observed_currency_code', p_currency
      )
    );
    return 'contradiction';
  end if;
  update public.payment_transactions as pt
  set state = 'authorized',
      authorized_at = clock_timestamp(),
      amount_authorized_minor = p_amount,
      provider_payment_reference = p_reference
  where pt.id = p_payment.id
  returning pt.* into v_after;
  perform public.payment_audit(null, p_actor_type, 'payment.authorized', p_payment, v_after, 'authorization_confirmed');
  perform public.payment_advance_request(v_after);
  -- DEV-001 release 6 staging fixes: a Request ended not sent at the confirmation (its authorization is already being
  -- released by the S7 trigger) requests nothing more.
  if exists (
    select 1 from public.consultation_requests as r
    where r.id = v_after.consultation_request_id
      and r.state = 'expired'
  ) then
    return 'applied';
  end if;
  -- MVP-001 S11 review correction R1: an authorization confirmed after the Consultation was cancelled or ended
  -- without being performed (no_show, technical_failure) requests no capture: the payment stays authorized and the
  -- Consultation's open financial review item (cancellation_payment_review or outcome_payment_review) is reused or
  -- opened; release or capture stays a human decision (PM INV-11). Read without a lock: the payment is the last
  -- object of the canonical lock order and is already locked by the caller.
  select c.* into v_consultation
  from public.consultations as c
  where c.consultation_request_id = v_after.consultation_request_id;
  if v_consultation.state in ('cancelled', 'no_show', 'technical_failure') then
    perform public.payment_open_exception(
      'consultation', v_consultation.id, v_after.id,
      case v_consultation.state when 'cancelled' then 'cancellation_payment_review' else 'outcome_payment_review' end,
      'high',
      jsonb_build_object(
        'event', 'authorization_confirmed_after_end',
        'consultation_state', v_consultation.state,
        'outcome_code', v_consultation.outcome_code,
        'payment_state', v_after.state
      )
    );
    return 'applied';
  end if;
  select r.* into v_request from public.consultation_requests as r where r.id = v_after.consultation_request_id;
  select v.parameters into v_parameters from public.policy_versions as v where v.id = v_after.payment_flow_policy_version_id;
  if public.payment_flow_parameters_valid(v_parameters)
     and (
       (v_parameters -> v_request.request_path ->> 'capture') = 'at_authorization'
       or (v_request.state = 'accepted' and (v_parameters -> v_request.request_path ->> 'capture') = 'at_attorney_acceptance')
     ) then
    -- MVP-001 S11 (D3): in a production-class database the four-way gate is re-run for the payment's recorded
    -- versions before the capture is requested; a closed gate requests nothing and opens a critical review item.
    v_problem := public.payment_capture_gate_problem(v_after);
    if v_problem is null then
      perform public.payment_request_capture(v_after.id);
    else
      perform public.payment_open_exception(
        'payment_transaction', v_after.id, v_after.id, 'capture_gate_closed', 'critical',
        jsonb_build_object(
          'problem', v_problem,
          'capture', v_parameters -> v_request.request_path ->> 'capture',
          'request_state', v_request.state,
          'payment_state', v_after.state
        )
      );
    end if;
  end if;
  return 'applied';
end;
$function$;

-- ---------------------------------------------------------------------------
-- The Request guard (latest 20261220030000_dev_001_scheduled_response_deadline.sql).
-- ---------------------------------------------------------------------------

create or replace function public.consultation_request_integrity()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_restart boolean;
  v_jurisdiction uuid;
  v_window integer;
  v_scheduling jsonb;
begin
  if tg_op = 'TRUNCATE' or tg_op = 'DELETE' then
    raise exception 'public.consultation_requests rows are never deleted'
      using errcode = '55000';
  end if;
  if tg_op = 'INSERT' then
    if new.state is distinct from 'created' then
      raise exception 'a consultation request is created in state created'
        using errcode = '23514';
    end if;
    return new;
  end if;
  if new.id is distinct from old.id
     or new.intake_id is distinct from old.intake_id
     or new.client_id is distinct from old.client_id
     or new.selected_attorney_id is distinct from old.selected_attorney_id
     or new.referral_id is distinct from old.referral_id
     or new.request_path is distinct from old.request_path
     or new.referral_policy_version_id is distinct from old.referral_policy_version_id
     or new.requested_modality is distinct from old.requested_modality
     or new.requested_duration_minutes is distinct from old.requested_duration_minutes
     or new.client_message is distinct from old.client_message
     or new.created_at is distinct from old.created_at then
    raise exception 'a consultation request keeps its identity and creation facts'
      using errcode = '55000';
  end if;
  if old.state in ('accepted', 'declined', 'expired', 'cancelled')
     and to_jsonb(new) is distinct from to_jsonb(old) then
    raise exception 'a consultation request in a terminal state is immutable'
      using errcode = '55000';
  end if;
  if old.response_deadline_at is not null
     and new.response_deadline_at is distinct from old.response_deadline_at then
    -- DEV-001: the one restart of an instant Request's window when it reaches the attorney (an authorized payment,
    -- payment_authorized -> awaiting_attorney), only later and never beyond the policy's window from now.
    v_restart := false;
    -- DEV-001 release 6 staging fixes (M1): the one cap of a scheduled Request's deadline when its Hold is taken
    -- (created -> slot_held), only earlier and exactly to that Hold's expiry.
    if old.request_path = 'scheduled'
       and old.state = 'created'
       and new.state = 'slot_held'
       and new.response_deadline_at is not null
       and new.response_deadline_at < old.response_deadline_at then
      v_restart := exists (
        select 1
        from public.slot_holds as h
        where h.consultation_request_id = old.id
          and h.released_at is null
          and h.expires_at = new.response_deadline_at
      );
    end if;
    -- DEV-001 release 6 staging fixes (reconciliation A-A1): the one extension of a scheduled Request's deadline when
    -- its payment is confirmed (slot_held -> awaiting_attorney, an authorized payment), only later, to at most now
    -- plus the scheduled response window and the Hold window, never beyond its Hold's slot start less the pre-slot
    -- interval or the quote's validity.
    if old.request_path = 'scheduled'
       and old.state = 'slot_held'
       and new.state = 'awaiting_attorney'
       and new.response_deadline_at is not null
       and new.response_deadline_at > old.response_deadline_at
       and exists (
         select 1
         from public.payment_transactions as pt
         where pt.consultation_request_id = old.id
           and pt.state = 'authorized'
       ) then
      select f.jurisdiction_id into v_jurisdiction from public.referrals as f where f.id = old.referral_id;
      select w.window_seconds into v_window
      from public.request_response_window(v_jurisdiction, 'scheduled', clock_timestamp()) as w
      where w.outcome = 'selected';
      select p.parameters into v_scheduling
      from public.scheduling_policy('scheduling', v_jurisdiction, clock_timestamp()) as p
      where p.outcome = 'selected';
      v_restart := v_window is not null
        and v_scheduling is not null
        and new.response_deadline_at <= clock_timestamp() + make_interval(secs => v_window)
        and new.response_deadline_at
            <= clock_timestamp() + make_interval(secs => (v_scheduling ->> 'hold_response_window_seconds')::bigint)
        and new.response_deadline_at
            <= coalesce((public.payment_current_fee_calculation(old.id)).quote_valid_until, 'infinity'::timestamptz)
        and exists (
          select 1
          from public.slot_holds as h
          where h.consultation_request_id = old.id
            and h.released_at is null
            and new.response_deadline_at <= h.slot_start_at
              - make_interval(secs => (v_scheduling ->> 'hold_pre_slot_interval_seconds')::bigint)
        );
    end if;
    if old.request_path = 'instant'
       and old.state = 'payment_authorized'
       and new.state = 'awaiting_attorney'
       and new.response_deadline_at is not null
       and new.response_deadline_at > old.response_deadline_at then
      if exists (
        select 1
        from public.payment_transactions as pt
        where pt.consultation_request_id = old.id
          and pt.state = 'authorized'
      ) then
        select f.jurisdiction_id into v_jurisdiction from public.referrals as f where f.id = old.referral_id;
        select w.window_seconds into v_window
        from public.request_response_window(v_jurisdiction, 'instant', clock_timestamp()) as w
        where w.outcome = 'selected';
        v_restart := v_window is not null
          and new.response_deadline_at <= clock_timestamp() + make_interval(secs => v_window);
      end if;
    end if;
    if not v_restart then
      raise exception 'a consultation request response deadline is fixed once set'
        using errcode = '55000';
    end if;
  end if;
  if old.engagement_policy_version_id is not null
     and new.engagement_policy_version_id is distinct from old.engagement_policy_version_id then
    raise exception 'a consultation request engagement policy version is set once'
      using errcode = '55000';
  end if;
  if new.state is distinct from old.state and not (
       (old.request_path = 'instant' and old.state = 'created' and new.state = 'payment_authorized')
       or (old.request_path = 'instant' and old.state = 'payment_authorized' and new.state = 'awaiting_attorney')
       or (old.request_path = 'scheduled' and old.state = 'created' and new.state = 'slot_held')
       or (old.request_path = 'scheduled' and old.state = 'slot_held' and new.state = 'awaiting_attorney')
       or (old.state = 'awaiting_attorney' and new.state in ('accepted', 'declined'))
       or (old.state in ('created', 'payment_authorized', 'slot_held', 'awaiting_attorney')
           and new.state in ('cancelled', 'expired'))
     ) then
    raise exception 'consultation request transition % -> % is not permitted', old.state, new.state
      using errcode = '55000';
  end if;
  return new;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The Hold guard (latest 20261120010000_mvp_001_s4_scheduling_integrity.sql).
-- ---------------------------------------------------------------------------

create or replace function public.slot_hold_integrity()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  if tg_op = 'TRUNCATE' or tg_op = 'DELETE' then
    raise exception 'public.slot_holds rows are never deleted'
      using errcode = '55000';
  end if;
  if old.released_at is not null and to_jsonb(new) is distinct from to_jsonb(old) then
    raise exception 'an ended slot hold is immutable'
      using errcode = '55000';
  end if;
  if (to_jsonb(new) - 'released_at' - 'release_reason')
     is distinct from (to_jsonb(old) - 'released_at' - 'release_reason') then
    -- DEV-001 release 6 staging fixes (reconciliation A-A1): the one extension of an active Hold when its scheduled
    -- Request's payment is confirmed: only the expiry, later, to exactly the Request's response deadline while it is
    -- awaiting_attorney with an authorized payment, never beyond the slot start less the pre-slot interval.
    if not (
      (to_jsonb(new) - 'expires_at') = (to_jsonb(old) - 'expires_at')
      and new.expires_at > old.expires_at
      and exists (
        select 1
        from public.consultation_requests as r
        join public.referrals as f on f.id = r.referral_id
        cross join lateral public.scheduling_policy('scheduling', f.jurisdiction_id, clock_timestamp()) as p
        where r.id = old.consultation_request_id
          and r.request_path = 'scheduled'
          and r.state = 'awaiting_attorney'
          and r.response_deadline_at = new.expires_at
          and p.outcome = 'selected'
          and new.expires_at
              <= old.slot_start_at - make_interval(secs => (p.parameters ->> 'hold_pre_slot_interval_seconds')::bigint)
          and exists (
            select 1
            from public.payment_transactions as pt
            where pt.consultation_request_id = r.id
              and pt.state = 'authorized'
          )
      )
    ) then
      raise exception 'a slot hold changes only by ending once'
        using errcode = '55000';
    end if;
  end if;
  return new;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The client's view of the decision (latest 20261124020000): not sent.
-- ---------------------------------------------------------------------------

create or replace function public.client_request_decision(p_request_id uuid)
returns table (
  request_id uuid,
  state text,
  decided_at timestamptz,
  ended_reason text,
  consultation_id uuid,
  consultation_state text,
  booking_starts_at timestamptz,
  booking_ends_at timestamptz,
  intake_id uuid
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    r.id,
    r.state,
    coalesce(r.accepted_at, r.declined_at),
    -- DEV-001 release 6 staging fixes (reconciliation A-A4): an expired Request that never reached the attorney.
    case
      when r.state = 'expired' and not coalesce(public.decision_request_offered(r.id), false) then 'not_sent'
      else public.decision_ended_reason(r.id)
    end,
    k.id,
    k.state,
    b.starts_at,
    b.ends_at,
    r.intake_id
  from public.users as u
  join public.client_profiles as cp on cp.user_id = u.id
  join public.consultation_requests as r on r.client_id = cp.id and r.id = p_request_id
  left join public.consultations as k on k.consultation_request_id = r.id
  left join public.bookings as b on b.consultation_id = k.id and b.status = 'confirmed'
  where p_request_id is not null
    and u.auth_user_id = auth.uid()
    and u.account_state = 'active';
$function$;

-- ---------------------------------------------------------------------------
-- The attorney's Requests (20261124020000): offered_at.
-- ---------------------------------------------------------------------------

drop function public.attorney_requests();
drop function public.attorney_request(uuid);

create function public.attorney_requests()
returns table (
  request_id uuid,
  request_path text,
  requested_modality text,
  duration_minutes integer,
  slot_start_at timestamptz,
  slot_end_at timestamptz,
  attorney_listed_price_minor bigint,
  platform_fee_minor bigint,
  currency_code text,
  response_deadline_at timestamptz,
  decide_by timestamptz,
  expired_due boolean,
  created_at timestamptz,
  offered_at timestamptz
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  with me as (
    select p.id
    from public.attorney_profiles as p
    join public.users as u on u.id = p.user_id
    where u.auth_user_id = auth.uid()
      and u.account_state = 'active'
      and p.profile_state = 'approved'
      and public.current_session_aal2() is true
  )
  select
    r.id,
    r.request_path,
    r.requested_modality,
    r.requested_duration_minutes,
    h.slot_start_at,
    h.slot_end_at,
    c.attorney_listed_price_minor,
    c.platform_fee_minor,
    c.currency_code::text,
    r.response_deadline_at,
    public.decision_deadline(r.id),
    coalesce(public.request_expired_due(r.id), false),
    r.created_at,
    coalesce(
      (
        select min(a.occurred_at)
        from public.audit_events as a
        where a.resource_type = 'consultation_request'
          and a.resource_id = r.id
          and a.after_snapshot ->> 'state' = 'awaiting_attorney'
      ),
      r.created_at
    )
  from me
  join public.consultation_requests as r on r.selected_attorney_id = me.id and r.state = 'awaiting_attorney'
  left join public.slot_holds as h on h.consultation_request_id = r.id
  left join lateral public.payment_current_fee_calculation(r.id) as c on true
  order by public.decision_deadline(r.id) nulls last, r.id
  limit 200;
$function$;

create function public.attorney_request(p_request_id uuid)
returns table (
  request_id uuid,
  state text,
  expired_due boolean,
  request_path text,
  requested_modality text,
  duration_minutes integer,
  slot_start_at timestamptz,
  slot_end_at timestamptz,
  attorney_listed_price_minor bigint,
  platform_fee_minor bigint,
  currency_code text,
  response_deadline_at timestamptz,
  decide_by timestamptz,
  created_at timestamptz,
  decided_at timestamptz,
  ended_reason text,
  consultation_id uuid,
  consultation_state text,
  booking_starts_at timestamptz,
  booking_ends_at timestamptz,
  offered_at timestamptz
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  with me as (
    select p.id
    from public.attorney_profiles as p
    join public.users as u on u.id = p.user_id
    where u.auth_user_id = auth.uid()
      and u.account_state = 'active'
      and p.profile_state = 'approved'
      and public.current_session_aal2() is true
  )
  select
    r.id,
    r.state,
    coalesce(public.request_expired_due(r.id), false),
    r.request_path,
    r.requested_modality,
    r.requested_duration_minutes,
    h.slot_start_at,
    h.slot_end_at,
    c.attorney_listed_price_minor,
    c.platform_fee_minor,
    c.currency_code::text,
    r.response_deadline_at,
    public.decision_deadline(r.id),
    r.created_at,
    coalesce(r.accepted_at, r.declined_at),
    public.decision_ended_reason(r.id),
    k.id,
    k.state,
    b.starts_at,
    b.ends_at,
    coalesce(
      (
        select min(a.occurred_at)
        from public.audit_events as a
        where a.resource_type = 'consultation_request'
          and a.resource_id = r.id
          and a.after_snapshot ->> 'state' = 'awaiting_attorney'
      ),
      r.created_at
    )
  from me
  join public.consultation_requests as r on r.selected_attorney_id = me.id and r.id = p_request_id
  left join public.slot_holds as h on h.consultation_request_id = r.id
  left join lateral public.payment_current_fee_calculation(r.id) as c on true
  left join public.consultations as k on k.consultation_request_id = r.id
  left join public.bookings as b on b.consultation_id = k.id and b.status = 'confirmed'
  where p_request_id is not null
    and coalesce(public.decision_request_offered(r.id), false);
$function$;

-- ---------------------------------------------------------------------------
-- The Review's response window (20261215010000): the reservation and the pre-slot interval.
-- ---------------------------------------------------------------------------

drop function public.client_referral_response_window(uuid);

create function public.client_referral_response_window(p_referral_id uuid)
returns table (
  referral_id uuid,
  request_path text,
  response_window_seconds integer,
  payment_reservation_seconds integer,
  hold_pre_slot_interval_seconds integer
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    x.referral_id,
    x.request_path,
    x.window_seconds,
    case
      when x.authorization_timing = 'before_attorney_decision' and x.window_seconds is not null then
        coalesce(
          public.scheduling_optional_parameter(
            x.jurisdiction_id, x.request_path || '_payment_reservation_seconds', clock_timestamp()
          )::integer,
          x.window_seconds
        )
    end,
    case
      when x.request_path = 'scheduled' then (
        select (p.parameters ->> 'hold_pre_slot_interval_seconds')::integer
        from public.scheduling_policy('scheduling', x.jurisdiction_id, clock_timestamp()) as p
        where p.outcome = 'selected'
      )
    end
  from (
    select
      f.referral_id,
      f.request_path,
      f.jurisdiction_id,
      (
        select w.window_seconds
        from public.request_response_window(f.jurisdiction_id, f.request_path, clock_timestamp()) as w
        where w.outcome = 'selected'
      ) as window_seconds,
      (
        select g.authorization_timing
        from public.payment_flow_for_path(f.jurisdiction_id, f.request_path, clock_timestamp()) as g
        where g.outcome = 'selected'
      ) as authorization_timing
    from public.request_client_referral(p_referral_id) as f
  ) as x;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.scheduling_optional_parameter(uuid, text, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.attorney_talk_now_engaged(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.request_expire_not_sent(public.consultation_requests, text, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function public.attorney_requests()
  from public, anon, authenticated, service_role;
grant execute on function public.attorney_requests() to authenticated;
revoke all on function public.attorney_request(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.attorney_request(uuid) to authenticated;
revoke all on function public.client_referral_response_window(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.client_referral_response_window(uuid) to authenticated;

comment on function public.scheduling_optional_parameter(uuid, text, timestamptz) is
  'DEV-001 release 6 staging fixes (internal): one optional whole-number key of the jurisdiction''s selected scheduling policy now (scheduled_ or instant_payment_reservation_seconds and scheduled_minimum_response_seconds, 1..2592000; booking_horizon_days, 1..56), or null when unset, unselected or malformed.';
comment on function public.attorney_talk_now_engaged(uuid, uuid) is
  'DEV-001 release 6 staging fixes (internal; owner decision of 2026-12-07, S8 q5 / OD #46): whether the attorney holds a Talk Now other than the given Request: an instant Request in created, payment_authorized or awaiting_attorney not past due, or an accepted instant Consultation not started, ended or cancelled whose window is open.';
comment on function public.request_expire_not_sent(public.consultation_requests, text, jsonb) is
  'DEV-001 release 6 staging fixes (internal): ends an undecided Request that never reached the attorney (expired, its Hold released, one system audit event consultation_request.expired with the reason and not_sent); the S7 trigger releases its payment.';
comment on function public.policy_parameters_approvable(text, uuid, jsonb) is
  'MVP-001 S6 (PS-A3 section 3.4) and later: a version''s parameters match its policy type''s schema before approval; DEV-001 release 6 staging fixes: the scheduling branch also accepts the optional scheduled_ and instant_payment_reservation_seconds, scheduled_minimum_response_seconds (1..2592000) and booking_horizon_days (1..56).';
comment on function public.scheduling_evaluate_bookability(uuid, uuid, text, uuid, text, timestamptz, timestamptz) is
  'MVP-001 S4 (internal): appends one immutable Bookability Evaluation recording each factor and its reason (instant: eligibility, intent, presence, not in a consultation and, DEV-001 release 6 staging fixes, not engaged in another Talk Now; scheduled: eligibility and the slot) and answers bookable or not_bookable with its id, or invalid.';
comment on function public.discovery_available_now(uuid) is
  'MVP-001 S5 (internal), DEV-001 release 6 pass 18b and staging fixes: Available Now is S4 Presence observed, no started unended Consultation and the attorney not engaged in a Talk Now (attorney_talk_now_engaged: the rule request creation applies). Display only.';
comment on function public.payment_advance_request(public.payment_transactions) is
  'MVP-001 S7 (internal): moves the Request of a payment whose authorization was confirmed to awaiting_attorney when its payment flow authorizes before the attorney decision, with one system audit event; DEV-001: the instant response window restarts at the confirmation; DEV-001 release 6 staging fixes: the instant attorney''s Bookability is evaluated again first (not bookable: ended not sent, the authorization released); a scheduled Request''s Hold and deadline are extended once to the attorney''s window from now when a scheduled reservation is configured, and a Request leaving less than a configured minimum response time is ended not sent.';
comment on function public.payment_confirm_authorization(public.payment_transactions, text, bigint, text, text, uuid, text) is
  'MVP-001 S7 (internal; MVP-001 S8: an accepted Request whose flow captures at the attorney''s acceptance is captured once its authorization is confirmed; MVP-001 S11 D3: the four-way gate before that capture; MVP-001 S11 R1: no capture once the Consultation was cancelled or ended unperformed, its financial review item reused or opened; DEV-001 release 6 staging fixes: nothing more once the Request was ended not sent): records a confirmed authorization of exactly the quoted total, or releases a mismatched one with a critical exception.';
comment on function public.consultation_request_integrity() is
  'MVP-001 S6: a Consultation Request is never deleted or truncated; it is created in state created; its identity and creation facts never change, its response deadline is fixed once set (DEV-001: except one restart when an instant Request with an authorized payment moves payment_authorized -> awaiting_attorney; M1: one cap to its Hold''s expiry when a scheduled Request moves created -> slot_held; DEV-001 release 6 staging fixes: one extension when a scheduled Request with an authorized payment moves slot_held -> awaiting_attorney, later only, within the scheduled window and the Hold window from now, the slot start less the pre-slot interval and the quote) and its engagement policy version set once; its state moves only along the DM section 9 paths and never leaves a terminal state.';
comment on function public.slot_hold_integrity() is
  'MVP-001 S4: a Slot Hold is never deleted or truncated and changes only by ending once (released_at and release_reason); DEV-001 release 6 staging fixes: an active Hold''s expiry may also move later once, to exactly its scheduled Request''s response deadline when that Request with an authorized payment is awaiting_attorney, never beyond the slot start less the pre-slot interval.';
comment on function public.client_request_decision(uuid) is
  'MVP-001 S8: the decision on one of the caller''s own Requests: decision instant, how it ended (DEV-001 release 6 staging fixes: not_sent for an expired Request that never reached the attorney), the Consultation''s state, the Booking''s times and the Intake id; nothing of the attorney''s contact details.';
comment on function public.attorney_requests() is
  'MVP-001 S8: the caller''s Requests awaiting their decision (approved attorney at aal2): path, modality, duration, held slot, attorney-side quote amounts and currency, deadlines, the expiry flag and (DEV-001 release 6 staging fixes) the instant the Request reached the attorney; nothing of the client, the message or the Intake.';
comment on function public.attorney_request(uuid) is
  'MVP-001 S8: one Request offered to the caller (approved attorney at aal2) with the queue facts, its outcome, the Consultation''s state, the Booking''s times and (DEV-001 release 6 staging fixes) the instant the Request reached the attorney; nothing of the client, the message or the Intake.';
comment on function public.client_referral_response_window(uuid) is
  'DEV-001 release 6 (pass 18b) and staging fixes: for one of the caller''s own Referrals, its request path, the response window request creation would give it now, the unpaid reservation (when its payment flow authorizes before the attorney decision: the path''s reservation key, or the window when unset) and the scheduled pre-slot interval; another client''s, an unknown and a null id answer no row alike.';
