-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, phase P4 (the complete scheduling model), step 2: the attorney's own scheduling settings, their response
-- hours with the confirmed state, the client's time zone and a person's notification preferences (P4-M8; the owner's
-- direction of 2026-12-07, recorded as DEC-20261207-DEV-001-PROGRAM-RELATIONS-AND-SCHEDULING-SYSTEM; GMP v1.1 section
-- 7.1, capability E, grant DEV-001). No timing value is introduced: every setting is the person's own choice, and an
-- attorney's choice applies only when it is one of the jurisdiction policy's options (attorney_*_options_seconds of
-- 20261221010000); with no option set, no stored choice or no row, the jurisdiction policy value applies exactly as
-- before. No function that answers a booking, a slot, a deadline or a notification reads these yet (the readers of
-- 20261221030000 onward do).
--
-- Anti-duplication (why each value has no existing home):
-- - attorney_scheduling_settings: an attorney's own preparation, recovery and minimum-notice choice. availability_rules
--   and blackouts hold only when the attorney is available; the scheduling policy holds the jurisdiction's values and
--   option sets, not a person's choice; attorney_time_zones holds only the display zone. None can hold a per-attorney
--   duration without changing its meaning.
-- - attorney_response_hours (with attorney_scheduling_settings.response_hours_confirmed_at): when the attorney answers
--   scheduled requests, distinct from when they can be booked (availability_rules) and from the jurisdiction's
--   suggestion (scheduled_response_hours); "not confirmed" is a state no existing row records.
-- - client_time_zones: the client's display zone. client_profiles holds identity only and no client relation records a
--   zone; attorney_time_zones is keyed by Attorney Profile (the F6 pattern, repeated for clients).
-- - notification_preferences: a person's opt-out of an optional notification. The notification policy is global
--   configuration, notifications and their deliveries are records of what was sent; none holds a person's choice.
--
-- Added relations (each: row level security on with no policy; no API role holds any privilege; read and written only
-- through the definer functions below; every change audited):
-- 1. public.attorney_scheduling_settings: one row per Attorney Profile (attorney_id primary key and foreign key, deleted
--    with the profile): preparation_buffer_seconds and recovery_buffer_seconds (null or 0..3600),
--    minimum_notice_seconds (null or 0..31536000), null meaning the jurisdiction policy value;
--    response_hours_confirmed_at (null: not confirmed, so not receiving scheduled requests while the scheduling model's
--    response hours apply); updated_at.
-- 2. public.attorney_response_hours: the attorney's weekly response hours on their own clock (id; attorney_id, deleted
--    with the profile; weekday 1..7, Monday first; local_start < local_end, 24:00 allowed as the end; created_at); at most
--    four non-overlapping spans per weekday (the command's check, the shape of scheduled_response_hours).
-- 3. public.client_time_zones: at most one IANA zone per Client Profile (client_id primary key and foreign key, deleted
--    with the profile; timezone_name; updated_at).
-- 4. public.notification_preferences: (user_id, preference_code) primary key, user_id deleted with the user;
--    preference_code 'consultation_reminders' only; enabled; updated_at. No row means enabled.
--
-- Added commands (security definer, the pinned search_path pg_catalog, pg_temp, executable by authenticated only):
-- 5. public.attorney_set_scheduling_settings(p_preparation_buffer_seconds, p_recovery_buffer_seconds,
--    p_minimum_notice_seconds) returns text: the caller's own profile under the availability rules' lock and assurance
--    (lock_current_attorney_profile_preactivation(true, 'preparation'); suspended or removed: denied). Each value is
--    null (the policy value) or must be one of the option set of every licensed jurisdiction whose scheduling policy is
--    selected (a notice also at least that jurisdiction's minimum notice); otherwise not_offered. Audited
--    (attorney_scheduling_settings.set). Outcomes: applied, unchanged, invalid, not_offered, denied.
-- 6. public.attorney_confirm_response_hours(p_spans jsonb) returns text: replaces the caller's response hours in one
--    statement and records the confirmation (an empty object or array: confirmed with no response hours). The shape is
--    the policy's (scheduling_response_hours_valid). Audited (attorney_response_hours.confirmed, before and after).
--    Outcomes: applied, invalid, denied.
-- 7. public.client_set_time_zone(p_timezone_name, p_only_if_unset) returns text: the caller's own Client Profile
--    (lock_current_client); a pg_timezone_names name; with p_only_if_unset (the browser's zone saved automatically) an
--    existing zone is kept. Audited (client_time_zone.set). Outcomes: applied, unchanged, invalid, denied.
-- 8. public.notification_set_preference(p_preference_code, p_enabled) returns text: the caller's own active user.
--    Audited (notification_preference.set). Outcomes: applied, unchanged, invalid, denied.
--
-- Added reads (security definer, stable, the same search_path, executable by authenticated only; the caller's own rows
-- only, no row for anyone else):
-- 9. public.attorney_scheduling_settings(): the caller's own choices, the confirmation and the response hours (the policy
--    shape), under attorney_assurance_met('preparation').
-- 10. public.attorney_scheduling_policy(): per licensed jurisdiction, the scheduling policy's values, suggestion and option
--    sets with the effective values for this attorney, under the same assurance.
-- 11. public.client_time_zone(): the caller's own client zone (null when none).
-- 12. public.notification_preferences(): the caller's own preferences, one row per code (enabled when no row).
-- 13. public.client_counterpart_time_zone(p_request_id, p_referral_id): exactly one argument; the caller's own Request or
--    Referral; its attorney's effective zone.
-- 14. public.attorney_counterpart_time_zone(p_request_id): a Request offered to the caller (an approved attorney at
--    aal2); its client's zone.
--
-- Added internal helpers (security invoker, executable by no API role):
-- 15. public.attorney_effective_zone(p_attorney): the stored preference, else the zone of the earliest active
--    availability rule (the booking horizon's order, 20261220120000), else null.
-- 16. public.client_effective_zone(p_client): the stored client zone, else null.
-- 17. public.scheduling_attorney_policy(p_attorney, p_jurisdiction, p_at): scheduling_model_policy with the attorney's
--    own preparation, recovery and minimum notice applied where valid under the current policy, fit_enabled also when an
--    attorney buffer applies, plus the attorney's response hours, their confirmation and whether they receive scheduled
--    requests under the response-hours model.
-- 18. public.notification_email_wanted(p_user, p_notification_type): false only for a consultation reminder email the
--    person turned off; every other type, critical or transactional, is always wanted.
--
-- No existing relation, column, constraint, function, policy, capability code, seed or default is changed.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the added functions and the four
-- relations; nothing else depends on them until 20261221030000.

-- ---------------------------------------------------------------------------
-- Relations.
-- ---------------------------------------------------------------------------

create table public.attorney_scheduling_settings (
  attorney_id uuid primary key references public.attorney_profiles (id) on delete cascade,
  preparation_buffer_seconds integer,
  recovery_buffer_seconds integer,
  minimum_notice_seconds integer,
  response_hours_confirmed_at timestamptz,
  updated_at timestamptz not null default clock_timestamp(),
  constraint attorney_scheduling_settings_preparation_check
    check (preparation_buffer_seconds is null or preparation_buffer_seconds between 0 and 3600),
  constraint attorney_scheduling_settings_recovery_check
    check (recovery_buffer_seconds is null or recovery_buffer_seconds between 0 and 3600),
  constraint attorney_scheduling_settings_notice_check
    check (minimum_notice_seconds is null or minimum_notice_seconds between 0 and 31536000)
);

create table public.attorney_response_hours (
  id uuid primary key default gen_random_uuid(),
  attorney_id uuid not null references public.attorney_profiles (id) on delete cascade,
  weekday smallint not null,
  local_start time not null,
  local_end time not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint attorney_response_hours_weekday_check check (weekday between 1 and 7),
  constraint attorney_response_hours_span_check check (local_start < local_end)
);

create index attorney_response_hours_attorney_idx
  on public.attorney_response_hours (attorney_id, weekday, local_start);

create table public.client_time_zones (
  client_id uuid primary key references public.client_profiles (id) on delete cascade,
  timezone_name text not null,
  updated_at timestamptz not null default clock_timestamp(),
  constraint client_time_zones_timezone_name_check
    check (char_length(timezone_name) between 1 and 64 and timezone_name !~ '\s')
);

create table public.notification_preferences (
  user_id uuid not null references public.users (id) on delete cascade,
  preference_code text not null,
  enabled boolean not null,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id, preference_code),
  constraint notification_preferences_code_check check (preference_code in ('consultation_reminders'))
);

alter table public.attorney_scheduling_settings enable row level security;
alter table public.attorney_response_hours enable row level security;
alter table public.client_time_zones enable row level security;
alter table public.notification_preferences enable row level security;
revoke all on table public.attorney_scheduling_settings from public, anon, authenticated, service_role;
revoke all on table public.attorney_response_hours from public, anon, authenticated, service_role;
revoke all on table public.client_time_zones from public, anon, authenticated, service_role;
revoke all on table public.notification_preferences from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Internal helpers.
-- ---------------------------------------------------------------------------

create function public.attorney_effective_zone(p_attorney uuid)
returns text
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select coalesce(
    (select z.timezone_name from public.attorney_time_zones as z where z.attorney_id = p_attorney),
    (
      select r.timezone_name
      from public.availability_rules as r
      where r.attorney_id = p_attorney
        and r.active
      order by r.created_at, r.id
      limit 1
    )
  );
$function$;

create function public.client_effective_zone(p_client uuid)
returns text
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select z.timezone_name from public.client_time_zones as z where z.client_id = p_client;
$function$;

-- The attorney's response hours in the policy shape ({"mon": [["08:00","20:00"]], ...}; days without spans omitted;
-- an empty object when none).
create function public.attorney_response_hours_json(p_attorney uuid)
returns jsonb
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select coalesce(
    jsonb_object_agg(d.day_key, d.spans),
    '{}'::jsonb
  )
  from (
    select
      (array['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])[h.weekday] as day_key,
      jsonb_agg(
        jsonb_build_array(to_char(h.local_start, 'HH24:MI'), to_char(h.local_end, 'HH24:MI'))
        order by h.local_start
      ) as spans
    from public.attorney_response_hours as h
    where h.attorney_id = p_attorney
    group by h.weekday
  ) as d;
$function$;

create function public.scheduling_attorney_policy(p_attorney uuid, p_jurisdiction uuid, p_at timestamptz)
returns table (
  outcome text,
  policy_version_id uuid,
  prep_s integer,
  rec_s integer,
  grid_min integer,
  verification_s integer,
  response_hours jsonb,
  share_pct integer,
  overnight_floor_s integer,
  overnight_cap_s integer,
  prep_options integer[],
  rec_options integer[],
  notice_options integer[],
  pre_slot_s integer,
  notice_s integer,
  minimum_response_s integer,
  scheduled_ceiling_s integer,
  instant_window_s integer,
  scheduled_reservation_s integer,
  instant_reservation_s integer,
  horizon_days integer,
  join_window_s integer,
  grace_s integer,
  model_s_enabled boolean,
  fit_enabled boolean,
  policy_prep_s integer,
  policy_rec_s integer,
  policy_notice_s integer,
  attorney_hours jsonb,
  hours_confirmed boolean,
  receiving boolean
)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  m record;
  s public.attorney_scheduling_settings;
  v_prep integer;
  v_rec integer;
  v_notice integer;
  v_hours jsonb;
  v_confirmed boolean;
begin
  select * into m from public.scheduling_model_policy(p_jurisdiction, p_at);
  if m.outcome is distinct from 'selected' or p_attorney is null then
    return query select m.outcome, m.policy_version_id, m.prep_s, m.rec_s, m.grid_min, m.verification_s,
      m.response_hours, m.share_pct, m.overnight_floor_s, m.overnight_cap_s, m.prep_options, m.rec_options,
      m.notice_options, m.pre_slot_s, m.notice_s, m.minimum_response_s, m.scheduled_ceiling_s, m.instant_window_s,
      m.scheduled_reservation_s, m.instant_reservation_s, m.horizon_days, m.join_window_s, m.grace_s,
      coalesce(m.model_s_enabled, false), coalesce(m.fit_enabled, false), m.prep_s, m.rec_s, m.notice_s,
      null::jsonb, false, false;
    return;
  end if;
  select * into s from public.attorney_scheduling_settings as x where x.attorney_id = p_attorney;
  v_prep := m.prep_s;
  v_rec := m.rec_s;
  v_notice := m.notice_s;
  -- An attorney's own choice applies only while it is one of the current policy's options.
  if s.preparation_buffer_seconds is not null and s.preparation_buffer_seconds = any (m.prep_options) then
    v_prep := s.preparation_buffer_seconds;
  end if;
  if s.recovery_buffer_seconds is not null and s.recovery_buffer_seconds = any (m.rec_options) then
    v_rec := s.recovery_buffer_seconds;
  end if;
  if s.minimum_notice_seconds is not null
     and s.minimum_notice_seconds = any (m.notice_options)
     and s.minimum_notice_seconds >= coalesce(m.notice_s, 0) then
    v_notice := s.minimum_notice_seconds;
  end if;
  v_confirmed := s.response_hours_confirmed_at is not null;
  v_hours := case when v_confirmed then public.attorney_response_hours_json(p_attorney) end;
  return query select m.outcome, m.policy_version_id, v_prep, v_rec, m.grid_min, m.verification_s,
    m.response_hours, m.share_pct, m.overnight_floor_s, m.overnight_cap_s, m.prep_options, m.rec_options,
    m.notice_options, m.pre_slot_s, v_notice, m.minimum_response_s, m.scheduled_ceiling_s, m.instant_window_s,
    m.scheduled_reservation_s, m.instant_reservation_s, m.horizon_days, m.join_window_s, m.grace_s,
    m.model_s_enabled, m.fit_enabled or v_prep is not null or v_rec is not null, m.prep_s, m.rec_s, m.notice_s,
    v_hours, v_confirmed,
    v_confirmed and exists (select 1 from public.attorney_response_hours as h where h.attorney_id = p_attorney);
end;
$function$;

create function public.notification_email_wanted(p_user uuid, p_notification_type text)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select case
    when p_notification_type = 'consultation_reminder' then coalesce(
      (
        select n.enabled
        from public.notification_preferences as n
        where n.user_id = p_user
          and n.preference_code = 'consultation_reminders'
      ),
      true
    )
    else true
  end;
$function$;

-- ---------------------------------------------------------------------------
-- The attorney's own settings.
-- ---------------------------------------------------------------------------

create function public.attorney_set_scheduling_settings(
  p_preparation_buffer_seconds integer,
  p_recovery_buffer_seconds integer,
  p_minimum_notice_seconds integer
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_before public.attorney_scheduling_settings;
  v_now timestamptz := clock_timestamp();
  v_selected integer := 0;
  m record;
begin
  if (p_preparation_buffer_seconds is not null and p_preparation_buffer_seconds not between 0 and 3600)
     or (p_recovery_buffer_seconds is not null and p_recovery_buffer_seconds not between 0 and 3600)
     or (p_minimum_notice_seconds is not null and p_minimum_notice_seconds not between 0 and 31536000) then
    return 'invalid';
  end if;
  v_profile := public.lock_current_attorney_profile_preactivation(true, 'preparation');
  if v_profile.id is null or v_profile.profile_state in ('suspended', 'removed') then
    return 'denied';
  end if;
  -- Each choice must be offered by every licensed jurisdiction whose scheduling policy is selected.
  for m in
    select p.*
    from (select distinct l.jurisdiction_id from public.licenses as l where l.attorney_id = v_profile.id) as j
    cross join lateral public.scheduling_model_policy(j.jurisdiction_id, v_now) as p
    where p.outcome = 'selected'
  loop
    v_selected := v_selected + 1;
    if (p_preparation_buffer_seconds is not null
        and not coalesce(p_preparation_buffer_seconds = any (m.prep_options), false))
       or (p_recovery_buffer_seconds is not null
        and not coalesce(p_recovery_buffer_seconds = any (m.rec_options), false))
       or (p_minimum_notice_seconds is not null
        and not (
          coalesce(p_minimum_notice_seconds = any (m.notice_options), false)
          and p_minimum_notice_seconds >= coalesce(m.notice_s, 0)
        )) then
      return 'not_offered';
    end if;
  end loop;
  if v_selected = 0
     and (p_preparation_buffer_seconds is not null
          or p_recovery_buffer_seconds is not null
          or p_minimum_notice_seconds is not null) then
    return 'not_offered';
  end if;
  select * into v_before from public.attorney_scheduling_settings as s where s.attorney_id = v_profile.id for update;
  if found
     and v_before.preparation_buffer_seconds is not distinct from p_preparation_buffer_seconds
     and v_before.recovery_buffer_seconds is not distinct from p_recovery_buffer_seconds
     and v_before.minimum_notice_seconds is not distinct from p_minimum_notice_seconds then
    return 'unchanged';
  end if;
  if not found
     and p_preparation_buffer_seconds is null
     and p_recovery_buffer_seconds is null
     and p_minimum_notice_seconds is null then
    return 'unchanged';
  end if;
  insert into public.attorney_scheduling_settings (
    attorney_id, preparation_buffer_seconds, recovery_buffer_seconds, minimum_notice_seconds, updated_at
  ) values (
    v_profile.id, p_preparation_buffer_seconds, p_recovery_buffer_seconds, p_minimum_notice_seconds, v_now
  )
  on conflict (attorney_id) do update
    set preparation_buffer_seconds = excluded.preparation_buffer_seconds,
        recovery_buffer_seconds = excluded.recovery_buffer_seconds,
        minimum_notice_seconds = excluded.minimum_notice_seconds,
        updated_at = excluded.updated_at;
  perform public.scheduling_audit(
    v_profile.user_id, 'attorney', 'attorney_scheduling_settings.set', 'attorney_profile', v_profile.id,
    jsonb_build_object(
      'preparation_buffer_seconds', v_before.preparation_buffer_seconds,
      'recovery_buffer_seconds', v_before.recovery_buffer_seconds,
      'minimum_notice_seconds', v_before.minimum_notice_seconds
    ),
    jsonb_build_object(
      'preparation_buffer_seconds', p_preparation_buffer_seconds,
      'recovery_buffer_seconds', p_recovery_buffer_seconds,
      'minimum_notice_seconds', p_minimum_notice_seconds
    ),
    null
  );
  return 'applied';
end;
$function$;

create function public.attorney_confirm_response_hours(p_spans jsonb)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_before jsonb;
  v_after jsonb;
  v_now timestamptz := clock_timestamp();
  v_empty boolean;
begin
  v_empty := p_spans is not null and p_spans in ('{}'::jsonb, '[]'::jsonb);
  if p_spans is null or not (v_empty or public.scheduling_response_hours_valid(p_spans)) then
    return 'invalid';
  end if;
  v_profile := public.lock_current_attorney_profile_preactivation(true, 'preparation');
  if v_profile.id is null or v_profile.profile_state in ('suspended', 'removed') then
    return 'denied';
  end if;
  v_before := public.attorney_response_hours_json(v_profile.id);
  delete from public.attorney_response_hours as h where h.attorney_id = v_profile.id;
  if not v_empty then
    insert into public.attorney_response_hours (attorney_id, weekday, local_start, local_end, created_at)
    select
      v_profile.id,
      array_position(array['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], d.key)::smallint,
      (s.span ->> 0)::time,
      (s.span ->> 1)::time,
      v_now
    from jsonb_each(p_spans) as d
    cross join lateral jsonb_array_elements(d.value) as s(span);
  end if;
  insert into public.attorney_scheduling_settings (attorney_id, response_hours_confirmed_at, updated_at)
  values (v_profile.id, v_now, v_now)
  on conflict (attorney_id) do update
    set response_hours_confirmed_at = excluded.response_hours_confirmed_at,
        updated_at = excluded.updated_at;
  v_after := public.attorney_response_hours_json(v_profile.id);
  perform public.scheduling_audit(
    v_profile.user_id, 'attorney', 'attorney_response_hours.confirmed', 'attorney_profile', v_profile.id,
    jsonb_build_object('response_hours', v_before),
    jsonb_build_object('response_hours', v_after, 'confirmed_at', v_now),
    null
  );
  return 'applied';
end;
$function$;

create function public.attorney_scheduling_settings()
returns table (
  preparation_buffer_seconds integer,
  recovery_buffer_seconds integer,
  minimum_notice_seconds integer,
  response_hours_confirmed_at timestamptz,
  response_hours jsonb,
  timezone_name text
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    s.preparation_buffer_seconds,
    s.recovery_buffer_seconds,
    s.minimum_notice_seconds,
    s.response_hours_confirmed_at,
    public.attorney_response_hours_json(p.id),
    public.attorney_effective_zone(p.id)
  from public.attorney_profiles as p
  join public.users as u on u.id = p.user_id
  left join public.attorney_scheduling_settings as s on s.attorney_id = p.id
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active'
    and public.attorney_assurance_met('preparation') is true
  limit 1;
$function$;

create function public.attorney_scheduling_policy()
returns table (
  jurisdiction_id uuid,
  jurisdiction_name text,
  outcome text,
  preparation_buffer_seconds integer,
  recovery_buffer_seconds integer,
  minimum_notice_seconds integer,
  policy_preparation_buffer_seconds integer,
  policy_recovery_buffer_seconds integer,
  policy_minimum_notice_seconds integer,
  preparation_options integer[],
  recovery_options integer[],
  notice_options integer[],
  booking_horizon_days integer,
  start_grid_minutes integer,
  suggested_response_hours jsonb,
  response_hours_apply boolean,
  receiving boolean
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
      and public.attorney_assurance_met('preparation') is true
    limit 1
  )
  select
    j.id,
    j.name,
    a.outcome,
    a.prep_s,
    a.rec_s,
    a.notice_s,
    a.policy_prep_s,
    a.policy_rec_s,
    a.policy_notice_s,
    a.prep_options,
    a.rec_options,
    a.notice_options,
    a.horizon_days,
    a.grid_min,
    a.response_hours,
    a.model_s_enabled,
    case when a.model_s_enabled then a.receiving end
  from me
  join lateral (
    select distinct l.jurisdiction_id from public.licenses as l where l.attorney_id = me.id
  ) as lj on true
  join public.jurisdictions as j on j.id = lj.jurisdiction_id
  cross join lateral public.scheduling_attorney_policy(me.id, j.id, clock_timestamp()) as a
  order by j.name, j.id;
$function$;

-- ---------------------------------------------------------------------------
-- The client's time zone.
-- ---------------------------------------------------------------------------

create function public.client_set_time_zone(p_timezone_name text, p_only_if_unset boolean)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_user uuid;
  v_client uuid;
  v_before text;
begin
  if p_timezone_name is null
     or p_only_if_unset is null
     or char_length(p_timezone_name) not between 1 and 64
     or not exists (
       select 1 from pg_catalog.pg_timezone_names as z where z.name = p_timezone_name
     ) then
    return 'invalid';
  end if;
  select c.user_id, c.client_id into v_user, v_client from public.lock_current_client() as c;
  if v_client is null then
    return 'denied';
  end if;
  select z.timezone_name into v_before from public.client_time_zones as z where z.client_id = v_client;
  if v_before is not null and (p_only_if_unset or v_before = p_timezone_name) then
    return 'unchanged';
  end if;
  insert into public.client_time_zones (client_id, timezone_name, updated_at)
  values (v_client, p_timezone_name, clock_timestamp())
  on conflict (client_id) do update
    set timezone_name = excluded.timezone_name,
        updated_at = excluded.updated_at;
  perform public.scheduling_audit(
    v_user, 'client', 'client_time_zone.set', 'client_profile', v_client,
    jsonb_build_object('timezone_name', v_before),
    jsonb_build_object('timezone_name', p_timezone_name, 'automatic', p_only_if_unset),
    null
  );
  return 'applied';
end;
$function$;

create function public.client_time_zone()
returns table (timezone_name text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select z.timezone_name
  from public.users as u
  join public.client_profiles as c on c.user_id = u.id
  left join public.client_time_zones as z on z.client_id = c.id
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active'
  limit 1;
$function$;

-- ---------------------------------------------------------------------------
-- Notification preferences.
-- ---------------------------------------------------------------------------

create function public.notification_set_preference(p_preference_code text, p_enabled boolean)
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
  if p_preference_code is null or p_enabled is null or p_preference_code not in ('consultation_reminders') then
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

create function public.notification_preferences()
returns table (preference_code text, enabled boolean)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select c.code, coalesce(n.enabled, true)
  from public.users as u
  cross join (values ('consultation_reminders')) as c(code)
  left join public.notification_preferences as n on n.user_id = u.id and n.preference_code = c.code
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active';
$function$;

-- ---------------------------------------------------------------------------
-- The counterpart's zone (the dual-zone lines).
-- ---------------------------------------------------------------------------

create function public.client_counterpart_time_zone(p_request_id uuid, p_referral_id uuid)
returns table (timezone_name text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select public.attorney_effective_zone(x.attorney_id)
  from (
    select r.selected_attorney_id as attorney_id
    from public.users as u
    join public.client_profiles as c on c.user_id = u.id
    join public.consultation_requests as r on r.client_id = c.id and r.id = p_request_id
    where p_request_id is not null
      and p_referral_id is null
      and u.auth_user_id = auth.uid()
      and u.account_state = 'active'
    union all
    select f.attorney_id
    from public.request_client_referral(p_referral_id) as f
    where p_referral_id is not null
      and p_request_id is null
  ) as x
  where x.attorney_id is not null
  limit 1;
$function$;

create function public.attorney_counterpart_time_zone(p_request_id uuid)
returns table (timezone_name text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select public.client_effective_zone(r.client_id)
  from public.attorney_profiles as p
  join public.users as u on u.id = p.user_id
  join public.consultation_requests as r on r.selected_attorney_id = p.id and r.id = p_request_id
  where p_request_id is not null
    and u.auth_user_id = auth.uid()
    and u.account_state = 'active'
    and p.profile_state = 'approved'
    and public.current_session_aal2() is true
    and coalesce(public.decision_request_offered(r.id), false)
  limit 1;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.attorney_effective_zone(uuid) from public, anon, authenticated, service_role;
revoke all on function public.client_effective_zone(uuid) from public, anon, authenticated, service_role;
revoke all on function public.attorney_response_hours_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.scheduling_attorney_policy(uuid, uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.notification_email_wanted(uuid, text) from public, anon, authenticated, service_role;

revoke all on function public.attorney_set_scheduling_settings(integer, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.attorney_set_scheduling_settings(integer, integer, integer) to authenticated;
revoke all on function public.attorney_confirm_response_hours(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.attorney_confirm_response_hours(jsonb) to authenticated;
revoke all on function public.attorney_scheduling_settings() from public, anon, authenticated, service_role;
grant execute on function public.attorney_scheduling_settings() to authenticated;
revoke all on function public.attorney_scheduling_policy() from public, anon, authenticated, service_role;
grant execute on function public.attorney_scheduling_policy() to authenticated;
revoke all on function public.client_set_time_zone(text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.client_set_time_zone(text, boolean) to authenticated;
revoke all on function public.client_time_zone() from public, anon, authenticated, service_role;
grant execute on function public.client_time_zone() to authenticated;
revoke all on function public.notification_set_preference(text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.notification_set_preference(text, boolean) to authenticated;
revoke all on function public.notification_preferences() from public, anon, authenticated, service_role;
grant execute on function public.notification_preferences() to authenticated;
revoke all on function public.client_counterpart_time_zone(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.client_counterpart_time_zone(uuid, uuid) to authenticated;
revoke all on function public.attorney_counterpart_time_zone(uuid) from public, anon, authenticated, service_role;
grant execute on function public.attorney_counterpart_time_zone(uuid) to authenticated;

comment on table public.attorney_scheduling_settings is
  'DEV-001 release 6 staging fixes (P4): an attorney''s own preparation, recovery and minimum notice (null: the policy value; applied only while one of the policy''s options) and the response-hours confirmation. Written only by attorney_set_scheduling_settings and attorney_confirm_response_hours; no API role holds a privilege.';
comment on table public.attorney_response_hours is
  'DEV-001 release 6 staging fixes (P4): an attorney''s weekly response hours on their own clock (weekday 1..7, Monday first; at most four ordered, non-overlapping spans a day). Written only by attorney_confirm_response_hours; no API role holds a privilege.';
comment on table public.client_time_zones is
  'DEV-001 release 6 staging fixes (P4): a client''s display time zone (the F6 pattern: the browser''s zone by default, editable); no row means none. Written only by client_set_time_zone; no API role holds a privilege.';
comment on table public.notification_preferences is
  'DEV-001 release 6 staging fixes (P4): a person''s opt-out of an optional notification (consultation_reminders: the reminder email); no row means enabled. Critical and transactional notifications are never governed by it. Written only by notification_set_preference; no API role holds a privilege.';
comment on function public.attorney_effective_zone(uuid) is
  'DEV-001 release 6 staging fixes (P4, internal): the attorney''s stored zone, else their earliest active availability rule''s zone, else null.';
comment on function public.client_effective_zone(uuid) is
  'DEV-001 release 6 staging fixes (P4, internal): the client''s stored zone, else null.';
comment on function public.attorney_response_hours_json(uuid) is
  'DEV-001 release 6 staging fixes (P4, internal): an attorney''s response hours in the policy shape.';
comment on function public.scheduling_attorney_policy(uuid, uuid, timestamptz) is
  'DEV-001 release 6 staging fixes (P4, internal): scheduling_model_policy with the attorney''s own preparation, recovery and notice applied where valid under the current policy, plus their response hours, confirmation and whether they receive scheduled requests under the response-hours model.';
comment on function public.notification_email_wanted(uuid, text) is
  'DEV-001 release 6 staging fixes (P4, internal): false only for a consultation reminder email the person turned off; every other notification type is always wanted.';
comment on function public.attorney_set_scheduling_settings(integer, integer, integer) is
  'DEV-001 release 6 staging fixes (P4): records the caller''s own preparation, recovery and minimum notice (null: the policy value), each one of every licensed jurisdiction''s options. Audited. Outcomes: applied, unchanged, invalid, not_offered, denied.';
comment on function public.attorney_confirm_response_hours(jsonb) is
  'DEV-001 release 6 staging fixes (P4): replaces the caller''s response hours (the policy shape; empty: none) and records the confirmation. Audited. Outcomes: applied, invalid, denied.';
comment on function public.attorney_scheduling_settings() is
  'DEV-001 release 6 staging fixes (P4): the caller''s own scheduling choices, confirmation, response hours and effective zone.';
comment on function public.attorney_scheduling_policy() is
  'DEV-001 release 6 staging fixes (P4): per licensed jurisdiction, the scheduling values, options and suggestion that apply to the caller, with their effective values.';
comment on function public.client_set_time_zone(text, boolean) is
  'DEV-001 release 6 staging fixes (P4): records the caller''s own client display zone; with p_only_if_unset an existing zone is kept. Audited. Outcomes: applied, unchanged, invalid, denied.';
comment on function public.client_time_zone() is
  'DEV-001 release 6 staging fixes (P4): the caller''s own client display zone (null when none).';
comment on function public.notification_set_preference(text, boolean) is
  'DEV-001 release 6 staging fixes (P4): records the caller''s own notification preference (consultation_reminders). Audited. Outcomes: applied, unchanged, invalid, denied.';
comment on function public.notification_preferences() is
  'DEV-001 release 6 staging fixes (P4): the caller''s own notification preferences, one row per code (enabled when none is recorded).';
comment on function public.client_counterpart_time_zone(uuid, uuid) is
  'DEV-001 release 6 staging fixes (P4): for the caller''s own Request or Referral (exactly one argument), its attorney''s effective zone; no row otherwise.';
comment on function public.attorney_counterpart_time_zone(uuid) is
  'DEV-001 release 6 staging fixes (P4): for a Request offered to the caller, its client''s zone; no row otherwise.';
