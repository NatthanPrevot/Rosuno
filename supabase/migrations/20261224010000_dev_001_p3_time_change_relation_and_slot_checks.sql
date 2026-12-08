-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, phase P3 (rescheduling as a time change, and cancellation), step 1: the time-change record and the slot
-- checks. GMP v1.1 section 7.1, capability E, grant DEV-001; the owner's direction of 2026-12-07 (implement the
-- reference rescheduling design in full; open item #20 / DM OQ20 stays open for its consequences only) and the owner's
-- answers of the same day (PHASES-ADDENDUM: the time-change relation is a program relation with no Physical
-- Specification amendment, DEC-20261207-DEV-001-PROGRAM-RELATIONS-AND-SCHEDULING-SYSTEM; the client may withdraw their own
-- pending change). No value is introduced: the one new key, reschedule_minimum_response_seconds, has no default and no
-- seed, and while it is unset no time change can be requested (the commands of 20261224020000 answer
-- policy_unavailable), so every reader below answers exactly as before until a client requests a change.
--
-- Anti-duplication (why the value has no existing home):
-- - consultation_time_changes: a client's pending request to move a confirmed scheduled Booking to another time, the
--   hold it puts on that time until the attorney answers (respond_by), and its decision. bookings holds only booked
--   time (confirmed, superseded, cancelled, completed; the supersession chain records an accepted move, not a pending
--   or refused one); slot_holds holds the time of an undecided Request and allows one Hold per Request
--   (slot_holds_consultation_request_id_key), whose Request is already accepted here; consultations holds the DM
--   section 2.4 lifecycle, which gains no state; audit_events are append-only snapshots. None can hold a pending,
--   expiring, decidable move without changing its meaning. An accepted move still uses the existing supersession
--   (bookings.supersedes_booking_id, status superseded): this relation never duplicates a Booking.
--
-- Added relation (row level security on with no policy; no API role holds any privilege; read and written only through
-- the definer functions of 20261224020000 onward; every change audited by its command; never deleted or truncated):
-- 1. public.consultation_time_changes: consultation, current Booking, attorney and client (composite foreign keys to
--    bookings (id, consultation_id, attorney_id, client_id) for the current and the new Booking); initiated_by
--    ('client' only: attorney-initiated changes stay gated, AC-2); the requested slot (the Booking's length kept);
--    requested_at, respond_by and its basis (response_window, new_slot_cutoff, current_start_cap); state
--    (awaiting_attorney, accepted, declined, lapsed, closed); decided_at (a lapse at respond_by, every other decision
--    before it); closed_reason (client_withdrawal, or the Consultation's state when it left scheduled); new_booking_id
--    (accepted only). At most one change awaits the attorney per Consultation. An active change is
--    state = 'awaiting_attorney' and respond_by > now (the lazy semantics of slot_holds.expires_at); a due unswept row
--    is reported lapsed everywhere.
--
-- Integrity (triggers, security invoker, applying to every role including the owner):
-- - consultation_time_change_integrity (BEFORE UPDATE OR DELETE, BEFORE TRUNCATE): never deleted or truncated; a
--   decided row is immutable; the only change is awaiting_attorney to accepted, declined, lapsed or closed with
--   decided_at, closed_reason (closed) and new_booking_id (accepted); every other column unchanged.
-- - consultation_time_change_consistency (BEFORE INSERT, trigger consultation_time_changes_composition_guard, firing
--   before the conflict guard): created awaiting the attorney with no decision; the Consultation is scheduled on the
--   scheduled path, with the change's attorney and client; the current Booking is its confirmed Booking; the length is
--   kept.
-- - enforce_scheduling_conflicts (trigger consultation_time_changes_conflict_guard, BEFORE INSERT): the attorney's
--   scheduling lock (advisory key hashtext(attorney), 7007) and no overlap with another active time change, an active
--   Hold or a confirmed Booking (23P01).
--
-- Replaced forward (create or replace; the same signatures, results, languages, volatilities, security modes,
-- search_paths, owners and privileges; each body copied from its latest definition with only the marked changes):
-- 2. public.enforce_scheduling_conflicts() (latest 20260914231532): both existing branches unchanged, plus an active
--    Hold refused over an active time change, a confirmed Booking refused over another Consultation's active time
--    change (the accept path inserts the superseding Booking while its own change is still active) and the new
--    consultation_time_changes branch.
-- 3. public.scheduling_protected_intervals(5 arguments) (latest 20261222020000): an active time change is protected as
--    a Hold is (kind hold, its source the time change, its preparation and recovery buffers applied), the excepted
--    Consultation's own change left out. So the one interval set refuses it everywhere it refuses a Hold: the slot
--    checks (hold_conflict), the decision checks, the offered windows and open parts, the Model S working spans, the
--    Talk Now fit and readyBy, the reference start bound and the calendar's buffers.
-- 4. public.scheduling_slot_problem(4 arguments) (latest 20261221050000): scheduling_slot_problem_except with no
--    Consultation excepted and the listing reach (identical answers).
-- 5. public.scheduling_open_parts(4 arguments) (latest 20261221030000) and public.scheduling_offered_windows(3
--    arguments) (latest 20261221030000): the new forms with no Consultation excepted (identical answers).
-- 6. public.booking_slot_starts(6 arguments) (latest 20261221050000): the new form with no Consultation excepted and not
--    for a time change (identical answers, except that the pending Hold cap now also counts active time changes).
-- 7. public.scheduling_acquire_hold (latest 20261122030000): the pending Hold cap counts active time changes too.
-- 8. public.request_create (latest 20261222030000): the client-overlap check is scheduling_client_overlap (the same
--    confirmed Bookings and active Holds, plus the client's active time changes).
-- 9. public.attorney_schedule_calendar (latest 20261222020000): at aal2, an active time change's held time (entry
--    time_change, state pending; no client detail), as Holds and Bookings.
-- 10. public.consultation_timing (latest 20261222020000): the legacy Talk Now fit's next commitment counts an active
--     time change's new time as it counts a Hold.
-- 11. public.policy_parameters_approvable (latest 20261222010000): the scheduling branch accepts the optional
--     reschedule_minimum_response_seconds (a whole number 1..86400).
-- 12. public.scheduling_weekly_spans (latest 20261221050000; the P4 carry-over): a response-hours boundary at a local
--     time that occurs twice (the clocks go back) is its first occurrence (consultation_local_instant_first), as the
--     availability expansion takes it (20261223020000); a nonexistent boundary (the clocks go forward) still drops that
--     span for that date. A zone without daylight saving is unchanged.
--
-- Added internal functions (security invoker, stable, executable by no API role):
-- 13. public.scheduling_slot_problem_except(p_attorney, p_slot_start, p_slot_end, p_jurisdiction,
--     p_except_consultation, p_reach): the slot checks of scheduling_slot_problem (its latest body) with one
--     Consultation excepted from the protected intervals (its Booking, the time being moved; buffers apply to the
--     attorney side only) and Model S evaluated at p_reach (the listing reach when null; a time change reaches the
--     attorney now).
-- 14. public.scheduling_open_parts(p_attorney, p_jurisdiction, p_from, p_to, p_except_consultation) and
--     public.scheduling_offered_windows(p_attorney, p_jurisdiction, p_limit, p_except_consultation): the latest bodies
--     with that Consultation excepted from the protected intervals.
-- 15. public.booking_slot_starts(p_attorney, p_jurisdiction, p_duration_minutes, p_from, p_to, p_limit,
--     p_except_consultation, p_time_change): the latest body with that Consultation excepted; for a time change the
--     unpaid reservation and the scheduled minimum response do not apply (no payment step; the time change has its own
--     minimum) and Model S is evaluated at now.
-- 16. public.scheduling_client_overlap(p_client, p_from, p_to, p_except_consultation): the one client-overlap
--     predicate (no buffers): a confirmed Booking, an active Hold of an undecided Request or an active time change of
--     the client overlapping [p_from, p_to), one Consultation excepted.
-- 17. public.time_change_decision_problem(p_change, p_jurisdiction): the decision-time checks of decision_slot_problem
--     (policy, grid, containment, Blackouts and the protected intervals over the buffered slot) for an active change,
--     its own Consultation excepted; no minimum notice and no Model S (as a Request's acceptance).
--
-- The S11 comment "no Booking is superseded (rescheduling does not exist)" (20261127020000) is superseded forward by an
-- accepted time change (20261224020000); the historical file is not edited.
--
-- Privacy rationale: the relation holds identifiers and instants only (no name, message or reason note); no API role
-- reads it directly, and every read of 20261224020000 answers only a participant's own Consultations (an attorney at
-- aal2) or staff with the capability staff_consultation requires.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies; the relation
-- holds records and is never dropped while any row exists.

-- ---------------------------------------------------------------------------
-- 1. The relation.
-- ---------------------------------------------------------------------------

create table public.consultation_time_changes (
  id uuid primary key default gen_random_uuid(),
  consultation_id uuid not null,
  current_booking_id uuid not null,
  attorney_id uuid not null,
  client_id uuid not null,
  initiated_by text not null,
  slot_start_at timestamptz not null,
  slot_end_at timestamptz not null,
  requested_at timestamptz not null,
  respond_by timestamptz not null,
  respond_by_basis text not null,
  state text not null,
  decided_at timestamptz,
  closed_reason text,
  new_booking_id uuid,
  created_at timestamptz not null default statement_timestamp(),
  constraint consultation_time_changes_current_booking_fkey
    foreign key (current_booking_id, consultation_id, attorney_id, client_id)
    references public.bookings (id, consultation_id, attorney_id, client_id) on update restrict on delete restrict,
  constraint consultation_time_changes_new_booking_fkey
    foreign key (new_booking_id, consultation_id, attorney_id, client_id)
    references public.bookings (id, consultation_id, attorney_id, client_id) on update restrict on delete restrict,
  constraint consultation_time_changes_initiated_by_check check (initiated_by in ('client')),
  constraint consultation_time_changes_slot_check
    check (slot_start_at < slot_end_at and slot_end_at - slot_start_at <= interval '1 day'),
  constraint consultation_time_changes_deadline_check check (respond_by > requested_at and respond_by <= slot_start_at),
  constraint consultation_time_changes_basis_check
    check (respond_by_basis in ('response_window', 'new_slot_cutoff', 'current_start_cap')),
  constraint consultation_time_changes_state_check
    check (state in ('awaiting_attorney', 'accepted', 'declined', 'lapsed', 'closed')),
  constraint consultation_time_changes_decision_check
    check ((state = 'awaiting_attorney') = (decided_at is null) and (decided_at is null or decided_at >= requested_at)),
  constraint consultation_time_changes_decided_at_check
    check (
      (state <> 'lapsed' or decided_at = respond_by)
      and (state not in ('accepted', 'declined', 'closed') or decided_at < respond_by)
    ),
  constraint consultation_time_changes_booking_check check ((state = 'accepted') = (new_booking_id is not null)),
  constraint consultation_time_changes_closed_reason_check
    check (
      (state = 'closed') = (closed_reason is not null)
      and (
        closed_reason is null
        or closed_reason in (
          'client_withdrawal', 'consultation_ready', 'consultation_live', 'consultation_completed',
          'consultation_cancelled', 'consultation_no_show', 'consultation_technical_failure'
        )
      )
    )
);

create unique index consultation_time_changes_one_pending_idx
  on public.consultation_time_changes (consultation_id) where state = 'awaiting_attorney';
create index consultation_time_changes_attorney_pending_idx
  on public.consultation_time_changes (attorney_id, respond_by) where state = 'awaiting_attorney';
create index consultation_time_changes_client_pending_idx
  on public.consultation_time_changes (client_id) where state = 'awaiting_attorney';
create index consultation_time_changes_range_gist_idx
  on public.consultation_time_changes using gist (tstzrange(slot_start_at, slot_end_at, '[)'))
  where state = 'awaiting_attorney';
create index consultation_time_changes_consultation_idx
  on public.consultation_time_changes (consultation_id, requested_at desc);

alter table public.consultation_time_changes enable row level security;
revoke all on table public.consultation_time_changes from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Integrity.
-- ---------------------------------------------------------------------------

create function public.consultation_time_change_integrity()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  if tg_op = 'TRUNCATE' or tg_op = 'DELETE' then
    raise exception 'public.consultation_time_changes rows are never deleted'
      using errcode = '55000';
  end if;
  if to_jsonb(new) is not distinct from to_jsonb(old) then
    return new;
  end if;
  if old.state <> 'awaiting_attorney' then
    raise exception 'a decided time change is immutable'
      using errcode = '55000';
  end if;
  if (to_jsonb(new) - 'state' - 'decided_at' - 'new_booking_id' - 'closed_reason')
     is distinct from (to_jsonb(old) - 'state' - 'decided_at' - 'new_booking_id' - 'closed_reason') then
    raise exception 'a time change changes only by its decision'
      using errcode = '55000';
  end if;
  if new.state not in ('accepted', 'declined', 'lapsed', 'closed') then
    raise exception 'a pending time change moves only to accepted, declined, lapsed or closed'
      using errcode = '55000';
  end if;
  return new;
end;
$function$;

create function public.consultation_time_change_consistency()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_consultation public.consultations;
  v_booking public.bookings;
begin
  if new.state is distinct from 'awaiting_attorney'
     or new.decided_at is not null
     or new.new_booking_id is not null
     or new.closed_reason is not null then
    raise exception 'a time change is created awaiting the attorney'
      using errcode = '23514';
  end if;
  select c.* into v_consultation from public.consultations as c where c.id = new.consultation_id;
  if v_consultation.id is null then
    raise exception 'time change consultation does not exist'
      using errcode = '23503';
  end if;
  if v_consultation.state is distinct from 'scheduled' or v_consultation.request_path is distinct from 'scheduled' then
    raise exception 'a time change requires a scheduled consultation'
      using errcode = '23514';
  end if;
  if new.attorney_id is distinct from v_consultation.attorney_id
     or new.client_id is distinct from v_consultation.client_id then
    raise exception 'time change attorney and client must be its consultation''s'
      using errcode = '23514';
  end if;
  select b.* into v_booking from public.bookings as b where b.id = new.current_booking_id;
  if v_booking.id is null
     or v_booking.consultation_id is distinct from new.consultation_id
     or v_booking.status is distinct from 'confirmed' then
    raise exception 'a time change moves its consultation''s confirmed booking'
      using errcode = '23514';
  end if;
  if new.slot_end_at - new.slot_start_at is distinct from v_booking.ends_at - v_booking.starts_at then
    raise exception 'a time change keeps the booking''s length'
      using errcode = '23514';
  end if;
  return new;
end;
$function$;

create trigger consultation_time_changes_change_guard
before update or delete on public.consultation_time_changes
for each row execute function public.consultation_time_change_integrity();

create trigger consultation_time_changes_no_truncate
before truncate on public.consultation_time_changes
for each statement execute function public.consultation_time_change_integrity();

create trigger consultation_time_changes_composition_guard
before insert on public.consultation_time_changes
for each row execute function public.consultation_time_change_consistency();

-- ---------------------------------------------------------------------------
-- 3. The overlap guarantee (latest 20260914231532_p1_scheduling_request_booking_bookability_foundation.sql).
-- ---------------------------------------------------------------------------

create or replace function public.enforce_scheduling_conflicts()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog
as $function$
begin
  if tg_table_name = 'slot_holds' then
    if new.released_at is not null
       or new.expires_at <= pg_catalog.clock_timestamp() then
      return new;
    end if;

    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext(new.attorney_id::text),
      7007
    );

    if exists (
      select 1
      from public.slot_holds as h
      where h.attorney_id = new.attorney_id
        and h.id <> new.id
        and h.released_at is null
        and h.expires_at > pg_catalog.clock_timestamp()
        and pg_catalog.tstzrange(
          h.slot_start_at,
          h.slot_end_at,
          '[)'
        ) && pg_catalog.tstzrange(
          new.slot_start_at,
          new.slot_end_at,
          '[)'
        )
    ) then
      raise exception
        'active slot hold conflicts with another active slot hold'
        using errcode = '23P01';
    end if;

    if exists (
      select 1
      from public.bookings as b
      where b.attorney_id = new.attorney_id
        and b.status = 'confirmed'
        and pg_catalog.tstzrange(
          b.starts_at,
          b.ends_at,
          '[)'
        ) && pg_catalog.tstzrange(
          new.slot_start_at,
          new.slot_end_at,
          '[)'
        )
    ) then
      raise exception
        'active slot hold conflicts with a confirmed booking'
        using errcode = '23P01';
    end if;

    -- DEV-001 release 6 staging fixes (P3): an active time change holds its new time.
    if exists (
      select 1
      from public.consultation_time_changes as t
      where t.attorney_id = new.attorney_id
        and t.state = 'awaiting_attorney'
        and t.respond_by > pg_catalog.clock_timestamp()
        and pg_catalog.tstzrange(
          t.slot_start_at,
          t.slot_end_at,
          '[)'
        ) && pg_catalog.tstzrange(
          new.slot_start_at,
          new.slot_end_at,
          '[)'
        )
    ) then
      raise exception
        'active slot hold conflicts with an active time change'
        using errcode = '23P01';
    end if;

    return new;
  end if;

  if tg_table_name = 'bookings' then
    if new.status <> 'confirmed' then
      return new;
    end if;

    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext(new.attorney_id::text),
      7007
    );

    if exists (
      select 1
      from public.bookings as b
      where b.attorney_id = new.attorney_id
        and b.id <> new.id
        and b.status = 'confirmed'
        and pg_catalog.tstzrange(
          b.starts_at,
          b.ends_at,
          '[)'
        ) && pg_catalog.tstzrange(
          new.starts_at,
          new.ends_at,
          '[)'
        )
    ) then
      raise exception
        'confirmed booking conflicts with another confirmed booking'
        using errcode = '23P01';
    end if;

    if exists (
      select 1
      from public.slot_holds as h
      where h.attorney_id = new.attorney_id
        and h.released_at is null
        and h.expires_at > pg_catalog.clock_timestamp()
        and pg_catalog.tstzrange(
          h.slot_start_at,
          h.slot_end_at,
          '[)'
        ) && pg_catalog.tstzrange(
          new.starts_at,
          new.ends_at,
          '[)'
        )
    ) then
      raise exception
        'confirmed booking conflicts with an active slot hold'
        using errcode = '23P01';
    end if;

    -- DEV-001 release 6 staging fixes (P3): another Consultation's active time change (the accept path
    -- inserts the superseding Booking while its own change is still active).
    if exists (
      select 1
      from public.consultation_time_changes as t
      where t.attorney_id = new.attorney_id
        and t.consultation_id <> new.consultation_id
        and t.state = 'awaiting_attorney'
        and t.respond_by > pg_catalog.clock_timestamp()
        and pg_catalog.tstzrange(
          t.slot_start_at,
          t.slot_end_at,
          '[)'
        ) && pg_catalog.tstzrange(
          new.starts_at,
          new.ends_at,
          '[)'
        )
    ) then
      raise exception
        'confirmed booking conflicts with an active time change'
        using errcode = '23P01';
    end if;

    return new;
  end if;

  -- DEV-001 release 6 staging fixes (P3): an active time change.
  if tg_table_name = 'consultation_time_changes' then
    if new.state <> 'awaiting_attorney'
       or new.respond_by <= pg_catalog.clock_timestamp() then
      return new;
    end if;

    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext(new.attorney_id::text),
      7007
    );

    if exists (
      select 1
      from public.consultation_time_changes as t
      where t.attorney_id = new.attorney_id
        and t.id <> new.id
        and t.state = 'awaiting_attorney'
        and t.respond_by > pg_catalog.clock_timestamp()
        and pg_catalog.tstzrange(
          t.slot_start_at,
          t.slot_end_at,
          '[)'
        ) && pg_catalog.tstzrange(
          new.slot_start_at,
          new.slot_end_at,
          '[)'
        )
    ) then
      raise exception
        'active time change conflicts with another active time change'
        using errcode = '23P01';
    end if;

    if exists (
      select 1
      from public.slot_holds as h
      where h.attorney_id = new.attorney_id
        and h.released_at is null
        and h.expires_at > pg_catalog.clock_timestamp()
        and pg_catalog.tstzrange(
          h.slot_start_at,
          h.slot_end_at,
          '[)'
        ) && pg_catalog.tstzrange(
          new.slot_start_at,
          new.slot_end_at,
          '[)'
        )
    ) then
      raise exception
        'active time change conflicts with an active slot hold'
        using errcode = '23P01';
    end if;

    if exists (
      select 1
      from public.bookings as b
      where b.attorney_id = new.attorney_id
        and b.status = 'confirmed'
        and pg_catalog.tstzrange(
          b.starts_at,
          b.ends_at,
          '[)'
        ) && pg_catalog.tstzrange(
          new.slot_start_at,
          new.slot_end_at,
          '[)'
        )
    ) then
      raise exception
        'active time change conflicts with a confirmed booking'
        using errcode = '23P01';
    end if;

    return new;
  end if;

  raise exception
    'unsupported scheduling-conflict trigger source: %',
    tg_table_name;
end;
$function$;

create trigger consultation_time_changes_conflict_guard
before insert on public.consultation_time_changes
for each row execute function public.enforce_scheduling_conflicts();

-- ---------------------------------------------------------------------------
-- 4. The one interval set (latest 20261222020000): active time changes.
-- ---------------------------------------------------------------------------

create or replace function public.scheduling_protected_intervals(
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
    -- DEV-001 release 6 staging fixes (P3): an active time change protects its new time as a Hold
    -- does (kind hold, its source the time change); the excepted Consultation's own change is left out.
    select 'hold', t.slot_start_at, t.slot_end_at, t.id, f.jurisdiction_id
    from bounds
    join public.consultation_time_changes as t on t.attorney_id = p_attorney
    join public.consultations as c on c.id = t.consultation_id
    join public.consultation_requests as q on q.id = c.consultation_request_id
    join public.referrals as f on f.id = q.referral_id
    where t.state = 'awaiting_attorney'
      and t.respond_by > clock_timestamp()
      and t.id is distinct from p_exclude_hold
      and t.consultation_id is distinct from p_except_consultation
      and t.slot_start_at < bounds.wide_hi
      and t.slot_end_at > bounds.wide_lo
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

-- ---------------------------------------------------------------------------
-- 5. The slot checks with one Consultation excepted (from scheduling_slot_problem, latest 20261221050000).
-- ---------------------------------------------------------------------------

create function public.scheduling_slot_problem_except(
  p_attorney uuid,
  p_slot_start timestamptz,
  p_slot_end timestamptz,
  p_jurisdiction uuid,
  p_except_consultation uuid,
  p_reach timestamptz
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
  -- DEV-001 release 6 staging fixes (P4, Model S): the model's answer at the listing reach.
  v_model_s text;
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
  -- DEV-001 release 6 staging fixes (P3): one Consultation excepted (the time being moved).
  from public.scheduling_protected_intervals(p_attorney, v_from, v_to, null, p_except_consultation) as i;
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
  -- DEV-001 release 6 staging fixes (P4, Model S): with the response-hours model on, the slot must leave the attorney
  -- the minimum working time before its cut-off from the listing reach (booking_slot_starts' predicate).
  select m.outcome into v_model_s
  from public.scheduling_model_s(
    p_attorney, p_jurisdiction,
    -- DEV-001 release 6 staging fixes (P3): at p_reach when given (a time change reaches the attorney now).
    coalesce(p_reach, public.scheduling_model_s_reach(p_jurisdiction, v_now)), p_slot_start, null
  ) as m;
  if v_model_s in ('not_receiving', 'not_offered', 'policy_unavailable') then
    return v_model_s;
  end if;
  return null;
end;
$function$;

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
begin
  -- DEV-001 release 6 staging fixes (P3): the checks with no Consultation excepted, at the listing reach.
  return public.scheduling_slot_problem_except(p_attorney, p_slot_start, p_slot_end, p_jurisdiction, null, null);
end;
$function$;

-- ---------------------------------------------------------------------------
-- 6. Open parts and offered windows with one Consultation excepted (latest 20261221030000).
-- ---------------------------------------------------------------------------

create function public.scheduling_open_parts(
  p_attorney uuid,
  p_jurisdiction uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_except_consultation uuid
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
      -- DEV-001 release 6 staging fixes (P3): one Consultation excepted.
      cross join lateral public.scheduling_protected_intervals(p_attorney, p_from, p_to, null, p_except_consultation) as i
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

create or replace function public.scheduling_open_parts(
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
  -- DEV-001 release 6 staging fixes (P3): no Consultation excepted.
  select o.part_start, o.part_end
  from public.scheduling_open_parts(p_attorney, p_jurisdiction, p_from, p_to, null) as o
  order by o.part_start;
$function$;

create function public.scheduling_offered_windows(
  p_attorney uuid,
  p_jurisdiction uuid,
  p_limit integer,
  p_except_consultation uuid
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
      -- DEV-001 release 6 staging fixes (P3): one Consultation excepted.
      from public.scheduling_protected_intervals(p_attorney, v_from, v_to, null, p_except_consultation) as i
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
begin
  -- DEV-001 release 6 staging fixes (P3): no Consultation excepted.
  return query
  select w.window_start, w.window_end, w.policy_version_id
  from public.scheduling_offered_windows(p_attorney, p_jurisdiction, p_limit, null) as w;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 7. The bookable starts with one Consultation excepted, for a time change (latest 20261221050000).
-- ---------------------------------------------------------------------------

create function public.booking_slot_starts(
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
begin
  -- DEV-001 release 6 staging fixes (P3): no Consultation excepted, not for a time change.
  return query
  select s.slot_start, s.slot_end
  from public.booking_slot_starts(
    p_attorney, p_jurisdiction, p_duration_minutes, p_from, p_to, p_limit, null, false
  ) as s;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 8. The Hold (latest 20261122030000): the cap counts active time changes.
-- ---------------------------------------------------------------------------

create or replace function public.scheduling_acquire_hold(
  p_request_id uuid,
  p_slot_start timestamptz,
  p_slot_end timestamptz
)
returns table (outcome text, hold_id uuid, problem text)
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_attorney uuid;
  v_jurisdiction uuid;
  v_request public.consultation_requests;
  v_due uuid;
  v_outcome text;
  v_parameters jsonb;
  v_problem text;
  v_now timestamptz;
  v_expires timestamptz;
  v_quote_until timestamptz;
  v_id uuid;
begin
  if p_request_id is null or p_slot_start is null or p_slot_end is null then
    return query select 'invalid'::text, null::uuid, null::text;
    return;
  end if;
  select r.selected_attorney_id, f.jurisdiction_id
  into v_attorney, v_jurisdiction
  from public.consultation_requests as r
  join public.referrals as f on f.id = r.referral_id
  where r.id = p_request_id;
  if not found then
    return query select 'not_found'::text, null::uuid, null::text;
    return;
  end if;
  perform pg_advisory_xact_lock(hashtext(v_attorney::text), 7007);
  select r.* into v_request
  from public.consultation_requests as r
  where r.id = p_request_id
  for update;
  if v_request.request_path is distinct from 'scheduled'
     or v_request.state in ('accepted', 'declined', 'expired', 'cancelled')
     or exists (select 1 from public.slot_holds as h where h.consultation_request_id = p_request_id) then
    return query select 'invalid'::text, null::uuid, null::text;
    return;
  end if;
  for v_due in
    select h.id
    from public.slot_holds as h
    where h.attorney_id = v_attorney
      and h.released_at is null
      and h.expires_at <= clock_timestamp()
    order by h.expires_at, h.id
    limit 500
  loop
    perform public.scheduling_expire_hold_if_due(v_due, false);
  end loop;
  select p.outcome, p.parameters
  into v_outcome, v_parameters
  from public.scheduling_policy('scheduling', v_jurisdiction, clock_timestamp()) as p;
  if v_outcome is distinct from 'selected' then
    return query select 'policy_unavailable'::text, null::uuid, null::text;
    return;
  end if;
  v_problem := public.scheduling_slot_problem(v_attorney, p_slot_start, p_slot_end, v_jurisdiction);
  if v_problem = 'invalid' then
    return query select 'invalid'::text, null::uuid, null::text;
    return;
  end if;
  if v_problem = 'policy_unavailable' then
    return query select 'policy_unavailable'::text, null::uuid, null::text;
    return;
  end if;
  if v_problem is not null then
    return query select 'not_available'::text, null::uuid, v_problem;
    return;
  end if;
  if (select count(*) from public.slot_holds as h
      where h.attorney_id = v_attorney
        and h.released_at is null
        and h.expires_at > clock_timestamp())
     -- DEV-001 release 6 staging fixes (P3): the cap counts active time changes too.
     + (select count(*) from public.consultation_time_changes as t
        where t.attorney_id = v_attorney
          and t.state = 'awaiting_attorney'
          and t.respond_by > clock_timestamp())
     >= (v_parameters ->> 'pending_hold_cap')::bigint then
    return query select 'cap_reached'::text, null::uuid, null::text;
    return;
  end if;
  -- MVP-001 S6: the Request's current Fee Calculation's quote validity (none: no bound from it).
  select c.quote_valid_until into v_quote_until
  from public.fee_calculations as c
  where c.consultation_request_id = p_request_id
    and not exists (
      select 1 from public.fee_calculations as s where s.supersedes_fee_calculation_id = c.id
    );
  v_now := clock_timestamp();
  v_expires := least(
    v_now + make_interval(secs => (v_parameters ->> 'hold_response_window_seconds')::bigint),
    p_slot_start - make_interval(secs => (v_parameters ->> 'hold_pre_slot_interval_seconds')::bigint),
    coalesce(v_request.response_deadline_at, 'infinity'::timestamptz),
    coalesce(v_quote_until, 'infinity'::timestamptz)
  );
  if v_expires <= v_now then
    return query select 'too_late'::text, null::uuid, null::text;
    return;
  end if;
  begin
    insert into public.slot_holds (
      consultation_request_id, attorney_id, slot_start_at, slot_end_at, held_at, expires_at
    ) values (
      p_request_id, v_attorney, p_slot_start, p_slot_end, v_now, v_expires
    )
    returning id into v_id;
  exception
    when exclusion_violation then
      return query select 'not_available'::text, null::uuid, 'hold_conflict'::text;
      return;
    when unique_violation or check_violation then
      return query select 'invalid'::text, null::uuid, null::text;
      return;
  end;
  return query select 'held'::text, v_id, null::text;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 9. The one client-overlap predicate, and request creation (latest 20261222030000).
-- ---------------------------------------------------------------------------

-- A confirmed Booking, an active Hold of an undecided Request or an active time change of the client overlapping
-- [p_from, p_to) (touching is allowed; no buffers: they are the attorney's), one Consultation excepted.
create function public.scheduling_client_overlap(
  p_client uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_except_consultation uuid
)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select coalesce(p_client is not null and p_from is not null and p_to is not null and p_from < p_to, false) and (
    exists (
      select 1
      from public.bookings as b
      join public.consultations as c on c.id = b.consultation_id
      where c.client_id = p_client
        and b.status = 'confirmed'
        and b.consultation_id is distinct from p_except_consultation
        and tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(p_from, p_to, '[)')
    )
    or exists (
      select 1
      from public.slot_holds as h
      join public.consultation_requests as q on q.id = h.consultation_request_id
      where q.client_id = p_client
        and q.state in ('created', 'payment_authorized', 'slot_held', 'awaiting_attorney')
        and h.released_at is null
        and h.expires_at > clock_timestamp()
        and tstzrange(h.slot_start_at, h.slot_end_at, '[)') && tstzrange(p_from, p_to, '[)')
    )
    or exists (
      select 1
      from public.consultation_time_changes as t
      where t.client_id = p_client
        and t.state = 'awaiting_attorney'
        and t.respond_by > clock_timestamp()
        and t.consultation_id is distinct from p_except_consultation
        and tstzrange(t.slot_start_at, t.slot_end_at, '[)') && tstzrange(p_from, p_to, '[)')
    )
  );
$function$;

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
  -- DEV-001 release 6 staging fixes (P3): the one client-overlap predicate, which also counts the
  -- client's active time changes.
  if p_path = 'scheduled' and public.scheduling_client_overlap(
    v_client, p_slot_start, p_slot_start + make_interval(mins => p_duration_minutes), null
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
-- 10. The attorney's calendar (latest 20261222020000): the held time of an active time change.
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
    -- DEV-001 release 6 staging fixes (P3): an active time change's held new time (no client detail),
    -- at aal2 only, as Holds and Bookings.
    union all
    select 'time_change', t.id, t.slot_start_at, t.slot_end_at, null, null, 'pending', null
    from me
    cross join span
    join public.consultation_time_changes as t on t.attorney_id = me.id
    where t.state = 'awaiting_attorney'
      and t.respond_by > statement_timestamp()
      and t.slot_start_at < span.hi and t.slot_end_at > span.lo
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
-- 11. The S9 window (latest 20261222020000): the legacy Talk Now fit counts an active time change.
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
        -- DEV-001 release 6 staging fixes (P3): an active time change's new time, as a Hold.
        union all
        select t.slot_start_at, f.jurisdiction_id
        from public.consultation_time_changes as t
        join public.consultations as c on c.id = t.consultation_id
        join public.consultation_requests as q on q.id = c.consultation_request_id
        join public.referrals as f on f.id = q.referral_id
        where t.attorney_id = v_context.attorney_id
          and t.state = 'awaiting_attorney'
          and t.respond_by > p_as_of
          and t.slot_start_at >= v_context.created_at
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
-- 12. Approval (latest 20261222010000): the optional reschedule_minimum_response_seconds.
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
          -- DEV-001 release 6 staging fixes (P3): the optional least time an attorney is given to answer a
          -- time change.
          and public.policy_optional_whole_within(p_parameters, 'reschedule_minimum_response_seconds', 1, 86400)
          -- DEV-001 release 6 staging fixes (P4, the scheduling model): buffers, grid, capture verification, the
          -- response hours and the Model S values, and the attorneys' option sets, each optional.
          and public.policy_optional_whole_within(p_parameters, 'preparation_buffer_seconds', 0, 3600)
          and public.policy_optional_whole_within(p_parameters, 'recovery_buffer_seconds', 0, 3600)
          and (
            not (p_parameters ? 'start_grid_minutes')
            or (
              public.pricing_integer_within(p_parameters -> 'start_grid_minutes', 15, 60)
              and (p_parameters -> 'start_grid_minutes') in ('15'::jsonb, '30'::jsonb, '60'::jsonb)
            )
          )
          and public.policy_optional_whole_within(p_parameters, 'capture_verification_seconds', 60, 3600)
          and (
            not (p_parameters ? 'scheduled_response_hours')
            or public.scheduling_response_hours_valid(p_parameters -> 'scheduled_response_hours')
          )
          and public.policy_optional_whole_within(p_parameters, 'model_s_target_share_percent', 1, 100)
          and public.policy_optional_whole_within(p_parameters, 'model_s_overnight_floor_seconds', 0, 86400)
          and public.policy_optional_whole_within(p_parameters, 'model_s_overnight_working_cap_seconds', 60, 86400)
          and (
            not (p_parameters ? 'attorney_preparation_buffer_options_seconds')
            or public.policy_whole_number_set_valid(
              p_parameters -> 'attorney_preparation_buffer_options_seconds', 0, 3600, 10)
          )
          and (
            not (p_parameters ? 'attorney_recovery_buffer_options_seconds')
            or public.policy_whole_number_set_valid(
              p_parameters -> 'attorney_recovery_buffer_options_seconds', 0, 3600, 10)
          )
          and (
            not (p_parameters ? 'attorney_minimum_notice_options_seconds')
            or public.policy_whole_number_set_valid(
              p_parameters -> 'attorney_minimum_notice_options_seconds', 0, 31536000, 10)
          )
          -- Cross-field (hard): the time kept before a held time is never longer than the minimum notice (compared
          -- as JSON numbers when both are numbers; any other value is refused by its own check above).
          and (
            jsonb_typeof(p_parameters -> 'hold_pre_slot_interval_seconds') is distinct from 'number'
            or jsonb_typeof(p_parameters -> 'minimum_notice_seconds') is distinct from 'number'
            or (p_parameters -> 'hold_pre_slot_interval_seconds') <= (p_parameters -> 'minimum_notice_seconds')
          )
          -- DEV-001 release 6 staging fixes (P2, the consultation timing): the five reference keys, each optional,
          -- all five or none, the +5 report no later than the automatic start and the absence evidence no later than
          -- the first-join cutoff (compared as JSON numbers once each is valid).
          and public.policy_optional_whole_within(p_parameters, 'consultation_auto_start_seconds', 1, 86400)
          and public.policy_optional_whole_within(p_parameters, 'consultation_absence_report_seconds', 0, 86400)
          and public.policy_optional_whole_within(
            p_parameters, 'consultation_client_absence_evidence_seconds', 0, 86400)
          and public.policy_optional_whole_within(p_parameters, 'consultation_first_join_cutoff_seconds', 1, 86400)
          and public.policy_optional_whole_within(p_parameters, 'consultation_waiting_tolerance_seconds', 0, 86400)
          and (
            (
              p_parameters ? 'consultation_auto_start_seconds'
              and p_parameters ? 'consultation_absence_report_seconds'
              and p_parameters ? 'consultation_client_absence_evidence_seconds'
              and p_parameters ? 'consultation_first_join_cutoff_seconds'
              and p_parameters ? 'consultation_waiting_tolerance_seconds'
            )
            or not (
              p_parameters ? 'consultation_auto_start_seconds'
              or p_parameters ? 'consultation_absence_report_seconds'
              or p_parameters ? 'consultation_client_absence_evidence_seconds'
              or p_parameters ? 'consultation_first_join_cutoff_seconds'
              or p_parameters ? 'consultation_waiting_tolerance_seconds'
            )
          )
          and (
            jsonb_typeof(p_parameters -> 'consultation_absence_report_seconds') is distinct from 'number'
            or jsonb_typeof(p_parameters -> 'consultation_auto_start_seconds') is distinct from 'number'
            or (p_parameters -> 'consultation_absence_report_seconds')
               <= (p_parameters -> 'consultation_auto_start_seconds')
          )
          and (
            jsonb_typeof(p_parameters -> 'consultation_client_absence_evidence_seconds') is distinct from 'number'
            or jsonb_typeof(p_parameters -> 'consultation_first_join_cutoff_seconds') is distinct from 'number'
            or (p_parameters -> 'consultation_client_absence_evidence_seconds')
               <= (p_parameters -> 'consultation_first_join_cutoff_seconds')
          )
          -- Cross-field (hard): the Model S group is all or nothing.
          and (
            (
              p_parameters ? 'scheduled_response_hours'
              and p_parameters ? 'model_s_target_share_percent'
              and p_parameters ? 'model_s_overnight_floor_seconds'
              and p_parameters ? 'model_s_overnight_working_cap_seconds'
              and p_parameters ? 'scheduled_minimum_response_seconds'
            )
            or not (
              p_parameters ? 'scheduled_response_hours'
              or p_parameters ? 'model_s_target_share_percent'
              or p_parameters ? 'model_s_overnight_floor_seconds'
              or p_parameters ? 'model_s_overnight_working_cap_seconds'
            )
          )
        ),
        false)
    when 'notification' then
      coalesce(
        jsonb_typeof(p_parameters) is distinct from 'object'
        or (
          public.notification_parameters_valid(p_parameters)
          -- DEV-001 release 6 staging fixes (P4): the optional reminder offsets.
          and (
            not (p_parameters ? 'consultation_reminder_offsets_seconds')
            or public.policy_whole_number_set_valid(
              p_parameters -> 'consultation_reminder_offsets_seconds', 60, 604800, 4)
          )
        ),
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
-- 13. The response-hours spans (latest 20261221050000): the first occurrence of a repeated local hour.
-- ---------------------------------------------------------------------------

create or replace function public.scheduling_weekly_spans(
  p_hours jsonb,
  p_zone text,
  p_from timestamptz,
  p_to timestamptz
)
returns tstzmultirange
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_spans tstzmultirange;
begin
  if p_hours is null
     or jsonb_typeof(p_hours) is distinct from 'object'
     or p_zone is null
     or p_from is null
     or p_to is null
     or p_from >= p_to then
    return '{}'::tstzmultirange;
  end if;
  select coalesce(range_agg(tstzrange(x.span_start, x.span_end, '[)')), '{}'::tstzmultirange)
  into v_spans
  from (
    select
      -- DEV-001 release 6 staging fixes (P3): a repeated local time (the clocks go back) is its first
      -- occurrence, as the availability expansion takes it; a nonexistent one still drops the span.
      public.consultation_local_instant_first(d.local_day + (s.span ->> 0)::interval, p_zone) as span_start,
      public.consultation_local_instant_first(d.local_day + (s.span ->> 1)::interval, p_zone) as span_end
    from generate_series(
      ((p_from at time zone p_zone)::date - 1)::timestamp,
      ((p_to at time zone p_zone)::date + 1)::timestamp,
      interval '1 day'
    ) as d(local_day)
    cross join lateral jsonb_array_elements(
      case
        when jsonb_typeof(
          p_hours -> (array['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])[extract(isodow from d.local_day)::integer]
        ) = 'array'
          then p_hours -> (array['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])[extract(isodow from d.local_day)::integer]
        else '[]'::jsonb
      end
    ) as s(span)
  ) as x
  where x.span_start is not null
    and x.span_end is not null
    and x.span_start < x.span_end;
  return v_spans * tstzmultirange(tstzrange(p_from, p_to, '[)'));
end;
$function$;

-- ---------------------------------------------------------------------------
-- 14. The decision-time checks of a time change (decision_slot_problem's, latest 20261221030000).
-- ---------------------------------------------------------------------------

create function public.time_change_decision_problem(
  p_change public.consultation_time_changes,
  p_jurisdiction uuid
)
returns text
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_outcome text;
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
  if p_change.id is null
     or p_change.state is distinct from 'awaiting_attorney'
     or p_change.respond_by <= clock_timestamp() then
    return 'change_inactive';
  end if;
  select b.* into v_buffers
  from public.scheduling_attorney_buffers(p_change.attorney_id, p_jurisdiction, clock_timestamp()) as b;
  if v_buffers.outcome is distinct from 'selected' then
    return 'policy_unavailable';
  end if;
  if v_buffers.grid_min is not null
     and not public.scheduling_start_on_grid(
       p_change.slot_start_at, v_buffers.grid_min, public.attorney_effective_zone(p_change.attorney_id)
     ) then
    return 'not_on_grid';
  end if;
  v_from := p_change.slot_start_at - make_interval(secs => v_buffers.prep_s);
  v_to := p_change.slot_end_at + make_interval(secs => v_buffers.rec_s);
  if not exists (
    select 1
    from public.scheduling_expand_availability(
      p_change.attorney_id,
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
    where b.attorney_id = p_change.attorney_id
      and tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(v_from, v_to, '[)')
  ) then
    return 'blackout';
  end if;
  -- Every other commitment's protected time (this Consultation's Booking and change excepted).
  select coalesce(array_agg(distinct i.kind), array[]::text[]) into v_kinds
  from public.scheduling_protected_intervals(p_change.attorney_id, v_from, v_to, null, p_change.consultation_id) as i;
  if 'booking' = any (v_kinds) then
    return 'booking_conflict';
  end if;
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
-- Privileges and comments (a replaced function keeps its privileges).
-- ---------------------------------------------------------------------------

revoke all on function public.consultation_time_change_integrity() from public, anon, authenticated, service_role;
revoke all on function public.consultation_time_change_consistency() from public, anon, authenticated, service_role;
revoke all on function public.scheduling_slot_problem_except(uuid, timestamptz, timestamptz, uuid, uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.scheduling_open_parts(uuid, uuid, timestamptz, timestamptz, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.scheduling_offered_windows(uuid, uuid, integer, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.booking_slot_starts(uuid, uuid, integer, timestamptz, timestamptz, integer, uuid, boolean)
  from public, anon, authenticated, service_role;
revoke all on function public.scheduling_client_overlap(uuid, timestamptz, timestamptz, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.time_change_decision_problem(public.consultation_time_changes, uuid)
  from public, anon, authenticated, service_role;

comment on table public.consultation_time_changes is
  'DEV-001 release 6 staging fixes (P3): a client''s request to move a confirmed scheduled Booking to another time of the same length, the hold it puts on that time until respond_by, and the attorney''s decision (awaiting_attorney, accepted, declined, lapsed at respond_by, closed by the client''s withdrawal or when the Consultation leaves scheduled). An accepted change supersedes the Booking (bookings.supersedes_booking_id); the fee is unchanged. Row level security on with no policy; no API role holds a privilege; written only by the audited definer commands.';
comment on function public.consultation_time_change_integrity() is
  'DEV-001 release 6 staging fixes (P3, trigger): consultation_time_changes rows are never deleted or truncated; a decided row is immutable; the only change is awaiting_attorney to accepted, declined, lapsed or closed with decided_at, closed_reason and new_booking_id.';
comment on function public.consultation_time_change_consistency() is
  'DEV-001 release 6 staging fixes (P3, trigger): a time change is created awaiting the attorney for a scheduled Consultation on the scheduled path, with its attorney and client, moving its confirmed Booking and keeping its length.';
comment on function public.enforce_scheduling_conflicts() is
  'Serializes scheduling writes per attorney and rejects overlapping active Holds, confirmed Bookings, and Hold-versus-Booking conflicts. DEV-001 release 6 staging fixes (P3): an active time change also conflicts with an active Hold, a confirmed Booking of another Consultation and another active time change.';
comment on function public.scheduling_protected_intervals(uuid, timestamptz, timestamptz, uuid, uuid) is
  'DEV-001 release 6 staging fixes (P4, internal; P2): the attorney''s protected intervals (Bookings and Holds with their buffers, legacy and reference-model Consultations, recoveries) between two instants, one Hold and one Consultation (its Booking and span) excepted. P3: an active time change''s new time is protected as a Hold (kind hold), the excepted Consultation''s own change left out.';
comment on function public.scheduling_slot_problem_except(uuid, timestamptz, timestamptz, uuid, uuid, timestamptz) is
  'DEV-001 release 6 staging fixes (P3, internal): the slot checks of scheduling_slot_problem with one Consultation excepted from the protected intervals (the time being moved; buffers are the attorney''s) and Model S evaluated at p_reach (the listing reach when null).';
comment on function public.scheduling_slot_problem(uuid, timestamptz, timestamptz, uuid) is
  'MVP-001 S4 (internal): null when the slot can be held for the attorney now under the jurisdiction''s scheduling policy, otherwise invalid, policy_unavailable, notice, outside_availability, blackout, booking_conflict, consultation_conflict (DEV-001 release 6 staging fixes: a live or accepted Talk Now) or hold_conflict. DEV-001 release 6 staging fixes P4: the effective notice (the attorney''s own when offered), not_on_grid after notice, containment and Blackouts over the buffered slot, and the conflicts against the protected intervals (consultation_conflict also for a Talk Now''s recovery); a malformed P4 key is policy_unavailable. P3: scheduling_slot_problem_except with no Consultation excepted (an active time change is a hold_conflict).';
comment on function public.scheduling_open_parts(uuid, uuid, timestamptz, timestamptz, uuid) is
  'DEV-001 release 6 staging fixes (P3, internal): scheduling_open_parts with one Consultation excepted from the protected intervals.';
comment on function public.scheduling_open_parts(uuid, uuid, timestamptz, timestamptz) is
  'DEV-001 release 6 staging fixes P4 (internal): the attorney''s expanded availability in [p_from, p_to) (at most 62 days) minus Blackouts and every protected interval''s protected time, not truncated at the minimum notice. P3: the 5-argument form with no Consultation excepted.';
comment on function public.scheduling_offered_windows(uuid, uuid, integer, uuid) is
  'DEV-001 release 6 staging fixes (P3, internal): scheduling_offered_windows with one Consultation excepted from the protected intervals.';
comment on function public.scheduling_offered_windows(uuid, uuid, integer) is
  'MVP-001 S5 (internal), DEV-001 release 6 and staging fixes: up to p_limit (1..1000) offered windows of the attorney from now plus the minimum notice to the end of the booking horizon (scheduling_booking_horizon_end: booking_horizon_days, else 14 days), minus Blackouts, active Holds, confirmed Bookings and live or accepted Talk Now Consultations. DEV-001 release 6 staging fixes P4: from the effective notice, minus every protected interval''s protected time (with its buffers). P3: the 4-argument form with no Consultation excepted (active time changes are protected intervals).';
comment on function public.booking_slot_starts(uuid, uuid, integer, timestamptz, timestamptz, integer, uuid, boolean) is
  'DEV-001 release 6 staging fixes (P3, internal): booking_slot_starts with one Consultation excepted from the protected intervals; for a time change the unpaid reservation and the scheduled minimum response do not apply and Model S is evaluated at now.';
comment on function public.booking_slot_starts(uuid, uuid, integer, timestamptz, timestamptz, integer) is
  'DEV-001 release 6 (internal) and staging fixes: the bookable half-hour starts of an offer length over a range within the booking horizon, applying every client-independent refusal of request creation and, with scheduled_minimum_response_seconds set, only starts whose start less the pre-slot interval leaves the unpaid reservation plus that minimum. DEV-001 release 6 staging fixes P4: with a buffer or the start grid configured, the buffered slot inside one open part (scheduling_open_parts) and one availability window, on the attorney''s local grid, at least the effective notice after now. P3: the 8-argument form for no time change; the pending Hold cap counts active time changes.';
comment on function public.scheduling_acquire_hold(uuid, timestamptz, timestamptz) is
  'MVP-001 S4 (internal; MVP-001 S6: the expiry also never passes the Request''s quote validity): acquires the Hold of an open scheduled Request under the per-attorney lock, with its expiry from the jurisdiction''s scheduling policy, the Request''s response deadline and its current Fee Calculation''s quote validity. Outcomes: held, invalid, not_found, not_available (with the problem), cap_reached, policy_unavailable, too_late. DEV-001 release 6 staging fixes (P3): the pending Hold cap counts active time changes.';
comment on function public.scheduling_client_overlap(uuid, timestamptz, timestamptz, uuid) is
  'DEV-001 release 6 staging fixes (P3, internal): the one client-overlap predicate (no buffers): a confirmed Booking, an active Hold of an undecided Request or an active time change of the client overlapping the range, one Consultation excepted.';
comment on function public.request_create(uuid, text, text, integer, timestamptz, text) is
  'MVP-001 S6: the client''s Consultation Request from one of their own Referrals, with fresh eligibility and Bookability, the immutable Fee Calculation from the attorney''s current offer and the Fee Policies, the recorded duration and optional message (PS-A3), the Hold for a scheduled Request, and one audit event; any refusal leaves nothing. Outcomes: created, invalid, not_found, intake_not_ready, already_requested, not_available, price_unavailable, price_not_permitted, duration_not_permitted, modality_not_permitted, policy_unavailable, message_not_permitted, message_too_long, cap_reached, too_late. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): only an attorney whose account has recorded a verified second factor (users.mfa_enrolled_at, written once) is listed or may be requested. DEV-001 release 6 (pass 18a, owner decision register row 38): only an attorney who has gone live (attorney_marketplace_listings live: the attorney''s own Go live once every requirement is met, until they pause it) is listed or may be requested; the listing is account and profile state, never the attorney''s session. DEV-001 release 6 staging fixes (M1): a scheduled Request''s response deadline is its Hold''s expiry (the earliest of the response window, the time before the slot, the Hold window and the quote''s validity), the instant that ends it. DEV-001 release 6 staging fixes (D-B): a Request is refused (not_available, practice_area_mismatch) unless the practice area of the latest saved version of its legal matter is one the attorney is approved for in the Referral''s jurisdiction now. DEV-001 release 6 staging fixes (P3): the client-overlap check (scheduling_client_overlap) also counts the client''s active time changes.';
comment on function public.attorney_schedule_calendar(date, integer) is
  'MVP-001 S4: the caller''s own calendar (availability windows, Blackouts, active Holds, confirmed Bookings) for 1..31 local days, at aal2. No client, Request or Intake detail. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so, and then without any client Hold or Booking; otherwise as before. DEV-001 release 6 staging fixes P4: at aal2 also a live or accepted Talk Now Consultation (consultation), the preparation before and the recovery after each commitment and an ended Consultation''s recovery (preparation, recovery). P3: at aal2 also an active time change''s held new time (time_change, pending).';
comment on function public.consultation_timing(uuid, timestamptz) is
  'MVP-001 S9 (internal): the governing scheduling version and the permitted window of a Consultation at an instant (DEV-001 release 6 staging fixes: a Talk Now window closes no later than the attorney''s next confirmed Booking), or the configuration''s refusal. DEV-001 release 6 staging fixes P4: where the fit applies, an unstarted Talk Now window closes no later than the next Booking''s or Hold''s protected start less the duration and the recovery. P3: an active time change''s new time counts as a Hold''s.';
comment on function public.policy_parameters_approvable(text, uuid, jsonb) is
  'MVP-001 S6 (PS-A3 section 3.4) and later: a version''s parameters match its policy type''s schema before approval; DEV-001 release 6 staging fixes: the scheduling branch also accepts the optional reservation, minimum response, booking horizon, (P4) buffer, grid, capture verification, response hours, Model S and attorney option-set keys and (P2) the five consultation timing keys (all or none; report <= auto start; evidence <= cutoff), with pre_slot no longer than the minimum notice and the Model S group all or nothing; the notification branch the reminder offsets. P3: the optional reschedule_minimum_response_seconds (1..86400).';
comment on function public.scheduling_weekly_spans(jsonb, text, timestamptz, timestamptz) is
  'DEV-001 release 6 staging fixes (P4, internal): the absolute spans of a weekly schedule (the policy shape) on a zone''s clock within [p_from, p_to); a boundary in a daylight-saving gap drops that span for that date; empty for a null schedule, zone or bound. P3: a boundary at a repeated local time (the clocks go back) is its first occurrence (consultation_local_instant_first), as the availability expansion takes it.';
comment on function public.time_change_decision_problem(public.consultation_time_changes, uuid) is
  'DEV-001 release 6 staging fixes (P3, internal): the decision-time checks of an active time change (policy, grid, containment, Blackouts and every other commitment''s protected time over the buffered slot, its own Consultation excepted); no minimum notice and no Model S, as a Request''s acceptance. Null when it can be accepted.';
