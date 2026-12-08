-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, the attorney's scheduling time zone shown to clients (the owner's direction of 2026-12-07, recorded on
-- DEC-20261207-DEV-001-PROGRAM-RELATIONS-AND-SCHEDULING-SYSTEM: show the attorney's scheduling time zone to clients;
-- the scheduling zone only, no private location; GMP v1.1 section 7.1, capability E, grant DEV-001). Before a Request
-- exists (the directory card, the public profile, its booking panel and the Review before a Referral) no public read
-- answered the attorney's zone, so a client's "(your time)" line could not show the attorney's corresponding time; the
-- Request and Consultation pages already read it through client_counterpart_time_zone (20261221020000). No value,
-- relation, column, constraint, index, policy, trigger, seed or default is added.
--
-- Anti-duplication: no relation or stored value is added. The zone is attorney_effective_zone(attorney) of
-- 20261221020000 (the stored attorney_time_zones zone, else the zone of the earliest active availability rule, else
-- null): the one effective-zone helper every display already uses (addendum section 5), read here, never copied or
-- derived again.
--
-- Privacy rationale (owner direction 2026-12-07): only the IANA name of the zone the attorney schedules in is exposed
-- (for example "America/Denver"), the minimum a client needs to see the attorney's local time of an appointment. No
-- address, city, coordinates, jurisdiction detail beyond what these reads already list, or any other location field is
-- read or answered. It is answered only by the two existing public reads, only for an attorney they already list (an
-- unlisted or unknown attorney answers no row, exactly as before), under their unchanged visibility gates and their
-- unchanged public read rate limit (public_read_admit, counted first); null when the attorney has no effective zone
-- (the page then shows the client's time alone).
--
-- Replaced (drop and create; a result column is added, so create or replace cannot change the result; each body copied
-- from its latest definition with only the marked lines added; signature, language, volatility, security mode,
-- search_path, owner and privileges unchanged, privileges restored exactly, comments restated with one sentence
-- appended):
-- 1. public.public_attorney_profile(p_attorney_id, p_jurisdiction_id) (latest 20261219020000): adds the last column
--    scheduling_timezone_name text, attorney_effective_zone of the listed attorney. Every other column, the order, the
--    listing and the rate limit are unchanged.
-- 2. public.public_directory_card_details(p_jurisdiction_id, p_attorney_ids) (latest 20261219020000): adds the last
--    column scheduling_timezone_name text for each listed attorney's row. Every other column, the bound, the order, the
--    listing and the rate limit are unchanged.
-- The functions that test a listing through public_attorney_profile (public_attorney_offers, public_attorney_reviews,
-- public_attorney_practice_areas, public_attorney_photo_digests, attorney_profile_photo_content and others) read only
-- whether a row exists, so their answers are unchanged.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop and create both functions again
-- without the column (their privileges and comments restored).

-- ---------------------------------------------------------------------------
-- 1. The public profile (latest 20261219020000).
-- ---------------------------------------------------------------------------

drop function public.public_attorney_profile(uuid, uuid);

create function public.public_attorney_profile(p_attorney_id uuid, p_jurisdiction_id uuid)
returns table(attorney_id uuid, display_name text, headline text, bio text, years_experience smallint, jurisdictions jsonb, practice_areas text[], available_now boolean, upcoming_windows jsonb, scheduling_timezone_name text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_profile public.attorney_profiles;
  v_listed jsonb;
  v_areas text[];
  v_windows jsonb := '[]'::jsonb;
begin
  perform public.public_read_admit('public_attorney_profile'); -- DEV-001 release 6 pass 18g
  if p_attorney_id is null then
    return;
  end if;
  select p.* into v_profile
  from public.attorney_profiles as p
  join public.users as u on u.id = p.user_id
  where p.id = p_attorney_id
    and p.profile_state = 'approved'
    and u.account_state = 'active'
    -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): listed only with a recorded second factor.
    and u.mfa_enrolled_at is not null
    -- DEV-001 release 6 (pass 18a, owner decision register row 38): listed only once the attorney has gone live.
    and public.attorney_marketplace_live(p.id);
  if not found or public.discovery_presentable_text(v_profile.display_name) is null then
    return;
  end if;
  select coalesce(
           jsonb_agg(jsonb_build_object('id', x.id, 'code', x.code, 'name', x.name)
                     order by x.name collate "C", x.code collate "C"),
           '[]'::jsonb)
  into v_listed
  from (
    select j.id, j.code, j.name
    from public.jurisdictions as j
    -- MVP-001 S11 (MB section 22): a jurisdiction on the waitlist is never listed.
    -- DEV-001 release 5: nor a restricted or suspended one.
    where not public.jurisdiction_marketplace_closed(j.id)
      and exists (
        select 1 from public.licenses as l
        where l.attorney_id = p_attorney_id and l.jurisdiction_id = j.id
      )
      and (public.eligibility_assessment(p_attorney_id, j.id, null, clock_timestamp()) ->> 'result')
          = 'eligible'
    order by j.name collate "C", j.code collate "C"
    limit 20
  ) as x;
  if jsonb_array_length(v_listed) = 0
     or (p_jurisdiction_id is not null
         and not exists (
           select 1 from jsonb_array_elements(v_listed) as e
           where e ->> 'id' = p_jurisdiction_id::text
         )) then
    return;
  end if;
  if p_jurisdiction_id is not null then
    v_areas := public.discovery_practice_area_names(p_attorney_id, p_jurisdiction_id);
    select coalesce(
             jsonb_agg(jsonb_build_object('starts_at', w.window_start, 'ends_at', w.window_end)
                       order by w.window_start),
             '[]'::jsonb)
    into v_windows
    from public.scheduling_offered_windows(p_attorney_id, p_jurisdiction_id, 5) as w;
  else
    select coalesce(array_agg(distinct n.name order by n.name), array[]::text[])
    into v_areas
    from jsonb_array_elements(v_listed) as e
    cross join lateral unnest(
      public.discovery_practice_area_names(p_attorney_id, (e ->> 'id')::uuid)
    ) as n(name);
  end if;
  return query select
    v_profile.id,
    v_profile.display_name,
    public.discovery_presentable_text(v_profile.headline),
    public.discovery_presentable_text(v_profile.bio),
    v_profile.years_experience,
    v_listed,
    v_areas,
    public.discovery_available_now(v_profile.id),
    v_windows,
    -- DEV-001 release 6 staging fixes (owner direction 2026-12-07): the attorney's scheduling zone name only.
    public.attorney_effective_zone(v_profile.id);
end;
$function$;

-- ---------------------------------------------------------------------------
-- 2. The directory card facts (latest 20261219020000).
-- ---------------------------------------------------------------------------

drop function public.public_directory_card_details(uuid, uuid[]);

create function public.public_directory_card_details(p_jurisdiction_id uuid, p_attorney_ids uuid[])
returns table(attorney_id uuid, next_window_start timestamp with time zone, offers jsonb, focus jsonb, scheduling_timezone_name text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_now timestamptz := clock_timestamp();
  v_platform jsonb;
  v_currency text;
begin
  perform public.public_read_admit('public_directory_card_details'); -- DEV-001 release 6 pass 18g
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
    ), '[]'::jsonb),
    -- DEV-001 release 6 (pass 17b2): the practice areas offered there (public_attorney_practice_areas' selection:
    -- current approved membership, eligible in that context, at most 50, by name) with the specializations held.
    coalesce((
      select jsonb_agg(
               jsonb_build_object('practice_area', z.name, 'specializations', to_jsonb(z.held))
               order by z.name collate "C", z.code collate "C")
      from (
        select pa.name, pa.code, public.practice_subcategories_held(m.id) as held
        from public.practice_area_authorisations as m
        join public.practice_areas as pa on pa.id = m.practice_area_id
        where m.attorney_id = a.id
          and m.jurisdiction_id = p_jurisdiction_id
          and public.practice_area_membership_current(a.id, p_jurisdiction_id, pa.id, v_now)
          and (public.eligibility_assessment(a.id, p_jurisdiction_id, pa.id, v_now) ->> 'result') = 'eligible'
        order by pa.name collate "C", pa.code collate "C"
        limit 50
      ) as z
    ), '[]'::jsonb),
    -- DEV-001 release 6 staging fixes (owner direction 2026-12-07): the attorney's scheduling zone name only.
    public.attorney_effective_zone(a.id)
  from unnest(p_attorney_ids) with ordinality as a(id, ordinal)
  where public.discovery_attorney_listed(a.id, p_jurisdiction_id)
  order by a.ordinal;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges (restored exactly) and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.public_attorney_profile(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.public_attorney_profile(uuid, uuid) to anon, authenticated;
revoke all on function public.public_directory_card_details(uuid, uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.public_directory_card_details(uuid, uuid[]) to anon, authenticated;

comment on function public.public_attorney_profile(uuid, uuid) is
  'MVP-001 S5 (public): one listed attorney''s allowlisted public profile with listed jurisdictions, practice areas, Available Now and up to 5 offered windows; an unlisted and an unknown id answer identically (no row). Persists nothing. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): only an attorney whose account has recorded a verified second factor (users.mfa_enrolled_at, written once) is listed or may be requested. DEV-001 release 6 (pass 18a, owner decision register row 38): only an attorney who has gone live (attorney_marketplace_listings live: the attorney''s own Go live once every requirement is met, until they pause it) is listed or may be requested; the listing is account and profile state, never the attorney''s session. DEV-001 release 6 pass 18g (owner decision #57): volatile, and counted first by the public read rate limit (public_read_admit; over the limit SQLSTATE PT429, HTTP 429). DEV-001 release 6 staging fixes (owner direction 2026-12-07): scheduling_timezone_name, the IANA name of the listed attorney''s scheduling zone (attorney_effective_zone; null when none) and no other location information.';
comment on function public.public_directory_card_details(uuid, uuid[]) is
  'DEV-001 (public): for 1 to 20 distinct attorneys listed in the jurisdiction, the first bookable start (DEV-001 release 6: of the shortest offer shown, on the 30-minute grid; null when none), the publicly visible offers and (DEV-001 release 6) the practice areas offered there with the specializations held (focus: [{practice_area, specializations}], by name); unknown and unlisted ids are omitted alike. Persists nothing. DEV-001 release 6 pass 18g (owner decision #57): volatile, and counted first by the public read rate limit (public_read_admit; over the limit SQLSTATE PT429, HTTP 429). DEV-001 release 6 staging fixes (owner direction 2026-12-07): scheduling_timezone_name, the IANA name of each listed attorney''s scheduling zone (attorney_effective_zone; null when none) and no other location information.';
