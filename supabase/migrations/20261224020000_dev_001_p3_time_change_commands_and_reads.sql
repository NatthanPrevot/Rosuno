-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, phase P3 (rescheduling as a time change, and cancellation), step 2: the commands, the reads, the lapse
-- and the end of a pending change with its Consultation. GMP v1.1 section 7.1, capability E, grant DEV-001; the owner's
-- direction of 2026-12-07 (the reference rescheduling design in full; consequences stay open, DM OQ20) and the owner's
-- answer of the same day on AMB-R7 (the client may withdraw their own pending change: one tap, the row closed with the
-- reason client_withdrawal, the original Booking untouched, no money moved, the attorney told). No value is
-- introduced: every deadline comes from the configured scheduling policy, and while the new
-- reschedule_minimum_response_seconds is unset every command and read answers that rescheduling is unavailable.
--
-- Anti-duplication: no relation is added (consultation_time_changes is 20261224010000's); an accepted change uses the
-- existing Booking supersession, the existing scheduling lock, the existing sweep (scheduling_expiry_sweep, pg_cron
-- rosuno_scheduling_expiry_sweep every minute; no new schedule) and the existing audit (decision_audit). The slot checks
-- are the one set left by P4 and P2 (scheduling_slot_problem_except, the protected intervals, booking_slot_starts and
-- scheduling_client_overlap); no check is copied.
--
-- Money: none moves. An accepted change keeps the Fee Calculation, the payment transaction, the engagement and the
-- cancellation and refund policy references (PM row 23 [A], fee unchanged); a withdrawal, decline, lapse or closure
-- changes only the time-change row. Consequences of a move (later cancellation, no-show or refund treatment, limits,
-- fees: AC-1), attorney-initiated changes (AC-2) and cancellation money (AC-3, AC-4, AC-6) stay with the locked
-- authority and counsel; nothing here decides them.
--
-- Deadlines (the reference's Dr, its cap and floor), for a Consultation of jurisdiction j, now = clock_timestamp():
-- W = the scheduled response window (request_response_window), H = hold_response_window_seconds, P =
-- hold_pre_slot_interval_seconds, J = consultation_join_window_seconds, prep = the attorney's effective preparation
-- buffer (P4; 0 when unset), F = reschedule_minimum_response_seconds.
--   cap = current start - greatest(P, J, prep) (ready is irreversible and opens at S - J);
--   d_new = least(now + W, now + H, new start - P), and with the response-hours model on also Model S's D at now;
--   respond_by = least(d_new, cap), its basis current_start_cap, new_slot_cutoff or response_window.
--   Refused (deadline_under_minimum) when cap - now < F or respond_by - now < F; exactly F is allowed.
--
-- Added internal functions (security invoker, executable by no API role):
-- 1. public.time_change_policy(p_jurisdiction, p_as_of): selected (with the scheduling version, W, H, P, J and F) only
--    when the scheduling version, the scheduled response window, H, P, J and F are present and valid; unset when F is
--    absent; otherwise policy_unavailable.
-- 2. public.time_change_deadline(p_now, p_current_start, p_new_start, W, H, P, J, prep, p_model_s_deadline)
--    (immutable): cap, d_new, respond_by and the basis.
-- 3. public.time_change_payment_problem(p_payment, p_new_start, p_current_start) (immutable): null when the live payment
--    is captured, or authorized and the new start is not later; otherwise its state, or none.
-- 4. public.time_change_lapse_if_due(p_time_change, p_skip_busy): under the attorney's scheduling lock (tried when
--    p_skip_busy) and the row lock, an awaiting change at or after respond_by lapses (decided_at = respond_by), audited
--    consultation_time_change.lapsed (system). Answers lapsed, active, ended, not_found or busy.
-- 5. public.time_change_end_with_consultation() (trigger consultations_time_change_end, AFTER UPDATE OF state on
--    consultations when it leaves scheduled): its awaiting change lapses (due) or closes (closed_reason the
--    Consultation's new state, consultation_<state>), audited (system).
--
-- Added commands (security definer, volatile, search_path pg_catalog, pg_temp, lock_timeout 3s, executable by
-- authenticated only). Lock order: the caller's own row (lock_current_client, lock_current_attorney_profile), the
-- attorney's scheduling lock, the Request's expiry, the Consultation (consultation_ready_if_due, then FOR UPDATE), its
-- confirmed Booking, its Media Room, its live payment, then the time change (last). A refusal writes nothing beyond a due
-- lapse or a due transition the system would write anyway.
-- 6. public.client_request_time_change(p_consultation_id, p_new_start) returns (outcome, problem, time_change_id,
--    respond_by): the Consultation's own client (any aal, as consultation_cancel). Outcomes in order: invalid (a null
--    argument or a start that is not a whole minute), configuration_unavailable, not_found (another caller or an
--    unknown id alike), not_reschedulable (Talk Now), ended (problem the state), too_late (consultation_open),
--    change_pending (its respond_by), policy_unavailable, payment_unsettled (the payment state or none), not_available
--    with the first of not_on_grid, overlaps_current_time, not_feasible:<notice | outside_availability | blackout |
--    booking_conflict | consultation_conflict | hold_conflict | client_overlap | horizon>, not_receiving,
--    not_offered[:cap_reached] and deadline_under_minimum; requested. The new time keeps the Booking's length; the
--    insert's conflict guard refusing (a race) answers not_available, not_feasible:hold_conflict. Audited
--    consultation_time_change.requested.
-- 7. public.attorney_decide_time_change(p_time_change_id, p_decision accept | decline) returns (outcome, problem,
--    booking_id, starts_at): the change's attorney, under the same profile lock and assurance as
--    attorney_accept_request (aal2, approved; otherwise denied; another attorney's change not_found). expired (a due or
--    lapsed change; starts_at its respond_by), already_decided (the state), declined, or for accept a re-check refused
--    with the change left awaiting until respond_by (OD-17): not_available (consultation_changed, the decision checks of
--    time_change_decision_problem, client_overlap), eligibility_unavailable, not_eligible (the decision-point
--    evaluation recorded as attorney_accept_request records it), payment_unsettled; accepted: the current Booking
--    superseded, the new Booking confirmed (supersedes_booking_id the current one), the change accepted with
--    new_booking_id, in one transaction. Audited consultation_time_change.accepted | declined |
--    acceptance_refused and booking.superseded.
-- 8. public.client_withdraw_time_change(p_time_change_id) returns (outcome, problem): the change's own client (any
--    aal). invalid, configuration_unavailable, not_found, expired, already_decided (the state), withdrawn: the change
--    closed with closed_reason client_withdrawal; the Booking untouched; audited consultation_time_change.withdrawn.
--
-- Added reads (security definer, stable, the same search_path, executable by authenticated only):
-- 9. public.client_time_change_starts(p_consultation_id, p_from, p_to): the caller's own scheduled Consultation's
--    selectable new starts (a range of at most 32 days) while a change can be requested: booking_slot_starts for a time
--    change with this Consultation excepted, less a start overlapping the current Booking, overlapping another
--    commitment of the client, later than the current start while the payment is only authorized, or whose respond_by
--    would be under F; nothing when the attorney is not listed, a change is pending, the policy is unset, the payment
--    is not settled or the cap is under F.
-- 10. public.consultation_time_change_states(p_consultation_ids) (1..50 ids): per Consultation of the caller as client,
--     or as attorney at aal2 (others omitted alike), its latest change (the effective state: a due awaiting change reads
--     lapsed), the move it superseded (moved_from_*, moved_at), whether the client may request one now (request_open,
--     request_unavailable, request_closes_at = cap - F), withdraw (client) or decide (attorney).
-- 11. public.attorney_time_changes(): the caller's (aal2) awaiting changes and the 20 most recently ended, with both
--     times (no client name: no attorney read shows a client's name).
-- 12. public.staff_consultation_time_changes(p_consultation_id): every change and Booking of one Consultation for staff
--     holding the capability staff_consultation requires (manage_consultation_operations in its jurisdiction).
--
-- Replaced forward (create or replace; the same signature, result, language, volatility, security mode, search_path,
-- owner and privileges; the body copied from its latest definition with only the marked changes):
-- 13. public.scheduling_expiry_sweep() (latest 20261120030000): after the Holds, at most 500 due time changes lapse
--     (time_change_lapse_if_due, skipping busy attorneys and rows); the answer adds time_changes_lapsed and
--     time_changes_busy.
--
-- Privacy rationale: the reads answer only a participant's own Consultations or staff with the capability; the
-- attorney reads carry no client name; nothing personal is added to the audit (identifiers and instants only).
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the commands and reads and restore
-- the sweep's earlier body; time-change rows are records and are kept.

-- ---------------------------------------------------------------------------
-- 1. The policy of a time change.
-- ---------------------------------------------------------------------------

create function public.time_change_policy(p_jurisdiction uuid, p_as_of timestamptz)
returns table (
  outcome text,
  scheduling_version_id uuid,
  window_seconds bigint,
  hold_seconds bigint,
  pre_slot_seconds bigint,
  join_window_seconds bigint,
  minimum_seconds bigint
)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_policy record;
  v_raw jsonb;
  v_window record;
begin
  if p_jurisdiction is null or p_as_of is null then
    return query select 'invalid'::text, null::uuid, null::bigint, null::bigint, null::bigint, null::bigint, null::bigint;
    return;
  end if;
  select p.outcome, p.policy_version_id, p.parameters into v_policy
  from public.scheduling_policy('scheduling', p_jurisdiction, p_as_of) as p;
  if v_policy.outcome is distinct from 'selected' or v_policy.policy_version_id is null then
    return query select 'policy_unavailable'::text, null::uuid, null::bigint, null::bigint, null::bigint, null::bigint,
      null::bigint;
    return;
  end if;
  select v.parameters into v_raw from public.policy_versions as v where v.id = v_policy.policy_version_id;
  if not (v_raw ? 'reschedule_minimum_response_seconds') then
    return query select 'unset'::text, v_policy.policy_version_id, null::bigint, null::bigint, null::bigint, null::bigint,
      null::bigint;
    return;
  end if;
  select w.outcome, w.window_seconds into v_window
  from public.request_response_window(p_jurisdiction, 'scheduled', p_as_of) as w;
  if not public.pricing_integer_within(v_raw -> 'reschedule_minimum_response_seconds', 1, 86400)
     or not public.pricing_integer_within(v_raw -> 'consultation_join_window_seconds', 0, 86400)
     or not public.pricing_integer_within(v_policy.parameters -> 'hold_response_window_seconds', 1, 2592000)
     or not public.pricing_integer_within(v_policy.parameters -> 'hold_pre_slot_interval_seconds', 0, 2592000)
     or v_window.outcome is distinct from 'selected'
     or v_window.window_seconds is null then
    return query select 'policy_unavailable'::text, v_policy.policy_version_id, null::bigint, null::bigint, null::bigint,
      null::bigint, null::bigint;
    return;
  end if;
  return query select
    'selected'::text,
    v_policy.policy_version_id,
    v_window.window_seconds::bigint,
    (v_policy.parameters ->> 'hold_response_window_seconds')::numeric::bigint,
    (v_policy.parameters ->> 'hold_pre_slot_interval_seconds')::numeric::bigint,
    (v_raw ->> 'consultation_join_window_seconds')::numeric::bigint,
    (v_raw ->> 'reschedule_minimum_response_seconds')::numeric::bigint;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 2. The deadline, 3. the payment rule.
-- ---------------------------------------------------------------------------

create function public.time_change_deadline(
  p_now timestamptz,
  p_current_start timestamptz,
  p_new_start timestamptz,
  p_window_seconds bigint,
  p_hold_seconds bigint,
  p_pre_slot_seconds bigint,
  p_join_window_seconds bigint,
  p_preparation_seconds bigint,
  p_model_s_deadline timestamptz
)
returns table (cap timestamptz, d_new timestamptz, respond_by timestamptz, basis text)
language sql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  with x as (
    select
      p_current_start
        - make_interval(secs => greatest(p_pre_slot_seconds, p_join_window_seconds, coalesce(p_preparation_seconds, 0)))
        as cap,
      least(
        coalesce(p_model_s_deadline, 'infinity'::timestamptz),
        p_now + make_interval(secs => p_window_seconds),
        p_now + make_interval(secs => p_hold_seconds)
      ) as response,
      p_new_start - make_interval(secs => p_pre_slot_seconds) as cutoff
  )
  select
    x.cap,
    least(x.response, x.cutoff),
    least(x.response, x.cutoff, x.cap),
    case
      when x.cap <= least(x.response, x.cutoff) then 'current_start_cap'
      when x.cutoff <= x.response then 'new_slot_cutoff'
      else 'response_window'
    end
  from x
  where p_now is not null
    and p_current_start is not null
    and p_new_start is not null
    and p_window_seconds is not null
    and p_hold_seconds is not null
    and p_pre_slot_seconds is not null
    and p_join_window_seconds is not null;
$function$;

create function public.time_change_payment_problem(
  p_payment public.payment_transactions,
  p_new_start timestamptz,
  p_current_start timestamptz
)
returns text
language sql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select case
    when p_payment.id is null then 'none'
    when p_payment.state = 'captured' then null
    when p_payment.state = 'authorized' and p_new_start is not null and p_new_start <= p_current_start then null
    else p_payment.state
  end;
$function$;

-- ---------------------------------------------------------------------------
-- 4. The lapse at respond_by.
-- ---------------------------------------------------------------------------

create function public.time_change_lapse_if_due(p_time_change_id uuid, p_skip_busy boolean)
returns text
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_attorney uuid;
  v_change public.consultation_time_changes;
  v_jurisdiction uuid;
begin
  select t.attorney_id into v_attorney from public.consultation_time_changes as t where t.id = p_time_change_id;
  if not found then
    return 'not_found';
  end if;
  if coalesce(p_skip_busy, false) then
    if not pg_try_advisory_xact_lock(hashtext(v_attorney::text), 7007) then
      return 'busy';
    end if;
    select t.* into v_change from public.consultation_time_changes as t where t.id = p_time_change_id
    for update skip locked;
    if not found then
      return 'busy';
    end if;
  else
    perform pg_advisory_xact_lock(hashtext(v_attorney::text), 7007);
    select t.* into v_change from public.consultation_time_changes as t where t.id = p_time_change_id for update;
  end if;
  if v_change.state is distinct from 'awaiting_attorney' then
    return 'ended';
  end if;
  if v_change.respond_by > clock_timestamp() then
    return 'active';
  end if;
  update public.consultation_time_changes as t
  set state = 'lapsed',
      decided_at = t.respond_by
  where t.id = p_time_change_id;
  select f.jurisdiction_id into v_jurisdiction
  from public.consultations as c
  join public.consultation_requests as q on q.id = c.consultation_request_id
  join public.referrals as f on f.id = q.referral_id
  where c.id = v_change.consultation_id;
  perform public.decision_audit(
    null, 'system', 'consultation_time_change.lapsed', 'consultation', v_change.consultation_id,
    jsonb_build_object('time_change_id', p_time_change_id, 'state', 'awaiting_attorney', 'respond_by', v_change.respond_by),
    jsonb_build_object('time_change_id', p_time_change_id, 'state', 'lapsed', 'decided_at', v_change.respond_by),
    'respond_by_reached', null, v_jurisdiction
  );
  return 'lapsed';
end;
$function$;

-- ---------------------------------------------------------------------------
-- 5. A pending change ends with its Consultation leaving scheduled.
-- ---------------------------------------------------------------------------

create function public.time_change_end_with_consultation()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_change public.consultation_time_changes;
  v_now timestamptz;
  v_jurisdiction uuid;
begin
  select t.* into v_change
  from public.consultation_time_changes as t
  where t.consultation_id = new.id
    and t.state = 'awaiting_attorney'
  for update;
  if v_change.id is null then
    return null;
  end if;
  select f.jurisdiction_id into v_jurisdiction
  from public.consultation_requests as q
  join public.referrals as f on f.id = q.referral_id
  where q.id = new.consultation_request_id;
  v_now := clock_timestamp();
  if v_change.respond_by <= v_now then
    update public.consultation_time_changes as t
    set state = 'lapsed',
        decided_at = t.respond_by
    where t.id = v_change.id;
    perform public.decision_audit(
      null, 'system', 'consultation_time_change.lapsed', 'consultation', new.id,
      jsonb_build_object('time_change_id', v_change.id, 'state', 'awaiting_attorney', 'respond_by', v_change.respond_by),
      jsonb_build_object('time_change_id', v_change.id, 'state', 'lapsed', 'decided_at', v_change.respond_by),
      'respond_by_reached', null, v_jurisdiction
    );
  else
    update public.consultation_time_changes as t
    set state = 'closed',
        decided_at = v_now,
        closed_reason = 'consultation_' || new.state
    where t.id = v_change.id;
    perform public.decision_audit(
      null, 'system', 'consultation_time_change.closed', 'consultation', new.id,
      jsonb_build_object('time_change_id', v_change.id, 'state', 'awaiting_attorney', 'respond_by', v_change.respond_by),
      jsonb_build_object(
        'time_change_id', v_change.id, 'state', 'closed', 'decided_at', v_now,
        'closed_reason', 'consultation_' || new.state
      ),
      new.state, null, v_jurisdiction
    );
  end if;
  return null;
end;
$function$;

create trigger consultations_time_change_end
after update of state on public.consultations
for each row
when (old.state = 'scheduled' and new.state is distinct from 'scheduled')
execute function public.time_change_end_with_consultation();

-- ---------------------------------------------------------------------------
-- 6. The client's request.
-- ---------------------------------------------------------------------------

create function public.client_request_time_change(p_consultation_id uuid, p_new_start timestamptz)
returns table (outcome text, problem text, time_change_id uuid, respond_by timestamptz)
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
  v_consultation public.consultations;
  v_booking public.bookings;
  v_room public.media_rooms;
  v_payment public.payment_transactions;
  v_pending public.consultation_time_changes;
  v_policy record;
  v_buffers record;
  v_model record;
  v_model_s_outcome text;
  v_model_s_deadline timestamptz;
  v_model_s_snapshot jsonb;
  v_deadline record;
  v_parameters jsonb;
  v_now timestamptz;
  v_length interval;
  v_minutes integer;
  v_new_end timestamptz;
  v_slot text;
  v_problem text;
  v_id uuid;
begin
  if p_consultation_id is null
     or p_new_start is null
     or not isfinite(p_new_start)
     or date_trunc('minute', p_new_start) <> p_new_start then
    return query select 'invalid'::text, null::text, null::uuid, null::timestamptz;
    return;
  end if;
  v_environment := public.rosuno_environment_status();
  if v_environment <> 'ok' then
    return query select 'configuration_unavailable'::text, v_environment, null::uuid, null::timestamptz;
    return;
  end if;
  select u.id into v_user
  from public.users as u
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active';
  select x.* into v_context from public.consultation_context(p_consultation_id) as x;
  if v_user is null or v_context.consultation_id is null or v_user is distinct from v_context.client_user_id then
    return query select 'not_found'::text, null::text, null::uuid, null::timestamptz;
    return;
  end if;
  select l.user_id into v_locked from public.lock_current_client() as l;
  if v_locked is distinct from v_user then
    return query select 'not_found'::text, null::text, null::uuid, null::timestamptz;
    return;
  end if;
  -- The lock order.
  perform public.scheduling_lock_attorney(v_context.attorney_id);
  perform public.request_expire_if_due(v_context.consultation_request_id, false);
  perform public.consultation_ready_if_due(p_consultation_id, false);
  select c.* into v_consultation from public.consultations as c where c.id = p_consultation_id for update;
  select b.* into v_booking
  from public.bookings as b
  where b.consultation_id = p_consultation_id
    and b.status = 'confirmed'
  for update;
  select m.* into v_room from public.media_rooms as m where m.consultation_id = p_consultation_id for update;
  v_payment := public.consultation_lock_live_payment(v_context.consultation_request_id);
  select t.* into v_pending
  from public.consultation_time_changes as t
  where t.consultation_id = p_consultation_id
    and t.state = 'awaiting_attorney'
  for update;
  if v_pending.id is not null and v_pending.respond_by <= clock_timestamp() then
    perform public.time_change_lapse_if_due(v_pending.id, false);
    v_pending := null;
  end if;
  -- The state rules.
  if v_consultation.request_path is distinct from 'scheduled' then
    return query select 'not_reschedulable'::text, null::text, null::uuid, null::timestamptz;
    return;
  end if;
  if v_consultation.state in ('completed', 'cancelled', 'no_show', 'technical_failure') then
    return query select 'ended'::text, v_consultation.state, null::uuid, null::timestamptz;
    return;
  end if;
  if v_consultation.state in ('ready', 'live') then
    return query select 'too_late'::text, 'consultation_open'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if v_consultation.state is distinct from 'scheduled' or v_booking.id is null then
    return query select 'not_reschedulable'::text, null::text, null::uuid, null::timestamptz;
    return;
  end if;
  if v_pending.id is not null then
    return query select 'change_pending'::text, null::text, v_pending.id, v_pending.respond_by;
    return;
  end if;
  v_now := clock_timestamp();
  select p.* into v_policy from public.time_change_policy(v_context.jurisdiction_id, v_now) as p;
  if v_policy.outcome is distinct from 'selected' then
    return query select 'policy_unavailable'::text, v_policy.outcome, null::uuid, null::timestamptz;
    return;
  end if;
  select b.* into v_buffers
  from public.scheduling_attorney_buffers(v_context.attorney_id, v_context.jurisdiction_id, v_now) as b;
  select p.parameters into v_parameters
  from public.scheduling_policy('scheduling', v_context.jurisdiction_id, v_now) as p
  where p.outcome = 'selected';
  if v_buffers.outcome is distinct from 'selected' or v_parameters is null then
    return query select 'policy_unavailable'::text, 'scheduling_policy'::text, null::uuid, null::timestamptz;
    return;
  end if;
  -- The payment rule (no money moves).
  v_problem := public.time_change_payment_problem(v_payment, p_new_start, v_booking.starts_at);
  if v_problem is not null then
    return query select 'payment_unsettled'::text, v_problem, null::uuid, null::timestamptz;
    return;
  end if;
  v_length := v_booking.ends_at - v_booking.starts_at;
  v_minutes := (extract(epoch from v_length) / 60)::integer;
  v_new_end := p_new_start + v_length;
  -- RS-T02: on the grid booking_slot_starts generates (half hours; with the start grid set, the attorney's grid).
  if (v_buffers.grid_min is null and (extract(epoch from p_new_start))::bigint % 1800 <> 0)
     or (
       v_buffers.grid_min is not null
       and (
         (extract(epoch from p_new_start))::bigint % 900 <> 0
         or not public.scheduling_start_on_grid(
           p_new_start, v_buffers.grid_min, public.attorney_effective_zone(v_context.attorney_id)
         )
       )
     ) then
    return query select 'not_available'::text, 'not_on_grid'::text, null::uuid, null::timestamptz;
    return;
  end if;
  -- RS-T03: not overlapping the current time.
  if tstzrange(p_new_start, v_new_end, '[)') && tstzrange(v_booking.starts_at, v_booking.ends_at, '[)') then
    return query select 'not_available'::text, 'overlaps_current_time'::text, null::uuid, null::timestamptz;
    return;
  end if;
  -- RS-T04: feasible for the attorney (this Consultation excepted) and the client, within the horizon.
  v_slot := public.scheduling_slot_problem_except(
    v_context.attorney_id, p_new_start, v_new_end, v_context.jurisdiction_id, p_consultation_id, v_now
  );
  if v_slot = 'policy_unavailable' then
    return query select 'policy_unavailable'::text, 'scheduling_policy'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if v_slot = 'invalid' then
    return query select 'invalid'::text, null::text, null::uuid, null::timestamptz;
    return;
  end if;
  if v_slot in (
    'notice', 'not_on_grid', 'outside_availability', 'blackout', 'booking_conflict', 'consultation_conflict',
    'hold_conflict'
  ) then
    return query select 'not_available'::text, 'not_feasible:' || v_slot, null::uuid, null::timestamptz;
    return;
  end if;
  if public.scheduling_client_overlap(v_booking.client_id, p_new_start, v_new_end, p_consultation_id) then
    return query select 'not_available'::text, 'not_feasible:client_overlap'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if v_new_end > public.scheduling_booking_horizon_end(v_context.attorney_id, v_context.jurisdiction_id, v_now) then
    return query select 'not_available'::text, 'not_feasible:horizon'::text, null::uuid, null::timestamptz;
    return;
  end if;
  -- RS-T05: the attorney receives requests (listed in the jurisdiction; with the response-hours model, receiving).
  if not coalesce(public.discovery_attorney_listed(v_context.attorney_id, v_context.jurisdiction_id), false)
     or v_slot = 'not_receiving' then
    return query select 'not_available'::text, 'not_receiving'::text, null::uuid, null::timestamptz;
    return;
  end if;
  -- RS-T06: offered (the pending Hold cap counting time changes, the pre-slot interval, the policy selection).
  if (
       select count(*) from public.slot_holds as h
       where h.attorney_id = v_context.attorney_id
         and h.released_at is null
         and h.expires_at > clock_timestamp()
     ) + (
       select count(*) from public.consultation_time_changes as t
       where t.attorney_id = v_context.attorney_id
         and t.state = 'awaiting_attorney'
         and t.respond_by > clock_timestamp()
     ) >= (v_parameters ->> 'pending_hold_cap')::bigint then
    return query select 'not_available'::text, 'not_offered:cap_reached'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if v_slot = 'not_offered'
     or not exists (
       select 1
       from public.booking_slot_starts(
         v_context.attorney_id, v_context.jurisdiction_id, v_minutes, p_new_start, p_new_start + interval '1 second', 1,
         p_consultation_id, true
       ) as s
       where s.slot_start = p_new_start
     ) then
    return query select 'not_available'::text, 'not_offered'::text, null::uuid, null::timestamptz;
    return;
  end if;
  -- RS-T07: the deadline and the floor.
  select a.* into v_model
  from public.scheduling_attorney_policy(v_context.attorney_id, v_context.jurisdiction_id, v_now) as a;
  if coalesce(v_model.model_s_enabled, false) then
    select m.outcome, m.deadline, m.snapshot into v_model_s_outcome, v_model_s_deadline, v_model_s_snapshot
    from public.scheduling_model_s(v_context.attorney_id, v_context.jurisdiction_id, v_now, p_new_start, null) as m;
    if v_model_s_outcome is distinct from 'offered' then
      return query select 'not_available'::text, 'not_offered'::text, null::uuid, null::timestamptz;
      return;
    end if;
  end if;
  select d.* into v_deadline
  from public.time_change_deadline(
    v_now, v_booking.starts_at, p_new_start, v_policy.window_seconds, v_policy.hold_seconds,
    v_policy.pre_slot_seconds, v_policy.join_window_seconds, v_buffers.prep_s, v_model_s_deadline
  ) as d;
  if v_deadline.respond_by is null
     or v_deadline.cap - v_now < make_interval(secs => v_policy.minimum_seconds)
     or v_deadline.respond_by - v_now < make_interval(secs => v_policy.minimum_seconds) then
    return query select 'not_available'::text, 'deadline_under_minimum'::text, null::uuid, null::timestamptz;
    return;
  end if;
  begin
    insert into public.consultation_time_changes (
      consultation_id, current_booking_id, attorney_id, client_id, initiated_by, slot_start_at, slot_end_at,
      requested_at, respond_by, respond_by_basis, state
    ) values (
      p_consultation_id, v_booking.id, v_booking.attorney_id, v_booking.client_id, 'client', p_new_start, v_new_end,
      v_now, v_deadline.respond_by, v_deadline.basis, 'awaiting_attorney'
    )
    returning id into v_id;
  exception
    when exclusion_violation then
      return query select 'not_available'::text, 'not_feasible:hold_conflict'::text, null::uuid, null::timestamptz;
      return;
  end;
  perform public.decision_audit(
    v_user, 'client', 'consultation_time_change.requested', 'consultation', p_consultation_id,
    jsonb_build_object('booking_id', v_booking.id, 'starts_at', v_booking.starts_at, 'ends_at', v_booking.ends_at),
    jsonb_build_object(
      'time_change_id', v_id,
      'slot_start_at', p_new_start,
      'slot_end_at', v_new_end,
      'respond_by', v_deadline.respond_by,
      'basis', v_deadline.basis,
      'cap', v_deadline.cap,
      'd_new', v_deadline.d_new,
      'minimum_seconds', v_policy.minimum_seconds,
      'model_s', v_model_s_snapshot
    ),
    null,
    jsonb_build_array(
      jsonb_build_object('policy_type_code', 'scheduling', 'policy_version_id', v_policy.scheduling_version_id)
    ),
    v_context.jurisdiction_id
  );
  return query select 'requested'::text, null::text, v_id, v_deadline.respond_by;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 7. The attorney's decision.
-- ---------------------------------------------------------------------------

create function public.attorney_decide_time_change(p_time_change_id uuid, p_decision text)
returns table (outcome text, problem text, booking_id uuid, starts_at timestamptz)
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
  v_consultation_id uuid;
  v_context record;
  v_consultation public.consultations;
  v_booking public.bookings;
  v_room public.media_rooms;
  v_payment public.payment_transactions;
  v_change public.consultation_time_changes;
  v_now timestamptz;
  v_problem text;
  v_area uuid;
  v_evaluation uuid;
  v_area_evaluation uuid;
  v_result text;
  v_policy_references jsonb;
  v_new uuid;
  v_fee uuid;
begin
  if p_time_change_id is null or p_decision is null or p_decision not in ('accept', 'decline') then
    return query select 'invalid'::text, null::text, null::uuid, null::timestamptz;
    return;
  end if;
  v_environment := public.rosuno_environment_status();
  if v_environment <> 'ok' then
    return query select 'configuration_unavailable'::text, v_environment, null::uuid, null::timestamptz;
    return;
  end if;
  v_profile := public.lock_current_attorney_profile(false);
  if v_profile.id is null or v_profile.profile_state is distinct from 'approved' then
    return query select 'denied'::text, null::text, null::uuid, null::timestamptz;
    return;
  end if;
  select t.consultation_id into v_consultation_id
  from public.consultation_time_changes as t
  where t.id = p_time_change_id
    and t.attorney_id = v_profile.id;
  if v_consultation_id is null then
    return query select 'not_found'::text, null::text, null::uuid, null::timestamptz;
    return;
  end if;
  select x.* into v_context from public.consultation_context(v_consultation_id) as x;
  -- The lock order.
  perform public.scheduling_lock_attorney(v_profile.id);
  perform public.request_expire_if_due(v_context.consultation_request_id, false);
  perform public.consultation_ready_if_due(v_consultation_id, false);
  select c.* into v_consultation from public.consultations as c where c.id = v_consultation_id for update;
  select b.* into v_booking
  from public.bookings as b
  where b.consultation_id = v_consultation_id
    and b.status = 'confirmed'
  for update;
  select m.* into v_room from public.media_rooms as m where m.consultation_id = v_consultation_id for update;
  v_payment := public.consultation_lock_live_payment(v_context.consultation_request_id);
  select t.* into v_change from public.consultation_time_changes as t where t.id = p_time_change_id for update;
  v_now := clock_timestamp();
  if v_change.state = 'awaiting_attorney' and v_change.respond_by <= v_now then
    perform public.time_change_lapse_if_due(p_time_change_id, false);
    return query select 'expired'::text, null::text, null::uuid, v_change.respond_by;
    return;
  end if;
  if v_change.state = 'lapsed' then
    return query select 'expired'::text, null::text, null::uuid, v_change.respond_by;
    return;
  end if;
  if v_change.state is distinct from 'awaiting_attorney' then
    return query select 'already_decided'::text, v_change.state, null::uuid, null::timestamptz;
    return;
  end if;
  if p_decision = 'decline' then
    update public.consultation_time_changes as t
    set state = 'declined',
        decided_at = v_now
    where t.id = p_time_change_id;
    perform public.decision_audit(
      v_profile.user_id, 'attorney', 'consultation_time_change.declined', 'consultation', v_consultation_id,
      jsonb_build_object('time_change_id', p_time_change_id, 'state', 'awaiting_attorney'),
      jsonb_build_object('time_change_id', p_time_change_id, 'state', 'declined', 'decided_at', v_now),
      'attorney_declined', null, v_context.jurisdiction_id
    );
    return query select 'declined'::text, null::text, null::uuid, null::timestamptz;
    return;
  end if;
  -- The re-check (a refusal leaves the change awaiting until respond_by, OD-17).
  if v_consultation.state is distinct from 'scheduled' or v_booking.id is distinct from v_change.current_booking_id then
    return query select 'not_available'::text, 'consultation_changed'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if v_now >= v_change.slot_start_at then
    return query select 'not_available'::text, 'slot_started'::text, null::uuid, null::timestamptz;
    return;
  end if;
  v_problem := public.time_change_decision_problem(v_change, v_context.jurisdiction_id);
  if v_problem is not null then
    return query select 'not_available'::text, v_problem, null::uuid, null::timestamptz;
    return;
  end if;
  if public.scheduling_client_overlap(v_change.client_id, v_change.slot_start_at, v_change.slot_end_at, v_consultation_id)
  then
    return query select 'not_available'::text, 'client_overlap'::text, null::uuid, null::timestamptz;
    return;
  end if;
  v_problem := public.time_change_payment_problem(v_payment, v_change.slot_start_at, v_booking.starts_at);
  if v_problem is not null then
    return query select 'payment_unsettled'::text, v_problem, null::uuid, null::timestamptz;
    return;
  end if;
  -- The decision-point eligibility of the attorney for the jurisdiction (and the Request's practice area), recorded as
  -- attorney_accept_request records it; an undetermined result changes nothing.
  select case
    when p.client_filter_context ->> 'practice_area_id'
         ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then (p.client_filter_context ->> 'practice_area_id')::uuid
  end
  into v_area
  from public.consultation_requests as r
  join public.referral_presentations as p on p.referral_id = r.referral_id and p.attorney_id = r.selected_attorney_id
  where r.id = v_context.consultation_request_id
  limit 1;
  begin
    select d.evaluation_id, d.result into v_evaluation, v_result
    from public.eligibility_record_decision_point(v_profile.id, v_context.jurisdiction_id, null, v_now) as d;
    if v_evaluation is null then
      raise exception 'eligibility unavailable' using errcode = 'RS802';
    end if;
    if v_result = 'eligible' and v_area is not null then
      select d.evaluation_id, d.result into v_area_evaluation, v_result
      from public.eligibility_record_decision_point(v_profile.id, v_context.jurisdiction_id, v_area, v_now) as d;
      if v_area_evaluation is null then
        raise exception 'eligibility unavailable' using errcode = 'RS802';
      end if;
      v_evaluation := v_area_evaluation;
    end if;
    if v_result is distinct from 'eligible' and v_result is distinct from 'not_eligible' then
      raise exception 'eligibility undetermined' using errcode = 'RS802';
    end if;
  exception
    when sqlstate 'RS802' then
      return query select 'eligibility_unavailable'::text, null::text, null::uuid, null::timestamptz;
      return;
  end;
  select case when jsonb_typeof(e.policy_references) = 'array' then e.policy_references else '[]'::jsonb end
  into v_policy_references
  from public.eligibility_evaluations as e
  where e.id = v_evaluation;
  if v_result = 'not_eligible' then
    perform public.decision_audit(
      v_profile.user_id, 'attorney', 'consultation_time_change.acceptance_refused', 'consultation', v_consultation_id,
      jsonb_build_object('time_change_id', p_time_change_id, 'state', 'awaiting_attorney'),
      jsonb_build_object(
        'time_change_id', p_time_change_id, 'state', 'awaiting_attorney', 'eligibility_evaluation_id', v_evaluation,
        'eligibility_result', v_result
      ),
      'attorney_not_eligible', coalesce(v_policy_references, '[]'::jsonb), v_context.jurisdiction_id
    );
    return query select 'not_eligible'::text, v_result, null::uuid, null::timestamptz;
    return;
  end if;
  -- The supersession, in one transaction: the current Booking superseded, the new one confirmed, the change accepted.
  begin
    update public.bookings as b
    set status = 'superseded',
        superseded_at = v_now
    where b.id = v_booking.id;
    insert into public.bookings (
      consultation_id, attorney_id, client_id, starts_at, ends_at, status, supersedes_booking_id
    ) values (
      v_consultation_id, v_booking.attorney_id, v_booking.client_id, v_change.slot_start_at, v_change.slot_end_at,
      'confirmed', v_booking.id
    )
    returning id into v_new;
    update public.consultation_time_changes as t
    set state = 'accepted',
        decided_at = v_now,
        new_booking_id = v_new
    where t.id = p_time_change_id;
  exception
    when exclusion_violation then
      return query select 'not_available'::text, 'booking_conflict'::text, null::uuid, null::timestamptz;
      return;
  end;
  select c.id into v_fee
  from public.fee_calculations as c
  where c.consultation_request_id = v_context.consultation_request_id
    and not exists (select 1 from public.fee_calculations as s where s.supersedes_fee_calculation_id = c.id);
  perform public.decision_audit(
    v_profile.user_id, 'attorney', 'consultation_time_change.accepted', 'consultation', v_consultation_id,
    jsonb_build_object(
      'time_change_id', p_time_change_id, 'state', 'awaiting_attorney', 'booking_id', v_booking.id,
      'starts_at', v_booking.starts_at, 'ends_at', v_booking.ends_at
    ),
    jsonb_build_object(
      'time_change_id', p_time_change_id, 'state', 'accepted', 'decided_at', v_now, 'booking_id', v_new,
      'starts_at', v_change.slot_start_at, 'ends_at', v_change.slot_end_at,
      'eligibility_evaluation_id', v_evaluation
    ),
    'attorney_accepted', coalesce(v_policy_references, '[]'::jsonb), v_context.jurisdiction_id
  );
  perform public.decision_audit(
    v_profile.user_id, 'attorney', 'booking.superseded', 'booking', v_booking.id,
    jsonb_build_object(
      'status', 'confirmed', 'starts_at', v_booking.starts_at, 'ends_at', v_booking.ends_at
    ),
    jsonb_build_object(
      'status', 'superseded', 'superseded_at', v_now, 'superseded_by_booking_id', v_new,
      'new_starts_at', v_change.slot_start_at, 'new_ends_at', v_change.slot_end_at,
      'consultation_id', v_consultation_id, 'time_change_id', p_time_change_id,
      'fee_calculation_id', v_fee, 'payment_transaction_id', v_payment.id, 'payment_state', v_payment.state
    ),
    'time_change_accepted', null, v_context.jurisdiction_id
  );
  return query select 'accepted'::text, null::text, v_new, v_change.slot_start_at;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 8. The client's withdrawal (AMB-R7, the owner's answer of 2026-12-07).
-- ---------------------------------------------------------------------------

create function public.client_withdraw_time_change(p_time_change_id uuid)
returns table (outcome text, problem text)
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
  v_consultation_id uuid;
  v_context record;
  v_consultation public.consultations;
  v_booking public.bookings;
  v_room public.media_rooms;
  v_payment public.payment_transactions;
  v_change public.consultation_time_changes;
  v_now timestamptz;
begin
  if p_time_change_id is null then
    return query select 'invalid'::text, null::text;
    return;
  end if;
  v_environment := public.rosuno_environment_status();
  if v_environment <> 'ok' then
    return query select 'configuration_unavailable'::text, v_environment;
    return;
  end if;
  select u.id into v_user
  from public.users as u
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active';
  select t.consultation_id into v_consultation_id
  from public.consultation_time_changes as t
  join public.client_profiles as cp on cp.id = t.client_id
  where t.id = p_time_change_id
    and cp.user_id = v_user;
  if v_user is null or v_consultation_id is null then
    return query select 'not_found'::text, null::text;
    return;
  end if;
  select l.user_id into v_locked from public.lock_current_client() as l;
  if v_locked is distinct from v_user then
    return query select 'not_found'::text, null::text;
    return;
  end if;
  select x.* into v_context from public.consultation_context(v_consultation_id) as x;
  -- The lock order.
  perform public.scheduling_lock_attorney(v_context.attorney_id);
  perform public.request_expire_if_due(v_context.consultation_request_id, false);
  perform public.consultation_ready_if_due(v_consultation_id, false);
  select c.* into v_consultation from public.consultations as c where c.id = v_consultation_id for update;
  select b.* into v_booking
  from public.bookings as b
  where b.consultation_id = v_consultation_id
    and b.status = 'confirmed'
  for update;
  select m.* into v_room from public.media_rooms as m where m.consultation_id = v_consultation_id for update;
  v_payment := public.consultation_lock_live_payment(v_context.consultation_request_id);
  select t.* into v_change from public.consultation_time_changes as t where t.id = p_time_change_id for update;
  v_now := clock_timestamp();
  if v_change.state = 'awaiting_attorney' and v_change.respond_by <= v_now then
    perform public.time_change_lapse_if_due(p_time_change_id, false);
    return query select 'expired'::text, null::text;
    return;
  end if;
  if v_change.state = 'lapsed' then
    return query select 'expired'::text, null::text;
    return;
  end if;
  if v_change.state is distinct from 'awaiting_attorney' then
    return query select 'already_decided'::text, v_change.state;
    return;
  end if;
  update public.consultation_time_changes as t
  set state = 'closed',
      decided_at = v_now,
      closed_reason = 'client_withdrawal'
  where t.id = p_time_change_id;
  perform public.decision_audit(
    v_user, 'client', 'consultation_time_change.withdrawn', 'consultation', v_consultation_id,
    jsonb_build_object('time_change_id', p_time_change_id, 'state', 'awaiting_attorney'),
    jsonb_build_object(
      'time_change_id', p_time_change_id, 'state', 'closed', 'closed_reason', 'client_withdrawal', 'decided_at', v_now,
      'booking_id', v_booking.id
    ),
    'client_withdrawal', null, v_context.jurisdiction_id
  );
  return query select 'withdrawn'::text, null::text;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 9. The client's selectable new starts.
-- ---------------------------------------------------------------------------

create function public.client_time_change_starts(p_consultation_id uuid, p_from timestamptz, p_to timestamptz)
returns table (slot_start timestamptz, slot_end timestamptz)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
set jit = off
as $function$
#variable_conflict use_column
declare
  v_user uuid;
  v_context record;
  v_booking public.bookings;
  v_payment public.payment_transactions;
  v_policy record;
  v_buffers record;
  v_model record;
  v_now timestamptz;
  v_cap timestamptz;
  v_minutes integer;
  v_reach timestamptz;
  v_spans tstzmultirange;
  v_minimum interval;
begin
  if p_consultation_id is null
     or p_from is null
     or p_to is null
     or not isfinite(p_from)
     or not isfinite(p_to)
     or p_from >= p_to
     or p_to - p_from > interval '32 days' then
    return;
  end if;
  select u.id into v_user
  from public.users as u
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active';
  select x.* into v_context from public.consultation_context(p_consultation_id) as x;
  if v_user is null
     or v_context.consultation_id is null
     or v_user is distinct from v_context.client_user_id
     or v_context.request_path is distinct from 'scheduled'
     or v_context.state is distinct from 'scheduled' then
    return;
  end if;
  select b.* into v_booking
  from public.bookings as b
  where b.consultation_id = p_consultation_id
    and b.status = 'confirmed';
  if v_booking.id is null
     or exists (
       select 1
       from public.consultation_time_changes as t
       where t.consultation_id = p_consultation_id
         and t.state = 'awaiting_attorney'
         and t.respond_by > clock_timestamp()
     ) then
    return;
  end if;
  v_now := clock_timestamp();
  select p.* into v_policy from public.time_change_policy(v_context.jurisdiction_id, v_now) as p;
  if v_policy.outcome is distinct from 'selected' then
    return;
  end if;
  select pt.* into v_payment
  from public.payment_transactions as pt
  where pt.consultation_request_id = v_context.consultation_request_id
    and pt.state not in ('failed', 'cancelled', 'authorization_released')
  order by pt.created_at desc, pt.id desc
  limit 1;
  if v_payment.id is null or v_payment.state not in ('captured', 'authorized') then
    return;
  end if;
  select b.* into v_buffers
  from public.scheduling_attorney_buffers(v_context.attorney_id, v_context.jurisdiction_id, v_now) as b;
  if v_buffers.outcome is distinct from 'selected' then
    return;
  end if;
  v_minimum := make_interval(secs => v_policy.minimum_seconds);
  v_cap := v_booking.starts_at
    - make_interval(secs => greatest(v_policy.pre_slot_seconds, v_policy.join_window_seconds, v_buffers.prep_s));
  if v_cap - v_now < v_minimum
     or not coalesce(public.discovery_attorney_listed(v_context.attorney_id, v_context.jurisdiction_id), false) then
    return;
  end if;
  v_minutes := (extract(epoch from v_booking.ends_at - v_booking.starts_at) / 60)::integer;
  -- With the response-hours model on, each start's D at now (booking_slot_starts' spans and computation).
  select a.* into v_model
  from public.scheduling_attorney_policy(v_context.attorney_id, v_context.jurisdiction_id, v_now) as a;
  if coalesce(v_model.model_s_enabled, false) then
    v_reach := to_timestamp(floor(extract(epoch from v_now)));
    v_spans := public.scheduling_working_spans(
      v_context.attorney_id, v_context.jurisdiction_id, v_reach,
      greatest(public.scheduling_booking_horizon_end(v_context.attorney_id, v_context.jurisdiction_id, v_now), v_reach),
      null
    );
  end if;
  return query
  select s.slot_start, s.slot_end
  from public.booking_slot_starts(
    v_context.attorney_id, v_context.jurisdiction_id, v_minutes, greatest(p_from, v_now), p_to, 1000,
    p_consultation_id, true
  ) as s
  where not (tstzrange(s.slot_start, s.slot_end, '[)') && tstzrange(v_booking.starts_at, v_booking.ends_at, '[)'))
    and (v_payment.state = 'captured' or s.slot_start <= v_booking.starts_at)
    and not public.scheduling_client_overlap(v_booking.client_id, s.slot_start, s.slot_end, p_consultation_id)
    and (
      select d.respond_by
      from public.time_change_deadline(
        v_now, v_booking.starts_at, s.slot_start, v_policy.window_seconds, v_policy.hold_seconds,
        v_policy.pre_slot_seconds, v_policy.join_window_seconds, v_buffers.prep_s,
        case
          when v_spans is null then null
          else (
            select c.deadline
            from public.scheduling_model_s_compute(
              v_spans, v_reach, s.slot_start, v_buffers.prep_s, v_model.pre_slot_s, v_model.scheduled_ceiling_s,
              v_model.minimum_response_s, v_model.share_pct, v_model.overnight_floor_s, v_model.overnight_cap_s
            ) as c
          )
        end
      ) as d
    ) - v_now >= v_minimum
  order by s.slot_start;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 10. The participants' state read.
-- ---------------------------------------------------------------------------

create function public.consultation_time_change_states(p_consultation_ids uuid[])
returns table (
  consultation_id uuid,
  viewer_role text,
  server_now timestamptz,
  time_change_id uuid,
  state text,
  closed_reason text,
  initiated_by text,
  from_start timestamptz,
  from_end timestamptz,
  to_start timestamptz,
  to_end timestamptz,
  requested_at timestamptz,
  respond_by timestamptz,
  respond_by_basis text,
  decided_at timestamptz,
  moved_from_start timestamptz,
  moved_from_end timestamptz,
  moved_at timestamptz,
  request_open boolean,
  request_unavailable text,
  request_closes_at timestamptz,
  withdraw_open boolean,
  decision_open boolean
)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_user uuid;
  v_client uuid;
  v_attorney uuid;
  v_now timestamptz;
  v_id uuid;
  v_context record;
  v_role text;
  v_change public.consultation_time_changes;
  v_from public.bookings;
  v_latest public.bookings;
  v_previous public.bookings;
  v_confirmed public.bookings;
  v_state text;
  v_decided timestamptz;
  v_reason text;
  v_closes timestamptz;
  v_policy record;
  v_buffers record;
  v_payment_state text;
  v_pending boolean;
begin
  if p_consultation_ids is null or cardinality(p_consultation_ids) not between 1 and 50 then
    return;
  end if;
  select u.id into v_user
  from public.users as u
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active';
  if v_user is null then
    return;
  end if;
  select cp.id into v_client from public.client_profiles as cp where cp.user_id = v_user;
  if public.current_session_aal2() is true then
    select ap.id into v_attorney from public.attorney_profiles as ap where ap.user_id = v_user;
  end if;
  v_now := clock_timestamp();
  for v_id in
    select distinct x.id from unnest(p_consultation_ids) as x(id) where x.id is not null
  loop
    select c.* into v_context from public.consultation_context(v_id) as c;
    if v_context.consultation_id is null then
      continue;
    end if;
    v_role := case
      when v_client is not null and exists (
        select 1 from public.consultations as c where c.id = v_id and c.client_id = v_client
      ) then 'client'
      when v_attorney is not null and v_context.attorney_id = v_attorney then 'attorney'
    end;
    if v_role is null then
      continue;
    end if;
    v_change := null;
    v_from := null;
    v_latest := null;
    v_previous := null;
    v_confirmed := null;
    select t.* into v_change
    from public.consultation_time_changes as t
    where t.consultation_id = v_id
    order by t.requested_at desc, t.id desc
    limit 1;
    if v_change.id is not null then
      select b.* into v_from from public.bookings as b where b.id = v_change.current_booking_id;
    end if;
    select b.* into v_latest
    from public.bookings as b
    where b.consultation_id = v_id
    order by b.created_at desc, b.id desc
    limit 1;
    if v_latest.supersedes_booking_id is not null then
      select b.* into v_previous from public.bookings as b where b.id = v_latest.supersedes_booking_id;
    end if;
    select b.* into v_confirmed from public.bookings as b where b.consultation_id = v_id and b.status = 'confirmed';
    v_state := case
      when v_change.state = 'awaiting_attorney' and v_change.respond_by <= v_now then 'lapsed'
      else v_change.state
    end;
    v_decided := case
      when v_change.state = 'awaiting_attorney' and v_change.respond_by <= v_now then v_change.respond_by
      else v_change.decided_at
    end;
    v_pending := v_state = 'awaiting_attorney';
    -- Whether the client may request a change now (the commands' state, policy and payment rules and the floor).
    v_reason := null;
    v_closes := null;
    if v_context.request_path is distinct from 'scheduled' then
      v_reason := 'not_reschedulable';
    elsif v_context.state in ('completed', 'cancelled', 'no_show', 'technical_failure') then
      v_reason := 'ended';
    elsif v_context.state in ('ready', 'live') then
      v_reason := 'too_late';
    elsif v_context.state is distinct from 'scheduled' or v_confirmed.id is null then
      v_reason := 'not_reschedulable';
    else
      select p.* into v_policy from public.time_change_policy(v_context.jurisdiction_id, v_now) as p;
      select b.* into v_buffers
      from public.scheduling_attorney_buffers(v_context.attorney_id, v_context.jurisdiction_id, v_now) as b;
      if v_policy.outcome = 'selected' and v_buffers.outcome = 'selected' then
        v_closes := v_confirmed.starts_at
          - make_interval(secs => greatest(v_policy.pre_slot_seconds, v_policy.join_window_seconds, v_buffers.prep_s))
          - make_interval(secs => v_policy.minimum_seconds);
      end if;
      select pt.state into v_payment_state
      from public.payment_transactions as pt
      where pt.consultation_request_id = v_context.consultation_request_id
        and pt.state not in ('failed', 'cancelled', 'authorization_released')
      order by pt.created_at desc, pt.id desc
      limit 1;
      if v_pending then
        v_reason := 'change_pending';
      elsif v_policy.outcome is distinct from 'selected' or v_buffers.outcome is distinct from 'selected' then
        v_reason := 'policy_unavailable';
      elsif v_payment_state is null or v_payment_state not in ('captured', 'authorized') then
        v_reason := 'payment_unsettled';
      elsif v_closes <= v_now then
        v_reason := 'too_late';
      end if;
    end if;
    return query select
      v_id,
      v_role,
      v_now,
      v_change.id,
      v_state,
      v_change.closed_reason,
      v_change.initiated_by,
      v_from.starts_at,
      v_from.ends_at,
      v_change.slot_start_at,
      v_change.slot_end_at,
      v_change.requested_at,
      v_change.respond_by,
      v_change.respond_by_basis,
      v_decided,
      v_previous.starts_at,
      v_previous.ends_at,
      case when v_previous.id is not null then v_latest.created_at end,
      v_role = 'client' and v_reason is null,
      case when v_role = 'client' then v_reason end,
      case when v_role = 'client' then v_closes end,
      v_role = 'client' and v_pending and v_context.state = 'scheduled',
      v_role = 'attorney' and v_pending and v_context.state = 'scheduled';
  end loop;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 11. The attorney's changes.
-- ---------------------------------------------------------------------------

create function public.attorney_time_changes()
returns table (
  time_change_id uuid,
  consultation_id uuid,
  from_start timestamptz,
  from_end timestamptz,
  to_start timestamptz,
  to_end timestamptz,
  requested_at timestamptz,
  respond_by timestamptz,
  state text,
  closed_reason text,
  decided_at timestamptz,
  server_now timestamptz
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
      and public.current_session_aal2() is true
  ),
  x as (
    select
      t.*,
      case when t.state = 'awaiting_attorney' and t.respond_by <= clock_timestamp() then 'lapsed' else t.state end
        as effective_state,
      case when t.state = 'awaiting_attorney' and t.respond_by <= clock_timestamp() then t.respond_by else t.decided_at end
        as effective_decided_at
    from me
    join public.consultation_time_changes as t on t.attorney_id = me.id
  ),
  chosen as (
    select x.*, 0 as rank_group from x where x.effective_state = 'awaiting_attorney'
    union all
    select e.*, 1 from (
      select x.* from x
      where x.effective_state <> 'awaiting_attorney'
      order by x.effective_decided_at desc, x.id desc
      limit 20
    ) as e
  )
  select
    c.id, c.consultation_id, b.starts_at, b.ends_at, c.slot_start_at, c.slot_end_at, c.requested_at, c.respond_by,
    c.effective_state, c.closed_reason, c.effective_decided_at, clock_timestamp()
  from chosen as c
  join public.bookings as b on b.id = c.current_booking_id
  order by c.rank_group,
    case when c.rank_group = 0 then c.respond_by end,
    c.effective_decided_at desc,
    c.id;
$function$;

-- ---------------------------------------------------------------------------
-- 12. Staff: one Consultation's changes and Bookings.
-- ---------------------------------------------------------------------------

create function public.staff_consultation_time_changes(p_consultation_id uuid)
returns table (
  entry_kind text,
  entry_id uuid,
  starts_at timestamptz,
  ends_at timestamptz,
  state text,
  closed_reason text,
  requested_at timestamptz,
  respond_by timestamptz,
  respond_by_basis text,
  decided_at timestamptz,
  supersedes_booking_id uuid,
  new_booking_id uuid,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  with allowed as (
    select x.consultation_id
    from public.consultation_context(p_consultation_id) as x
    where p_consultation_id is not null
      and public.has_staff_capability('manage_consultation_operations', x.jurisdiction_id, false)
  )
  select e.*
  from (
    select
      'time_change'::text, t.id, t.slot_start_at, t.slot_end_at,
      case when t.state = 'awaiting_attorney' and t.respond_by <= clock_timestamp() then 'lapsed' else t.state end,
      t.closed_reason, t.requested_at, t.respond_by, t.respond_by_basis,
      case when t.state = 'awaiting_attorney' and t.respond_by <= clock_timestamp() then t.respond_by else t.decided_at end,
      null::uuid, t.new_booking_id, t.created_at
    from allowed
    join public.consultation_time_changes as t on t.consultation_id = allowed.consultation_id
    union all
    select
      'booking'::text, b.id, b.starts_at, b.ends_at, b.status, null::text, null::timestamptz, null::timestamptz,
      null::text, coalesce(b.superseded_at, b.cancelled_at), b.supersedes_booking_id, null::uuid, b.created_at
    from allowed
    join public.bookings as b on b.consultation_id = allowed.consultation_id
  ) as e(entry_kind, entry_id, starts_at, ends_at, state, closed_reason, requested_at, respond_by, respond_by_basis,
         decided_at, supersedes_booking_id, new_booking_id, created_at)
  order by e.created_at, e.entry_kind, e.entry_id;
$function$;

-- ---------------------------------------------------------------------------
-- 13. The sweep (latest 20261120030000): due time changes lapse too.
-- ---------------------------------------------------------------------------

create or replace function public.scheduling_expiry_sweep()
returns jsonb
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_id uuid;
  v_answer text;
  v_expired integer := 0;
  v_busy integer := 0;
  -- DEV-001 release 6 staging fixes (P3): the time changes lapsed and skipped.
  v_lapsed integer := 0;
  v_changes_busy integer := 0;
begin
  for v_id in
    select h.id
    from public.slot_holds as h
    where h.released_at is null
      and h.expires_at <= clock_timestamp()
    order by h.expires_at, h.id
    limit 500
  loop
    v_answer := public.scheduling_expire_hold_if_due(v_id, true);
    if v_answer = 'expired' then
      v_expired := v_expired + 1;
    elsif v_answer = 'busy' then
      v_busy := v_busy + 1;
    end if;
  end loop;
  -- DEV-001 release 6 staging fixes (P3): at most 500 due time changes lapse (busy attorneys and rows skipped).
  for v_id in
    select t.id
    from public.consultation_time_changes as t
    where t.state = 'awaiting_attorney'
      and t.respond_by <= clock_timestamp()
    order by t.respond_by, t.id
    limit 500
  loop
    v_answer := public.time_change_lapse_if_due(v_id, true);
    if v_answer = 'lapsed' then
      v_lapsed := v_lapsed + 1;
    elsif v_answer = 'busy' then
      v_changes_busy := v_changes_busy + 1;
    end if;
  end loop;
  return jsonb_build_object(
    'expired', v_expired, 'busy', v_busy, 'time_changes_lapsed', v_lapsed, 'time_changes_busy', v_changes_busy
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments (the sweep keeps its privileges).
-- ---------------------------------------------------------------------------

revoke all on function public.time_change_policy(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.time_change_deadline(
  timestamptz, timestamptz, timestamptz, bigint, bigint, bigint, bigint, bigint, timestamptz
) from public, anon, authenticated, service_role;
revoke all on function public.time_change_payment_problem(public.payment_transactions, timestamptz, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.time_change_lapse_if_due(uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.time_change_end_with_consultation() from public, anon, authenticated, service_role;
revoke all on function public.client_request_time_change(uuid, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.client_request_time_change(uuid, timestamptz) to authenticated;
revoke all on function public.attorney_decide_time_change(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.attorney_decide_time_change(uuid, text) to authenticated;
revoke all on function public.client_withdraw_time_change(uuid) from public, anon, authenticated, service_role;
grant execute on function public.client_withdraw_time_change(uuid) to authenticated;
revoke all on function public.client_time_change_starts(uuid, timestamptz, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.client_time_change_starts(uuid, timestamptz, timestamptz) to authenticated;
revoke all on function public.consultation_time_change_states(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.consultation_time_change_states(uuid[]) to authenticated;
revoke all on function public.attorney_time_changes() from public, anon, authenticated, service_role;
grant execute on function public.attorney_time_changes() to authenticated;
revoke all on function public.staff_consultation_time_changes(uuid) from public, anon, authenticated, service_role;
grant execute on function public.staff_consultation_time_changes(uuid) to authenticated;

comment on function public.time_change_policy(uuid, timestamptz) is
  'DEV-001 release 6 staging fixes (P3, internal): the values of a time change in a jurisdiction (the scheduling version, the scheduled response window, the hold window, the pre-slot interval, the join window and reschedule_minimum_response_seconds): selected when all are present and valid, unset when the minimum is absent, otherwise policy_unavailable.';
comment on function public.time_change_deadline(
  timestamptz, timestamptz, timestamptz, bigint, bigint, bigint, bigint, bigint, timestamptz
) is
  'DEV-001 release 6 staging fixes (P3, internal): a time change''s cap (current start - greatest(pre-slot, join window, preparation)), d_new (least of now + response window, now + hold window, new start - pre-slot and the Model S deadline when given), respond_by = least(d_new, cap) and its basis.';
comment on function public.time_change_payment_problem(public.payment_transactions, timestamptz, timestamptz) is
  'DEV-001 release 6 staging fixes (P3, internal): null when the live payment allows a time change (captured, or authorized and the new start is not later than the current one); otherwise the payment state, or none.';
comment on function public.time_change_lapse_if_due(uuid, boolean) is
  'DEV-001 release 6 staging fixes (P3, internal): under the attorney''s scheduling lock (tried when skipping busy) and the row lock, an awaiting time change at or after respond_by lapses (decided_at = respond_by), audited (system). Answers lapsed, active, ended, not_found or busy.';
comment on function public.time_change_end_with_consultation() is
  'DEV-001 release 6 staging fixes (P3, trigger): when a Consultation leaves scheduled, its awaiting time change lapses (due) or closes (closed_reason consultation_<state>), audited (system).';
comment on function public.client_request_time_change(uuid, timestamptz) is
  'DEV-001 release 6 staging fixes (P3): the Consultation''s own client (any aal) asks to move its confirmed Booking to a new start of the same length; one pending change at a time; the current Booking stays confirmed; respond_by = least(d_new, cap), refused under reschedule_minimum_response_seconds. Outcomes: requested, invalid, configuration_unavailable, not_found, not_reschedulable, ended, too_late, change_pending, policy_unavailable, payment_unsettled, not_available (not_on_grid, overlaps_current_time, not_feasible:<problem>, not_receiving, not_offered[:cap_reached], deadline_under_minimum). Audited.';
comment on function public.attorney_decide_time_change(uuid, text) is
  'DEV-001 release 6 staging fixes (P3): the change''s attorney (approved, aal2) accepts (re-checked; the current Booking superseded and the new one confirmed, the fee unchanged) or declines a pending time change. Outcomes: accepted, declined, invalid, configuration_unavailable, denied, not_found, expired, already_decided, not_available (the change stays pending until respond_by), eligibility_unavailable, not_eligible, payment_unsettled. Audited.';
comment on function public.client_withdraw_time_change(uuid) is
  'DEV-001 release 6 staging fixes (P3, AMB-R7, the owner''s answer of 2026-12-07): the change''s own client (any aal) withdraws a pending time change: closed with closed_reason client_withdrawal; the Booking is untouched and no money moves. Outcomes: withdrawn, invalid, configuration_unavailable, not_found, expired, already_decided. Audited.';
comment on function public.client_time_change_starts(uuid, timestamptz, timestamptz) is
  'DEV-001 release 6 staging fixes (P3): the caller''s own scheduled Consultation''s selectable new starts within a range of at most 32 days while a time change can be requested (booking_slot_starts for a time change with this Consultation excepted, less starts overlapping the current Booking or another commitment of the client, later starts while the payment is only authorized, and starts whose respond_by would be under the minimum).';
comment on function public.consultation_time_change_states(uuid[]) is
  'DEV-001 release 6 staging fixes (P3): for 1..50 Consultations of the caller (client, or attorney at aal2; others omitted alike), the latest time change (effective state), the move the current Booking superseded, and whether the client may request (with the reason when not, and the closing instant), withdraw, or the attorney decide.';
comment on function public.attorney_time_changes() is
  'DEV-001 release 6 staging fixes (P3): the caller''s (aal2) pending time changes and the 20 most recently ended, with both times and the effective state; no client name.';
comment on function public.staff_consultation_time_changes(uuid) is
  'DEV-001 release 6 staging fixes (P3): every time change (effective state) and Booking of one Consultation, for staff with manage_consultation_operations in its jurisdiction (as staff_consultation). Read-only.';
comment on function public.scheduling_expiry_sweep() is
  'MVP-001 S4 (internal): the database-only Hold expiry sweep (at most 500 per run, skipping busy attorneys and rows). DEV-001 release 6 staging fixes (P3): then at most 500 due time changes lapse (time_changes_lapsed, time_changes_busy).';
