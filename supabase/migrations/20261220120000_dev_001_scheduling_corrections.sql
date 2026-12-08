-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, the availability and scheduling corrections of the UI/UX reconciliation (CORRECTIONS-SPEC items 2,
-- 11 and 13, with the owner's decision of 2026-12-07 on item 23: the booking horizon becomes a setting). No timing value
-- is introduced; with booking_horizon_days and scheduled_minimum_response_seconds unset every start list is as before.
--
-- Added (internal: security invoker, stable, the pinned search_path pg_catalog, pg_temp, executable by no API role):
-- 1. public.scheduling_booking_horizon_end(p_attorney, p_jurisdiction, p_now) returns timestamptz: the end of the
--    booking horizon. With the jurisdiction scheduling policy's optional booking_horizon_days (1 to 56,
--    scheduling_optional_parameter) set to N: the end of the attorney's local day N days after today, in the
--    attorney's stored time zone (attorney_time_zones), else the zone of their earliest active availability rule,
--    else UTC. Unset: p_now plus 14 days, the bound every start list applied until now (it was described as a display
--    bound; it has been the booking horizon since 20261212010000). 56 days keeps every expansion within
--    scheduling_expand_availability's 62-date bound; a public read still covers at most 32 days per call.
-- 2. public.scheduling_instant_consultation_busy(p_attorney) returns table (starts_at, ends_at): the attorney's Talk
--    Now (instant) Consultations that are live, or accepted and not started while their window (consultation_timing:
--    the configured join window and overrun) is open, each from its creation to its nominal end
--    (consultation_nominal_end: its start, else its creation, plus the requested duration). With the owner's decision
--    of 2026-12-07 on item 24 the overrun ("Room stays open after the booked end") is not busy time; a Talk Now that
--    would start too late to end before a Booking is refused by consultation_start (20261220130000).
--
-- Replaced forward (create or replace; the same signatures, results, languages, volatilities, security modes,
-- search_paths, owners and privileges; each body copied from its latest definition with only the marked changes):
-- 3. public.scheduling_slot_problem (latest 20261120030000_mvp_001_s4_holds_bookability): after booking_conflict, the
--    new problem consultation_conflict when the slot overlaps a Talk Now interval (scheduling_instant_consultation_busy;
--    touching is allowed). Offering a slot, taking a Hold (request_create, scheduling_acquire_hold) and every other
--    caller refuse it.
-- 4. public.decision_slot_problem (latest 20261124020000_mvp_001_s8_attorney_decision): the same consultation_conflict
--    after booking_conflict, so the attorney's acceptance of a held slot over a Talk Now is refused (not_bookable).
-- 5. public.scheduling_offered_windows (latest 20261212010000_dev_001_public_booking_starts): the Talk Now intervals
--    are busy time too (its busy set), and the windows end at the booking horizon (scheduling_booking_horizon_end)
--    instead of now plus 14 days.
-- 6. public.booking_slot_starts (latest 20261212010000): the dates expanded end at the booking horizon; and, when the
--    scheduling policy's scheduled_minimum_response_seconds is set, a start is kept only when its start less the
--    pre-slot interval lies at least the unpaid reservation plus that minimum after now (the reservation: when the
--    scheduled payment flow authorizes before the attorney decision, scheduled_payment_reservation_seconds or, unset,
--    the scheduled response window; otherwise none), so no start is listed that the payment confirmation would end
--    not sent for a client paying within the reservation. public_attorney_booking_starts and booking_first_start (the
--    directory's next opening and its scheduled filter) read it.
-- 7. public.request_slot_starts (latest 20261210040000_dev_001_jurisdiction_marketplace_states): the dates expanded
--    end at the booking horizon.
--
-- No relation, column, constraint, index, trigger, policy, type, capability code, seed or default is added or changed,
-- and nothing is written.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies and drop the
-- two added functions; nothing is stored.

-- ---------------------------------------------------------------------------
-- The booking horizon and the Talk Now intervals (internal).
-- ---------------------------------------------------------------------------

create function public.scheduling_booking_horizon_end(p_attorney uuid, p_jurisdiction uuid, p_now timestamptz)
returns timestamptz
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_days bigint;
  v_zone text;
begin
  if p_now is null then
    return null;
  end if;
  v_days := public.scheduling_optional_parameter(p_jurisdiction, 'booking_horizon_days', p_now);
  if v_days is null then
    return p_now + interval '14 days';
  end if;
  v_zone := coalesce(
    (select z.timezone_name from public.attorney_time_zones as z where z.attorney_id = p_attorney),
    (
      select r.timezone_name
      from public.availability_rules as r
      where r.attorney_id = p_attorney
        and r.active
      order by r.created_at, r.id
      limit 1
    ),
    'UTC'
  );
  return ((p_now at time zone v_zone)::date + (v_days::integer + 1))::timestamp at time zone v_zone;
end;
$function$;

create function public.scheduling_instant_consultation_busy(p_attorney uuid)
returns table (starts_at timestamptz, ends_at timestamptz)
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select t.opens_at, n.nominal_end
  from public.consultations as c
  cross join lateral public.consultation_timing(c.id, clock_timestamp()) as t
  cross join lateral (select public.consultation_nominal_end(c.id) as nominal_end) as n
  where p_attorney is not null
    and c.attorney_id = p_attorney
    and c.request_path = 'instant'
    and c.state in ('created', 'ready', 'live')
    and c.ended_at is null
    and t.outcome = 'selected'
    and n.nominal_end > t.opens_at
    and (c.started_at is not null or t.closes_at > clock_timestamp());
$function$;

-- ---------------------------------------------------------------------------
-- Slot checks (latest 20261120030000): consultation_conflict.
-- ---------------------------------------------------------------------------

create or replace function public.scheduling_slot_problem(
  p_attorney uuid,
  p_slot_start timestamptz,
  p_slot_end timestamptz,
  p_jurisdiction uuid
)
returns text
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_outcome text;
  v_parameters jsonb;
begin
  if p_attorney is null
     or p_slot_start is null
     or p_slot_end is null
     or p_slot_start >= p_slot_end
     or p_slot_end - p_slot_start > interval '1 day' then
    return 'invalid';
  end if;
  select p.outcome, p.parameters
  into v_outcome, v_parameters
  from public.scheduling_policy('scheduling', p_jurisdiction, v_now) as p;
  if v_outcome is distinct from 'selected' then
    return 'policy_unavailable';
  end if;
  if p_slot_start < v_now + make_interval(secs => (v_parameters ->> 'minimum_notice_seconds')::bigint) then
    return 'notice';
  end if;
  if not exists (
    select 1
    from public.scheduling_expand_availability(
      p_attorney,
      (p_slot_start at time zone 'UTC')::date - 1,
      (p_slot_end at time zone 'UTC')::date + 1
    ) as w
    where w.window_start <= p_slot_start
      and w.window_end >= p_slot_end
  ) then
    return 'outside_availability';
  end if;
  if exists (
    select 1
    from public.blackouts as b
    where b.attorney_id = p_attorney
      and tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(p_slot_start, p_slot_end, '[)')
  ) then
    return 'blackout';
  end if;
  if exists (
    select 1
    from public.bookings as b
    where b.attorney_id = p_attorney
      and b.status = 'confirmed'
      and tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(p_slot_start, p_slot_end, '[)')
  ) then
    return 'booking_conflict';
  end if;
  -- DEV-001 release 6 staging fixes (reconciliation B-A1): a live or accepted Talk Now Consultation's window.
  if exists (
    select 1
    from public.scheduling_instant_consultation_busy(p_attorney) as k
    where tstzrange(k.starts_at, k.ends_at, '[)') && tstzrange(p_slot_start, p_slot_end, '[)')
  ) then
    return 'consultation_conflict';
  end if;
  if exists (
    select 1
    from public.slot_holds as h
    where h.attorney_id = p_attorney
      and h.released_at is null
      and h.expires_at > clock_timestamp()
      and tstzrange(h.slot_start_at, h.slot_end_at, '[)') && tstzrange(p_slot_start, p_slot_end, '[)')
  ) then
    return 'hold_conflict';
  end if;
  return null;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The decision's slot check (latest 20261124020000): consultation_conflict.
-- ---------------------------------------------------------------------------

create or replace function public.decision_slot_problem(p_hold public.slot_holds, p_jurisdiction uuid)
returns text
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_outcome text;
begin
  select p.outcome into v_outcome
  from public.scheduling_policy('scheduling', p_jurisdiction, clock_timestamp()) as p;
  if v_outcome is distinct from 'selected' then
    return 'policy_unavailable';
  end if;
  if p_hold.id is null or p_hold.released_at is not null or p_hold.expires_at <= clock_timestamp() then
    return 'hold_inactive';
  end if;
  if not exists (
    select 1
    from public.scheduling_expand_availability(
      p_hold.attorney_id,
      (p_hold.slot_start_at at time zone 'UTC')::date - 1,
      (p_hold.slot_end_at at time zone 'UTC')::date + 1
    ) as w
    where w.window_start <= p_hold.slot_start_at
      and w.window_end >= p_hold.slot_end_at
  ) then
    return 'outside_availability';
  end if;
  if exists (
    select 1
    from public.blackouts as b
    where b.attorney_id = p_hold.attorney_id
      and tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(p_hold.slot_start_at, p_hold.slot_end_at, '[)')
  ) then
    return 'blackout';
  end if;
  if exists (
    select 1
    from public.bookings as b
    where b.attorney_id = p_hold.attorney_id
      and b.status = 'confirmed'
      and tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(p_hold.slot_start_at, p_hold.slot_end_at, '[)')
  ) then
    return 'booking_conflict';
  end if;
  -- DEV-001 release 6 staging fixes (reconciliation B-A1): a live or accepted Talk Now Consultation's window.
  if exists (
    select 1
    from public.scheduling_instant_consultation_busy(p_hold.attorney_id) as k
    where tstzrange(k.starts_at, k.ends_at, '[)') && tstzrange(p_hold.slot_start_at, p_hold.slot_end_at, '[)')
  ) then
    return 'consultation_conflict';
  end if;
  if exists (
    select 1
    from public.slot_holds as h
    where h.attorney_id = p_hold.attorney_id
      and h.id <> p_hold.id
      and h.released_at is null
      and h.expires_at > clock_timestamp()
      and tstzrange(h.slot_start_at, h.slot_end_at, '[)') && tstzrange(p_hold.slot_start_at, p_hold.slot_end_at, '[)')
  ) then
    return 'hold_conflict';
  end if;
  return null;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The offered windows (latest 20261212010000): Talk Now busy time and the booking horizon.
-- ---------------------------------------------------------------------------

create or replace function public.scheduling_offered_windows(
  p_attorney uuid,
  p_jurisdiction uuid,
  p_limit integer
)
returns table (window_start timestamptz, window_end timestamptz, policy_version_id uuid)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_now timestamptz := clock_timestamp();
  v_outcome text;
  v_policy uuid;
  v_parameters jsonb;
  v_from timestamptz;
  v_to timestamptz;
begin
  -- DEV-001 release 6: at most 1000 windows (was 20), for the public booking start times.
  if p_attorney is null or p_jurisdiction is null or p_limit is null or p_limit not between 1 and 1000 then
    return;
  end if;
  select p.outcome, p.policy_version_id, p.parameters
  into v_outcome, v_policy, v_parameters
  from public.scheduling_policy('scheduling', p_jurisdiction, v_now) as p;
  if v_outcome is distinct from 'selected' then
    return;
  end if;
  v_from := v_now + make_interval(secs => (v_parameters ->> 'minimum_notice_seconds')::bigint);
  -- DEV-001 release 6 staging fixes (owner decision of 2026-12-07): the booking horizon (14 days when unset).
  v_to := public.scheduling_booking_horizon_end(p_attorney, p_jurisdiction, v_now);
  if v_from >= v_to then
    return;
  end if;
  return query
  with offered as (
    select range_agg(tstzrange(greatest(w.window_start, v_from), least(w.window_end, v_to), '[)')) as ranges
    from public.scheduling_expand_availability(
      p_attorney,
      (v_now at time zone 'UTC')::date - 1,
      (v_to at time zone 'UTC')::date + 1
    ) as w
    where w.window_end > v_from
      and w.window_start < v_to
  ),
  busy as (
    select range_agg(tstzrange(x.s, x.e, '[)')) as ranges
    from (
      select b.starts_at as s, b.ends_at as e
      from public.blackouts as b
      where b.attorney_id = p_attorney
        and b.starts_at < v_to
        and b.ends_at > v_from
      union all
      select h.slot_start_at, h.slot_end_at
      from public.slot_holds as h
      where h.attorney_id = p_attorney
        and h.released_at is null
        and h.expires_at > v_now
        and h.slot_start_at < v_to
        and h.slot_end_at > v_from
      union all
      select k.starts_at, k.ends_at
      from public.bookings as k
      where k.attorney_id = p_attorney
        and k.status = 'confirmed'
        and k.starts_at < v_to
        and k.ends_at > v_from
      -- DEV-001 release 6 staging fixes (reconciliation B-A1): a live or accepted Talk Now Consultation.
      union all
      select t.starts_at, t.ends_at
      from public.scheduling_instant_consultation_busy(p_attorney) as t
      where t.starts_at < v_to
        and t.ends_at > v_from
    ) as x
  ),
  open_parts as (
    select f.segment
    from offered
    cross join busy
    cross join lateral unnest(
      coalesce(offered.ranges, '{}'::tstzmultirange) - coalesce(busy.ranges, '{}'::tstzmultirange)
    ) as f(segment)
    where not isempty(f.segment)
  )
  select lower(o.segment), upper(o.segment), v_policy
  from open_parts as o
  order by lower(o.segment)
  limit p_limit;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The bookable starts (latest 20261212010000): the booking horizon and the minimum response time.
-- ---------------------------------------------------------------------------

create or replace function public.booking_slot_starts(
  p_attorney uuid,
  p_jurisdiction uuid,
  p_duration_minutes integer,
  p_from timestamptz,
  p_to timestamptz,
  p_limit integer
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
     ) >= (v_parameters ->> 'pending_hold_cap')::bigint then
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
    from public.scheduling_offered_windows(p_attorney, p_jurisdiction, 1000) as w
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

-- ---------------------------------------------------------------------------
-- The Review's start times (latest 20261210040000): the booking horizon.
-- ---------------------------------------------------------------------------

create or replace function public.request_slot_starts(
  p_referral_id uuid,
  p_modality text,
  p_duration_minutes integer
)
returns table (slot_start timestamptz, slot_end timestamptz)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
set jit = off
as $function$
#variable_conflict use_column
declare
  v_referral record;
  v_length interval;
  v_now timestamptz;
  v_to timestamptz;
begin
  if p_referral_id is null
     or p_modality is null
     or p_modality !~ '^[a-z][a-z0-9_]{1,31}$'
     or p_duration_minutes is null
     or p_duration_minutes not between 1 and 1440 then
    return;
  end if;
  select f.* into v_referral from public.request_client_referral(p_referral_id) as f;
  if not found or not v_referral.requestable or v_referral.request_path is distinct from 'scheduled'
     -- DEV-001 release 5: nor in a jurisdiction on the waitlist, restricted or suspended (request_create refuses it).
     or public.jurisdiction_marketplace_closed(v_referral.jurisdiction_id) then
    return;
  end if;
  if (
    select q.outcome
    from public.pricing_quote(
      v_referral.attorney_id, v_referral.jurisdiction_id, p_modality, p_duration_minutes, clock_timestamp()
    ) as q
  ) is distinct from 'priced' then
    return;
  end if;
  v_length := make_interval(mins => p_duration_minutes);
  v_now := clock_timestamp();
  -- DEV-001 release 6 staging fixes (owner decision of 2026-12-07): the booking horizon (14 days when unset).
  v_to := public.scheduling_booking_horizon_end(v_referral.attorney_id, v_referral.jurisdiction_id, v_now);
  return query
  with rule_windows as materialized (
    select w.window_start, w.window_end
    from public.scheduling_expand_availability(
      v_referral.attorney_id,
      (v_now at time zone 'UTC')::date - 1,
      (v_to at time zone 'UTC')::date + 1
    ) as w
  )
  select s.start_at, s.start_at + v_length
  from (
    select g as start_at
    from public.scheduling_offered_windows(v_referral.attorney_id, v_referral.jurisdiction_id, 20) as w
    cross join lateral generate_series(
      to_timestamp((ceil(extract(epoch from w.window_start) / 1800) * 1800)::double precision),
      w.window_end - v_length,
      interval '30 minutes'
    ) as g
  ) as s
  where exists (
    select 1
    from rule_windows as r
    where r.window_start <= s.start_at
      and r.window_end >= s.start_at + v_length
  )
  order by s.start_at
  limit 20;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.scheduling_booking_horizon_end(uuid, uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.scheduling_instant_consultation_busy(uuid)
  from public, anon, authenticated, service_role;

comment on function public.scheduling_booking_horizon_end(uuid, uuid, timestamptz) is
  'DEV-001 release 6 staging fixes (internal; owner decision of 2026-12-07): the end of the booking horizon: with the scheduling policy''s booking_horizon_days N, the end of the attorney''s local day N days after today (their stored time zone, else their earliest active rule''s zone, else UTC); unset, now plus 14 days.';
comment on function public.scheduling_instant_consultation_busy(uuid) is
  'DEV-001 release 6 staging fixes (internal; reconciliation B-A1): the attorney''s live Talk Now Consultations and those accepted, not started and still open (consultation_timing), each from its creation to its nominal end (the overrun is not busy time: owner decision of 2026-12-07); busy time for scheduled slots.';
comment on function public.scheduling_slot_problem(uuid, timestamptz, timestamptz, uuid) is
  'MVP-001 S4 (internal): null when the slot can be held for the attorney now under the jurisdiction''s scheduling policy, otherwise invalid, policy_unavailable, notice, outside_availability, blackout, booking_conflict, consultation_conflict (DEV-001 release 6 staging fixes: a live or accepted Talk Now) or hold_conflict.';
comment on function public.decision_slot_problem(public.slot_holds, uuid) is
  'MVP-001 S8 (internal): null when the held slot can still be committed for its Request now, otherwise policy_unavailable, hold_inactive, outside_availability, blackout, booking_conflict, consultation_conflict (DEV-001 release 6 staging fixes: a live or accepted Talk Now) or hold_conflict.';
comment on function public.scheduling_offered_windows(uuid, uuid, integer) is
  'MVP-001 S5 (internal), DEV-001 release 6 and staging fixes: up to p_limit (1..1000) offered windows of the attorney from now plus the minimum notice to the end of the booking horizon (scheduling_booking_horizon_end: booking_horizon_days, else 14 days), minus Blackouts, active Holds, confirmed Bookings and live or accepted Talk Now Consultations.';
comment on function public.booking_slot_starts(uuid, uuid, integer, timestamptz, timestamptz, integer) is
  'DEV-001 release 6 (internal) and staging fixes: the bookable half-hour starts of an offer length over a range within the booking horizon, applying every client-independent refusal of request creation and, with scheduled_minimum_response_seconds set, only starts whose start less the pre-slot interval leaves the unpaid reservation plus that minimum.';
comment on function public.request_slot_starts(uuid, text, integer) is
  'MVP-001 S6: up to 20 half-hour UTC grid slot starts in which the whole duration fits one of the attorney''s offered windows, for the caller''s own scheduled Referral and a priced option, within the booking horizon (DEV-001 release 6 staging fixes: scheduling_booking_horizon_end, 14 days when booking_horizon_days is unset).';
