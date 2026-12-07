-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes. The attorney's preferred time zone (the owner's decision F6 of 2026-12-07: consistent, automatic and
-- accurate time-zone handling; the browser's zone is the default and the attorney may change it).
--
-- Found on hosted Staging (release 6): no time zone was stored for an attorney (only each availability rule carries its
-- own), so an attorney without hours saw their schedule, its "today" and its calendar in UTC.
--
-- Added:
-- 1. public.attorney_time_zones: at most one preferred IANA time zone per Attorney Profile (attorney_id, primary key and
--    foreign key, deleted with the profile; timezone_name, 1 to 64 characters; updated_at). Row level security is on,
--    with no policy, and no API role holds any privilege on it: it is read and written only through the two functions
--    below. Its own table, so a preference never touches the Attorney Profile row (its updated_at orders the staff
--    lists). No row means no preference.
-- 2. public.attorney_set_time_zone(p_timezone_name, p_only_if_unset) (language plpgsql, volatile, security definer
--    with the pinned search_path pg_catalog, pg_temp, executable by authenticated only): the caller's own Attorney
--    Profile, under the same lock and assurance as the attorney's own availability rules
--    (lock_current_attorney_profile_preactivation(true, 'preparation'): aal2, or aal1 for a never-enrolled account in
--    the preparation stages; a suspended or removed profile is denied), records the preferred zone. The zone must be a
--    name pg_timezone_names knows (IANA names such as America/Denver; never a fixed offset), 1 to 64 characters,
--    otherwise invalid. With p_only_if_unset (the browser's zone saved automatically) an existing preference is kept
--    (unchanged); otherwise the same zone again is unchanged and another one replaces it. Each change is audited
--    (attorney_time_zone.set, with the zone before and after). Outcomes: applied, unchanged, invalid, denied. It takes
--    no attorney id: no one can set another attorney's preference.
-- 3. public.attorney_time_zone() (language sql, stable, security definer, the same search_path and grants): the
--    caller's own preferred zone, one row (null when none is recorded), for an active account under the same assurance
--    as the attorney's own calendar (attorney_assurance_met('preparation')); no row for anyone else.
--
-- Nothing else is changed: availability rules keep their own zone and are never rewritten; every slot, window and
-- calendar is still expanded from each rule's own zone. No existing relation, column, constraint, function, policy,
-- capability code, seed or default is changed.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the two functions and the table;
-- nothing else depends on them.

create table public.attorney_time_zones (
  attorney_id uuid primary key references public.attorney_profiles (id) on delete cascade,
  timezone_name text not null,
  updated_at timestamptz not null default clock_timestamp(),
  constraint attorney_time_zones_timezone_name_check
    check (char_length(timezone_name) between 1 and 64 and timezone_name !~ '\s')
);

alter table public.attorney_time_zones enable row level security;
revoke all on table public.attorney_time_zones from public, anon, authenticated, service_role;

create function public.attorney_set_time_zone(p_timezone_name text, p_only_if_unset boolean)
returns table (outcome text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_before text;
begin
  if p_timezone_name is null
     or p_only_if_unset is null
     or char_length(p_timezone_name) not between 1 and 64
     or not exists (
       select 1 from pg_catalog.pg_timezone_names as z where z.name = p_timezone_name
     ) then
    return query select 'invalid'::text;
    return;
  end if;
  v_profile := public.lock_current_attorney_profile_preactivation(true, 'preparation');
  if v_profile.id is null or v_profile.profile_state in ('suspended', 'removed') then
    return query select 'denied'::text;
    return;
  end if;
  select z.timezone_name into v_before
  from public.attorney_time_zones as z
  where z.attorney_id = v_profile.id;
  if v_before is not null and (p_only_if_unset or v_before = p_timezone_name) then
    return query select 'unchanged'::text;
    return;
  end if;
  insert into public.attorney_time_zones (attorney_id, timezone_name, updated_at)
  values (v_profile.id, p_timezone_name, clock_timestamp())
  on conflict (attorney_id) do update
    set timezone_name = excluded.timezone_name,
        updated_at = excluded.updated_at;
  perform public.scheduling_audit(
    v_profile.user_id, 'attorney', 'attorney_time_zone.set', 'attorney_profile', v_profile.id,
    jsonb_build_object('timezone_name', v_before),
    jsonb_build_object('timezone_name', p_timezone_name, 'automatic', p_only_if_unset),
    null
  );
  return query select 'applied'::text;
end;
$function$;

create function public.attorney_time_zone()
returns table (timezone_name text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select z.timezone_name
  from public.attorney_profiles as p
  join public.users as u on u.id = p.user_id
  left join public.attorney_time_zones as z on z.attorney_id = p.id
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active'
    and public.attorney_assurance_met('preparation') is true
  limit 1;
$function$;

revoke all on function public.attorney_set_time_zone(text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.attorney_set_time_zone(text, boolean) to authenticated;
revoke all on function public.attorney_time_zone() from public, anon, authenticated, service_role;
grant execute on function public.attorney_time_zone() to authenticated;

comment on table public.attorney_time_zones is
  'DEV-001 release 6 (F6): an attorney''s preferred IANA time zone, at most one per Attorney Profile; no row means none. Read and written only through attorney_time_zone and attorney_set_time_zone; no API role holds a privilege.';
comment on function public.attorney_set_time_zone(text, boolean) is
  'DEV-001 release 6 (F6): records the caller''s own preferred time zone (a pg_timezone_names name, 1 to 64 characters) under the availability rules'' lock and assurance; with p_only_if_unset an existing preference is kept. Audited (attorney_time_zone.set). Outcomes: applied, unchanged, invalid, denied. Never rewrites an availability rule.';
comment on function public.attorney_time_zone() is
  'DEV-001 release 6 (F6): the caller''s own preferred time zone, one row (null when none), for an active account under the attorney calendar''s assurance; no row for anyone else.';
