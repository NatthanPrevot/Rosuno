-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, phase P4 (the complete scheduling model), step 3: protected intervals, preparation and recovery
-- buffers and the start grid. No timing value is introduced: every buffer, the grid and an attorney's own choice come
-- from configuration (the optional scheduling keys of 20261221010000 and the attorney's settings of 20261221020000).
-- With preparation_buffer_seconds, recovery_buffer_seconds and start_grid_minutes unset in every jurisdiction and no
-- attorney choice applying, every slot answer, offered window and start list is exactly today's; the attorney's
-- calendar additionally shows a Talk Now Consultation (a new entry kind, F12) whatever the configuration.
--
-- Added (internal: security invoker, stable, the pinned search_path pg_catalog, pg_temp, executable by no API role):
-- 1. public.scheduling_attorney_buffers(p_attorney, p_jurisdiction, p_at) returns table (outcome, prep_s, rec_s,
--    after_s, grid_min, notice_s, buffered): the attorney's effective values in a jurisdiction
--    (scheduling_attorney_policy: an attorney's own choice only while the policy offers it): preparation and recovery
--    (0 when unset), the protected time kept after a commitment (after_s: 0 when recovery is unset, otherwise the
--    greater of recovery and consultation_overrun_seconds, so an open Room and the next commitment never meet), the
--    grid, the effective minimum notice and whether a buffer is configured.
-- 2. public.scheduling_protected_intervals(p_attorney, p_from, p_to, p_exclude_hold) returns table (kind, starts_at,
--    ends_at, protected_from, protected_to, source_id): the attorney's commitments whose protected time overlaps
--    [p_from, p_to), each with the buffers of its own Request's jurisdiction: booking (a confirmed Booking:
--    [start − prep, end + after]), hold (an active Hold other than p_exclude_hold: the same), consultation (a live or
--    accepted Talk Now Consultation, the predicate of scheduling_instant_consultation_busy: [creation, nominal end +
--    recovery]) and recovery (an ended Consultation whose recovery has not passed: [ended, ended + recovery], only when
--    recovery is configured). With no buffer configured each row is its bare interval and no recovery row exists.
-- 3. public.scheduling_start_on_grid(p_start, p_grid_minutes, p_zone) returns boolean: true when no grid is configured,
--    otherwise whether p_start is a whole local minute on the grid in p_zone (minutes since local midnight a multiple
--    of the grid) and not the second occurrence of a repeated local time; false without a zone (fail closed).
-- 4. public.scheduling_open_parts(p_attorney, p_jurisdiction, p_from, p_to) returns table (part_start, part_end): the
--    attorney's expanded availability in [p_from, p_to) (at most 62 days) minus Blackouts and minus every protected
--    interval's protected time, not truncated at the minimum notice.
--
-- Replaced forward (create or replace; the same signatures, results, languages, volatilities, security modes,
-- search_paths, owners and privileges; each body copied from its latest definition with only the marked changes):
-- 5. public.scheduling_slot_problem (latest 20261220120000): the effective minimum notice (the attorney's choice when
--    offered); the new problem not_on_grid after notice; containment and Blackouts over [start − prep, end + rec]; the
--    conflicts against the protected intervals (booking_conflict, then consultation_conflict for a Talk Now or its
--    recovery, then hold_conflict); a malformed P4 key is policy_unavailable.
-- 6. public.decision_slot_problem (latest 20261220120000): the same not_on_grid, containment, Blackouts and conflicts
--    for the held slot (its own Hold excluded).
-- 7. public.scheduling_offered_windows (latest 20261220120000): from now plus the effective minimum notice, minus
--    Blackouts and every protected interval's protected time.
-- 8. public.booking_slot_starts (latest 20261220120000): with a buffer or the grid configured for the jurisdiction,
--    the candidates come from scheduling_open_parts (the half-hour UTC series without a grid; with one, every 15
--    minutes kept on the attorney's local grid, none without a zone), each start at least the effective notice after
--    now, with [start − prep, end + rec] inside one open part and one availability window; otherwise today's body.
-- 9. public.request_slot_starts (latest 20261220120000): with a buffer or the grid configured, the first 20 starts of
--    booking_slot_starts (so the two never diverge); otherwise today's body.
-- 10. public.attorney_schedule_calendar (latest 20261213010000): at aal2 also the entry kinds preparation and recovery
--    (the protected time around the attorney's own Bookings, Holds and Talk Now Consultations, and an ended
--    Consultation's recovery) and consultation (a live or accepted Talk Now Consultation), with no client identity.
--
-- The P1 conflict triggers are not changed: bare-slot overlap stays the database guarantee; buffers are enforced by the
-- slot checks every Hold, conversion and acceptance runs under scheduling_lock_attorney, and a later buffer change
-- never invalidates an existing row.
--
-- No relation, column, constraint, index, trigger, policy, type, capability code, seed or default is added or changed,
-- and nothing is written.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies and drop the
-- four added functions; nothing is stored.

-- ---------------------------------------------------------------------------
-- The effective buffers, the protected intervals, the grid and the open parts (internal).
-- ---------------------------------------------------------------------------

create function public.scheduling_attorney_buffers(p_attorney uuid, p_jurisdiction uuid, p_at timestamptz)
returns table (
  outcome text,
  prep_s integer,
  rec_s integer,
  after_s integer,
  grid_min integer,
  notice_s integer,
  buffered boolean
)
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select
    a.outcome,
    coalesce(a.prep_s, 0),
    coalesce(a.rec_s, 0),
    case when a.rec_s is null then 0 else greatest(a.rec_s, coalesce(a.grace_s, 0)) end,
    a.grid_min,
    a.notice_s,
    a.prep_s is not null or a.rec_s is not null
  from public.scheduling_attorney_policy(p_attorney, p_jurisdiction, p_at) as a;
$function$;

create function public.scheduling_protected_intervals(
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

create function public.scheduling_start_on_grid(p_start timestamptz, p_grid_minutes integer, p_zone text)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select case
    when p_grid_minutes is null then true
    when p_start is null or p_zone is null or p_grid_minutes < 1 then false
    else extract(second from (p_start at time zone p_zone)) = 0
      and (
        extract(hour from (p_start at time zone p_zone))::integer * 60
        + extract(minute from (p_start at time zone p_zone))::integer
      ) % p_grid_minutes = 0
      -- Not the second occurrence of a local time a daylight-saving change repeats.
      and not exists (
        select 1
        from unnest(array[1800, 3600]) as d(seconds)
        where (p_start - make_interval(secs => d.seconds)) at time zone p_zone = p_start at time zone p_zone
      )
  end;
$function$;

create function public.scheduling_open_parts(
  p_attorney uuid,
  p_jurisdiction uuid,
  p_from timestamptz,
  p_to timestamptz
)
returns table (part_start timestamptz, part_end timestamptz)
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  with valid as (
    select 1
    where p_attorney is not null
      and p_jurisdiction is not null
      and p_from is not null
      and p_to is not null
      and p_from < p_to
      and p_to - p_from <= interval '62 days'
  ),
  offered as (
    select range_agg(tstzrange(greatest(w.window_start, p_from), least(w.window_end, p_to), '[)')) as ranges
    from valid
    cross join lateral public.scheduling_expand_availability(
      p_attorney,
      (p_from at time zone 'UTC')::date - 1,
      (p_to at time zone 'UTC')::date + 1
    ) as w
    where w.window_end > p_from
      and w.window_start < p_to
  ),
  busy as (
    select range_agg(tstzrange(x.s, x.e, '[)')) as ranges
    from (
      select b.starts_at as s, b.ends_at as e
      from valid
      cross join public.blackouts as b
      where b.attorney_id = p_attorney
        and b.starts_at < p_to
        and b.ends_at > p_from
      union all
      select i.protected_from, i.protected_to
      from valid
      cross join lateral public.scheduling_protected_intervals(p_attorney, p_from, p_to, null) as i
    ) as x
  )
  select lower(f.segment), upper(f.segment)
  from offered
  cross join busy
  cross join lateral unnest(
    coalesce(offered.ranges, '{}'::tstzmultirange) - coalesce(busy.ranges, '{}'::tstzmultirange)
  ) as f(segment)
  where not isempty(f.segment)
  order by lower(f.segment);
$function$;

-- ---------------------------------------------------------------------------
-- Slot checks (latest 20261220120000): the effective notice, the grid, the buffers and the protected intervals.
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
  -- DEV-001 release 6 staging fixes (P4): the effective buffers, grid and notice; the buffered slot; the conflicts.
  v_buffers record;
  v_from timestamptz;
  v_to timestamptz;
  v_kinds text[];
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
  -- DEV-001 release 6 staging fixes (P4): a malformed P4 key fails closed.
  select b.* into v_buffers from public.scheduling_attorney_buffers(p_attorney, p_jurisdiction, v_now) as b;
  if v_buffers.outcome is distinct from 'selected' then
    return 'policy_unavailable';
  end if;
  -- DEV-001 release 6 staging fixes (P4): the effective minimum notice (the attorney's own when offered).
  if p_slot_start < v_now + make_interval(secs => v_buffers.notice_s) then
    return 'notice';
  end if;
  -- DEV-001 release 6 staging fixes (P4): the start grid on the attorney's clock.
  if v_buffers.grid_min is not null
     and not public.scheduling_start_on_grid(
       p_slot_start, v_buffers.grid_min, public.attorney_effective_zone(p_attorney)
     ) then
    return 'not_on_grid';
  end if;
  v_from := p_slot_start - make_interval(secs => v_buffers.prep_s);
  v_to := p_slot_end + make_interval(secs => v_buffers.rec_s);
  if not exists (
    select 1
    from public.scheduling_expand_availability(
      p_attorney,
      (v_from at time zone 'UTC')::date - 1,
      (v_to at time zone 'UTC')::date + 1
    ) as w
    where w.window_start <= v_from
      and w.window_end >= v_to
  ) then
    return 'outside_availability';
  end if;
  if exists (
    select 1
    from public.blackouts as b
    where b.attorney_id = p_attorney
      and tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(v_from, v_to, '[)')
  ) then
    return 'blackout';
  end if;
  -- DEV-001 release 6 staging fixes (P4): every commitment's protected time (bare intervals when no buffer is set).
  select coalesce(array_agg(distinct i.kind), array[]::text[]) into v_kinds
  from public.scheduling_protected_intervals(p_attorney, v_from, v_to, null) as i;
  if 'booking' = any (v_kinds) then
    return 'booking_conflict';
  end if;
  -- DEV-001 release 6 staging fixes (reconciliation B-A1; P4: and its recovery): a live or accepted Talk Now.
  if 'consultation' = any (v_kinds) or 'recovery' = any (v_kinds) then
    return 'consultation_conflict';
  end if;
  if 'hold' = any (v_kinds) then
    return 'hold_conflict';
  end if;
  return null;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The decision's slot check (latest 20261220120000): the grid, the buffers and the protected intervals.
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
  -- DEV-001 release 6 staging fixes (P4): the effective buffers and grid; the buffered slot; the conflicts.
  v_buffers record;
  v_from timestamptz;
  v_to timestamptz;
  v_kinds text[];
begin
  select p.outcome into v_outcome
  from public.scheduling_policy('scheduling', p_jurisdiction, clock_timestamp()) as p;
  if v_outcome is distinct from 'selected' then
    return 'policy_unavailable';
  end if;
  if p_hold.id is null or p_hold.released_at is not null or p_hold.expires_at <= clock_timestamp() then
    return 'hold_inactive';
  end if;
  -- DEV-001 release 6 staging fixes (P4): a malformed P4 key fails closed; the grid on the attorney's clock.
  select b.* into v_buffers
  from public.scheduling_attorney_buffers(p_hold.attorney_id, p_jurisdiction, clock_timestamp()) as b;
  if v_buffers.outcome is distinct from 'selected' then
    return 'policy_unavailable';
  end if;
  if v_buffers.grid_min is not null
     and not public.scheduling_start_on_grid(
       p_hold.slot_start_at, v_buffers.grid_min, public.attorney_effective_zone(p_hold.attorney_id)
     ) then
    return 'not_on_grid';
  end if;
  v_from := p_hold.slot_start_at - make_interval(secs => v_buffers.prep_s);
  v_to := p_hold.slot_end_at + make_interval(secs => v_buffers.rec_s);
  if not exists (
    select 1
    from public.scheduling_expand_availability(
      p_hold.attorney_id,
      (v_from at time zone 'UTC')::date - 1,
      (v_to at time zone 'UTC')::date + 1
    ) as w
    where w.window_start <= v_from
      and w.window_end >= v_to
  ) then
    return 'outside_availability';
  end if;
  if exists (
    select 1
    from public.blackouts as b
    where b.attorney_id = p_hold.attorney_id
      and tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(v_from, v_to, '[)')
  ) then
    return 'blackout';
  end if;
  -- DEV-001 release 6 staging fixes (P4): every other commitment's protected time (its own Hold excluded).
  select coalesce(array_agg(distinct i.kind), array[]::text[]) into v_kinds
  from public.scheduling_protected_intervals(p_hold.attorney_id, v_from, v_to, p_hold.id) as i;
  if 'booking' = any (v_kinds) then
    return 'booking_conflict';
  end if;
  -- DEV-001 release 6 staging fixes (reconciliation B-A1; P4: and its recovery): a live or accepted Talk Now.
  if 'consultation' = any (v_kinds) or 'recovery' = any (v_kinds) then
    return 'consultation_conflict';
  end if;
  if 'hold' = any (v_kinds) then
    return 'hold_conflict';
  end if;
  return null;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The offered windows (latest 20261220120000): the effective notice and the protected intervals.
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
  -- DEV-001 release 6 staging fixes (P4): the effective notice.
  v_notice integer;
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
  -- DEV-001 release 6 staging fixes (P4): the effective minimum notice (a malformed P4 key offers nothing).
  select b.notice_s into v_notice
  from public.scheduling_attorney_buffers(p_attorney, p_jurisdiction, v_now) as b
  where b.outcome = 'selected';
  if v_notice is null then
    return;
  end if;
  v_from := v_now + make_interval(secs => v_notice);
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
      -- DEV-001 release 6 staging fixes (P4): every commitment's protected time (active Holds, confirmed Bookings,
      -- live or accepted Talk Now Consultations, with their buffers; bare intervals when no buffer is set).
      union all
      select i.protected_from, i.protected_to
      from public.scheduling_protected_intervals(p_attorney, v_from, v_to, null) as i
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
-- The bookable starts (latest 20261220120000): the buffers and the grid.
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
  -- DEV-001 release 6 staging fixes (P4): the effective buffers, grid, notice and zone.
  v_buffers record;
  v_prep interval;
  v_rec interval;
  v_zone text;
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
      from public.scheduling_open_parts(p_attorney, p_jurisdiction, v_now, v_to) as o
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
-- The Review's start times (latest 20261220120000): booking_slot_starts when a buffer or the grid is configured.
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
  -- DEV-001 release 6 staging fixes (P4): the effective buffers and grid.
  v_buffers record;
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
  -- DEV-001 release 6 staging fixes (P4): with a buffer or the grid configured, the first 20 bookable starts (a
  -- malformed P4 key offers nothing).
  select b.* into v_buffers
  from public.scheduling_attorney_buffers(v_referral.attorney_id, v_referral.jurisdiction_id, v_now) as b;
  if v_buffers.outcome is distinct from 'selected' then
    return;
  end if;
  if v_buffers.buffered or v_buffers.grid_min is not null then
    return query
    select s.slot_start, s.slot_end
    from public.booking_slot_starts(
      v_referral.attorney_id, v_referral.jurisdiction_id, p_duration_minutes, '-infinity', 'infinity', 20
    ) as s;
    return;
  end if;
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
-- The attorney's calendar (latest 20261213010000): preparation, recovery and Talk Now consultation entries.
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
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.scheduling_attorney_buffers(uuid, uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.scheduling_protected_intervals(uuid, timestamptz, timestamptz, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.scheduling_start_on_grid(timestamptz, integer, text)
  from public, anon, authenticated, service_role;
revoke all on function public.scheduling_open_parts(uuid, uuid, timestamptz, timestamptz)
  from public, anon, authenticated, service_role;

comment on function public.scheduling_attorney_buffers(uuid, uuid, timestamptz) is
  'DEV-001 release 6 staging fixes P4 (internal): the attorney''s effective preparation and recovery (0 when unset), the protected time after a commitment (0 when recovery is unset, else the greater of recovery and consultation_overrun_seconds), the grid, the effective minimum notice and whether a buffer is configured (scheduling_attorney_policy).';
comment on function public.scheduling_protected_intervals(uuid, timestamptz, timestamptz, uuid) is
  'DEV-001 release 6 staging fixes P4 (internal): the attorney''s confirmed Bookings, active Holds (but p_exclude_hold), live or accepted Talk Now Consultations and ended Consultations still in recovery whose protected time (each with its own jurisdiction''s buffers; bare when none is set) overlaps [p_from, p_to).';
comment on function public.scheduling_start_on_grid(timestamptz, integer, text) is
  'DEV-001 release 6 staging fixes P4 (internal): true without a grid; otherwise whether the start is a whole local minute on the grid in the zone and not the second occurrence of a repeated local time; false without a zone.';
comment on function public.scheduling_open_parts(uuid, uuid, timestamptz, timestamptz) is
  'DEV-001 release 6 staging fixes P4 (internal): the attorney''s expanded availability in [p_from, p_to) (at most 62 days) minus Blackouts and every protected interval''s protected time, not truncated at the minimum notice.';
comment on function public.scheduling_slot_problem(uuid, timestamptz, timestamptz, uuid) is
  'MVP-001 S4 (internal): null when the slot can be held for the attorney now under the jurisdiction''s scheduling policy, otherwise invalid, policy_unavailable, notice, outside_availability, blackout, booking_conflict, consultation_conflict (DEV-001 release 6 staging fixes: a live or accepted Talk Now) or hold_conflict. DEV-001 release 6 staging fixes P4: the effective notice (the attorney''s own when offered), not_on_grid after notice, containment and Blackouts over the buffered slot, and the conflicts against the protected intervals (consultation_conflict also for a Talk Now''s recovery); a malformed P4 key is policy_unavailable.';
comment on function public.decision_slot_problem(public.slot_holds, uuid) is
  'MVP-001 S8 (internal): null when the held slot can still be committed for its Request now, otherwise policy_unavailable, hold_inactive, outside_availability, blackout, booking_conflict, consultation_conflict (DEV-001 release 6 staging fixes: a live or accepted Talk Now) or hold_conflict. DEV-001 release 6 staging fixes P4: not_on_grid after hold_inactive, and the buffered slot against the protected intervals (its own Hold excluded); a malformed P4 key is policy_unavailable.';
comment on function public.scheduling_offered_windows(uuid, uuid, integer) is
  'MVP-001 S5 (internal), DEV-001 release 6 and staging fixes: up to p_limit (1..1000) offered windows of the attorney from now plus the minimum notice to the end of the booking horizon (scheduling_booking_horizon_end: booking_horizon_days, else 14 days), minus Blackouts, active Holds, confirmed Bookings and live or accepted Talk Now Consultations. DEV-001 release 6 staging fixes P4: from the effective notice, minus every protected interval''s protected time (with its buffers).';
comment on function public.booking_slot_starts(uuid, uuid, integer, timestamptz, timestamptz, integer) is
  'DEV-001 release 6 (internal) and staging fixes: the bookable half-hour starts of an offer length over a range within the booking horizon, applying every client-independent refusal of request creation and, with scheduled_minimum_response_seconds set, only starts whose start less the pre-slot interval leaves the unpaid reservation plus that minimum. DEV-001 release 6 staging fixes P4: with a buffer or the start grid configured, the buffered slot inside one open part (scheduling_open_parts) and one availability window, on the attorney''s local grid, at least the effective notice after now.';
comment on function public.request_slot_starts(uuid, text, integer) is
  'MVP-001 S6: up to 20 half-hour UTC grid slot starts in which the whole duration fits one of the attorney''s offered windows, for the caller''s own scheduled Referral and a priced option, within the booking horizon (DEV-001 release 6 staging fixes: scheduling_booking_horizon_end, 14 days when booking_horizon_days is unset). DEV-001 release 6 staging fixes P4: with a buffer or the start grid configured, the first 20 starts of booking_slot_starts.';
comment on function public.attorney_schedule_calendar(date, integer) is
  'MVP-001 S4: the caller''s own calendar (availability windows, Blackouts, active Holds, confirmed Bookings) for 1..31 local days, at aal2. No client, Request or Intake detail. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so, and then without any client Hold or Booking; otherwise as before. DEV-001 release 6 staging fixes P4: at aal2 also a live or accepted Talk Now Consultation (consultation), the preparation before and the recovery after each commitment and an ended Consultation''s recovery (preparation, recovery).';
