-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, phase P4 (the complete scheduling model), step 7: the attorney's availability is published as one set
-- (F12). No value, relation, column, constraint, index, policy, trigger, seed or default is added; the existing single
-- commands stay unchanged.
--
-- Added (attorney command: volatile, security definer, the pinned search_path pg_catalog, pg_temp, lock_timeout 3s,
-- executable by authenticated only):
-- 1. public.attorney_publish_availability_set(p_changes jsonb) returns table (outcome, refusal): an ordered
--    array of 1 to 100 operations, each an object with "op" one of
--    - add_rule (rule_kind, timezone_name, weekday, specific_date, local_start_time, local_end_time, effective_from,
--      effective_until: attorney_create_availability_rule's arguments),
--    - end_rule (rule_id: attorney_deactivate_availability_rule),
--    - add_blackout (starts_at, ends_at, reason_code: attorney_create_blackout),
--    - remove_blackout (blackout_id: attorney_remove_blackout),
--    - set_zone (timezone_name: attorney_set_time_zone, never only-if-unset).
--    Under the caller's own profile lock (the single commands' assurance: lock_current_attorney_profile_preactivation
--    with the preparation scope) and then scheduling_lock_attorney, it applies them in order by calling the single
--    commands themselves (their validation, bounds of 200 active rules and 500 current blackouts, and audit events
--    unchanged). The first operation that is malformed or not applied (an outcome other than created, deactivated,
--    already_inactive, removed, applied or unchanged) undoes every operation of the set and answers refused with the
--    refusal '<zero-based index>:<the command's outcome>' (invalid for a malformed operation); otherwise one audit event availability.publish_set
--    (the operation kinds and the ids created or changed) and applied. invalid for a malformed set; denied for a caller
--    who is not an attorney who may edit availability.
--
-- Added (attorney read: stable, security definer, the pinned search_path, executable by authenticated only):
-- 2. public.attorney_availability_impacts(p_changes jsonb) returns table (kind, starts_at, client_first_name): for the
--    publish preview, at the calendar's two-factor assurance only, the caller's own confirmed Bookings not yet ended and
--    held Requests awaiting the attorney (an active Hold) that the set would newly place outside every availability
--    window or inside time off (a single window containing the booked or held time, as scheduling_slot_problem checks
--    it, and no overlapping Blackout); kind booking or held_request, the start; client_first_name is always null (no
--    attorney read shows a client's name). At most 500 rows, by start. Nothing for a malformed set or anyone else.
--    Writes nothing.
--
-- Added (internal: stable, security invoker, the pinned search_path, executable by no API role):
-- 3. public.scheduling_set_rule_windows(p_changes jsonb, p_from date, p_to date) returns table (window_start,
--    window_end): the windows of the set's add_rule operations on those local dates (scheduling_expand_availability's
--    expansion of a rule; a malformed operation has none).
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the three functions; nothing is
-- stored by them other than through the single commands.

create function public.scheduling_set_rule_windows(p_changes jsonb, p_from date, p_to date)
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
        v_ws := public.scheduling_local_instant(v_day + v_start, v_zone);
        v_we := public.scheduling_local_instant(v_day + v_end, v_zone);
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

create function public.attorney_publish_availability_set(p_changes jsonb)
returns table (outcome text, refusal text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_op jsonb;
  v_index integer := -1;
  v_kind text;
  v_outcome text;
  v_id uuid;
  v_done jsonb := '[]'::jsonb;
  v_detail text;
begin
  if p_changes is null
     or jsonb_typeof(p_changes) is distinct from 'array'
     or jsonb_array_length(p_changes) not between 1 and 100 then
    return query select 'invalid'::text, null::text;
    return;
  end if;
  v_profile := public.lock_current_attorney_profile_preactivation(true, 'preparation');
  if v_profile.id is null or v_profile.profile_state in ('suspended', 'removed') then
    return query select 'denied'::text, null::text;
    return;
  end if;
  perform public.scheduling_lock_attorney(v_profile.id);
  begin
    for v_op in select e.value from jsonb_array_elements(p_changes) as e loop
      v_index := v_index + 1;
      v_kind := case when jsonb_typeof(v_op) = 'object' then v_op ->> 'op' end;
      v_outcome := 'invalid';
      v_id := null;
      begin
        if v_kind = 'add_rule' then
          select c.outcome, c.rule_id into v_outcome, v_id
          from public.attorney_create_availability_rule(
            v_op ->> 'rule_kind',
            v_op ->> 'timezone_name',
            (v_op ->> 'weekday')::integer,
            (v_op ->> 'specific_date')::date,
            (v_op ->> 'local_start_time')::time,
            (v_op ->> 'local_end_time')::time,
            (v_op ->> 'effective_from')::date,
            (v_op ->> 'effective_until')::date
          ) as c;
          v_outcome := case when v_outcome = 'created' then 'ok' else v_outcome end;
        elsif v_kind = 'end_rule' then
          v_id := (v_op ->> 'rule_id')::uuid;
          v_outcome := public.attorney_deactivate_availability_rule(v_id);
          v_outcome := case when v_outcome in ('deactivated', 'already_inactive') then 'ok' else v_outcome end;
        elsif v_kind = 'add_blackout' then
          select c.outcome, c.blackout_id into v_outcome, v_id
          from public.attorney_create_blackout(
            (v_op ->> 'starts_at')::timestamptz,
            (v_op ->> 'ends_at')::timestamptz,
            v_op ->> 'reason_code'
          ) as c;
          v_outcome := case when v_outcome = 'created' then 'ok' else v_outcome end;
        elsif v_kind = 'remove_blackout' then
          v_id := (v_op ->> 'blackout_id')::uuid;
          v_outcome := public.attorney_remove_blackout(v_id);
          v_outcome := case when v_outcome = 'removed' then 'ok' else v_outcome end;
        elsif v_kind = 'set_zone' then
          v_outcome := public.attorney_set_time_zone(v_op ->> 'timezone_name', false);
          v_outcome := case when v_outcome in ('applied', 'unchanged') then 'ok' else v_outcome end;
        end if;
      exception
        when data_exception then
          v_outcome := 'invalid';
      end;
      if v_outcome is distinct from 'ok' then
        raise exception 'availability set refused'
          using errcode = 'RS701', detail = v_index::text || ':' || coalesce(v_outcome, 'invalid');
      end if;
      v_done := v_done || jsonb_build_object('index', v_index, 'op', v_kind, 'id', v_id);
    end loop;
  exception
    when sqlstate 'RS701' then
      get stacked diagnostics v_detail = pg_exception_detail;
      return query select 'refused'::text, v_detail;
      return;
  end;
  perform public.scheduling_audit(
    v_profile.user_id, 'attorney', 'availability.publish_set', 'attorney_profile', v_profile.id,
    null, jsonb_build_object('operations', v_done), null
  );
  return query select 'applied'::text, null::text;
end;
$function$;

create function public.attorney_availability_impacts(p_changes jsonb)
returns table (kind text, starts_at timestamptz, client_first_name text)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_attorney uuid;
  v_ended uuid[];
  v_removed uuid[];
  v_added tstzrange[];
  v_op jsonb;
  v_now timestamptz := clock_timestamp();
begin
  if p_changes is null
     or jsonb_typeof(p_changes) is distinct from 'array'
     or jsonb_array_length(p_changes) not between 1 and 100 then
    return;
  end if;
  select p.id into v_attorney
  from public.attorney_profiles as p
  join public.users as u on u.id = p.user_id
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active'
    and public.attorney_assurance_met('preparation') is true
    and public.current_session_aal2() is true;
  if v_attorney is null then
    return;
  end if;
  v_ended := array[]::uuid[];
  v_removed := array[]::uuid[];
  v_added := array[]::tstzrange[];
  begin
    for v_op in select e.value from jsonb_array_elements(p_changes) as e loop
      if jsonb_typeof(v_op) is distinct from 'object' then
        return;
      end if;
      if v_op ->> 'op' = 'end_rule' then
        v_ended := v_ended || (v_op ->> 'rule_id')::uuid;
      elsif v_op ->> 'op' = 'remove_blackout' then
        v_removed := v_removed || (v_op ->> 'blackout_id')::uuid;
      elsif v_op ->> 'op' = 'add_blackout' then
        if (v_op ->> 'starts_at')::timestamptz < (v_op ->> 'ends_at')::timestamptz then
          v_added := v_added || tstzrange((v_op ->> 'starts_at')::timestamptz, (v_op ->> 'ends_at')::timestamptz, '[)');
        end if;
      end if;
    end loop;
  exception
    when data_exception then
      return;
  end;
  return query
  with items as (
    select 'booking'::text as k, b.starts_at as s, b.ends_at as e
    from public.bookings as b
    where b.attorney_id = v_attorney
      and b.status = 'confirmed'
      and b.ends_at > v_now
    union all
    select 'held_request', h.slot_start_at, h.slot_end_at
    from public.slot_holds as h
    join public.consultation_requests as r on r.id = h.consultation_request_id
    where h.attorney_id = v_attorney
      and h.released_at is null
      and h.expires_at > v_now
      and r.state = 'awaiting_attorney'
  ),
  judged as (
    select
      i.k,
      i.s,
      exists (
        select 1
        from public.scheduling_expand_availability(
          v_attorney, (i.s at time zone 'UTC')::date - 1, (i.e at time zone 'UTC')::date + 1
        ) as w
        where w.window_start <= i.s and w.window_end >= i.e
      ) as covered_now,
      exists (
        select 1
        from public.scheduling_expand_availability(
          v_attorney, (i.s at time zone 'UTC')::date - 1, (i.e at time zone 'UTC')::date + 1
        ) as w
        where w.window_start <= i.s and w.window_end >= i.e
          and w.rule_id <> all (v_ended)
      )
      or exists (
        select 1
        from public.scheduling_set_rule_windows(
          p_changes, (i.s at time zone 'UTC')::date - 1, (i.e at time zone 'UTC')::date + 1
        ) as a
        where a.window_start <= i.s and a.window_end >= i.e
      ) as covered_then,
      exists (
        select 1
        from public.blackouts as x
        where x.attorney_id = v_attorney
          and tstzrange(x.starts_at, x.ends_at, '[)') && tstzrange(i.s, i.e, '[)')
      ) as off_now,
      exists (
        select 1
        from public.blackouts as x
        where x.attorney_id = v_attorney
          and x.id <> all (v_removed)
          and tstzrange(x.starts_at, x.ends_at, '[)') && tstzrange(i.s, i.e, '[)')
      )
      or exists (
        select 1 from unnest(v_added) as a(r) where a.r && tstzrange(i.s, i.e, '[)')
      ) as off_then
    from items as i
  )
  select j.k, j.s, null::text
  from judged as j
  where (not j.covered_then or j.off_then)
    and not (not j.covered_now or j.off_now)
  order by j.s, j.k
  limit 500;
end;
$function$;

revoke all on function public.scheduling_set_rule_windows(jsonb, date, date) from public, anon, authenticated, service_role;
revoke all on function public.attorney_publish_availability_set(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.attorney_publish_availability_set(jsonb) to authenticated;
revoke all on function public.attorney_availability_impacts(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.attorney_availability_impacts(jsonb) to authenticated;

comment on function public.scheduling_set_rule_windows(jsonb, date, date) is
  'DEV-001 release 6 staging fixes (P4, internal): the availability windows of a publish set''s add_rule operations on the local dates given (at most 63), as scheduling_expand_availability expands a rule; a malformed operation has none. Executable by no API role.';
comment on function public.attorney_publish_availability_set(jsonb) is
  'DEV-001 release 6 staging fixes (P4, F12): applies the caller''s ordered availability changes (1 to 100: add_rule, end_rule, add_blackout, remove_blackout, set_zone) as one set under the profile lock and scheduling_lock_attorney through the single commands (their validation, bounds and audit events); the first refused or malformed operation undoes the whole set (refused, with ''<index>:<outcome>''); otherwise audited once (availability.publish_set) and applied. invalid for a malformed set, denied for anyone else.';
comment on function public.attorney_availability_impacts(jsonb) is
  'DEV-001 release 6 staging fixes (P4, F12): for the publish preview at two-factor assurance, the caller''s own confirmed Bookings not yet ended and held Requests awaiting the attorney that the set would newly place outside every availability window or inside time off (kind, start; client_first_name always null). At most 500 rows; nothing for a malformed set or anyone else. Writes nothing.';
