-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- public booking start times (release 6, pass 17b; the owner's directive of 2026-12-01: the profile's booking panel
-- offers the calendar, the date and the available times of the reference scheduling workflow; decision register row
-- 39: the exact selected date, time, duration, consultation type and applicable pricing stay consistent throughout
-- the booking journey, never silently substituted; and "distinguish public listing eligibility from actual
-- consultation booking readiness").
--
-- Until now the public side had no start times: the profile showed at most five offered windows, the directory card's
-- "Next opening" was the first offered window's start (now plus the minimum notice, off the 30-minute grid, so not a
-- time a client can book: hosted E2E r119 D4), and the client's Review offered at most 20 start times of
-- request_slot_starts for a Referral (so later days could not be booked: hosted E2E r119 D1). From now on anyone can
-- read the bookable start times of one listed attorney's offer (length and type) over a bounded range, computed by
-- exactly the rules request_slot_starts applies (the same windows, grid, containment and horizon, only without its
-- bound of 20 windows and 20 starts), and the directory card's next opening is the first bookable start.
--
-- Added:
-- - public.booking_slot_starts(p_attorney, p_jurisdiction, p_duration_minutes, p_from, p_to, p_limit) (internal:
--   security invoker, stable, jit off, the pinned search_path pg_catalog, pg_temp; no API-role privilege): the
--   half-hour grid starts request_slot_starts generates (20261127220000, as replaced forward by 20261210040000), with
--   the start in [p_from, p_to), earliest first, at most p_limit (1..1000). The candidates are the starts on the UTC
--   half-hour grid (epoch seconds a multiple of 1800, from the first such instant at or after each window's start)
--   across the windows of scheduling_offered_windows (the 14-day discovery horizon from now plus the jurisdiction
--   scheduling policy's minimum notice, minus Blackouts, active Holds and confirmed Bookings), each start kept only
--   when its whole slot fits that window (start + duration <= window end) and one window of
--   scheduling_expand_availability contains the whole slot (the request creation's own slot check,
--   scheduling_slot_problem, tests it so; the dates expanded are those request_slot_starts expands). The same body
--   as request_slot_starts' slot query with two differences only: the windows read are not bounded to 20 (the bound
--   is 1000, larger than any 14-day horizon holds), and the starts are bounded by the range and p_limit instead of
--   20. Malformed arguments answer no row.
-- - public.booking_first_start(p_attorney, p_jurisdiction, p_platform, p_currency, p_now) (internal, as above): the
--   first bookable start (booking_slot_starts over the whole horizon) for the shortest length among the attorney's
--   offers that public_directory_card_details shows in the jurisdiction (the same filter: the jurisdiction's fee
--   currency, a modality and duration the platform permits, priced there at the listed price); a shorter slot fits
--   wherever a longer one does, so it is the earliest start of any shown offer. Null when there is none.
-- - public.public_attorney_booking_starts(p_attorney_id, p_jurisdiction_id, p_modality, p_duration_minutes, p_from,
--   p_to) (EXECUTE for anon and authenticated; security definer, stable, jit off, the pinned search_path): for an
--   attorney listed in the jurisdiction now (discovery_attorney_listed: an approved profile of an active User,
--   licensed there, a presentable name, eligible there now, the jurisdiction not on the waitlist, restricted or
--   suspended) and an offer priced there now (pricing_quote answers priced, as request_slot_starts and request_options
--   require), the bookable starts and ends booking_slot_starts answers for the range [p_from, p_to), which must be
--   non-empty and at most 32 days long (a calendar month in any time zone), at most 1000 rows. Anything else (a null
--   or malformed argument, an unlisted or unknown attorney, a jurisdiction the attorney is not listed in, a closed
--   jurisdiction, an offer not priced) answers no row, alike. It answers instants only: no personal data, no policy
--   value, no price. It holds nothing and persists nothing: the Hold is still taken only by request_create, which
--   decides bookability again on locked rows (scheduling_evaluate_bookability, scheduling_acquire_hold).
-- - public.public_directory_card_ratings(p_jurisdiction_id, p_attorney_ids) (EXECUTE for anon and authenticated;
--   security definer, stable, the pinned search_path): for 1 to 20 distinct, non-null attorney ids, one row per
--   attorney listed in the jurisdiction now (discovery_attorney_listed) that has at least one published review, in
--   the order given, with the count and the average (two decimals) of all its published reviews, computed now exactly
--   as public_attorney_reviews computes them (20261127040000). Unknown, unlisted and unreviewed ids are omitted alike;
--   anything else answers no row. Persists nothing. For the directory card's rating, shown only where published
--   reviews exist.
-- - public.client_referral_booking(p_referral_id) (EXECUTE for authenticated only; security definer, stable, the
--   pinned search_path): for one of the caller's own Referrals (request_client_referral, the authorization of
--   client_request_review and request_slot_starts: an active User's own client profile and Intake), its attorney and
--   jurisdiction ids, its request path and whether a Request can be made from it now; another client's Referral, an
--   unknown id and a null id answer no row alike. For the client's Review of exactly the selection made on the
--   attorney's public profile, which reads that attorney's public profile, offers and booking start times with them
--   (each public already) and re-validates the chosen start there. Persists nothing.
--
-- Replaced forward (signature, language, volatility, security mode, search_path, owner, privileges kept; each body
-- copied byte-for-byte from its latest definition with only the marked DEV-001 release 6 lines changed):
-- - scheduling_offered_windows (20261121020000): the bound of p_limit becomes 1..1000 (was 1..20); every existing
--   caller passes 1, 5 or 20, so its answer is unchanged. The comment is restated with the bound.
-- - public_directory_card_details (20261204010000): next_window_start is the first bookable start
--   (booking_first_start) instead of the first offered window's start; the offers, the order and every other value
--   are unchanged. The comment is restated.
-- Unchanged on purpose: request_slot_starts, request_options, request_quote_preview, request_create (the request
-- creation's rules), public_attorney_profile (its upcoming windows) and every other function.
--
-- No relation, column, constraint, index, trigger, policy, type, policy type, capability code, seed or default is
-- added or changed, and no other function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies and comments
-- of scheduling_offered_windows and public_directory_card_details and drop the five functions added here; it writes
-- nothing.

-- ---------------------------------------------------------------------------
-- The offered windows (20261121020000): the bound of p_limit.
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
  v_to := v_now + interval '14 days';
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
-- The bookable starts (internal): request_slot_starts' slot query over a range.
-- ---------------------------------------------------------------------------

create function public.booking_slot_starts(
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
  v_to := v_now + interval '14 days';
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

-- The first bookable start of the attorney's shortest offer the directory card shows (internal).
create function public.booking_first_start(
  p_attorney uuid,
  p_jurisdiction uuid,
  p_platform jsonb,
  p_currency text,
  p_now timestamptz
)
returns timestamptz
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
set jit = off
as $function$
  select (
    select s.slot_start
    from public.booking_slot_starts(p_attorney, p_jurisdiction, m.duration_minutes, '-infinity', 'infinity', 1) as s
    order by s.slot_start
    limit 1
  )
  from (
    select min(o.duration_minutes) as duration_minutes
    from public.pricing_attorney_offers(p_attorney) as o
    cross join lateral public.pricing_quote(
      p_attorney, p_jurisdiction, o.modality, o.duration_minutes, p_now
    ) as q
    where p_attorney is not null
      and p_jurisdiction is not null
      and p_platform is not null
      and p_currency is not null
      and o.currency_code = p_currency
      and (p_platform -> 'permitted_modalities') ? o.modality
      and (p_platform -> 'permitted_durations_minutes') @> to_jsonb(o.duration_minutes)
      and q.outcome = 'priced'
      and q.currency_code = o.currency_code
      and q.attorney_listed_price_minor = o.listed_price_minor
  ) as m
  where m.duration_minutes is not null;
$function$;

-- ---------------------------------------------------------------------------
-- The public booking start times (EXECUTE for anon and authenticated).
-- ---------------------------------------------------------------------------

create function public.public_attorney_booking_starts(
  p_attorney_id uuid,
  p_jurisdiction_id uuid,
  p_modality text,
  p_duration_minutes integer,
  p_from timestamptz,
  p_to timestamptz
)
returns table (slot_start timestamptz, slot_end timestamptz)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
set jit = off
as $function$
#variable_conflict use_column
begin
  if p_attorney_id is null
     or p_jurisdiction_id is null
     or p_modality is null
     or p_modality collate "C" !~ '^[a-z][a-z0-9_]{1,31}$'
     or p_duration_minutes is null
     or p_duration_minutes not between 1 and 1440
     or p_from is null
     or p_to is null
     or not isfinite(p_from)
     or not isfinite(p_to)
     or p_from >= p_to
     or p_to - p_from > interval '32 days' then
    return;
  end if;
  -- Listed in the jurisdiction now (closed jurisdictions, ineligible and unlisted attorneys list nobody).
  if not public.discovery_attorney_listed(p_attorney_id, p_jurisdiction_id) then
    return;
  end if;
  -- The offer is priced there now, as request_slot_starts and request_options require.
  if (
    select q.outcome
    from public.pricing_quote(
      p_attorney_id, p_jurisdiction_id, p_modality, p_duration_minutes, clock_timestamp()
    ) as q
  ) is distinct from 'priced' then
    return;
  end if;
  return query
  select s.slot_start, s.slot_end
  from public.booking_slot_starts(p_attorney_id, p_jurisdiction_id, p_duration_minutes, p_from, p_to, 1000) as s
  order by s.slot_start;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The directory card's rating (EXECUTE for anon and authenticated).
-- ---------------------------------------------------------------------------

create function public.public_directory_card_ratings(p_jurisdiction_id uuid, p_attorney_ids uuid[])
returns table (attorney_id uuid, review_count integer, average_rating numeric)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
begin
  if p_jurisdiction_id is null
     or p_attorney_ids is null
     or cardinality(p_attorney_ids) not between 1 and 20
     or array_position(p_attorney_ids, null) is not null
     or (select count(distinct x) from unnest(p_attorney_ids) as x) <> cardinality(p_attorney_ids) then
    return;
  end if;
  return query
  select a.id, r.review_count, r.average_rating
  from unnest(p_attorney_ids) with ordinality as a(id, ordinal)
  cross join lateral (
    select count(*)::integer as review_count, round(avg(v.rating), 2) as average_rating
    from public.reviews as v
    join public.consultations as c on c.id = v.consultation_id
    where c.attorney_id = a.id
      and v.state = 'published'
  ) as r
  where r.review_count > 0
    and public.discovery_attorney_listed(a.id, p_jurisdiction_id)
  order by a.ordinal;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The client's own Referral's attorney and jurisdiction (EXECUTE for authenticated only).
-- ---------------------------------------------------------------------------

create function public.client_referral_booking(p_referral_id uuid)
returns table (
  referral_id uuid,
  attorney_id uuid,
  jurisdiction_id uuid,
  request_path text,
  requestable boolean
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select f.referral_id, f.attorney_id, f.jurisdiction_id, f.request_path, f.requestable
  from public.request_client_referral(p_referral_id) as f;
$function$;

-- ---------------------------------------------------------------------------
-- The card facts (20261204010000): the next opening is the first bookable start.
-- ---------------------------------------------------------------------------

create or replace function public.public_directory_card_details(p_jurisdiction_id uuid, p_attorney_ids uuid[])
returns table (attorney_id uuid, next_window_start timestamptz, offers jsonb)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_now timestamptz := clock_timestamp();
  v_platform jsonb;
  v_currency text;
begin
  if p_jurisdiction_id is null
     or p_attorney_ids is null
     or cardinality(p_attorney_ids) not between 1 and 20
     or array_position(p_attorney_ids, null) is not null
     or (select count(distinct x) from unnest(p_attorney_ids) as x) <> cardinality(p_attorney_ids) then
    return;
  end if;
  select x.parameters into v_platform
  from public.pricing_platform_policy(v_now) as x
  where x.outcome = 'selected';
  select f.parameters ->> 'currency_code' into v_currency
  from public.pricing_fee_policy(p_jurisdiction_id, v_now) as f
  where f.outcome = 'selected';
  return query
  select
    a.id,
    -- DEV-001 release 6: the first bookable start of the shortest offer shown (not the first window's start).
    public.booking_first_start(a.id, p_jurisdiction_id, v_platform, v_currency, v_now),
    coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'modality', o.modality,
                 'duration_minutes', o.duration_minutes,
                 'listed_price_minor', o.listed_price_minor,
                 'currency_code', o.currency_code
               )
               order by o.modality, o.duration_minutes)
      from (
        select o.modality, o.duration_minutes, o.listed_price_minor, o.currency_code
        from public.pricing_attorney_offers(a.id) as o
        cross join lateral public.pricing_quote(
          a.id, p_jurisdiction_id, o.modality, o.duration_minutes, v_now
        ) as q
        where v_platform is not null
          and v_currency is not null
          and o.currency_code = v_currency
          and (v_platform -> 'permitted_modalities') ? o.modality
          and (v_platform -> 'permitted_durations_minutes') @> to_jsonb(o.duration_minutes)
          and q.outcome = 'priced'
          and q.currency_code = o.currency_code
          and q.attorney_listed_price_minor = o.listed_price_minor
        order by o.modality, o.duration_minutes
        limit 100
      ) as o
    ), '[]'::jsonb)
  from unnest(p_attorney_ids) with ordinality as a(id, ordinal)
  where public.discovery_attorney_listed(a.id, p_jurisdiction_id)
  order by a.ordinal;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Function privileges.
-- ---------------------------------------------------------------------------

revoke all on function public.booking_slot_starts(uuid, uuid, integer, timestamptz, timestamptz, integer)
  from public, anon, authenticated, service_role;
revoke all on function public.booking_first_start(uuid, uuid, jsonb, text, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.public_attorney_booking_starts(uuid, uuid, text, integer, timestamptz, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.public_attorney_booking_starts(uuid, uuid, text, integer, timestamptz, timestamptz)
  to anon, authenticated;
revoke all on function public.public_directory_card_ratings(uuid, uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.public_directory_card_ratings(uuid, uuid[]) to anon, authenticated;
revoke all on function public.client_referral_booking(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.client_referral_booking(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Comments.
-- ---------------------------------------------------------------------------

comment on function public.scheduling_offered_windows(uuid, uuid, integer) is
  'MVP-001 S5 (internal): derived offered windows in the 14-day discovery horizon: availability from now plus the jurisdiction''s minimum notice, minus Blackouts, active Holds and confirmed Bookings; none without a complete scheduling policy. DEV-001 release 6: at most p_limit (1 to 1000) windows, earliest first.';
comment on function public.booking_slot_starts(uuid, uuid, integer, timestamptz, timestamptz, integer) is
  'DEV-001 release 6 (internal): the half-hour UTC grid starts request_slot_starts generates for an attorney, a jurisdiction and a duration (the offered windows of the 14-day horizon, the whole slot inside one offered window and one availability window), without its bound of 20, with the start in [p_from, p_to), earliest first, at most p_limit (1 to 1000). Persists nothing.';
comment on function public.booking_first_start(uuid, uuid, jsonb, text, timestamptz) is
  'DEV-001 release 6 (internal): the first bookable start (booking_slot_starts) for the shortest length among the attorney''s offers the directory card shows in the jurisdiction, or null. Persists nothing.';
comment on function public.public_attorney_booking_starts(uuid, uuid, text, integer, timestamptz, timestamptz) is
  'DEV-001 release 6 (public): the bookable start and end times of one offer (modality and duration, priced there now) of an attorney listed in the jurisdiction now, with the start in [p_from, p_to) (at most 32 days), at most 1000, computed by request_slot_starts'' rules without its bound of 20; anything else answers no row. Instants only. Holds and persists nothing.';
comment on function public.public_directory_card_ratings(uuid, uuid[]) is
  'DEV-001 release 6 (public): for 1 to 20 distinct attorneys listed in the jurisdiction with at least one published review, the count and average (two decimals) of their published reviews, as public_attorney_reviews computes them; unknown, unlisted and unreviewed ids are omitted alike. Persists nothing.';
comment on function public.client_referral_booking(uuid) is
  'DEV-001 release 6: for one of the caller''s own Referrals, its attorney and jurisdiction ids, its request path and whether a Request can be made from it now (request_client_referral); another client''s, an unknown and a null id answer no row alike. Persists nothing.';
comment on function public.public_directory_card_details(uuid, uuid[]) is
  'DEV-001 (public): for 1 to 20 distinct attorneys listed in the jurisdiction, the first bookable start (DEV-001 release 6: of the shortest offer shown, on the 30-minute grid; null when none) and the publicly visible offers; unknown and unlisted ids are omitted alike. Persists nothing.';
