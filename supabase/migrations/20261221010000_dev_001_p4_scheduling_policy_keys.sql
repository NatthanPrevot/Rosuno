-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, phase P4 (the complete scheduling model), step 1: the optional policy keys and their reader. No timing
-- value is introduced: every key below is optional configuration of the existing scheduling or notification policy
-- type, with no default and no seed; with every key unset every existing function answers exactly as before (no
-- function that answers a booking, a slot, a deadline or a notification reads them yet).
--
-- Optional keys accepted (approval: policy_parameters_approvable; read: scheduling_model_policy and
-- notification_reminder_offsets):
-- - scheduling policy:
--   preparation_buffer_seconds (0..3600) and recovery_buffer_seconds (0..3600): the protected time before and after
--   each commitment; start_grid_minutes (15, 30 or 60): the attorney-local start grid; capture_verification_seconds
--   (60..3600): the capture-verification term of the Talk Now fit and the capture verification timeout;
--   scheduled_response_hours: a weekly schedule {"mon": [["08:00","20:00"]], ...} (keys mon..sun, at least one; each an
--   ordered array of at most four non-overlapping ["HH:MM","HH:MM"] spans, start before end, end at most "24:00";
--   an empty array is a day without response hours); model_s_target_share_percent (1..100),
--   model_s_overnight_floor_seconds (0..86400) and model_s_overnight_working_cap_seconds (60..86400): the scheduled
--   response deadline model; attorney_preparation_buffer_options_seconds, attorney_recovery_buffer_options_seconds
--   (each 1 to 10 distinct whole numbers 0..3600) and attorney_minimum_notice_options_seconds (1 to 10 distinct whole
--   numbers 0..31536000): the choices an attorney may make for their own settings (20261221020000).
-- - notification policy (global): consultation_reminder_offsets_seconds, 1 to 4 distinct whole numbers 60..604800.
--
-- Added (internal: security invoker, the pinned search_path pg_catalog, pg_temp, executable by no API role):
-- 1. public.policy_whole_number_set_valid(p_value, p_minimum, p_maximum, p_most) returns boolean (immutable): a JSON
--    array of 1..p_most distinct whole numbers within the bounds.
-- 2. public.scheduling_response_hours_valid(p_value) returns boolean (immutable): the weekly schedule shape above.
-- 3. public.scheduling_model_policy(p_jurisdiction, p_at) (stable): the jurisdiction's selected scheduling version read
--    once, typed: outcome ('selected', 'policy_incomplete' when a P4 key is present but malformed or the Model S group
--    is partial, else the resolver's outcome), the version, every P4 key (null when unset) and the existing values the
--    scheduling model needs (pre-slot interval, minimum notice, the CS minimum response time, the scheduled and instant
--    response windows, the two payment reservations, the booking horizon, the join window and the overrun), plus
--    model_s_enabled (the scheduled response hours, the three model_s_* keys and the minimum response time all set)
--    and fit_enabled (a preparation, recovery or capture-verification key set: the Talk Now fit of 20261221040000
--    applies; unset, Talk Now behaves exactly as before). A present but malformed key never reads as unset.
-- 4. public.notification_reminder_offsets(p_at) returns integer[] (stable): the global notification version's
--    reminder offsets, largest first, or an empty array (unset, unselected or malformed: no reminder is sent).
--
-- Replaced forward (create or replace; the same signature, language, volatility, security mode, search_path, owner
-- and privileges; the body copied from its latest definition, 20261220110000_dev_001_booking_payment_lifecycle, with
-- only the marked lines added):
-- 5. public.policy_parameters_approvable: the scheduling branch also validates the keys above and two hard cross-field
--    rules: hold_pre_slot_interval_seconds no longer than minimum_notice_seconds when both are present, and the Model S
--    group all or nothing (scheduled_response_hours, the three model_s_* keys and scheduled_minimum_response_seconds);
--    the notification branch also validates consultation_reminder_offsets_seconds.
--
-- No relation, column, constraint, index, trigger, policy, type, capability code, seed or default is added or changed,
-- and nothing is written.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier body of
-- policy_parameters_approvable and drop the four added functions; nothing is stored.

-- ---------------------------------------------------------------------------
-- Shape validators (internal).
-- ---------------------------------------------------------------------------

create function public.policy_whole_number_set_valid(
  p_value jsonb,
  p_minimum numeric,
  p_maximum numeric,
  p_most integer
)
returns boolean
language sql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select coalesce(
    jsonb_typeof(p_value) = 'array'
    and jsonb_array_length(p_value) between 1 and p_most
    and not exists (
      select 1
      from jsonb_array_elements(p_value) as e
      where not public.pricing_integer_within(e, p_minimum, p_maximum)
    )
    and (select count(distinct e) from jsonb_array_elements(p_value) as e)
        = jsonb_array_length(p_value),
    false);
$function$;

create function public.scheduling_response_hours_valid(p_value jsonb)
returns boolean
language plpgsql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_day text;
  v_spans jsonb;
  v_span jsonb;
  v_previous text;
  v_start text;
  v_end text;
begin
  if jsonb_typeof(p_value) is distinct from 'object' then
    return false;
  end if;
  if not exists (select 1 from jsonb_object_keys(p_value)) then
    return false;
  end if;
  for v_day in select k from jsonb_object_keys(p_value) as k loop
    if v_day not in ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun') then
      return false;
    end if;
    v_spans := p_value -> v_day;
    if jsonb_typeof(v_spans) is distinct from 'array' or jsonb_array_length(v_spans) > 4 then
      return false;
    end if;
    v_previous := null;
    for v_span in select e from jsonb_array_elements(v_spans) as e loop
      if jsonb_typeof(v_span) is distinct from 'array'
         or jsonb_array_length(v_span) <> 2
         or jsonb_typeof(v_span -> 0) is distinct from 'string'
         or jsonb_typeof(v_span -> 1) is distinct from 'string' then
        return false;
      end if;
      v_start := v_span ->> 0;
      v_end := v_span ->> 1;
      if v_start collate "C" !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
         or (v_end collate "C" !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and v_end <> '24:00')
         or v_start collate "C" >= v_end collate "C"
         or (v_previous is not null and v_start collate "C" < v_previous collate "C") then
        return false;
      end if;
      v_previous := v_end;
    end loop;
  end loop;
  return true;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The scheduling model's policy, read once and typed (internal).
-- ---------------------------------------------------------------------------

create function public.scheduling_model_policy(p_jurisdiction uuid, p_at timestamptz)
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
  fit_enabled boolean
)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_outcome text;
  v_id uuid;
  v_parameters jsonb;
  v_raw jsonb;
  v_bad boolean := false;
  v_prep integer;
  v_rec integer;
  v_grid integer;
  v_verification integer;
  v_hours jsonb;
  v_share integer;
  v_floor integer;
  v_cap integer;
  v_prep_options integer[];
  v_rec_options integer[];
  v_notice_options integer[];
  v_minimum integer;
  v_group integer;
begin
  if p_jurisdiction is null or p_at is null then
    return query select 'invalid'::text, null::uuid, null::integer, null::integer, null::integer, null::integer,
      null::jsonb, null::integer, null::integer, null::integer, null::integer[], null::integer[], null::integer[],
      null::integer, null::integer, null::integer, null::integer, null::integer, null::integer, null::integer,
      null::integer, null::integer, null::integer, false, false;
    return;
  end if;
  select p.outcome, p.policy_version_id, p.parameters
  into v_outcome, v_id, v_parameters
  from public.scheduling_policy('scheduling', p_jurisdiction, p_at) as p;
  if v_outcome is distinct from 'selected' then
    return query select coalesce(v_outcome, 'no_applicable_policy'), v_id, null::integer, null::integer,
      null::integer, null::integer, null::jsonb, null::integer, null::integer, null::integer, null::integer[],
      null::integer[], null::integer[], null::integer, null::integer, null::integer, null::integer, null::integer,
      null::integer, null::integer, null::integer, null::integer, null::integer, false, false;
    return;
  end if;
  select v.parameters into v_raw from public.policy_versions as v where v.id = v_id;
  -- Each optional key: unset (absent) reads null; present and malformed fails the whole read closed.
  if v_raw ? 'preparation_buffer_seconds' then
    if public.pricing_integer_within(v_raw -> 'preparation_buffer_seconds', 0, 3600) then
      v_prep := (v_raw ->> 'preparation_buffer_seconds')::numeric::integer;
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'recovery_buffer_seconds' then
    if public.pricing_integer_within(v_raw -> 'recovery_buffer_seconds', 0, 3600) then
      v_rec := (v_raw ->> 'recovery_buffer_seconds')::numeric::integer;
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'start_grid_minutes' then
    if public.pricing_integer_within(v_raw -> 'start_grid_minutes', 15, 60)
       and (v_raw -> 'start_grid_minutes') in ('15'::jsonb, '30'::jsonb, '60'::jsonb) then
      v_grid := (v_raw ->> 'start_grid_minutes')::numeric::integer;
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'capture_verification_seconds' then
    if public.pricing_integer_within(v_raw -> 'capture_verification_seconds', 60, 3600) then
      v_verification := (v_raw ->> 'capture_verification_seconds')::numeric::integer;
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'scheduled_response_hours' then
    if public.scheduling_response_hours_valid(v_raw -> 'scheduled_response_hours') then
      v_hours := v_raw -> 'scheduled_response_hours';
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'model_s_target_share_percent' then
    if public.pricing_integer_within(v_raw -> 'model_s_target_share_percent', 1, 100) then
      v_share := (v_raw ->> 'model_s_target_share_percent')::numeric::integer;
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'model_s_overnight_floor_seconds' then
    if public.pricing_integer_within(v_raw -> 'model_s_overnight_floor_seconds', 0, 86400) then
      v_floor := (v_raw ->> 'model_s_overnight_floor_seconds')::numeric::integer;
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'model_s_overnight_working_cap_seconds' then
    if public.pricing_integer_within(v_raw -> 'model_s_overnight_working_cap_seconds', 60, 86400) then
      v_cap := (v_raw ->> 'model_s_overnight_working_cap_seconds')::numeric::integer;
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'attorney_preparation_buffer_options_seconds' then
    if public.policy_whole_number_set_valid(v_raw -> 'attorney_preparation_buffer_options_seconds', 0, 3600, 10) then
      select array_agg((e #>> '{}')::numeric::integer order by (e #>> '{}')::numeric) into v_prep_options
      from jsonb_array_elements(v_raw -> 'attorney_preparation_buffer_options_seconds') as e;
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'attorney_recovery_buffer_options_seconds' then
    if public.policy_whole_number_set_valid(v_raw -> 'attorney_recovery_buffer_options_seconds', 0, 3600, 10) then
      select array_agg((e #>> '{}')::numeric::integer order by (e #>> '{}')::numeric) into v_rec_options
      from jsonb_array_elements(v_raw -> 'attorney_recovery_buffer_options_seconds') as e;
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'attorney_minimum_notice_options_seconds' then
    if public.policy_whole_number_set_valid(v_raw -> 'attorney_minimum_notice_options_seconds', 0, 31536000, 10) then
      select array_agg((e #>> '{}')::numeric::integer order by (e #>> '{}')::numeric) into v_notice_options
      from jsonb_array_elements(v_raw -> 'attorney_minimum_notice_options_seconds') as e;
    else
      v_bad := true;
    end if;
  end if;
  -- The Model S group is all or nothing: response hours, the three model_s_* keys and the CS minimum response time.
  v_minimum := public.scheduling_optional_parameter(p_jurisdiction, 'scheduled_minimum_response_seconds', p_at)::integer;
  v_group := (case when v_raw ? 'scheduled_response_hours' then 1 else 0 end)
    + (case when v_raw ? 'model_s_target_share_percent' then 1 else 0 end)
    + (case when v_raw ? 'model_s_overnight_floor_seconds' then 1 else 0 end)
    + (case when v_raw ? 'model_s_overnight_working_cap_seconds' then 1 else 0 end);
  if v_group > 0 and (v_group < 4 or v_minimum is null) then
    v_bad := true;
  end if;
  if v_bad then
    return query select 'policy_incomplete'::text, v_id, null::integer, null::integer, null::integer, null::integer,
      null::jsonb, null::integer, null::integer, null::integer, null::integer[], null::integer[], null::integer[],
      null::integer, null::integer, null::integer, null::integer, null::integer, null::integer, null::integer,
      null::integer, null::integer, null::integer, false, false;
    return;
  end if;
  return query select
    'selected'::text,
    v_id,
    v_prep,
    v_rec,
    v_grid,
    v_verification,
    v_hours,
    v_share,
    v_floor,
    v_cap,
    v_prep_options,
    v_rec_options,
    v_notice_options,
    (v_parameters ->> 'hold_pre_slot_interval_seconds')::integer,
    (v_parameters ->> 'minimum_notice_seconds')::integer,
    v_minimum,
    (
      select w.window_seconds
      from public.request_response_window(p_jurisdiction, 'scheduled', p_at) as w
      where w.outcome = 'selected'
    ),
    (
      select w.window_seconds
      from public.request_response_window(p_jurisdiction, 'instant', p_at) as w
      where w.outcome = 'selected'
    ),
    public.scheduling_optional_parameter(p_jurisdiction, 'scheduled_payment_reservation_seconds', p_at)::integer,
    public.scheduling_optional_parameter(p_jurisdiction, 'instant_payment_reservation_seconds', p_at)::integer,
    public.scheduling_optional_parameter(p_jurisdiction, 'booking_horizon_days', p_at)::integer,
    case
      when public.pricing_integer_within(v_raw -> 'consultation_join_window_seconds', 0, 86400)
        then (v_raw ->> 'consultation_join_window_seconds')::numeric::integer
    end,
    case
      when public.pricing_integer_within(v_raw -> 'consultation_overrun_seconds', 0, 86400)
        then (v_raw ->> 'consultation_overrun_seconds')::numeric::integer
    end,
    v_group = 4,
    v_prep is not null or v_rec is not null or v_verification is not null;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The reminder offsets (internal).
-- ---------------------------------------------------------------------------

create function public.notification_reminder_offsets(p_at timestamptz)
returns integer[]
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_outcome text;
  v_id uuid;
  v_value jsonb;
  v_offsets integer[];
begin
  if p_at is null then
    return '{}'::integer[];
  end if;
  select s.outcome, s.policy_version_id into v_outcome, v_id
  from public.policy_select_version('notification', null, null, p_at) as s;
  if v_outcome is distinct from 'selected' or v_id is null then
    return '{}'::integer[];
  end if;
  select v.parameters -> 'consultation_reminder_offsets_seconds' into v_value
  from public.policy_versions as v
  where v.id = v_id;
  if v_value is null or not public.policy_whole_number_set_valid(v_value, 60, 604800, 4) then
    return '{}'::integer[];
  end if;
  select array_agg((e #>> '{}')::numeric::integer order by (e #>> '{}')::numeric desc) into v_offsets
  from jsonb_array_elements(v_value) as e;
  return coalesce(v_offsets, '{}'::integer[]);
end;
$function$;

-- ---------------------------------------------------------------------------
-- Approval validation (latest 20261220110000): the P4 keys and two cross-field rules.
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
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.policy_whole_number_set_valid(jsonb, numeric, numeric, integer)
  from public, anon, authenticated, service_role;
revoke all on function public.scheduling_response_hours_valid(jsonb)
  from public, anon, authenticated, service_role;
revoke all on function public.scheduling_model_policy(uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.notification_reminder_offsets(timestamptz)
  from public, anon, authenticated, service_role;

comment on function public.policy_whole_number_set_valid(jsonb, numeric, numeric, integer) is
  'DEV-001 release 6 staging fixes (P4, internal): a JSON array of 1 to p_most distinct whole numbers within the bounds.';
comment on function public.scheduling_response_hours_valid(jsonb) is
  'DEV-001 release 6 staging fixes (P4, internal): a weekly response-hours schedule: an object with at least one of the keys mon..sun, each an ordered array of at most four non-overlapping ["HH:MM","HH:MM"] spans (start before end, end at most 24:00).';
comment on function public.scheduling_model_policy(uuid, timestamptz) is
  'DEV-001 release 6 staging fixes (P4, internal): the jurisdiction''s selected scheduling version, typed: every optional P4 key (null when unset; a present malformed key or a partial Model S group answers policy_incomplete) and the existing values the scheduling model reads, with model_s_enabled and fit_enabled.';
comment on function public.notification_reminder_offsets(timestamptz) is
  'DEV-001 release 6 staging fixes (P4, internal): the global notification version''s consultation_reminder_offsets_seconds, largest first, or an empty array when unset, unselected or malformed.';
comment on function public.policy_parameters_approvable(text, uuid, jsonb) is
  'MVP-001 S6 (PS-A3 section 3.4) and later: a version''s parameters match its policy type''s schema before approval; DEV-001 release 6 staging fixes: the scheduling branch also accepts the optional reservation, minimum response, booking horizon and (P4) buffer, grid, capture verification, response hours, Model S and attorney option-set keys, with pre_slot no longer than the minimum notice and the Model S group all or nothing; the notification branch the reminder offsets.';
