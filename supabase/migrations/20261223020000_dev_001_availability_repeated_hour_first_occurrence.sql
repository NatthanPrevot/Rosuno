-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, the repeated local hour (P2 finding, the owner's direction of 2026-12-07 on the attorney's scheduling
-- time zone; GMP v1.1 section 7.1, capability E, grant DEV-001). No value, relation, column, constraint, index, policy,
-- trigger, seed or default is added.
--
-- The finding: availability was expanded twice with two rules for a local time that occurs twice (the clocks go back).
-- The booking slots, the offered windows, request creation's containment checks, Model S, the attorney's calendar and
-- the publish preview read scheduling_expand_availability (20261120020000), which leaves out a window whose local start
-- or end is ambiguous (for example a 01:00 to 03:00 or a 00:00 to 01:30 window in America/Los_Angeles on 2026-11-01),
-- so such a window was never offered; P2's timing-only consultation_availability_windows (20261222060000) takes the
-- first occurrence. Offering is made consistent with the first-occurrence rule: an ambiguous local start or end is its
-- first occurrence (consultation_local_instant_first, 20261222060000), so such a window is offered, request creation
-- accepts what is offered and the reference row's availability end reads the same window. A nonexistent local start or
-- end (the skipped hour when the clocks go forward, for example 02:30 in America/Los_Angeles on 2027-03-14) still
-- leaves its window out, so no start inside the skipped hour is offered. A zone without daylight saving
-- (America/Phoenix) has no ambiguous or nonexistent local time, so its windows are unchanged, as is every window whose
-- local start and end each occur once (every window on every other date). With the scheduling grid set, a start that is
-- the second occurrence of a repeated local time is still not on the grid (P4, offered once); the grid and every other
-- rule are unchanged.
--
-- Anti-duplication: no relation or value is added, and no third expansion: the one expansion is
-- scheduling_expand_availability; consultation_availability_windows now answers its windows (the same rule, dates and
-- order, without the rule, date and zone columns), and the publish preview's scheduling_set_rule_windows (a rule not
-- yet stored, expanded as the expansion expands one) applies the same local-instant rule. The response-hours spans of
-- Model S (scheduling_weekly_spans) are not availability and keep their rule.
--
-- Privacy rationale: nothing personal is read or exposed. The three functions are internal (security invoker,
-- executable by no API role); every public read keeps its shape and answers only instants it already answered.
--
-- Replaced forward (create or replace; the same signatures, results, languages, volatilities, security modes,
-- search_paths, owners and privileges; each body copied from its latest definition with only the marked changes):
-- 1. public.scheduling_expand_availability(p_attorney, p_from, p_to) (latest 20261120020000): each window's local start
--    and end through consultation_local_instant_first instead of scheduling_local_instant (a repeated local time is its
--    first occurrence; a nonexistent one still leaves the window out).
-- 2. public.consultation_availability_windows(p_attorney, p_from, p_to) (latest 20261222060000): the windows of
--    scheduling_expand_availability, in its order (window start, then rule); identical answers.
-- 3. public.scheduling_set_rule_windows(p_changes, p_from, p_to) (latest 20261221070000): each window's local start and
--    end through consultation_local_instant_first, as the expansion.
-- scheduling_local_instant itself is unchanged (Model S's response-hours spans still read it).
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the three earlier bodies and
-- comments.

-- ---------------------------------------------------------------------------
-- 1. The one availability expansion (latest 20261120020000).
-- ---------------------------------------------------------------------------

-- The UTC windows of an attorney's active rules for the local dates p_from..p_to (at most 63 dates), each with its
-- rule, local date and time zone. A repeated local start or end (the clocks go back) is its first occurrence; windows
-- with a nonexistent local start or end (the clocks go forward) are left out.
create or replace function public.scheduling_expand_availability(
  p_attorney uuid,
  p_from date,
  p_to date
)
returns table (
  rule_id uuid,
  local_date date,
  timezone_name text,
  window_start timestamptz,
  window_end timestamptz
)
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select w.rule_id, w.local_date, w.timezone_name, w.window_start, w.window_end
  from (
    select
      r.id as rule_id,
      d.day as local_date,
      r.timezone_name,
      -- DEV-001 release 6 staging fixes: a repeated local time (the clocks go back) is its first occurrence.
      public.consultation_local_instant_first(d.day + r.local_start_time, r.timezone_name) as window_start,
      public.consultation_local_instant_first(d.day + r.local_end_time, r.timezone_name) as window_end
    from public.availability_rules as r
    cross join lateral (
      select g::date as day
      from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') as g
    ) as d
    where p_attorney is not null
      and p_from is not null
      and p_to is not null
      and p_to >= p_from
      and p_to - p_from <= 62
      and r.attorney_id = p_attorney
      and r.active
      and (
        (r.rule_kind = 'recurring'
         and r.weekday = extract(isodow from d.day)::integer
         and d.day >= r.effective_from
         and (r.effective_until is null or d.day <= r.effective_until))
        or (r.rule_kind = 'one_time' and r.specific_date = d.day)
      )
  ) as w
  where w.window_start is not null
    and w.window_end is not null
    and w.window_start < w.window_end
  order by w.window_start, w.rule_id;
$function$;

-- ---------------------------------------------------------------------------
-- 2. The reference row's windows (latest 20261222060000): the expansion's own.
-- ---------------------------------------------------------------------------

create or replace function public.consultation_availability_windows(p_attorney uuid, p_from date, p_to date)
returns table (window_start timestamptz, window_end timestamptz)
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  -- DEV-001 release 6 staging fixes: the one expansion (its first-occurrence rule).
  select w.window_start, w.window_end
  from public.scheduling_expand_availability(p_attorney, p_from, p_to) as w
  order by w.window_start, w.rule_id;
$function$;

-- ---------------------------------------------------------------------------
-- 3. The publish preview's windows of a rule not yet stored (latest 20261221070000).
-- ---------------------------------------------------------------------------

create or replace function public.scheduling_set_rule_windows(p_changes jsonb, p_from date, p_to date)
returns table (window_start timestamptz, window_end timestamptz)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_op jsonb;
  v_kind text;
  v_zone text;
  v_weekday integer;
  v_date date;
  v_start time;
  v_end time;
  v_from date;
  v_until date;
  v_day date;
  v_ws timestamptz;
  v_we timestamptz;
begin
  if p_changes is null or jsonb_typeof(p_changes) is distinct from 'array' or p_from is null or p_to is null
     or p_to < p_from or p_to - p_from > 62 then
    return;
  end if;
  for v_op in select e.value from jsonb_array_elements(p_changes) as e loop
    if jsonb_typeof(v_op) is distinct from 'object' or v_op ->> 'op' is distinct from 'add_rule' then
      continue;
    end if;
    begin
      v_kind := v_op ->> 'rule_kind';
      v_zone := v_op ->> 'timezone_name';
      v_weekday := (v_op ->> 'weekday')::integer;
      v_date := (v_op ->> 'specific_date')::date;
      v_start := (v_op ->> 'local_start_time')::time;
      v_end := (v_op ->> 'local_end_time')::time;
      v_from := (v_op ->> 'effective_from')::date;
      v_until := (v_op ->> 'effective_until')::date;
    exception
      when data_exception then
        continue;
    end;
    if v_zone is null or v_start is null or v_end is null or v_start >= v_end
       or not exists (select 1 from pg_catalog.pg_timezone_names as z where z.name = v_zone) then
      continue;
    end if;
    for v_day in select g::date from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') as g loop
      if (v_kind = 'recurring'
          and v_weekday = extract(isodow from v_day)::integer
          and v_from is not null
          and v_day >= v_from
          and (v_until is null or v_day <= v_until))
         or (v_kind = 'one_time' and v_date = v_day) then
        -- DEV-001 release 6 staging fixes: a repeated local time is its first occurrence, as the expansion takes it.
        v_ws := public.consultation_local_instant_first(v_day + v_start, v_zone);
        v_we := public.consultation_local_instant_first(v_day + v_end, v_zone);
        if v_ws is not null and v_we is not null and v_ws < v_we then
          window_start := v_ws;
          window_end := v_we;
          return next;
        end if;
      end if;
    end loop;
  end loop;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Comments (privileges unchanged: create or replace keeps them).
-- ---------------------------------------------------------------------------

comment on function public.scheduling_expand_availability(uuid, date, date) is
  'MVP-001 S4 (internal): UTC availability windows of an attorney''s active rules for up to 63 local dates; windows with a nonexistent local start or end are not offered that date. DEV-001 release 6 staging fixes: an ambiguous local start or end (the repeated hour when the clocks go back) is its first occurrence (consultation_local_instant_first), so such a window is offered.';
comment on function public.consultation_availability_windows(uuid, date, date) is
  'DEV-001 release 6 staging fixes (P2, internal): an attorney''s availability windows for local dates (at most 63) as scheduling_expand_availability answers them (an ambiguous local start or end at its first occurrence), in its order; read for the reference row''s availability end.';
comment on function public.scheduling_set_rule_windows(jsonb, date, date) is
  'DEV-001 release 6 staging fixes (P4, internal): the availability windows of a publish set''s add_rule operations on the local dates given (at most 63), as scheduling_expand_availability expands a rule (an ambiguous local start or end at its first occurrence); a malformed operation has none. Executable by no API role.';
comment on function public.consultation_local_instant_first(timestamp, text) is
  'DEV-001 release 6 staging fixes (P2, internal): the instant a local time names in a zone, the first occurrence when it is repeated (the clocks go back), null when it does not exist. The local-instant rule of the availability expansion (scheduling_expand_availability, scheduling_set_rule_windows).';
