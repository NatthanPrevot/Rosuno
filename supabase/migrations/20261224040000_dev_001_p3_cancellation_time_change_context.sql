-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, phase P3 (rescheduling as a time change, and cancellation), step 4: cancellation with a pending or an
-- accepted time change. GMP v1.1 section 7.1, capability E, grant DEV-001; the owner's direction of 2026-12-07.
-- Cancellation money outcomes (AC-3), its deadline and fee rule (AC-4) and the consequences of a move on a later
-- cancellation (AC-1) stay with counsel and the locked authority: nothing here releases, refunds or captures (PM rows 11
-- to 13, INV-11); the one high cancellation_payment_review exception staff resolve on the governed path is unchanged and
-- now records the context they need.
--
-- Anti-duplication: no relation, value, constraint or trigger is added.
--
-- Replaced forward (create or replace; the same signature, result, language, volatility, security mode, search_path,
-- owner and privileges; the body copied from its latest definition with only the marked changes):
-- 1. public.consultation_cancel (latest 20261222030000): after the live payment, the Consultation's pending time change
--    is locked FOR UPDATE (the lock order: the time change last); the consultations trigger of 20261224020000 closes it
--    with the cancellation (closed_reason consultation_cancelled; lapsed when already due). The exception context and
--    the audit's after snapshot add original_booking_starts_at (the first Booking's start), booking_supersessions (the
--    accepted moves), time_change_pending and time_change_id. The scheduled cutoff (start_passed) is measured from the
--    current, possibly moved, Booking as before. No other change.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier body.

-- ---------------------------------------------------------------------------
-- 1. Cancellation (latest 20261222030000).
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
  -- DEV-001 release 6 staging fixes (P3): the pending time change and the Booking chain.
  v_change public.consultation_time_changes;
  v_change_pending boolean;
  v_original_start timestamptz;
  v_supersessions integer;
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
  -- DEV-001 release 6 staging fixes (P3): a pending time change is locked last; the consultations trigger
  -- (consultations_time_change_end) closes it with the cancellation.
  select t.* into v_change
  from public.consultation_time_changes as t
  where t.consultation_id = p_consultation_id
    and t.state = 'awaiting_attorney'
  for update;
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
  -- DEV-001 release 6 staging fixes (P3): the context staff need (AC-1: no money effect): the first
  -- Booking's start, the number of accepted moves and the pending change.
  select b.starts_at into v_original_start
  from public.bookings as b
  where b.consultation_id = p_consultation_id
  order by b.created_at, b.id
  limit 1;
  select count(*)::integer into v_supersessions
  from public.bookings as b
  where b.consultation_id = p_consultation_id
    and b.supersedes_booking_id is not null;
  v_change_pending := v_change.id is not null and v_change.respond_by > v_now;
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
        'refund_policy_version_id', v_payment.refund_policy_version_id,
        'original_booking_starts_at', v_original_start,
        'booking_supersessions', v_supersessions,
        'time_change_pending', v_change_pending,
        'time_change_id', v_change.id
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
      'reconciliation_exception_id', v_exception,
      'original_booking_starts_at', v_original_start,
      'booking_supersessions', v_supersessions,
      'time_change_pending', v_change_pending,
      'time_change_id', v_change.id
    ),
    v_code,
    public.consultation_unwind_policy_references(v_payment),
    v_context.jurisdiction_id
  );
  return query select 'cancelled'::text, null::text, v_consultation.ended_at;
end;
$function$;

comment on function public.consultation_cancel(uuid) is
  'MVP-001 S11: the Consultation''s own client (any aal) or attorney (approved, aal2) cancels it while created, scheduled or ready and before its nominal end (R2) and, scheduled with a confirmed Booking, before the booked start (DEV-001 release 6 staging fixes) (cancelled, client_cancelled | attorney_cancelled, PM rows 11 to 13): the confirmed Booking is cancelled, the Media Room closes, the payment is not moved and a live attempt opens one high cancellation_payment_review exception; audited. Outcomes: cancelled, invalid, denied, not_found, already_cancelled, ended, in_progress, time_passed, start_passed, configuration_unavailable. DEV-001 release 6 staging fixes (P3): a pending time change is closed with it, and the exception context and audit record original_booking_starts_at, booking_supersessions, time_change_pending and time_change_id.';
