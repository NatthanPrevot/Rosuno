-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, phase P4 (the complete scheduling model), completion: the Talk Now calendar block follows the
-- configuration, the confirmation's Talk Now fit and Model S run under the per-attorney lock, the Model S deadline is
-- never cut by the Hold window, the attorney's email switch covers new requests and consultation reminders, and the
-- client can read why a paid Request was not sent. No timing value, seed or default is introduced; no money moves.
--
-- Anti-duplication (the one relation changed): public.notification_preferences (20261221020000) stays the only home
-- of a person's opt-out of an optional notification; the attorney's email switch is one more code in it
-- (attorney_email), not a new relation. The notification policy (global configuration) holds no person's choice.
--
-- Changed (constraint): notification_preferences_code_check admits 'consultation_reminders' and 'attorney_email'.
--
-- Replaced forward (signature, volatility, security mode, search_path, owner and privileges kept; each body copied
-- from its latest definition with only the marked lines added or changed):
-- 1. attorney_schedule_calendar (20261221030000): the 'consultation' entry (a live or accepted Talk Now) only while
--    the bookability policy is selected for the platform and the Consultation's jurisdiction has the Talk Now fit on
--    (scheduling_model_policy.fit_enabled); with the P4 keys unset the calendar answers as before P4.
-- 2. payment_advance_request (20261221050000): takes scheduling_lock_attorney(the Request's attorney) before the Talk
--    Now fit (the instant Bookability) and Model S read the protected intervals (reentrant: its caller,
--    payment_apply_observation, already holds it); under Model S the deadline is greatest(the current deadline,
--    least(D, the quote's validity)) (the Hold window term removed: P4-M3 "D replaces CS 1's bound"); the Hold expiry
--    follows as before.
-- 3. consultation_request_integrity (20261220110000): the one extension at the payment confirmation keeps every bound
--    (later only, at most now plus the scheduled response window, the slot start less the pre-slot interval and the
--    quote's validity) and drops the Hold window bound only when the jurisdiction's selected scheduling version has
--    Model S on (D is within the scheduled ceiling and the slot start less the pre-slot interval by construction).
-- 4. notification_email_wanted, notification_set_preference and notification_preferences() (20261221020000): the
--    code attorney_email ("New requests and consultation reminders": off stops the email of request_awaiting_decision
--    and of consultation_reminder); consultation_reminders keeps stopping the reminder email; a type the notification
--    policy marks critical is always wanted (preferences govern optional types only); the in-app Notification is
--    always created (notification_emit unchanged). notification_preferences() answers one row per code.
--
-- Added (client read: stable, security definer, the pinned search_path, executable by authenticated only):
-- 5. public.client_request_not_sent_reason(p_request_id uuid) returns table (reason text): for the caller's own
--    Request that ended before it reached the attorney (expired, never offered), the reason of its not-sent end, one
--    of not_offered (the scheduled start is no longer offered), no_length_fits (no full Talk Now fits) or other; no
--    row otherwise. Read from the end's own audit event (consultation_request.expired, not_sent). Writes nothing.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies and
-- constraint (after removing attorney_email rows) and drop client_request_not_sent_reason.

-- ---------------------------------------------------------------------------
-- The attorney's calendar (latest 20261221030000): the Talk Now block follows the configuration.
-- ---------------------------------------------------------------------------

create or replace function public.attorney_schedule_calendar(p_from_date date, p_day_count integer)
returns table (
  entry_kind text,
  entry_id uuid,
  starts_at timestamptz,
  ends_at timestamptz,
  timezone_name text,
  local_date date,
  entry_state text,
  reason_code text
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
      -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (preparation scope).
      and public.attorney_assurance_met('preparation') is true
      and p_from_date is not null
      and p_day_count between 1 and 31
      and p_from_date between (statement_timestamp() at time zone 'UTC')::date - 31
                          and (statement_timestamp() at time zone 'UTC')::date + 3653
  ),
  span as (
    select
      (p_from_date - 1)::timestamp at time zone 'UTC' as lo,
      (p_from_date + p_day_count + 1)::timestamp at time zone 'UTC' as hi
  ),
  -- DEV-001 release 6 staging fixes (P4): the attorney's own commitments' protected time, at aal2 only.
  protected as (
    select i.kind, i.starts_at, i.ends_at, i.protected_from, i.protected_to, i.source_id
    from me
    cross join span
    cross join lateral public.scheduling_protected_intervals(me.id, span.lo, span.hi, null) as i
    where public.current_session_aal2() is true
  ),
  entries as (
    select 'window'::text as kind, w.rule_id as id, w.window_start as s, w.window_end as e,
           w.timezone_name as zone, w.local_date as day, 'available'::text as state, null::text as reason
    from me
    cross join lateral public.scheduling_expand_availability(
      me.id, p_from_date, p_from_date + p_day_count - 1
    ) as w
    union all
    select 'blackout', b.id, b.starts_at, b.ends_at, null, null,
           case when b.starts_at > statement_timestamp() then 'removable' else 'started' end,
           b.reason_code
    from me
    cross join span
    join public.blackouts as b on b.attorney_id = me.id
    where b.starts_at < span.hi and b.ends_at > span.lo
    union all
    select 'hold', h.id, h.slot_start_at, h.slot_end_at, null, null, 'held', null
    from me
    cross join span
    join public.slot_holds as h on h.attorney_id = me.id
    where h.released_at is null
      and h.expires_at > statement_timestamp()
      and h.slot_start_at < span.hi and h.slot_end_at > span.lo
      -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): client Holds and Bookings only at aal2.
      and public.current_session_aal2() is true
    union all
    select 'booking', b.id, b.starts_at, b.ends_at, null, null, 'confirmed', null
    from me
    cross join span
    join public.bookings as b on b.attorney_id = me.id
    where b.status = 'confirmed'
      and b.starts_at < span.hi and b.ends_at > span.lo
      -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): client Holds and Bookings only at aal2.
      and public.current_session_aal2() is true
    -- DEV-001 release 6 staging fixes (P4): a live or accepted Talk Now Consultation, the preparation before and the
    -- recovery after each commitment, and an ended Consultation's recovery (no client identity).
    union all
    select 'consultation', p.source_id, p.starts_at, p.ends_at, null, null, 'talk_now', null
    from protected as p
    where p.kind = 'consultation'
      -- DEV-001 release 6 staging fixes (P4 completion): the Talk Now block follows the configuration: only while
      -- Talk Now is set up for the platform (the bookability policy selected) and the Talk Now fit is on for the
      -- Consultation's jurisdiction (unset keys: no block, the calendar as before P4).
      and exists (
        select 1
        from public.scheduling_policy('bookability', null, statement_timestamp()) as b
        where b.outcome = 'selected'
      )
      and exists (
        select 1
        from public.consultations as c
        join public.consultation_requests as q on q.id = c.consultation_request_id
        join public.referrals as f on f.id = q.referral_id
        cross join lateral public.scheduling_model_policy(f.jurisdiction_id, statement_timestamp()) as m
        where c.id = p.source_id
          and m.outcome = 'selected'
          and m.fit_enabled is true
      )
    union all
    select 'preparation', p.source_id, p.protected_from, p.starts_at, null, null, 'buffer', null
    from protected as p
    where p.kind in ('booking', 'hold')
      and p.protected_from < p.starts_at
    union all
    select 'recovery', p.source_id, p.ends_at, p.protected_to, null, null, 'buffer', null
    from protected as p
    where p.kind in ('booking', 'hold', 'consultation')
      and p.protected_to > p.ends_at
    union all
    select 'recovery', p.source_id, p.starts_at, p.ends_at, null, null, 'buffer', null
    from protected as p
    where p.kind = 'recovery'
  )
  select e.kind, e.id, e.s, e.e, e.zone, e.day, e.state, e.reason
  from entries as e
  order by e.s, e.kind, e.id
  limit 2000;
$function$;

-- ---------------------------------------------------------------------------
-- The payment confirmation's advance (latest 20261221050000): the lock and the Model S deadline.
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
  -- DEV-001 release 6 staging fixes (P4, Model S): the model at the confirmation.
  v_model_s_outcome text;
  v_model_s_deadline timestamptz;
  v_model_s_snapshot jsonb;
begin
  select r.* into v_request from public.consultation_requests as r where r.id = p_payment.consultation_request_id;
  -- DEV-001 release 6 staging fixes (P4 completion): the Talk Now fit (the instant Bookability) and Model S read the
  -- attorney's protected intervals under the per-attorney lock every command committing the attorney's time takes
  -- (scheduling_lock_attorney, key 7007; reentrant: the observation that confirms the payment already holds it).
  perform public.scheduling_lock_attorney(v_request.selected_attorney_id);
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
    -- DEV-001 release 6 staging fixes (P4, Model S): with the response-hours model on, D at the confirmation (the
    -- Request's own Hold left out) replaces that deadline: later only, the earlier of D and the quote's validity (P4
    -- completion: D is never cut by the Hold window; D is within the scheduled ceiling and the slot start less the
    -- pre-slot interval by construction); a start the model no longer offers, or an attorney not receiving, ends the
    -- Request not sent.
    if v_hold.id is not null then
      select m.outcome, m.deadline, m.snapshot
      into v_model_s_outcome, v_model_s_deadline, v_model_s_snapshot
      from public.scheduling_model_s(
        v_request.selected_attorney_id, v_jurisdiction, v_now, v_hold.slot_start_at, v_hold.id
      ) as m;
    end if;
    if v_model_s_outcome in ('not_offered', 'not_receiving') then
      perform public.request_expire_not_sent(
        v_request, v_model_s_outcome,
        jsonb_build_object(
          'payment_transaction_id', p_payment.id,
          'model_s', v_model_s_snapshot
        )
      );
      return false;
    end if;
    if v_model_s_outcome = 'offered' then
      select p.parameters into v_scheduling
      from public.scheduling_policy('scheduling', v_jurisdiction, v_now) as p
      where p.outcome = 'selected';
      if v_scheduling is not null then
        v_deadline := greatest(
          v_request.response_deadline_at,
          least(
            v_model_s_deadline,
            coalesce(v_quote_until, 'infinity'::timestamptz)
          )
        );
        v_extended := v_deadline > v_request.response_deadline_at and v_deadline > v_hold.expires_at;
      end if;
    elsif v_hold.id is not null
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
    ) || case
      -- DEV-001 release 6 staging fixes (P4, Model S): the model's values when it set the deadline.
      when v_model_s_outcome = 'offered' then jsonb_build_object('model_s', v_model_s_snapshot)
      else '{}'::jsonb
    end,
    'payment_authorized',
    jsonb_build_array(
      jsonb_build_object('policy_type_code', 'payment_flow', 'policy_version_id', p_payment.payment_flow_policy_version_id)
    ),
    p_payment.jurisdiction_id, clock_timestamp()
  );
  return true;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The Request guard (latest 20261220110000): the Model S deadline at the confirmation.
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
  v_model_s boolean;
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
      -- DEV-001 release 6 staging fixes (P4 completion): under Model S the deadline is D (at most the scheduled
      -- ceiling from the confirmation, and the slot start less the pre-slot interval), never cut by the Hold window.
      select coalesce(bool_or(m.model_s_enabled), false) into v_model_s
      from public.scheduling_model_policy(v_jurisdiction, clock_timestamp()) as m
      where m.outcome = 'selected';
      v_restart := v_window is not null
        and v_scheduling is not null
        and new.response_deadline_at <= clock_timestamp() + make_interval(secs => v_window)
        and (
          v_model_s
          or new.response_deadline_at
             <= clock_timestamp() + make_interval(secs => (v_scheduling ->> 'hold_response_window_seconds')::bigint)
        )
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
-- Notification preferences (latest 20261221020000): the attorney's email switch.
-- ---------------------------------------------------------------------------

alter table public.notification_preferences
  drop constraint notification_preferences_code_check,
  add constraint notification_preferences_code_check
    check (preference_code in ('consultation_reminders', 'attorney_email'));

create or replace function public.notification_email_wanted(p_user uuid, p_notification_type text)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  -- DEV-001 release 6 staging fixes (P4 completion; addendum 6): preferences govern optional types only: a type the
  -- notification policy marks critical is always wanted. The consultation reminder email follows the person's
  -- Reminders switch and the attorney's email switch; a new request's email (request_awaiting_decision) follows the
  -- attorney's email switch ("New requests and consultation reminders"). Every other type is always wanted.
  select case
    when p_notification_type = any (
      coalesce(
        (select t.critical_types from public.notification_configured_types(clock_timestamp()) as t limit 1),
        array[]::text[]
      )
    ) then true
    when p_notification_type = 'consultation_reminder' then not exists (
      select 1
      from public.notification_preferences as n
      where n.user_id = p_user
        and n.preference_code in ('consultation_reminders', 'attorney_email')
        and n.enabled is false
    )
    when p_notification_type = 'request_awaiting_decision' then not exists (
      select 1
      from public.notification_preferences as n
      where n.user_id = p_user
        and n.preference_code = 'attorney_email'
        and n.enabled is false
    )
    else true
  end;
$function$;

create or replace function public.notification_set_preference(p_preference_code text, p_enabled boolean)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_user uuid;
  v_before boolean;
begin
  if p_preference_code is null or p_enabled is null or p_preference_code not in ('consultation_reminders', 'attorney_email') then
    return 'invalid';
  end if;
  v_user := public.lock_current_active_user();
  if v_user is null then
    return 'denied';
  end if;
  select n.enabled into v_before
  from public.notification_preferences as n
  where n.user_id = v_user
    and n.preference_code = p_preference_code
  for update;
  if coalesce(v_before, true) = p_enabled then
    return 'unchanged';
  end if;
  insert into public.notification_preferences (user_id, preference_code, enabled, updated_at)
  values (v_user, p_preference_code, p_enabled, clock_timestamp())
  on conflict (user_id, preference_code) do update
    set enabled = excluded.enabled,
        updated_at = excluded.updated_at;
  perform public.scheduling_audit(
    v_user, 'user', 'notification_preference.set', 'user', v_user,
    jsonb_build_object('preference_code', p_preference_code, 'enabled', coalesce(v_before, true)),
    jsonb_build_object('preference_code', p_preference_code, 'enabled', p_enabled),
    null
  );
  return 'applied';
end;
$function$;

create or replace function public.notification_preferences()
returns table (preference_code text, enabled boolean)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select c.code, coalesce(n.enabled, true)
  from public.users as u
  cross join (values ('consultation_reminders'), ('attorney_email')) as c(code)
  left join public.notification_preferences as n on n.user_id = u.id and n.preference_code = c.code
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active';
$function$;

-- ---------------------------------------------------------------------------
-- The client's not-sent reason.
-- ---------------------------------------------------------------------------

create function public.client_request_not_sent_reason(p_request_id uuid)
returns table (reason text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select case
    when e.reason_code = 'not_offered' then 'not_offered'
    when e.reason_code = 'attorney_unavailable' and (e.after_snapshot ->> 'problem') = 'no_length_fits'
      then 'no_length_fits'
    else 'other'
  end
  from public.users as u
  join public.client_profiles as cp on cp.user_id = u.id
  join public.consultation_requests as r on r.client_id = cp.id and r.id = p_request_id
  cross join lateral (
    select a.reason_code, a.after_snapshot
    from public.audit_events as a
    where a.resource_type = 'consultation_request'
      and a.resource_id = r.id
      and a.action_code = 'consultation_request.expired'
      and (a.after_snapshot ->> 'not_sent') = 'true'
    order by a.occurred_at desc, a.id desc
    limit 1
  ) as e
  where p_request_id is not null
    and u.auth_user_id = auth.uid()
    and u.account_state = 'active'
    and r.state = 'expired'
    and not coalesce(public.decision_request_offered(r.id), false);
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.client_request_not_sent_reason(uuid) from public, anon, authenticated, service_role;
grant execute on function public.client_request_not_sent_reason(uuid) to authenticated;

comment on table public.notification_preferences is
  'DEV-001 release 6 staging fixes (P4): a person''s opt-out of an optional notification (consultation_reminders: the reminder email; attorney_email: the attorney''s email of new requests and consultation reminders); no row means enabled. Critical and transactional notifications are never governed by it. Written only by notification_set_preference; no API role holds a privilege.';
comment on function public.notification_email_wanted(uuid, text) is
  'DEV-001 release 6 staging fixes (P4, internal): true for a type the notification policy marks critical; false for a consultation reminder email the person turned off (consultation_reminders or attorney_email) and for a new request email the attorney turned off (attorney_email); every other notification type is always wanted.';
comment on function public.notification_set_preference(text, boolean) is
  'DEV-001 release 6 staging fixes (P4): records the caller''s own notification preference (consultation_reminders or attorney_email). Audited. Outcomes: applied, unchanged, invalid, denied.';
comment on function public.client_request_not_sent_reason(uuid) is
  'DEV-001 release 6 staging fixes (P4): for the caller''s own Request that ended before it reached the attorney, why: not_offered, no_length_fits or other; no row otherwise.';
