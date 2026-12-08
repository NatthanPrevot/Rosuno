-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, phase P2 (consultation timing, joining and ending), step 2: the engine. A reference-model Consultation
-- (one with a consultation_timings row, created when the governing scheduling version carries the five P2 keys of
-- 20261222010000) answers its stored deadlines everywhere the S9 window is read; its paid start, its observation, its
-- opportunity end, its review case, its first-join cutoff and its fixed end are applied by one idempotent advance,
-- called by every command and read of 20261222030000 onward and by a ten-second database sweep. GMP v1.1 section 7.1,
-- capability E, grant DEV-001. No policy value is introduced; the Talk Now figures of TN-S1 FINAL (adopted by the owner,
-- PHASE-BRIEF 2026-12-07) are named constants in the code that applies them: grace 120 s, arrival 600 s, second
-- opportunity 120 s, client cutoff 600 s, capture verification 600 s.
--
-- Without a consultation_timings row every replaced function answers exactly as before (the legacy branch is the
-- copied body; the new branch is guarded by the row's existence); with the five keys unset no row is ever created.
--
-- Added internal functions (security invoker, executable by no API role):
-- 1. public.scheduling_protected_intervals(p_attorney, p_from, p_to, p_exclude_hold, p_except_consultation): P4's
--    protected intervals (the only interval set) with "except this Consultation" (its Booking and its span left out)
--    and the reference-model Consultation spans (kind consultation): live [P, E + grace) (a scheduled one only beyond
--    its Booking), a waiting scheduled one [S + L, R + L + grace) while its client is protected (connected, or away
--    for less than the waiting tolerance), an unstarted Talk Now [created, latest P + L + grace). The 4-argument form
--    is this function with no exception.
-- 2. public.consultation_reference_span(p_consultation, p_as_of): the span and whether it makes the attorney busy now;
--    the one source of both the interval set and the busy predicate.
-- 3. public.consultation_attorney_busy(p_attorney, p_except, p_as_of) and consultation_attorney_busy_until: a legacy
--    live Consultation, or a reference one whose span makes the attorney busy (live before E + grace and not
--    session-ended; scheduled ready from S with the opportunity open; Talk Now ready with the opportunity open).
-- 4. public.consultation_full_start_limit(p_consultation, p_as_of): B (spec 2.6, A-8 resolved by P4): the earliest of
--    the frozen availability end, the attorney's next commitment's protected start (P4 intervals, excluding this
--    Consultation) less the recovery buffer, and the client's next confirmed Booking.
-- 5. public.consultation_payment_ready_at(p_payment, p_request_path): the recorded instant the payment became ready
--    for the start under its flow (captured_at, or authorized_at for a capture at start or completion).
-- 6. public.consultation_timing_create(p_consultation, p_as_of): freezes the row (scheduled: at scheduled -> ready;
--    Talk Now: at ready, by the trigger consultations_a_timing_create), audited consultation.timing_frozen.
-- 7. public.consultation_apply_start(p_consultation, p_paid_start_at, p_actor, p_actor_type, p_start_kind): the S9 start
--    checks (configuration and gate, payment flow and readiness, busy through consultation_attorney_busy, the persisted
--    decision-point eligibility), ready -> live with started_at = P, the capture at start when configured, the
--    Engagement due at the start, the room update, E and the cutoff, audited consultation.started with start_kind.
-- 8. public.consultation_apply_completion_at(<the 9 S11 arguments>, p_ended_at, p_capture_allowed): the S11 completion
--    at a given end; without capture allowed (a completion the attorney did not declare, spec A-1/A-2) a flow capturing
--    at completion requests nothing and opens one high completion_payment_review instead.
-- 9. public.consultation_flag_review(p_consultation, p_rule, p_at): the durable marker, one
--    consultation_timing_review item (decision_open_review, idempotent), audited consultation.review_flagged.
-- 10. public.consultation_end_session(p_consultation, p_at, p_reason): the session over without the client's first
--     join: session_ended_at, the room to closing (delete at p_at + grace), proposals lapse; the Consultation stays live
--     for staff (spec A-4).
-- 11. public.consultation_complete_fixed_end(...): the automatic completion at E with its End record (system,
--     fixed_end).
-- 12. public.consultation_presence_touch(p_consultation, p_party, p_at, p_open): opens, reopens or extends a span.
-- 13. public.consultation_timing_due(p_consultation, p_as_of) and consultation_timing_advance(p_consultation, p_as_of,
--     p_actor, p_actor_type, p_event): every due transition, in order, each recorded at its stored due instant.
-- 14. public.consultation_timing_sweep(): due reference Consultations advanced without waiting (attorney lock and row
--     lock tried, busy counted), at most 500, soonest first; scheduled by pg_cron every 10 seconds where available.
--
-- Replaced forward (create or replace; the same signatures, results, languages, volatilities, security modes,
-- search_paths, owners and privileges; each body copied from its latest definition with only the marked changes):
-- 15. public.scheduling_protected_intervals(4 arguments) (latest 20261221030000): the 5-argument form with no exception.
-- 16. public.consultation_timing (latest 20261221040000): a reference row answers its stored window.
-- 17. public.consultation_nominal_end (latest 20261127020000): the fixed end E once set.
-- 18. public.consultation_ready_if_due (latest 20261125020000): the scheduled row is frozen before ready.
-- 19. public.consultation_start (latest 20261220130000): a reference Consultation answers automatic_start (the attorney
--     joins); step 6 uses consultation_attorney_busy.
-- 20. public.consultation_apply_completion (latest 20261127180000): consultation_apply_completion_at at now, capture
--     allowed.
-- 21. public.consultation_media_access (latest 20261125020000): a reference participant's access touches their presence
--     and advances first; join_closed after the client's cutoff; ended once the session is over.
-- 22. public.consultation_media_lifecycle (latest 20261125020000): a fixed-end completion deletes the room at E + grace.
-- 23. public.talk_now_state, public.discovery_available_now (latest 20261221040000) and
--     public.scheduling_evaluate_bookability (latest 20261221040000): the attorney-busy test is
--     consultation_attorney_busy.
-- 24. public.attorney_schedule_calendar (latest 20261221080000): the Talk Now block is an instant Consultation's.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies; the facts
-- recorded stay.

-- ---------------------------------------------------------------------------
-- The reference span, the busy predicate and the protected intervals.
-- ---------------------------------------------------------------------------

create function public.consultation_reference_span(p_consultation uuid, p_as_of timestamptz)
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
  -- Talk Now: the latest possible paid start (TN-S1: AD at most verification + 600 s; the second opportunity 120 s).
  v_latest := coalesce(
    v_t.wait_until_at,
    least(
      coalesce(v_t.ready_by_at, 'infinity'::timestamptz),
      coalesce(v_t.arrival_deadline_at + interval '120 seconds', v_t.verification_deadline_at + interval '720 seconds')
    )
  );
  return query select
    v_created,
    v_latest + v_l + v_g,
    true,
    coalesce(v_t.wait_until_at, v_t.arrival_deadline_at, v_t.verification_deadline_at);
end;
$function$;

create function public.consultation_attorney_busy(p_attorney uuid, p_except uuid, p_as_of timestamptz)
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
        from public.consultations as c
        where c.attorney_id = p_attorney
          and c.started_at is not null
          and c.ended_at is null
          and c.id is distinct from p_except
          and not exists (select 1 from public.consultation_timings as t where t.consultation_id = c.id)
      )
      or exists (
        select 1
        from public.consultations as c
        join public.consultation_timings as t on t.consultation_id = c.id
        cross join lateral public.consultation_reference_span(c.id, coalesce(p_as_of, clock_timestamp())) as r
        where c.attorney_id = p_attorney
          and c.state in ('ready', 'live')
          and c.id is distinct from p_except
          and r.busy_now
      )
    );
$function$;

create function public.consultation_attorney_busy_until(p_attorney uuid, p_except uuid, p_as_of timestamptz)
returns timestamptz
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select min(u)
  from (
    select public.consultation_nominal_end(c.id) as u
    from public.consultations as c
    where c.attorney_id = p_attorney
      and c.started_at is not null
      and c.ended_at is null
      and c.id is distinct from p_except
      and not exists (select 1 from public.consultation_timings as t where t.consultation_id = c.id)
    union all
    select r.busy_until
    from public.consultations as c
    join public.consultation_timings as t on t.consultation_id = c.id
    cross join lateral public.consultation_reference_span(c.id, coalesce(p_as_of, clock_timestamp())) as r
    where c.attorney_id = p_attorney
      and c.state in ('ready', 'live')
      and c.id is distinct from p_except
      and r.busy_now
  ) as x;
$function$;

create function public.scheduling_protected_intervals(
  p_attorney uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_exclude_hold uuid,
  p_except_consultation uuid
)
returns table (
  kind text,
  starts_at timestamptz,
  ends_at timestamptz,
  protected_from timestamptz,
  protected_to timestamptz,
  source_id uuid
)
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  with bounds as (
    -- Buffers are at most an hour before and a day and an hour after (consultation_overrun_seconds).
    select
      coalesce(p_from, '-infinity'::timestamptz) as lo,
      coalesce(p_to, 'infinity'::timestamptz) as hi,
      coalesce(p_from, '-infinity'::timestamptz) - interval '1 day 1 hour' as wide_lo,
      coalesce(p_to, 'infinity'::timestamptz) + interval '1 hour' as wide_hi
  ),
  raw as (
    select 'booking'::text as kind, b.starts_at as s, b.ends_at as e, b.id as source_id, f.jurisdiction_id as j
    from bounds
    join public.bookings as b on b.attorney_id = p_attorney
    join public.consultations as c on c.id = b.consultation_id
    join public.consultation_requests as q on q.id = c.consultation_request_id
    join public.referrals as f on f.id = q.referral_id
    where b.status = 'confirmed'
      -- DEV-001 release 6 staging fixes (P2): except this Consultation.
      and b.consultation_id is distinct from p_except_consultation
      and b.starts_at < bounds.wide_hi
      and b.ends_at > bounds.wide_lo
    union all
    select 'hold', h.slot_start_at, h.slot_end_at, h.id, f.jurisdiction_id
    from bounds
    join public.slot_holds as h on h.attorney_id = p_attorney
    join public.consultation_requests as q on q.id = h.consultation_request_id
    join public.referrals as f on f.id = q.referral_id
    where h.released_at is null
      and h.expires_at > clock_timestamp()
      and h.id is distinct from p_exclude_hold
      and h.slot_start_at < bounds.wide_hi
      and h.slot_end_at > bounds.wide_lo
    union all
    -- The predicate of scheduling_instant_consultation_busy (20261220120000), with the Consultation and its
    -- jurisdiction.
    select 'consultation', t.opens_at, n.nominal_end, c.id, f.jurisdiction_id
    from public.consultations as c
    join public.consultation_requests as q on q.id = c.consultation_request_id
    join public.referrals as f on f.id = q.referral_id
    cross join lateral public.consultation_timing(c.id, clock_timestamp()) as t
    cross join lateral (select public.consultation_nominal_end(c.id) as nominal_end) as n
    where p_attorney is not null
      and c.attorney_id = p_attorney
      and c.request_path = 'instant'
      and c.state in ('created', 'ready', 'live')
      and c.ended_at is null
      and t.outcome = 'selected'
      and n.nominal_end > t.opens_at
      and (c.started_at is not null or t.closes_at > clock_timestamp())
      -- DEV-001 release 6 staging fixes (P2): legacy Consultations only here; except this Consultation.
      and c.id is distinct from p_except_consultation
      and not exists (select 1 from public.consultation_timings as x where x.consultation_id = c.id)
    union all
    -- DEV-001 release 6 staging fixes (P2): a reference-model Consultation's span (consultation_reference_span).
    select 'consultation', r.interval_from, r.interval_to, c.id, f.jurisdiction_id
    from public.consultations as c
    join public.consultation_timings as x on x.consultation_id = c.id
    join public.consultation_requests as q on q.id = c.consultation_request_id
    join public.referrals as f on f.id = q.referral_id
    cross join lateral public.consultation_reference_span(c.id, clock_timestamp()) as r
    where p_attorney is not null
      and c.attorney_id = p_attorney
      and c.state in ('ready', 'live')
      and c.id is distinct from p_except_consultation
      and r.interval_from is not null
      and r.interval_to > r.interval_from
    union all
    select 'recovery', c.ended_at, c.ended_at, c.id, f.jurisdiction_id
    from bounds
    join public.consultations as c on c.attorney_id = p_attorney
    join public.consultation_requests as q on q.id = c.consultation_request_id
    join public.referrals as f on f.id = q.referral_id
    where c.ended_at is not null
      and c.ended_at > bounds.lo - interval '1 hour'
      and c.ended_at < bounds.hi
  ),
  buffers as (
    select d.j, x.prep_s, x.rec_s, x.after_s
    from (select distinct raw.j from raw) as d
    cross join lateral public.scheduling_attorney_buffers(p_attorney, d.j, clock_timestamp()) as x
  ),
  protected as (
    select
      raw.kind,
      raw.s,
      case when raw.kind = 'recovery' then raw.e + make_interval(secs => coalesce(b.rec_s, 0)) else raw.e end as e,
      case
        when raw.kind in ('booking', 'hold') then raw.s - make_interval(secs => coalesce(b.prep_s, 0))
        else raw.s
      end as pf,
      case
        when raw.kind in ('booking', 'hold') then raw.e + make_interval(secs => coalesce(b.after_s, 0))
        else raw.e + make_interval(secs => coalesce(b.rec_s, 0))
      end as pt,
      raw.source_id
    from raw
    left join buffers as b on b.j = raw.j
    where raw.kind <> 'recovery' or coalesce(b.rec_s, 0) > 0
  )
  select p.kind, p.s, p.e, p.pf, p.pt, p.source_id
  from protected as p
  cross join bounds
  where p.pf < bounds.hi
    and p.pt > bounds.lo
  order by p.pf, p.kind, p.source_id;
$function$;

create or replace function public.scheduling_protected_intervals(
  p_attorney uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_exclude_hold uuid
)
returns table (
  kind text,
  starts_at timestamptz,
  ends_at timestamptz,
  protected_from timestamptz,
  protected_to timestamptz,
  source_id uuid
)
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  -- DEV-001 release 6 staging fixes (P2): the 5-argument form with no Consultation excepted.
  select i.kind, i.starts_at, i.ends_at, i.protected_from, i.protected_to, i.source_id
  from public.scheduling_protected_intervals(p_attorney, p_from, p_to, p_exclude_hold, null) as i;
$function$;

-- ---------------------------------------------------------------------------
-- B and the payment's ready instant.
-- ---------------------------------------------------------------------------

create function public.consultation_full_start_bound(
  p_consultation uuid,
  p_start timestamptz,
  p_availability_end timestamptz,
  p_as_of timestamptz
)
returns table (b timestamptz, basis text)
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  with t as (
    select c.id as consultation_id, c.attorney_id, c.client_id, f.jurisdiction_id
    from public.consultations as c
    join public.consultation_requests as q on q.id = c.consultation_request_id
    join public.referrals as f on f.id = q.referral_id
    where c.id = p_consultation
      and p_start is not null
  ),
  candidates as (
    select p_availability_end as at, 'availability_end'::text as basis
    from t
    union all
    -- The attorney's next commitment starting at or after S (P4's protected start, its preparation included), less
    -- this Consultation's own recovery buffer (A-8, resolved by P4).
    select min(i.protected_from) - make_interval(secs => coalesce(min(z.rec_s), 0)), 'attorney_commitment'
    from t
    cross join lateral public.scheduling_protected_intervals(t.attorney_id, p_start, null, null, p_consultation) as i
    left join lateral public.scheduling_attorney_buffers(t.attorney_id, t.jurisdiction_id, p_as_of) as z on true
    where i.kind in ('booking', 'hold', 'consultation')
      and i.starts_at >= p_start
    union all
    -- The client's next confirmed Booking with any attorney.
    select min(k.starts_at), 'client_booking'
    from t
    join public.consultations as o on o.client_id = t.client_id and o.id <> t.consultation_id
    join public.bookings as k on k.consultation_id = o.id and k.status = 'confirmed'
    where k.starts_at > p_start
  )
  select c.at, c.basis
  from candidates as c
  where c.at is not null
  order by c.at, c.basis
  limit 1;
$function$;

create function public.consultation_full_start_limit(p_consultation uuid, p_as_of timestamptz)
returns table (b timestamptz, basis text)
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select l.b, l.basis
  from public.consultation_timings as t
  cross join lateral public.consultation_full_start_bound(
    t.consultation_id, t.scheduled_start_at, t.availability_end_at, p_as_of
  ) as l
  where t.consultation_id = p_consultation
    and t.request_path = 'scheduled';
$function$;

create function public.consultation_payment_ready_at(p_payment public.payment_transactions, p_request_path text)
returns timestamptz
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select case
    when p_payment.id is null then null
    when v.parameters -> p_request_path ->> 'capture' in ('at_authorization', 'at_attorney_acceptance')
      and p_payment.state = 'captured' then p_payment.captured_at
    when v.parameters -> p_request_path ->> 'capture' in ('at_consultation_start', 'at_consultation_completion')
      and p_payment.state = 'authorized' then p_payment.authorized_at
  end
  from (select 1) as one
  left join public.policy_versions as v on v.id = p_payment.payment_flow_policy_version_id;
$function$;

-- ---------------------------------------------------------------------------
-- The window (latest 20261221040000): a reference row answers its stored deadlines.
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
  v_reference public.consultation_timings;
begin
  select x.* into v_context from public.consultation_context(p_consultation_id) as x;
  if v_context.consultation_id is null then
    return query select 'not_found'::text, null::uuid, null::timestamptz, null::timestamptz;
    return;
  end if;
  -- DEV-001 release 6 staging fixes (P2): a reference-model Consultation answers its frozen version and stored window:
  -- opens S - join window (scheduled) or at creation (Talk Now); closes at E + grace once paid time runs, at the
  -- session end + grace once it is over, else at the opportunity end, or the latest instant a start is possible.
  select r.* into v_reference from public.consultation_timings as r where r.consultation_id = p_consultation_id;
  if v_reference.consultation_id is not null then
    return query select
      'selected'::text,
      v_reference.scheduling_policy_version_id,
      case
        when v_reference.request_path = 'scheduled'
          then v_reference.scheduled_start_at - make_interval(secs => v_reference.join_window_seconds)
        else v_context.created_at
      end,
      case
        when v_reference.session_ended_at is not null
          then v_reference.session_ended_at + make_interval(secs => v_reference.room_closing_grace_seconds)
        when v_reference.fixed_end_at is not null
          then v_reference.fixed_end_at + make_interval(secs => v_reference.room_closing_grace_seconds)
        else coalesce(
          v_reference.opportunity_ended_at,
          case
            when v_reference.request_path = 'scheduled' then greatest(
              v_reference.scheduled_start_at + make_interval(secs => v_reference.auto_start_seconds),
              v_reference.latest_full_start_at
            )
            else coalesce(
              v_reference.wait_until_at, v_reference.arrival_deadline_at, v_reference.verification_deadline_at
            )
          end
        )
      end;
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
-- The nominal end (latest 20261127020000): E once set.
-- ---------------------------------------------------------------------------

create or replace function public.consultation_nominal_end(p_consultation_id uuid)
returns timestamptz
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select coalesce(
    -- DEV-001 release 6 staging fixes (P2): a reference-model Consultation's fixed end once paid time started.
    (select t.fixed_end_at from public.consultation_timings as t where t.consultation_id = p_consultation_id),
    case x.request_path
      when 'scheduled' then x.slot_end_at
      when 'instant' then coalesce(x.started_at, x.created_at) + make_interval(mins => x.duration_minutes)
    end
  )
  from public.consultation_context(p_consultation_id) as x;
$function$;

-- ---------------------------------------------------------------------------
-- Freezing the row (internal).
-- ---------------------------------------------------------------------------

-- Answers created, legacy (no row: the legacy model), exists, or the configuration's refusal (no row).
create function public.consultation_timing_create(p_consultation_id uuid, p_as_of timestamptz)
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
begin
  if exists (select 1 from public.consultation_timings as t where t.consultation_id = p_consultation_id) then
    return 'exists';
  end if;
  select x.* into v_context from public.consultation_context(p_consultation_id) as x;
  if v_context.consultation_id is null then
    return 'not_found';
  end if;
  select p.* into v_policy from public.consultation_reference_policy(v_context.jurisdiction_id, p_as_of) as p;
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
    select upper(f.segment) into v_available
    from (
      select
        coalesce(range_agg(tstzrange(w.window_start, w.window_end, '[)')), '{}'::tstzmultirange)
        - coalesce((
            select range_agg(tstzrange(k.starts_at, k.ends_at, '[)'))
            from public.blackouts as k
            where k.attorney_id = v_context.attorney_id
              and k.ends_at > v_booking.starts_at
              and k.starts_at < v_booking.starts_at + interval '3 days'
          ), '{}'::tstzmultirange) as ranges
      from public.scheduling_expand_availability(
        v_context.attorney_id,
        (v_booking.starts_at at time zone 'UTC')::date - 1,
        (v_booking.starts_at at time zone 'UTC')::date + 2
      ) as w
    ) as o
    cross join lateral unnest(o.ranges) as f(segment)
    where f.segment @> tstzrange(v_booking.starts_at, v_booking.starts_at + v_l, '[)')
    limit 1;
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
    insert into public.consultation_timings (
      consultation_id, request_path, model, scheduling_policy_version_id, duration_seconds, join_window_seconds,
      room_closing_grace_seconds, presence_window_seconds, auto_start_seconds, absence_report_seconds,
      client_absence_evidence_seconds, first_join_cutoff_seconds, waiting_tolerance_seconds, accepted_at,
      ready_by_at, verification_deadline_at
    ) values (
      p_consultation_id, 'instant', 'reference_v1', v_policy.policy_version_id,
      v_request.requested_duration_minutes * 60, v_policy.join_window_seconds, v_policy.overrun_seconds,
      v_policy.presence_window_seconds, v_policy.auto_start_seconds, v_policy.absence_report_seconds,
      v_policy.client_absence_evidence_seconds, v_policy.first_join_cutoff_seconds, v_policy.waiting_tolerance_seconds,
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

-- The Talk Now row at ready (trigger; its name sorts before the media lifecycle and notification triggers).
create function public.consultation_timing_create_on_ready()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $function$
begin
  perform public.consultation_timing_create(new.id, clock_timestamp());
  return null;
end;
$function$;

create trigger consultations_a_timing_create
after update of state on public.consultations
for each row
when (old.state is distinct from new.state and new.state = 'ready' and new.request_path = 'instant')
execute function public.consultation_timing_create_on_ready();

-- ---------------------------------------------------------------------------
-- scheduled -> ready (latest 20261125020000): the scheduled row is frozen first.
-- ---------------------------------------------------------------------------

create or replace function public.consultation_ready_if_due(p_consultation_id uuid, p_skip_busy boolean default false)
returns text
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_consultation public.consultations;
  v_state text;
  v_timing record;
  v_jurisdiction uuid;
  v_now timestamptz;
begin
  if coalesce(p_skip_busy, false) then
    -- The sweep: whether the Consultation is due is decided first without a lock, so a Consultation that is not due
    -- is never locked; a due one is locked with SKIP LOCKED (busy when another transaction holds it) and decided again.
    select c.state into v_state from public.consultations as c where c.id = p_consultation_id;
    if not found then
      return null;
    end if;
    if v_state is distinct from 'scheduled' then
      return v_state;
    end if;
    v_now := clock_timestamp();
    select t.* into v_timing from public.consultation_timing(p_consultation_id, v_now) as t;
    if v_timing.outcome is distinct from 'selected'
       or not (v_timing.opens_at <= v_now and v_now < v_timing.closes_at) then
      return 'scheduled';
    end if;
    select c.* into v_consultation from public.consultations as c where c.id = p_consultation_id for update skip locked;
    if not found then
      return 'busy';
    end if;
  else
    select c.* into v_consultation from public.consultations as c where c.id = p_consultation_id for update;
    if not found then
      return null;
    end if;
  end if;
  if v_consultation.state is distinct from 'scheduled' then
    return v_consultation.state;
  end if;
  v_now := clock_timestamp();
  select t.* into v_timing from public.consultation_timing(p_consultation_id, v_now) as t;
  if v_timing.outcome is distinct from 'selected'
     or not (v_timing.opens_at <= v_now and v_now < v_timing.closes_at) then
    return 'scheduled';
  end if;
  select f.jurisdiction_id into v_jurisdiction
  from public.consultation_requests as r
  join public.referrals as f on f.id = r.referral_id
  where r.id = v_consultation.consultation_request_id;
  if public.media_production_problem(
       v_jurisdiction,
       jsonb_build_array(jsonb_build_object(
         'policy_type_code', 'scheduling', 'policy_version_id', v_timing.policy_version_id, 'regulatory_mode_id', null
       )),
       v_now
     ) is not null then
    return 'scheduled';
  end if;
  -- DEV-001 release 6 staging fixes (P2): the reference row is frozen in the same transaction (legacy: no row; a
  -- partial or malformed reference configuration keeps the Consultation scheduled, fail closed).
  if public.consultation_timing_create(p_consultation_id, v_now) not in ('created', 'legacy', 'exists') then
    return 'scheduled';
  end if;
  update public.consultations as c set state = 'ready' where c.id = p_consultation_id;
  perform public.decision_audit(
    null, 'system', 'consultation.ready', 'consultation', p_consultation_id,
    jsonb_build_object('state', 'scheduled'),
    jsonb_build_object('state', 'ready', 'opens_at', v_timing.opens_at, 'closes_at', v_timing.closes_at),
    'join_window_open',
    jsonb_build_array(
      jsonb_build_object('policy_type_code', 'scheduling', 'policy_version_id', v_timing.policy_version_id)
    ),
    v_jurisdiction
  );
  return 'ready';
end;
$function$;

-- ---------------------------------------------------------------------------
-- The paid start (internal; the caller holds the attorney's lock and the Consultation's, room's, payment's and
-- timing's row locks, in that order).
-- ---------------------------------------------------------------------------

create function public.consultation_apply_start(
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
  select f.jurisdiction_id into v_jurisdiction from public.referrals as f where f.id = v_request.referral_id;
  -- S9 step 2: the timing configuration (the frozen version) and its production gate.
  v_now := clock_timestamp();
  select t.* into v_timing from public.consultation_timing(p_consultation_id, v_now) as t;
  if v_timing.outcome is distinct from 'selected' then
    return query select 'configuration_unavailable'::text, 'timing_' || coalesce(v_timing.outcome, 'no_applicable_policy'),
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
  -- S9 step 4: the payment flow (the live attempt's recorded version) and the engagement version.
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
  -- S9 step 5: the four-way production gate for the payment_flow and engagement versions.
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
  -- S9 step 6: not already in another Consultation (the one busy predicate).
  if public.consultation_attorney_busy(v_consultation.attorney_id, p_consultation_id, v_now) then
    return query select 'attorney_in_consultation'::text, null::text, null::timestamptz;
    return;
  end if;
  -- S9 step 7: payment readiness per the configured capture moment.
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
    -- S9 step 8: the decision-point Eligibility Evaluation, persisted (PM INV-12).
    select d.evaluation_id, d.result into v_evaluation, v_result
    from public.eligibility_record_decision_point(v_consultation.attorney_id, v_jurisdiction, null, v_now) as d;
    if v_evaluation is null then
      raise exception 'eligibility unavailable' using errcode = 'RS902';
    end if;
    if v_result = 'eligible' and v_area is not null then
      select d.evaluation_id, d.result into v_area_evaluation, v_result
      from public.eligibility_record_decision_point(v_consultation.attorney_id, v_jurisdiction, v_area, v_now) as d;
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
          'eligibility_result', v_result,
          'start_kind', p_start_kind
        ),
        'attorney_not_eligible', v_policy_references, v_jurisdiction
      );
      v_outcome := 'not_eligible';
    else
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
      if v_capture = 'at_consultation_start' then
        v_capture_answer := public.payment_request_capture(v_payment.id);
        if v_capture_answer is distinct from 'capture_requested' then
          raise exception 'the capture could not be requested' using errcode = 'RS901';
        end if;
      end if;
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
        p_actor, p_actor_type, 'consultation.started', 'consultation', p_consultation_id,
        jsonb_build_object('state', 'ready'),
        jsonb_build_object(
          'state', 'live',
          'started_at', v_consultation.started_at,
          'start_kind', p_start_kind,
          'fixed_end_at', v_timing_row.fixed_end_at,
          'first_join_cutoff_at', v_timing_row.first_join_cutoff_at,
          'eligibility_evaluation_id', v_evaluation,
          'payment_transaction_id', v_payment.id,
          'payment_state', v_payment.state,
          'capture_timing', v_capture,
          'capture_requested', v_capture_answer is not null,
          'engagement_id', v_engagement_id,
          'engagement_effective', v_engagement ->> 'engagement_effective',
          'media_room_id', v_room.id
        ),
        p_start_kind, v_policy_references, v_jurisdiction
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
-- The attorney's Start (latest 20261220130000): automatic_start for the reference model; the one busy predicate.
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
  -- DEV-001 release 6 staging fixes (P2): the one busy predicate (a legacy live Consultation, or a reference one whose
  -- span keeps the attorney busy).
  if public.consultation_attorney_busy(v_profile.id, p_consultation_id, v_now) then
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
-- The completion at a given end (internal; latest 20261127180000).
-- ---------------------------------------------------------------------------

create function public.consultation_apply_completion_at(
  p_consultation public.consultations,
  p_payment public.payment_transactions,
  p_outcome_code text,
  p_actor uuid,
  p_actor_type text,
  p_action text,
  p_reason text,
  p_jurisdiction uuid,
  p_details jsonb,
  p_ended_at timestamptz,
  p_capture_allowed boolean
)
returns table (outcome text, problem text, ended_at timestamptz)
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_consultation public.consultations;
  v_payment public.payment_transactions;
  v_room uuid;
  v_flow jsonb;
  v_capture text;
  v_problem text;
  v_capture_answer text;
  v_exception uuid;
  v_booking uuid;
begin
  v_payment := p_payment;
  if v_payment.id is not null then
    select v.parameters into v_flow from public.policy_versions as v where v.id = v_payment.payment_flow_policy_version_id;
    if not public.payment_flow_parameters_valid(v_flow) then
      return query select 'configuration_unavailable'::text, 'payment_flow_policy_incomplete'::text, null::timestamptz;
      return;
    end if;
    v_capture := v_flow -> p_consultation.request_path ->> 'capture';
  end if;
  -- MVP-001 S11 review correction R5: in a production-class database a completion that will request the capture is
  -- refused unless the four-way gate is open for every version the payment recorded (payment_capture_gate_problem, as
  -- D3), not only for the payment_flow version: the earlier check is kept and widened, and its refusal is unchanged.
  if v_capture = 'at_consultation_completion' and p_capture_allowed then
    v_problem := coalesce(
      public.media_production_problem(
        p_jurisdiction,
        jsonb_build_array(jsonb_build_object(
          'policy_type_code', 'payment_flow', 'policy_version_id', v_payment.payment_flow_policy_version_id,
          'regulatory_mode_id', v_payment.regulatory_mode_id
        )),
        clock_timestamp()
      ),
      public.payment_capture_gate_problem(v_payment)
    );
    if v_problem is not null then
      return query select 'configuration_unavailable'::text, v_problem, null::timestamptz;
      return;
    end if;
  end if;
  select m.id into v_room from public.media_rooms as m where m.consultation_id = p_consultation.id;
  begin
    update public.consultations as c
    set state = 'completed',
        ended_at = coalesce(p_ended_at, clock_timestamp()),
        outcome_code = p_outcome_code
    where c.id = p_consultation.id
    returning c.* into v_consultation;
    v_booking := public.consultation_complete_booking(p_consultation.id);
    if v_capture = 'at_consultation_completion' and not coalesce(p_capture_allowed, false) then
      -- DEV-001 release 6 staging fixes (P2, spec A-1/A-2): a completion the attorney did not declare requests no
      -- capture; one item for staff records the flow, the payment state and how it ended.
      v_exception := public.payment_open_exception(
        'consultation', p_consultation.id, v_payment.id, 'completion_payment_review', 'high',
        jsonb_build_object(
          'payment_state', v_payment.state, 'capture_timing', v_capture, 'consultation_state', 'completed',
          'outcome_code', p_outcome_code, 'end', coalesce(p_details, '{}'::jsonb)
        )
      );
    elsif v_capture = 'at_consultation_completion' then
      if v_payment.state = 'authorized' then
        v_capture_answer := public.payment_request_capture(v_payment.id);
        if v_capture_answer is distinct from 'capture_requested' then
          raise exception 'the capture could not be requested' using errcode = 'RS901';
        end if;
      else
        -- The configured capture cannot be requested from this state: surfaced for human resolution, never absorbed.
        v_exception := public.payment_open_exception(
          'consultation', p_consultation.id, v_payment.id, 'capture_unavailable_at_completion', 'high',
          jsonb_build_object(
            'payment_state', v_payment.state, 'capture_timing', v_capture, 'consultation_state', 'completed',
            'outcome_code', p_outcome_code
          )
        );
      end if;
    end if;
    select pt.* into v_payment from public.payment_transactions as pt where pt.id = v_payment.id;
    perform public.decision_audit(
      p_actor, p_actor_type, p_action, 'consultation', p_consultation.id,
      jsonb_build_object('state', 'live'),
      jsonb_build_object(
        'state', 'completed',
        'ended_at', v_consultation.ended_at,
        'outcome_code', p_outcome_code,
        'payment_transaction_id', v_payment.id,
        'payment_state', v_payment.state,
        'capture_timing', v_capture,
        'capture_requested', v_capture_answer is not null,
        'reconciliation_exception_id', v_exception,
        'media_room_id', v_room,
        'booking_id', v_booking
      ) || coalesce(p_details, '{}'::jsonb),
      p_reason,
      case when v_payment.id is null then null else jsonb_build_array(
        jsonb_build_object('policy_type_code', 'payment_flow', 'policy_version_id', v_payment.payment_flow_policy_version_id)
      ) end,
      p_jurisdiction
    );
  exception
    when sqlstate 'RS901' then
      return query select 'conflict'::text, null::text, null::timestamptz;
      return;
  end;
  return query select 'completed'::text, null::text, v_consultation.ended_at;
end;
$function$;

create or replace function public.consultation_apply_completion(
  p_consultation public.consultations,
  p_payment public.payment_transactions,
  p_outcome_code text,
  p_actor uuid,
  p_actor_type text,
  p_action text,
  p_reason text,
  p_jurisdiction uuid,
  p_details jsonb
)
returns table (outcome text, problem text, ended_at timestamptz)
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
begin
  -- DEV-001 release 6 staging fixes (P2): the completion at now, the capture allowed (the S11 behaviour).
  return query
    select a.outcome, a.problem, a.ended_at
    from public.consultation_apply_completion_at(
      p_consultation, p_payment, p_outcome_code, p_actor, p_actor_type, p_action, p_reason, p_jurisdiction, p_details,
      clock_timestamp(), true
    ) as a;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Review cases, the session end and the fixed-end completion (internal; the caller holds the timing row's lock).
-- ---------------------------------------------------------------------------

create function public.consultation_flag_review(p_consultation_id uuid, p_rule text, p_at timestamptz)
returns uuid
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_t public.consultation_timings;
  v_c public.consultations;
  v_jurisdiction uuid;
  v_exception uuid;
  v_evidence jsonb;
  v_client uuid;
  v_attorney uuid;
begin
  select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id for update;
  if v_t.consultation_id is null or v_t.review_flagged_at is not null then
    return v_t.review_exception_id;
  end if;
  select c.* into v_c from public.consultations as c where c.id = p_consultation_id;
  select f.jurisdiction_id into v_jurisdiction
  from public.consultation_requests as q join public.referrals as f on f.id = q.referral_id
  where q.id = v_c.consultation_request_id;
  -- Minimized evidence: the rule, the stored instants, the observation, the span summary and the report flags.
  v_evidence := jsonb_build_object(
    'rule', p_rule,
    'flagged_at', p_at,
    'request_path', v_t.request_path,
    'scheduled_start_at', v_t.scheduled_start_at,
    'latest_full_start_at', v_t.latest_full_start_at,
    'joinable_at', v_t.joinable_at,
    'arrival_deadline_at', v_t.arrival_deadline_at,
    'readiness_at', v_t.readiness_at,
    'paid_start_at', v_t.paid_start_at,
    'first_join_cutoff_at', v_t.first_join_cutoff_at,
    'opportunity_ended_at', v_t.opportunity_ended_at,
    'opportunity_end_reason', v_t.opportunity_end_reason,
    'attorney_observation', v_t.attorney_observation,
    'absence_reported', v_t.absence_reported_at is not null,
    'absence_report_superseded', v_t.absence_report_superseded,
    'recovery_choice', v_t.recovery_choice,
    'presence', (
      select coalesce(jsonb_object_agg(x.party, jsonb_build_object(
        'spans', x.spans, 'first_seen_at', x.first_seen, 'last_seen_at', x.last_seen)), '{}'::jsonb)
      from (
        select s.party, count(*) as spans, min(s.first_seen_at) as first_seen, max(s.last_seen_at) as last_seen
        from public.consultation_presence_spans as s
        where s.consultation_id = p_consultation_id
        group by s.party
      ) as x
    )
  );
  v_exception := public.decision_open_review(
    'consultation_timing_review', 'consultation', p_consultation_id, 'high', v_jurisdiction, v_evidence
  );
  if v_exception is null then
    select e.id into v_exception
    from public.reconciliation_exceptions as e
    where e.exception_type = 'consultation_timing_review'
      and e.source_type = 'consultation'
      and e.source_id = p_consultation_id
      and e.status = 'open';
  end if;
  update public.consultation_timings as t
  set review_flagged_at = p_at,
      review_rule = p_rule,
      review_exception_id = v_exception
  where t.consultation_id = p_consultation_id;
  perform public.decision_audit(
    null, 'system', 'consultation.review_flagged', 'consultation', p_consultation_id,
    null,
    jsonb_build_object('rule', p_rule, 'flagged_at', p_at, 'reconciliation_exception_id', v_exception),
    p_rule, null, v_jurisdiction
  );
  select cp.user_id into v_client from public.client_profiles as cp where cp.id = v_c.client_id;
  select ap.user_id into v_attorney from public.attorney_profiles as ap where ap.id = v_c.attorney_id;
  perform public.notification_emit(v_client, 'consultation_flagged', 'consultation.review_flagged', p_consultation_id);
  perform public.notification_emit(v_attorney, 'consultation_flagged', 'consultation.review_flagged', p_consultation_id);
  return v_exception;
end;
$function$;

create function public.consultation_lapse_proposals(p_consultation_id uuid, p_at timestamptz)
returns void
language sql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  update public.consultation_end_proposals as p
  set status = 'lapsed',
      decided_at = greatest(coalesce(p_at, clock_timestamp()), p.proposed_at)
  where p.consultation_id = p_consultation_id
    and p.status = 'open';
$function$;

create function public.consultation_end_session(p_consultation_id uuid, p_at timestamptz, p_reason text)
returns text
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_t public.consultation_timings;
  v_c public.consultations;
  v_room public.media_rooms;
  v_jurisdiction uuid;
begin
  select c.* into v_c from public.consultations as c where c.id = p_consultation_id for update;
  select m.* into v_room from public.media_rooms as m where m.consultation_id = p_consultation_id for update;
  select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id for update;
  if v_t.consultation_id is null or v_c.state is distinct from 'live' or v_t.session_ended_at is not null then
    return 'unchanged';
  end if;
  select f.jurisdiction_id into v_jurisdiction
  from public.consultation_requests as q join public.referrals as f on f.id = q.referral_id
  where q.id = v_c.consultation_request_id;
  update public.consultation_timings as t
  set session_ended_at = p_at,
      session_end_reason = p_reason
  where t.consultation_id = p_consultation_id;
  perform public.consultation_lapse_proposals(p_consultation_id, p_at);
  if v_room.id is not null and v_room.state in ('pending', 'open') then
    update public.media_rooms as m set state = 'closing' where m.id = v_room.id;
    perform public.job_enqueue(
      'media.room_delete', 'media_room', v_room.id,
      greatest(clock_timestamp(), p_at + make_interval(secs => v_t.room_closing_grace_seconds)), 8
    );
    perform public.job_enqueue('media.observe', 'media_room', v_room.id, clock_timestamp(), 3);
    perform public.decision_audit(
      null, 'system', 'media_room.closing', 'media_room', v_room.id,
      jsonb_build_object('state', v_room.state),
      jsonb_build_object('state', 'closing', 'consultation_id', p_consultation_id, 'consultation_state', 'live'),
      'consultation_session_ended', null, v_jurisdiction
    );
  end if;
  perform public.decision_audit(
    null, 'system', 'consultation.session_ended', 'consultation', p_consultation_id,
    null,
    jsonb_build_object('session_ended_at', p_at, 'reason', p_reason, 'client_first_joined', false),
    p_reason, null, v_jurisdiction
  );
  return 'ended';
end;
$function$;

-- The completion of a live reference-model Consultation with its End record (inserted first, so the outcome
-- notifications see it), in one subtransaction: answers the completion's outcome.
create function public.consultation_complete_with_record(
  p_consultation_id uuid,
  p_ended_by text,
  p_mode text,
  p_reason_code text,
  p_reason_note text,
  p_ended_at timestamptz,
  p_outcome_code text,
  p_capture_allowed boolean,
  p_actor uuid,
  p_actor_type text,
  p_reason text
)
returns table (outcome text, problem text, ended_at timestamptz)
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_c public.consultations;
  v_t public.consultation_timings;
  v_payment public.payment_transactions;
  v_jurisdiction uuid;
  v_answer record;
  v_ended timestamptz;
  v_details jsonb;
begin
  select c.* into v_c from public.consultations as c where c.id = p_consultation_id for update;
  select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id for update;
  if v_c.state is distinct from 'live' or v_t.paid_start_at is null then
    return query select 'not_live'::text, v_c.state, null::timestamptz;
    return;
  end if;
  v_payment := public.consultation_lock_live_payment(v_c.consultation_request_id);
  select f.jurisdiction_id into v_jurisdiction
  from public.consultation_requests as q join public.referrals as f on f.id = q.referral_id
  where q.id = v_c.consultation_request_id;
  v_ended := greatest(coalesce(p_ended_at, clock_timestamp()), v_t.paid_start_at);
  v_details := jsonb_build_object(
    'ended_by', p_ended_by,
    'end_mode', p_mode,
    'reason_code', p_reason_code,
    'fixed_end_at', v_t.fixed_end_at,
    'used_seconds', floor(extract(epoch from (v_ended - v_t.paid_start_at)))::integer,
    'remaining_seconds', greatest(0, floor(extract(epoch from (v_t.fixed_end_at - v_ended))))::integer
  );
  begin
    insert into public.consultation_end_records (
      consultation_id, ended_by, mode, reason_code, reason_note, before_first_join, paid_start_at, ended_at,
      used_seconds, remaining_seconds
    ) values (
      p_consultation_id, p_ended_by, p_mode, p_reason_code, p_reason_note, v_t.client_first_joined_at is null,
      v_t.paid_start_at, v_ended, (v_details ->> 'used_seconds')::integer, (v_details ->> 'remaining_seconds')::integer
    );
    perform public.consultation_lapse_proposals(p_consultation_id, v_ended);
    select a.* into v_answer
    from public.consultation_apply_completion_at(
      v_c, v_payment, p_outcome_code, p_actor, p_actor_type, 'consultation.completed', p_reason, v_jurisdiction,
      v_details, v_ended, p_capture_allowed
    ) as a;
    if v_answer.outcome is distinct from 'completed' then
      raise exception 'the completion did not apply' using errcode = 'RS903';
    end if;
  exception
    when sqlstate 'RS903' then
      return query select v_answer.outcome, v_answer.problem, null::timestamptz;
      return;
  end;
  return query select v_answer.outcome, v_answer.problem, v_answer.ended_at;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Presence (internal).
-- ---------------------------------------------------------------------------

-- Opens (p_open: a join, a new span when the gap since the latest exceeds the presence window), or extends the open
-- span to p_at (only forward). Answers opened, extended or not_joined (a tick without an open span).
create function public.consultation_presence_touch(
  p_consultation_id uuid,
  p_party text,
  p_at timestamptz,
  p_open boolean
)
returns text
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_window integer;
  v_span public.consultation_presence_spans;
begin
  select t.presence_window_seconds into v_window
  from public.consultation_timings as t where t.consultation_id = p_consultation_id;
  if v_window is null or p_party not in ('client', 'attorney') or p_at is null then
    return 'not_joined';
  end if;
  select s.* into v_span
  from public.consultation_presence_spans as s
  where s.consultation_id = p_consultation_id and s.party = p_party
  order by s.last_seen_at desc, s.id desc
  limit 1
  for update;
  if v_span.id is not null and p_at <= v_span.last_seen_at + make_interval(secs => v_window) then
    if p_at > v_span.last_seen_at then
      update public.consultation_presence_spans as s set last_seen_at = p_at where s.id = v_span.id;
    end if;
    return 'extended';
  end if;
  if not coalesce(p_open, false) then
    return 'not_joined';
  end if;
  insert into public.consultation_presence_spans (consultation_id, party, first_seen_at, last_seen_at)
  values (p_consultation_id, p_party, p_at, p_at);
  return 'opened';
end;
$function$;

-- ---------------------------------------------------------------------------
-- The advance (internal).
-- ---------------------------------------------------------------------------

-- Whether any transition of a reference-model Consultation may be due at p_as_of (no lock; a generous prefilter that
-- the advance decides again under its locks).
create function public.consultation_timing_due(p_consultation_id uuid, p_as_of timestamptz)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select coalesce((
    select case
      when c.state = 'ready' and t.paid_start_at is null then
        case
          when t.opportunity_ended_at is not null then
            t.review_flagged_at is null
            or (t.request_path = 'scheduled' and t.attorney_observation is null
                and p_as_of >= t.scheduled_start_at + make_interval(secs => t.auto_start_seconds))
          when t.request_path = 'scheduled' then p_as_of >= t.scheduled_start_at
          else true
        end
      when c.state = 'live' and t.paid_start_at is not null and t.session_ended_at is null then
        p_as_of >= t.fixed_end_at
        or (t.request_path = 'scheduled' and t.attorney_observation is null
            and p_as_of >= t.scheduled_start_at + make_interval(secs => t.auto_start_seconds))
        or (t.client_first_joined_at is null and (
          p_as_of >= t.first_join_cutoff_at
          or (t.request_path = 'scheduled' and t.client_absence_recorded_at is null
              and p_as_of >= t.paid_start_at + make_interval(secs => t.client_absence_evidence_seconds))
          or exists (
            select 1 from public.consultation_presence_spans as s
            where s.consultation_id = t.consultation_id and s.party = 'client'
              and s.last_seen_at + make_interval(secs => t.presence_window_seconds) >= t.paid_start_at
          )
        ) and t.review_flagged_at is null)
      else false
    end
    from public.consultation_timings as t
    join public.consultations as c on c.id = t.consultation_id
    where t.consultation_id = p_consultation_id
  ), false);
$function$;

-- Applies, idempotently and in order, every due transition of one reference-model Consultation at p_as_of (spec 2.3,
-- 2.4, 2.5). Each transition records its stored due instant (S, G, OP, the wait end, R, E, the cutoff), observations
-- their observed instant (J0, an arrival, a join). Lock order: the attorney's scheduling lock, the Request, the
-- Consultation, its Booking, its Media Room, the live payment, the timing row (spans, end records and proposals after).
-- p_event 'sweep' never waits (the attorney lock and the Consultation are tried; busy otherwise). Answers legacy,
-- not_found, unchanged, busy or advanced.
create function public.consultation_timing_advance(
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
            -- TN-S1 FINAL: grace 120 s; arrival 600 s, never beyond ready-by.
            grace_end_at = v_j0 + interval '120 seconds',
            arrival_deadline_at = least(v_j0 + interval '600 seconds', coalesce(t.ready_by_at, 'infinity'::timestamptz))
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
          -- LA-3b: the second opportunity, 120 s, never beyond ready-by.
          v_op := least(v_x + interval '120 seconds', coalesce(v_t.ready_by_at, 'infinity'::timestamptz));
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

-- ---------------------------------------------------------------------------
-- The sweep (owner only; pg_cron every 10 seconds where available).
-- ---------------------------------------------------------------------------

create function public.consultation_timing_sweep()
returns jsonb
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_id uuid;
  v_answer text;
  v_advanced integer := 0;
  v_unchanged integer := 0;
  v_busy integer := 0;
  v_failed integer := 0;
begin
  -- Due reference Consultations, decided without a lock, soonest first, at most 500; each advanced without waiting.
  for v_id in
    select t.consultation_id
    from public.consultation_timings as t
    join public.consultations as c on c.id = t.consultation_id
    where c.state in ('ready', 'live')
      and public.consultation_timing_due(t.consultation_id, v_now)
    order by coalesce(t.fixed_end_at, t.scheduled_start_at, t.accepted_at), t.consultation_id
    limit 500
  loop
    begin
      v_answer := public.consultation_timing_advance(v_id, clock_timestamp(), null, 'system', 'sweep');
      if v_answer = 'advanced' then
        v_advanced := v_advanced + 1;
      elsif v_answer = 'busy' then
        v_busy := v_busy + 1;
      else
        v_unchanged := v_unchanged + 1;
      end if;
    exception
      when others then
        v_failed := v_failed + 1;
    end;
  end loop;
  return jsonb_build_object('advanced', v_advanced, 'unchanged', v_unchanged, 'busy', v_busy, 'failed', v_failed);
end;
$function$;

-- ---------------------------------------------------------------------------
-- Media access (latest 20261125020000): presence and the advance first; join_closed; the session end.
-- ---------------------------------------------------------------------------

create or replace function public.consultation_media_access(p_consultation_id uuid)
returns table (
  outcome text,
  room_name text,
  participant_role text,
  participant_user_id uuid,
  not_before timestamptz,
  expires_at timestamptz,
  opens_at timestamptz
)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_user uuid;
  v_locked uuid;
  v_context record;
  v_profile public.attorney_profiles;
  v_role text;
  v_room public.media_rooms;
  v_timing record;
  v_now timestamptz;
  v_expires timestamptz;
  v_reference public.consultation_timings;
begin
  if p_consultation_id is null then
    return query select 'not_found'::text, null::text, null::text, null::uuid, null::timestamptz, null::timestamptz,
      null::timestamptz;
    return;
  end if;
  if public.rosuno_environment_status() <> 'ok' then
    return query select 'configuration_unavailable'::text, null::text, null::text, null::uuid, null::timestamptz,
      null::timestamptz, null::timestamptz;
    return;
  end if;
  select u.id into v_user
  from public.users as u
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active';
  select x.* into v_context from public.consultation_context(p_consultation_id) as x;
  if v_user is null or v_context.consultation_id is null then
    return query select 'not_found'::text, null::text, null::text, null::uuid, null::timestamptz, null::timestamptz,
      null::timestamptz;
    return;
  end if;
  -- The caller's own rows first (the canonical order starts with the participant), then the Consultation.
  if v_user = v_context.client_user_id then
    select l.user_id into v_locked from public.lock_current_client() as l;
    if v_locked is distinct from v_user then
      return query select 'not_found'::text, null::text, null::text, null::uuid, null::timestamptz,
        null::timestamptz, null::timestamptz;
      return;
    end if;
    v_role := 'client';
  elsif v_user = v_context.attorney_user_id then
    v_profile := public.lock_current_attorney_profile(false);
    if v_profile.id is distinct from v_context.attorney_id then
      return query select 'not_found'::text, null::text, null::text, null::uuid, null::timestamptz,
        null::timestamptz, null::timestamptz;
      return;
    end if;
    if v_profile.profile_state is distinct from 'approved' then
      return query select 'denied'::text, null::text, null::text, null::uuid, null::timestamptz, null::timestamptz,
        null::timestamptz;
      return;
    end if;
    v_role := 'attorney';
  else
    return query select 'not_found'::text, null::text, null::text, null::uuid, null::timestamptz, null::timestamptz,
      null::timestamptz;
    return;
  end if;
  -- DEV-001 release 6 staging fixes (P2): a reference-model participant's access is their presence; the advance runs
  -- first (the attorney's lock before the Consultation's).
  if exists (select 1 from public.consultation_timings as t where t.consultation_id = p_consultation_id) then
    perform public.scheduling_lock_attorney(v_context.attorney_id);
    perform public.consultation_presence_touch(p_consultation_id, v_role, clock_timestamp(), true);
    perform public.consultation_timing_advance(p_consultation_id, clock_timestamp(), v_user, v_role, 'join');
  end if;
  perform public.consultation_ready_if_due(p_consultation_id, false);
  select x.* into v_context from public.consultation_context(p_consultation_id) as x;
  select m.* into v_room from public.media_rooms as m where m.consultation_id = p_consultation_id for share;
  if v_context.state in ('completed', 'cancelled', 'no_show', 'technical_failure') then
    return query select 'ended'::text, null::text, v_role, null::uuid, null::timestamptz, null::timestamptz,
      null::timestamptz;
    return;
  end if;
  v_now := clock_timestamp();
  select t.* into v_timing from public.consultation_timing(p_consultation_id, v_now) as t;
  if v_timing.outcome is distinct from 'selected'
     or public.media_production_problem(
          v_context.jurisdiction_id,
          jsonb_build_array(jsonb_build_object(
            'policy_type_code', 'scheduling', 'policy_version_id', v_timing.policy_version_id, 'regulatory_mode_id', null
          )),
          v_now
        ) is not null then
    return query select 'configuration_unavailable'::text, null::text, v_role, null::uuid, null::timestamptz,
      null::timestamptz, null::timestamptz;
    return;
  end if;
  if v_context.state not in ('ready', 'live') or v_now < v_timing.opens_at then
    return query select 'not_open_yet'::text, null::text, v_role, null::uuid, null::timestamptz, null::timestamptz,
      v_timing.opens_at;
    return;
  end if;
  if v_now >= v_timing.closes_at then
    return query select 'ended'::text, null::text, v_role, null::uuid, null::timestamptz, null::timestamptz,
      v_timing.opens_at;
    return;
  end if;
  select r.* into v_reference from public.consultation_timings as r where r.consultation_id = p_consultation_id;
  if v_reference.session_ended_at is not null then
    return query select 'ended'::text, null::text, v_role, null::uuid, null::timestamptz, null::timestamptz,
      v_timing.opens_at;
    return;
  end if;
  if v_reference.consultation_id is not null and v_role = 'client' and v_context.state = 'live'
     and v_reference.client_first_joined_at is null and v_now >= v_reference.first_join_cutoff_at then
    return query select 'join_closed'::text, null::text, v_role, null::uuid, null::timestamptz, null::timestamptz,
      v_timing.opens_at;
    return;
  end if;
  if v_context.state = 'ready' then
    -- The waiting room: nothing is granted to either participant until the attorney's start has passed its checks
    -- (eligibility, payment readiness, busy), so an attorney whose start is refused never meets the client in the
    -- room. The Media Room is prepared meanwhile (its creation job re-enqueued idempotently while it is pending).
    if v_room.id is not null and v_room.state = 'pending' then
      perform public.job_enqueue('media.room_create', 'media_room', v_room.id, v_now, 8);
    end if;
    return query select 'waiting'::text, null::text, v_role, null::uuid, null::timestamptz, null::timestamptz,
      v_timing.opens_at;
    return;
  end if;
  if v_room.id is null or v_room.state = 'pending' then
    if v_room.id is not null then
      perform public.job_enqueue('media.room_create', 'media_room', v_room.id, v_now, 8);
    end if;
    return query select 'preparing'::text, null::text, v_role, null::uuid, null::timestamptz, null::timestamptz,
      v_timing.opens_at;
    return;
  end if;
  if v_room.state is distinct from 'open' then
    return query select 'ended'::text, null::text, v_role, null::uuid, null::timestamptz, null::timestamptz,
      v_timing.opens_at;
    return;
  end if;
  v_expires := least(v_now + interval '600 seconds', v_timing.closes_at);
  perform public.decision_audit(
    v_user, v_role, 'consultation.media_access_granted', 'consultation', p_consultation_id,
    null,
    jsonb_build_object(
      'participant_role', v_role,
      'media_room_id', v_room.id,
      'consultation_state', v_context.state,
      'not_before', v_timing.opens_at,
      'expires_at', v_expires
    ),
    'media_access',
    jsonb_build_array(
      jsonb_build_object('policy_type_code', 'scheduling', 'policy_version_id', v_timing.policy_version_id)
    ),
    v_context.jurisdiction_id
  );
  return query select
    'granted'::text,
    public.media_room_provider_name(v_room.id),
    v_role,
    v_user,
    v_timing.opens_at,
    v_expires,
    v_timing.opens_at;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The Media Room lifecycle (latest 20261125020000): a fixed-end completion deletes the room at E + grace.
-- ---------------------------------------------------------------------------

create or replace function public.consultation_media_lifecycle()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_room public.media_rooms;
  v_id uuid;
  v_jurisdiction uuid;
  v_delete_at timestamptz;
begin
  select f.jurisdiction_id into v_jurisdiction
  from public.consultation_requests as r
  join public.referrals as f on f.id = r.referral_id
  where r.id = new.consultation_request_id;
  if new.state = 'ready' then
    insert into public.media_rooms (consultation_id, modality, state)
    values (new.id, new.modality, 'pending')
    on conflict (consultation_id) do nothing
    returning id into v_id;
    if v_id is not null then
      perform public.job_enqueue('media.room_create', 'media_room', v_id, clock_timestamp(), 8);
      perform public.decision_audit(
        null, 'system', 'media_room.created', 'media_room', v_id,
        null,
        jsonb_build_object('consultation_id', new.id, 'state', 'pending', 'modality', new.modality),
        'consultation_ready', null, v_jurisdiction
      );
    end if;
  elsif new.state in ('completed', 'cancelled', 'no_show', 'technical_failure') then
    select m.* into v_room from public.media_rooms as m where m.consultation_id = new.id for update;
    if v_room.id is not null and v_room.state in ('pending', 'open') then
      update public.media_rooms as m set state = 'closing' where m.id = v_room.id;
      -- DEV-001 release 6 staging fixes (P2): after a fixed-end completion the room is deleted at E + grace.
      select greatest(clock_timestamp(), new.ended_at + make_interval(secs => t.room_closing_grace_seconds))
      into v_delete_at
      from public.consultation_timings as t
      join public.consultation_end_records as e on e.consultation_id = t.consultation_id
      where t.consultation_id = new.id
        and e.mode = 'fixed_end';
      perform public.job_enqueue('media.room_delete', 'media_room', v_room.id, coalesce(v_delete_at, clock_timestamp()), 8);
      perform public.job_enqueue('media.observe', 'media_room', v_room.id, clock_timestamp(), 3);
      perform public.decision_audit(
        null, 'system', 'media_room.closing', 'media_room', v_room.id,
        jsonb_build_object('state', v_room.state),
        jsonb_build_object('state', 'closing', 'consultation_id', new.id, 'consultation_state', new.state),
        'consultation_' || new.state, null, v_jurisdiction
      );
    end if;
  end if;
  return null;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The attorney-busy readers (latest 20261221040000): the one busy predicate.
-- ---------------------------------------------------------------------------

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
          -- DEV-001 release 6 staging fixes (P2): the Talk Now block is an instant Consultation's (a scheduled
          -- reference Consultation's span beyond its Booking is shown with the Booking).
          and c.request_path = 'instant'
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
-- The database-only schedule (the S9 pattern): every 10 seconds.
-- ---------------------------------------------------------------------------

do $scheduler$
begin
  if not exists (
    select 1 from pg_catalog.pg_available_extensions where name = 'pg_cron'
  ) then
    raise notice 'pg_cron is not available: no consultation timing schedule registered (ticks, commands and reads still advance consultation timing)';
    return;
  end if;
  execute 'create extension if not exists pg_cron with schema pg_catalog';
  execute $unschedule$
    select cron.unschedule(j.jobid)
    from cron.job as j
    where j.jobname = 'rosuno_consultation_timing_sweep'
  $unschedule$;
  execute $schedule$
    select cron.schedule(
      'rosuno_consultation_timing_sweep',
      '10 seconds',
      'select public.consultation_timing_sweep();'
    )
  $schedule$;
end;
$scheduler$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.consultation_reference_span(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.consultation_attorney_busy(uuid, uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.consultation_attorney_busy_until(uuid, uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.scheduling_protected_intervals(uuid, timestamptz, timestamptz, uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.consultation_full_start_bound(uuid, timestamptz, timestamptz, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.consultation_full_start_limit(uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.consultation_payment_ready_at(public.payment_transactions, text)
  from public, anon, authenticated, service_role;
revoke all on function public.consultation_timing_create(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.consultation_timing_create_on_ready() from public, anon, authenticated, service_role;
revoke all on function public.consultation_apply_start(uuid, timestamptz, uuid, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.consultation_apply_completion_at(
  public.consultations, public.payment_transactions, text, uuid, text, text, text, uuid, jsonb, timestamptz, boolean
) from public, anon, authenticated, service_role;
revoke all on function public.consultation_flag_review(uuid, text, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.consultation_lapse_proposals(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.consultation_end_session(uuid, timestamptz, text)
  from public, anon, authenticated, service_role;
revoke all on function public.consultation_complete_with_record(
  uuid, text, text, text, text, timestamptz, text, boolean, uuid, text, text
) from public, anon, authenticated, service_role;
revoke all on function public.consultation_presence_touch(uuid, text, timestamptz, boolean)
  from public, anon, authenticated, service_role;
revoke all on function public.consultation_timing_due(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.consultation_timing_advance(uuid, timestamptz, uuid, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.consultation_timing_sweep() from public, anon, authenticated, service_role;

comment on function public.consultation_reference_span(uuid, timestamptz) is
  'DEV-001 release 6 staging fixes (P2, internal): a reference-model Consultation''s protected span (live [P, E + grace), a scheduled one only beyond its Booking; waiting scheduled [S + L, R + L + grace) while the client is protected; unstarted Talk Now [created, latest P + L + grace)) and whether it makes the attorney busy now, until when. The one source of the interval set and the busy predicate.';
comment on function public.consultation_attorney_busy(uuid, uuid, timestamptz) is
  'DEV-001 release 6 staging fixes (P2, internal): the one attorney-busy predicate: a legacy started and unended Consultation, or a reference one whose span keeps the attorney busy (consultation_reference_span), p_except excepted.';
comment on function public.consultation_attorney_busy_until(uuid, uuid, timestamptz) is
  'DEV-001 release 6 staging fixes (P2, internal): the earliest instant the attorney''s busy Consultations release them (the legacy nominal end; a reference span''s end).';
comment on function public.scheduling_protected_intervals(uuid, timestamptz, timestamptz, uuid, uuid) is
  'DEV-001 release 6 staging fixes (P4, internal; P2): the attorney''s protected intervals (Bookings and Holds with their buffers, legacy and reference-model Consultations, recoveries) between two instants, one Hold and one Consultation (its Booking and span) excepted.';
comment on function public.scheduling_protected_intervals(uuid, timestamptz, timestamptz, uuid) is
  'DEV-001 release 6 staging fixes (P4, internal): the 5-argument protected intervals with no Consultation excepted.';
comment on function public.consultation_full_start_bound(uuid, timestamptz, timestamptz, timestamptz) is
  'DEV-001 release 6 staging fixes (P2, internal): B for a scheduled reference Consultation starting at p_start: the earliest of the availability end, the attorney''s next commitment''s protected start less the recovery buffer (P4 intervals, this Consultation excepted) and the client''s next confirmed Booking, with its basis.';
comment on function public.consultation_full_start_limit(uuid, timestamptz) is
  'DEV-001 release 6 staging fixes (P2, internal): B (spec 2.6) of a scheduled reference Consultation from its frozen start and availability end.';
comment on function public.consultation_payment_ready_at(public.payment_transactions, text) is
  'DEV-001 release 6 staging fixes (P2, internal): the recorded instant a payment became ready for the start under its flow (captured_at; authorized_at for a capture at start or completion), or null.';
comment on function public.consultation_timing_create(uuid, timestamptz) is
  'DEV-001 release 6 staging fixes (P2, internal): freezes a Consultation''s reference timing row when its scheduling version carries the five P2 keys (scheduled: S, the availability end, R0; Talk Now: acceptance, ready-by, the verification deadline); audited consultation.timing_frozen. Answers created, legacy, exists or the refusal.';
comment on function public.consultation_timing_create_on_ready() is
  'DEV-001 release 6 staging fixes (P2, internal trigger): a Talk Now''s reference row at ready.';
comment on function public.consultation_apply_start(uuid, timestamptz, uuid, text, text) is
  'DEV-001 release 6 staging fixes (P2, internal): the paid start of a reference-model Consultation at P: the S9 checks, ready -> live with started_at = P, capture at start, the Engagement due at the start, the room update, E and the first-join cutoff, audited consultation.started with the start kind. Answers the S9 start outcomes.';
comment on function public.consultation_apply_completion_at(public.consultations, public.payment_transactions, text, uuid, text, text, text, uuid, jsonb, timestamptz, boolean) is
  'DEV-001 release 6 staging fixes (P2, internal): the S11 completion with a given end instant; without capture allowed a flow capturing at completion requests nothing and opens one high completion_payment_review (spec A-1, A-2).';
comment on function public.consultation_apply_completion(public.consultations, public.payment_transactions, text, uuid, text, text, text, uuid, jsonb) is
  'MVP-001 S11 (internal): the completion of a live Consultation (DEV-001 P2: consultation_apply_completion_at at now with the capture allowed).';
comment on function public.consultation_flag_review(uuid, text, timestamptz) is
  'DEV-001 release 6 staging fixes (P2, internal): opens the one automatic consultation timing review of a reference-model Consultation (start_not_made, talk_now_not_ready, first_join_missed): the durable marker, one high consultation_timing_review item with minimized evidence, the audit and the participants'' flagged notice. No outcome is decided.';
comment on function public.consultation_lapse_proposals(uuid, timestamptz) is
  'DEV-001 release 6 staging fixes (P2, internal): an open end proposal lapses.';
comment on function public.consultation_end_session(uuid, timestamptz, text) is
  'DEV-001 release 6 staging fixes (P2, internal, spec A-4): the paid session is over without the client''s first join: session_ended_at, the room closes (deleted at the end + grace), proposals lapse; the Consultation stays live for staff.';
comment on function public.consultation_complete_with_record(uuid, text, text, text, text, timestamptz, text, boolean, uuid, text, text) is
  'DEV-001 release 6 staging fixes (P2, internal): completes a live reference-model Consultation at an instant with its End record (inserted first) in one subtransaction; open proposals lapse.';
comment on function public.consultation_presence_touch(uuid, text, timestamptz, boolean) is
  'DEV-001 release 6 staging fixes (P2, internal): opens or reopens (a join) or extends (a tick) one participant''s presence span. Answers opened, extended or not_joined.';
comment on function public.consultation_timing_due(uuid, timestamptz) is
  'DEV-001 release 6 staging fixes (P2, internal): whether a transition of a reference-model Consultation may be due (no lock).';
comment on function public.consultation_timing_advance(uuid, timestamptz, uuid, text, text) is
  'DEV-001 release 6 staging fixes (P2, internal): applies every due transition of a reference-model Consultation at an instant, idempotently and in the canonical lock order: R, the automatic start, the opportunity end, the +10 observation, the start-not-made case, J0, the verification and arrival ends, readiness and the waits, the Talk Now start, the client''s first join, the absence record, the first-join case and E. Answers legacy, not_found, unchanged, busy or advanced.';
comment on function public.consultation_timing_sweep() is
  'DEV-001 release 6 staging fixes (P2, internal): advances due reference-model Consultations without waiting (busy counted), at most 500, soonest first; pg_cron every 10 seconds where available.';
