-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): directory
-- refinements (pass 6, PASS6-SPEC §2.4 with the integrator's decisions J-3 and J-4).
--
-- The directory's objective filters gain the client's offer refinements: an offered type (modality), an offered length
-- (duration) and a listed-price ceiling, each matched against the attorney's own current public offers under the
-- exact visibility rule of public_attorney_offers (20261122040000): an offer in the jurisdiction fee policy's
-- currency, for a modality and duration the platform policy permits, that pricing_quote prices at its listed price.
-- A refinement only narrows: the presented order stays display_name_then_id among the survivors, there is no sort or
-- ranking input, and a malformed refinement, a modality or duration the platform does not permit, or a missing
-- platform or fee policy presents nobody (never a broader list). The client's refinements are recorded on each
-- presentation row of a Referral with what remained after each, and the narrowing actor is then client. Minimum
-- experience and attorney-name search are not implemented (J-3: experience is self-reported, not derived from
-- verified licence data; name search is deferred), so no parameter carries them.
--
-- Added (internal: security invoker, pinned search_path, no API-role privilege):
-- - discovery_offer_passes: whether the attorney has a publicly visible offer matching the given refinements;
-- - discovery_attorney_listed: whether the attorney is listed in the jurisdiction now (the candidate, eligibility,
--   presentable-name and waitlist rules of discovery_presented_set);
-- - discovery_presented_set_filtered: the body of discovery_presented_set (20261203030000) copied exactly, with the
--   refinement checks, a passes_offer flag and the offer filter in the ordered set.
--
-- Added (public reads: security definer, stable, pinned search_path; EXECUTE for anon and authenticated):
-- - public_attorney_directory_filtered: the body of public_attorney_directory (20261121020000) over the filtered
--   set, with exactly its nine result columns;
-- - public_discovery_offer_options: for a listed jurisdiction with both policies selected, the fee currency, the
--   permitted modalities and the permitted durations (the menus' choices; configuration, not policy written here);
-- - public_directory_card_details: for 1 to 20 distinct attorney ids, each attorney listed in the jurisdiction with
--   the start of the first offered window and the publicly visible offers (the profile's own public facts).
--
-- Added (EXECUTE for authenticated only): referral_create_filtered: the body of referral_create (20261121030000)
-- copied exactly, with the refinement checks (malformed: invalid; policy-dependent: not_available, as an inactive
-- practice area is), the filtered presented set, and, only when a refinement is given, the counts and context
-- extended with the offer count, the client's refinements and remaining_after.offer, and the client as the
-- narrowing actor. Without a refinement the presentation rows and their contexts are exactly the S5 shape.
--
-- Replaced forward as exact wrappers with null refinements (signature, language, volatility, security mode,
-- search_path, lock_timeout, owner, privileges and comment kept), so each keeps one body and answers as before:
-- discovery_presented_set (20261203030000), public_attorney_directory (20261121020000) and referral_create
-- (20261121030000).
--
-- No relation, column, constraint, policy, trigger, capability or seed is added or changed. Rollback: forward-only;
-- a separately authorized corrective migration may restore the three earlier bodies and drop the seven added
-- functions; this migration, every earlier migration and the migration history stay byte-identical.

-- ---------------------------------------------------------------------------
-- Internal helpers.
-- ---------------------------------------------------------------------------

-- Whether the attorney has a current offer that public_attorney_offers would show for the jurisdiction (the fee
-- policy's currency, a permitted modality and duration, priced at its listed price) and that matches each given
-- refinement (modality, duration, a listed price at or below the ceiling).
create function public.discovery_offer_passes(
  p_attorney uuid,
  p_jurisdiction uuid,
  p_currency text,
  p_platform jsonb,
  p_modality text,
  p_duration integer,
  p_max_price bigint,
  p_now timestamptz
)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select exists (
    select 1
    from (
      select o.modality, o.duration_minutes, o.listed_price_minor, o.currency_code
      from public.pricing_attorney_offers(p_attorney) as o
      where o.currency_code = p_currency
        and (p_platform -> 'permitted_modalities') ? o.modality
        and (p_platform -> 'permitted_durations_minutes') @> to_jsonb(o.duration_minutes)
        and (p_modality is null or o.modality = p_modality)
        and (p_duration is null or o.duration_minutes = p_duration)
        and (p_max_price is null or o.listed_price_minor <= p_max_price)
    ) as o
    cross join lateral public.pricing_quote(
      p_attorney, p_jurisdiction, o.modality, o.duration_minutes, p_now
    ) as q
    where q.outcome = 'priced'
      and q.currency_code = o.currency_code
      and q.attorney_listed_price_minor = o.listed_price_minor
  );
$function$;

-- Whether the attorney is listed in the jurisdiction now: the jurisdiction is not on the waitlist, and the attorney
-- is among the first 500 candidates by profile id (approved profile, active User, a licence row there) with a
-- presentable display name and an eligible engine result (discovery_presented_set's own rules).
create function public.discovery_attorney_listed(p_attorney uuid, p_jurisdiction uuid)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select p_attorney is not null
    and p_jurisdiction is not null
    and not exists (
      select 1 from public.jurisdictions as w
      where w.id = p_jurisdiction and w.lifecycle_state = 'waitlist'
    )
    and exists (
      select 1
      from (
        select p.id, p.display_name
        from public.attorney_profiles as p
        join public.users as u on u.id = p.user_id
        where p.profile_state = 'approved'
          and u.account_state = 'active'
          and exists (
            select 1 from public.licenses as l
            where l.attorney_id = p.id and l.jurisdiction_id = p_jurisdiction
          )
        order by p.id
        limit 500
      ) as c
      where c.id = p_attorney
        and public.discovery_presentable_text(c.display_name) is not null
        and (public.eligibility_assessment(c.id, p_jurisdiction, null, clock_timestamp()) ->> 'result')
            = 'eligible'
    );
$function$;

-- The presented set with the client's offer refinements (discovery_presented_set's body, 20261203030000, with the
-- marked DEV-001 pass 6 additions).
create function public.discovery_presented_set_filtered(
  p_jurisdiction uuid,
  p_practice_area uuid,
  p_availability text,
  p_referral uuid,
  p_modality text,
  p_duration_minutes integer,
  p_max_listed_price_minor bigint
)
returns table (
  attorney_id uuid,
  display_name text,
  headline text,
  years_experience smallint,
  presentable boolean,
  passes_practice_area boolean,
  available_now boolean,
  has_scheduled_availability boolean,
  passes_availability boolean,
  passes_offer boolean,
  display_position integer
)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_now timestamptz := clock_timestamp();
  -- DEV-001 pass 6: the client's offer refinements and the policies they are read against.
  v_refined boolean := num_nonnulls(p_modality, p_duration_minutes, p_max_listed_price_minor) > 0;
  v_platform jsonb;
  v_currency text;
begin
  -- DEV-001 pass 6: a malformed refinement presents nobody.
  if (p_modality is not null and p_modality collate "C" !~ '^[a-z][a-z0-9_]{1,31}$')
     or (p_duration_minutes is not null and p_duration_minutes not between 1 and 1440)
     or (p_max_listed_price_minor is not null
         and p_max_listed_price_minor not between 1 and 1000000000000) then
    return;
  end if;
  -- DEV-001 pass 6: a refinement is read against the selected platform and jurisdiction fee policies; without
  -- both, or for a modality or duration the platform does not permit, nobody is presented (never broadened).
  if v_refined then
    select x.parameters into v_platform
    from public.pricing_platform_policy(v_now) as x
    where x.outcome = 'selected';
    select f.parameters ->> 'currency_code' into v_currency
    from public.pricing_fee_policy(p_jurisdiction, v_now) as f
    where f.outcome = 'selected';
    if v_platform is null
       or v_currency is null
       or (p_modality is not null and not ((v_platform -> 'permitted_modalities') ? p_modality))
       or (p_duration_minutes is not null
           and not ((v_platform -> 'permitted_durations_minutes') @> to_jsonb(p_duration_minutes))) then
      return;
    end if;
  end if;
  -- MVP-001 S11 (MB section 22): a jurisdiction on the waitlist presents nobody.
  if p_jurisdiction is null
     or exists (
       select 1 from public.jurisdictions as w
       where w.id = p_jurisdiction and w.lifecycle_state = 'waitlist'
     )
     or p_availability is null
     or p_availability not in ('any', 'instant', 'scheduled')
     or (p_practice_area is not null
         and not exists (
           select 1 from public.practice_areas as a where a.id = p_practice_area and a.active
         )) then
    return;
  end if;
  return query
  with candidates as (
    select p.id, p.display_name, p.headline, p.years_experience
    from public.attorney_profiles as p
    join public.users as u on u.id = p.user_id
    where p.profile_state = 'approved'
      and u.account_state = 'active'
      and exists (
        select 1 from public.licenses as l
        where l.attorney_id = p.id and l.jurisdiction_id = p_jurisdiction
      )
    order by p.id
    limit 500
  ),
  eligible as (
    select c.*
    from candidates as c
    where case
      when p_referral is null then
        (public.eligibility_assessment(c.id, p_jurisdiction, null, v_now) ->> 'result') = 'eligible'
      else exists (
        select 1 from public.referral_eligible_pool_entries as e
        where e.referral_id = p_referral and e.attorney_id = c.id
      )
    end
  ),
  flagged as (
    select
      e.id,
      e.display_name,
      e.headline,
      e.years_experience,
      public.discovery_presentable_text(e.display_name) is not null as presentable,
      (p_practice_area is null
       or (public.practice_area_membership_current(e.id, p_jurisdiction, p_practice_area, v_now)
           and (public.eligibility_assessment(e.id, p_jurisdiction, p_practice_area, v_now) ->> 'result')
               = 'eligible')) as passes_practice_area,
      public.discovery_available_now(e.id) as available_now,
      exists (select 1 from public.scheduling_offered_windows(e.id, p_jurisdiction, 1)) as has_scheduled,
      (not v_refined
       or public.discovery_offer_passes(
            e.id, p_jurisdiction, v_currency, v_platform,
            p_modality, p_duration_minutes, p_max_listed_price_minor, v_now
          )) as passes_offer
    from eligible as e
  ),
  judged as (
    select
      f.*,
      (p_availability = 'any'
       or (p_availability = 'instant' and f.available_now)
       or (p_availability = 'scheduled' and f.has_scheduled)) as passes_availability
    from flagged as f
  ),
  ordered as (
    select
      j.id,
      row_number() over (
        order by lower(j.display_name) collate "C", j.display_name collate "C", j.id
      )::integer as position
    from judged as j
    where j.presentable and j.passes_practice_area and j.passes_availability and j.passes_offer
  )
  select
    j.id,
    j.display_name,
    j.headline,
    j.years_experience,
    j.presentable,
    j.passes_practice_area,
    j.available_now,
    j.has_scheduled,
    j.passes_availability,
    j.passes_offer,
    o.position
  from judged as j
  left join ordered as o on o.id = j.id
  order by o.position nulls last, j.id;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The presented set and the directory (replaced forward as exact wrappers).
-- ---------------------------------------------------------------------------

create or replace function public.discovery_presented_set(
  p_jurisdiction uuid,
  p_practice_area uuid,
  p_availability text,
  p_referral uuid
)
returns table (
  attorney_id uuid,
  display_name text,
  headline text,
  years_experience smallint,
  presentable boolean,
  passes_practice_area boolean,
  available_now boolean,
  has_scheduled_availability boolean,
  passes_availability boolean,
  display_position integer
)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
begin
  return query
  select
    s.attorney_id,
    s.display_name,
    s.headline,
    s.years_experience,
    s.presentable,
    s.passes_practice_area,
    s.available_now,
    s.has_scheduled_availability,
    s.passes_availability,
    s.display_position
  from public.discovery_presented_set_filtered(
    p_jurisdiction, p_practice_area, p_availability, p_referral, null, null, null
  ) as s
  order by s.display_position nulls last, s.attorney_id;
end;
$function$;

-- One page of the directory with the client's offer refinements (public_attorney_directory's body,
-- 20261121020000, over the filtered set).
create function public.public_attorney_directory_filtered(
  p_jurisdiction_id uuid,
  p_practice_area_id uuid,
  p_availability text,
  p_page integer,
  p_modality text,
  p_duration_minutes integer,
  p_max_listed_price_minor bigint
)
returns table (
  display_position integer,
  attorney_id uuid,
  display_name text,
  headline text,
  years_experience smallint,
  practice_areas text[],
  available_now boolean,
  has_scheduled_availability boolean,
  more_after boolean
)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
begin
  if p_page is null or p_page not between 1 and 25 then
    return;
  end if;
  return query
  with listed as (
    select s.*
    from public.discovery_presented_set_filtered(
      p_jurisdiction_id, p_practice_area_id, p_availability, null,
      p_modality, p_duration_minutes, p_max_listed_price_minor
    ) as s
    where s.display_position is not null
  ),
  shown as (
    select l.*
    from listed as l
    where l.display_position > (p_page - 1) * 20
      and l.display_position <= p_page * 20
  )
  select
    s.display_position,
    s.attorney_id,
    s.display_name,
    public.discovery_presentable_text(s.headline),
    s.years_experience,
    public.discovery_practice_area_names(s.attorney_id, p_jurisdiction_id),
    s.available_now,
    s.has_scheduled_availability,
    exists (select 1 from listed as m where m.display_position > p_page * 20)
  from shown as s
  order by s.display_position;
end;
$function$;

create or replace function public.public_attorney_directory(
  p_jurisdiction_id uuid,
  p_practice_area_id uuid,
  p_availability text,
  p_page integer
)
returns table (
  display_position integer,
  attorney_id uuid,
  display_name text,
  headline text,
  years_experience smallint,
  practice_areas text[],
  available_now boolean,
  has_scheduled_availability boolean,
  more_after boolean
)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
begin
  return query
  select
    d.display_position,
    d.attorney_id,
    d.display_name,
    d.headline,
    d.years_experience,
    d.practice_areas,
    d.available_now,
    d.has_scheduled_availability,
    d.more_after
  from public.public_attorney_directory_filtered(
    p_jurisdiction_id, p_practice_area_id, p_availability, p_page, null, null, null
  ) as d
  order by d.display_position;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The menus' choices and the cards' offers (public reads).
-- ---------------------------------------------------------------------------

-- For a listed jurisdiction whose platform and fee policies are both selected: ('currency', <fee currency>), then
-- ('modality', <code>) for each permitted modality (by code), then ('duration', <minutes>) for each permitted
-- duration (ascending). Anything else answers no row.
create function public.public_discovery_offer_options(p_jurisdiction_id uuid)
returns table (option_kind text, value text)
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
  if p_jurisdiction_id is null or not public.discovery_jurisdiction_listed(p_jurisdiction_id) then
    return;
  end if;
  select x.parameters into v_platform
  from public.pricing_platform_policy(v_now) as x
  where x.outcome = 'selected';
  select f.parameters ->> 'currency_code' into v_currency
  from public.pricing_fee_policy(p_jurisdiction_id, v_now) as f
  where f.outcome = 'selected';
  if v_platform is null or v_currency is null then
    return;
  end if;
  return query select 'currency'::text, v_currency;
  return query
  select 'modality'::text, m.value
  from jsonb_array_elements_text(v_platform -> 'permitted_modalities') as m(value)
  order by m.value collate "C";
  return query
  select 'duration'::text, d.value::text
  from (
    select (x.value)::integer as value
    from jsonb_array_elements_text(v_platform -> 'permitted_durations_minutes') as x(value)
  ) as d
  order by d.value;
end;
$function$;

-- For 1 to 20 distinct, non-null attorney ids and a jurisdiction: one row per attorney listed there now, in the
-- order given, with the start of the first offered window in the discovery horizon (the profile's first
-- upcoming window) and the offers public_attorney_offers shows there (modality, duration, listed price, currency;
-- by modality then duration; at most 100). Unknown and unlisted ids are omitted alike; anything else answers no
-- row.
create function public.public_directory_card_details(p_jurisdiction_id uuid, p_attorney_ids uuid[])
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
    (select w.window_start
     from public.scheduling_offered_windows(a.id, p_jurisdiction_id, 1) as w
     order by w.window_start
     limit 1),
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
-- Referral creation with the client's refinements (EXECUTE for authenticated only).
-- ---------------------------------------------------------------------------

-- referral_create's body (20261121030000) with the marked DEV-001 pass 6 changes.
create function public.referral_create_filtered(
  p_intake_id uuid,
  p_attorney_id uuid,
  p_jurisdiction_id uuid,
  p_practice_area_id uuid,
  p_path text,
  p_availability_filter text,
  p_page integer,
  p_modality text,
  p_duration_minutes integer,
  p_max_listed_price_minor bigint
)
returns table (outcome text, referral_id uuid)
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
  v_state text;
  v_attempts integer;
  v_ordinal integer;
  v_now timestamptz;
  v_referral uuid;
  v_candidate uuid;
  v_evaluation uuid;
  v_result text;
  v_evaluated integer := 0;
  v_pool integer := 0;
  v_pool_evaluation uuid;
  v_set jsonb;
  v_counts jsonb;
  v_client_context jsonb;
  v_platform_context jsonb;
  v_actor text;
  v_presented integer;
  v_selected_evaluation uuid;
  v_bookability_result text;
  v_bookability uuid;
  v_policy_references jsonb;
  -- DEV-001 pass 6: the client's offer refinements and the policies they are read against.
  v_refined boolean := num_nonnulls(p_modality, p_duration_minutes, p_max_listed_price_minor) > 0;
  v_platform jsonb;
  v_currency text;
begin
  if p_intake_id is null
     or p_attorney_id is null
     or p_jurisdiction_id is null
     or p_path is null
     or p_path not in ('instant', 'scheduled')
     or p_availability_filter is null
     or p_availability_filter not in ('any', 'instant', 'scheduled')
     or p_page is null
     or p_page not between 1 and 25
     or (p_modality is not null and p_modality collate "C" !~ '^[a-z][a-z0-9_]{1,31}$')
     or (p_duration_minutes is not null and p_duration_minutes not between 1 and 1440)
     or (p_max_listed_price_minor is not null
         and p_max_listed_price_minor not between 1 and 1000000000000) then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  select l.user_id, l.client_id into v_user, v_client from public.lock_current_client() as l;
  if v_client is null then
    return query select 'not_found'::text, null::uuid;
    return;
  end if;
  perform 1
  from public.intakes as i
  where i.id = p_intake_id
    and i.client_id = v_client
  for update;
  if not found then
    return query select 'not_found'::text, null::uuid;
    return;
  end if;
  v_state := public.intake_expire_if_due(p_intake_id);
  if v_state is null or v_state not in ('submitted', 'active') then
    return query select 'intake_not_ready'::text, null::uuid;
    return;
  end if;
  select count(*)::integer, coalesce(max(r.attempt_ordinal), 0)
  into v_attempts, v_ordinal
  from public.referrals as r
  where r.intake_id = p_intake_id;
  if v_attempts >= 50 then
    return query select 'rate_limited'::text, null::uuid;
    return;
  end if;
  if not exists (select 1 from public.jurisdictions as j where j.id = p_jurisdiction_id)
     or (p_practice_area_id is not null
         and not exists (
           select 1 from public.practice_areas as a where a.id = p_practice_area_id and a.active
         ))
     or exists (
       select 1 from public.attorney_profiles as p
       where p.id = p_attorney_id and p.user_id = v_user
     ) then
    return query select 'not_available'::text, null::uuid;
    return;
  end if;
  -- DEV-001 pass 6: a refinement needs the selected platform and jurisdiction fee policies and a permitted modality
  -- and duration, as an inactive practice area does.
  if v_refined then
    select x.parameters into v_platform
    from public.pricing_platform_policy(clock_timestamp()) as x
    where x.outcome = 'selected';
    select f.parameters ->> 'currency_code' into v_currency
    from public.pricing_fee_policy(p_jurisdiction_id, clock_timestamp()) as f
    where f.outcome = 'selected';
    if v_platform is null
       or v_currency is null
       or (p_modality is not null and not ((v_platform -> 'permitted_modalities') ? p_modality))
       or (p_duration_minutes is not null
           and not ((v_platform -> 'permitted_durations_minutes') @> to_jsonb(p_duration_minutes))) then
      return query select 'not_available'::text, null::uuid;
      return;
    end if;
  end if;
  begin
    v_now := clock_timestamp();
    v_ordinal := v_ordinal + 1;
    insert into public.referrals (
      intake_id, attorney_id, jurisdiction_id, attempt_ordinal, allocation_method
    ) values (
      p_intake_id, p_attorney_id, p_jurisdiction_id, v_ordinal, 'client_selected'
    )
    returning id into v_referral;

    -- The eligible-pool snapshot, from fresh decision-point evaluations.
    for v_candidate in
      select p.id
      from public.attorney_profiles as p
      join public.users as u on u.id = p.user_id
      where p.profile_state = 'approved'
        and u.account_state = 'active'
        and exists (
          select 1 from public.licenses as l
          where l.attorney_id = p.id and l.jurisdiction_id = p_jurisdiction_id
        )
      order by p.id
      limit 500
    loop
      select d.evaluation_id, d.result
      into v_evaluation, v_result
      from public.eligibility_record_decision_point(v_candidate, p_jurisdiction_id, null, v_now) as d;
      v_evaluated := v_evaluated + 1;
      if v_result = 'eligible' then
        insert into public.referral_eligible_pool_entries (
          referral_id, attorney_id, eligibility_evaluation_id, eligible_as_of, pool_reason
        ) values (
          v_referral, v_candidate, v_evaluation, v_now,
          jsonb_build_object('basis', 'eligible_at_selection', 'context', 'jurisdiction')
        );
        v_pool := v_pool + 1;
        if v_candidate = p_attorney_id then
          v_pool_evaluation := v_evaluation;
        end if;
      end if;
    end loop;

    -- The presented set, re-derived at selection from the pool and the client's filters.
    select coalesce(
             jsonb_agg(to_jsonb(s) order by s.display_position nulls last, s.attorney_id),
             '[]'::jsonb)
    into v_set
    from public.discovery_presented_set_filtered(
      p_jurisdiction_id, p_practice_area_id, p_availability_filter, v_referral,
      p_modality, p_duration_minutes, p_max_listed_price_minor
    ) as s;
    select jsonb_build_object(
             'presentable', count(*) filter (where (e ->> 'presentable')::boolean),
             'practice_area', count(*) filter (
               where (e ->> 'presentable')::boolean and (e ->> 'passes_practice_area')::boolean),
             'availability', count(*) filter (
               where (e ->> 'presentable')::boolean
                 and (e ->> 'passes_practice_area')::boolean
                 and (e ->> 'passes_availability')::boolean),
             'listed', count(*) filter (where e ->> 'display_position' is not null))
    into v_counts
    from jsonb_array_elements(v_set) as e;
    v_client_context := jsonb_build_object(
      'jurisdiction_id', p_jurisdiction_id,
      'practice_area_id', p_practice_area_id,
      'availability', p_availability_filter,
      'remaining_after', jsonb_build_object(
        'practice_area', v_counts -> 'practice_area',
        'availability', v_counts -> 'availability'
      )
    );
    -- DEV-001 pass 6: with a refinement, the client's own refinements and what remained after them (the S5 shape
    -- is unchanged without one).
    if v_refined then
      select v_counts || jsonb_build_object(
               'offer', count(*) filter (
                 where (e ->> 'presentable')::boolean
                   and (e ->> 'passes_practice_area')::boolean
                   and (e ->> 'passes_availability')::boolean
                   and (e ->> 'passes_offer')::boolean))
      into v_counts
      from jsonb_array_elements(v_set) as e;
      v_client_context := v_client_context
        || jsonb_build_object(
             'refinements', jsonb_strip_nulls(jsonb_build_object(
               'modality', p_modality,
               'duration_minutes', p_duration_minutes,
               'max_listed_price_minor', p_max_listed_price_minor,
               'currency_code', case when p_max_listed_price_minor is not null then v_currency end
             )),
             'remaining_after', (v_client_context -> 'remaining_after')
               || jsonb_build_object('offer', v_counts -> 'offer')
           );
    end if;
    v_platform_context := jsonb_build_object(
      'derivation', 'rederived_at_selection',
      'eligibility', 'pool_eligible_at_selection',
      'profile_state', 'approved',
      'account_state', 'active',
      'display_name', 'presentable',
      'order', 'display_name_then_id',
      'page', p_page,
      'page_size', 20,
      'candidate_bound', 500,
      'evaluated', v_evaluated,
      'pool_size', v_pool,
      'presentable', v_counts -> 'presentable',
      'listed', v_counts -> 'listed'
    );
    v_actor := case
      when p_practice_area_id is not null or p_availability_filter <> 'any' or v_refined then 'client'
      else 'platform'
    end;
    insert into public.referral_presentations (
      referral_id, attorney_id, display_position, client_filter_context,
      platform_presentation_filter_context, narrowing_actor, shown_at
    )
    select
      v_referral,
      (e ->> 'attorney_id')::uuid,
      (e ->> 'display_position')::integer,
      v_client_context,
      v_platform_context,
      v_actor,
      v_now
    from jsonb_array_elements(v_set) as e
    where e ->> 'display_position' is not null
      and (e ->> 'display_position')::integer between (p_page - 1) * 20 + 1 and p_page * 20;
    get diagnostics v_presented = row_count;
    if v_pool_evaluation is null or not exists (
      select 1
      from public.referral_presentations as rp
      where rp.referral_id = v_referral
        and rp.attorney_id = p_attorney_id
    ) then
      raise exception 'referral not available' using errcode = 'RS501';
    end if;

    -- Fresh eligibility for the selected scope and fresh Bookability for the chosen path.
    if p_practice_area_id is null then
      v_selected_evaluation := v_pool_evaluation;
    else
      select d.evaluation_id, d.result
      into v_selected_evaluation, v_result
      from public.eligibility_record_decision_point(
        p_attorney_id, p_jurisdiction_id, p_practice_area_id, v_now
      ) as d;
      if v_result is distinct from 'eligible' then
        raise exception 'referral not available' using errcode = 'RS501';
      end if;
    end if;
    if p_path = 'instant' then
      select b.result, b.evaluation_id
      into v_bookability_result, v_bookability
      from public.scheduling_evaluate_bookability(
        p_attorney_id, v_selected_evaluation, 'referral', v_referral, 'unselected', null, null
      ) as b;
    else
      select b.result, b.evaluation_id
      into v_bookability_result, v_bookability
      from public.scheduling_evaluate_scheduled_availability(
        p_attorney_id, v_selected_evaluation, 'referral', v_referral, 'unselected'
      ) as b;
    end if;
    if v_bookability_result is distinct from 'bookable' then
      raise exception 'referral not available' using errcode = 'RS501';
    end if;

    select e.policy_references into v_policy_references
    from public.eligibility_evaluations as e
    where e.id = v_selected_evaluation;
    insert into public.audit_events (
      actor_user_id, actor_type, action_code, resource_type, resource_id,
      before_snapshot, after_snapshot, reason_code, policy_references,
      jurisdiction_id, occurred_at
    ) values (
      v_user, 'client', 'referral.created', 'referral', v_referral,
      null,
      jsonb_build_object(
        'intake_id', p_intake_id,
        'attempt_ordinal', v_ordinal,
        'allocation_method', 'client_selected',
        'attorney_id', p_attorney_id,
        'request_path', p_path,
        'pool_size', v_pool,
        'presented', v_presented,
        'eligibility_evaluation_id', v_selected_evaluation,
        'bookability_evaluation_id', v_bookability
      ),
      null, v_policy_references, p_jurisdiction_id, clock_timestamp()
    );
  exception
    when sqlstate 'RS501' or foreign_key_violation then
      return query select 'not_available'::text, null::uuid;
      return;
  end;
  return query select 'created'::text, v_referral;
end;
$function$;

create or replace function public.referral_create(
  p_intake_id uuid,
  p_attorney_id uuid,
  p_jurisdiction_id uuid,
  p_practice_area_id uuid,
  p_path text,
  p_availability_filter text,
  p_page integer
)
returns table (outcome text, referral_id uuid)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
begin
  return query
  select f.outcome, f.referral_id
  from public.referral_create_filtered(
    p_intake_id, p_attorney_id, p_jurisdiction_id, p_practice_area_id, p_path, p_availability_filter, p_page,
    null, null, null
  ) as f;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Function privileges.
-- ---------------------------------------------------------------------------

revoke all on function public.discovery_offer_passes(uuid, uuid, text, jsonb, text, integer, bigint, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.discovery_attorney_listed(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.discovery_presented_set_filtered(uuid, uuid, text, uuid, text, integer, bigint)
  from public, anon, authenticated, service_role;
revoke all on function public.public_attorney_directory_filtered(uuid, uuid, text, integer, text, integer, bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.public_attorney_directory_filtered(uuid, uuid, text, integer, text, integer, bigint)
  to anon, authenticated;
revoke all on function public.public_discovery_offer_options(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.public_discovery_offer_options(uuid) to anon, authenticated;
revoke all on function public.public_directory_card_details(uuid, uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.public_directory_card_details(uuid, uuid[]) to anon, authenticated;
revoke all on function public.referral_create_filtered(uuid, uuid, uuid, uuid, text, text, integer, text, integer, bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.referral_create_filtered(uuid, uuid, uuid, uuid, text, text, integer, text, integer, bigint)
  to authenticated;

-- ---------------------------------------------------------------------------
-- Comments.
-- ---------------------------------------------------------------------------

comment on function public.discovery_offer_passes(uuid, uuid, text, jsonb, text, integer, bigint, timestamptz) is
  'DEV-001 (internal): whether the attorney has an offer public_attorney_offers would show in the jurisdiction (fee currency, permitted modality and duration, priced at its listed price) matching each given refinement (modality, duration, listed price at or below the ceiling).';
comment on function public.discovery_attorney_listed(uuid, uuid) is
  'DEV-001 (internal): whether the attorney is listed in the jurisdiction now (not waitlisted; among the first 500 candidates by profile id; presentable display name; eligible now).';
comment on function public.discovery_presented_set_filtered(uuid, uuid, text, uuid, text, integer, bigint) is
  'DEV-001 (internal): discovery_presented_set with the client''s offer refinements (modality, duration, listed-price ceiling): filter attribution with passes_offer and display positions (order display_name_then_id among the survivors); a malformed or unpermitted refinement or a missing platform or fee policy presents nobody. Persists nothing.';
comment on function public.public_attorney_directory_filtered(uuid, uuid, text, integer, text, integer, bigint) is
  'DEV-001 (public): public_attorney_directory with the client''s offer refinements (modality, duration, listed-price ceiling); refinements only narrow, order display_name_then_id, allowlisted fields only. Persists nothing.';
comment on function public.public_discovery_offer_options(uuid) is
  'DEV-001 (public): for a listed jurisdiction with selected platform and fee policies, the fee currency and the permitted modalities and durations (the directory menus'' choices). Persists nothing.';
comment on function public.public_directory_card_details(uuid, uuid[]) is
  'DEV-001 (public): for 1 to 20 distinct attorneys listed in the jurisdiction, the first offered window start and the publicly visible offers; unknown and unlisted ids are omitted alike. Persists nothing.';
comment on function public.referral_create_filtered(uuid, uuid, uuid, uuid, text, text, integer, text, integer, bigint) is
  'DEV-001: referral_create with the client''s offer refinements (modality, duration, listed-price ceiling), recorded with per-filter attribution in the presentation context; without one, exactly referral_create. Audited. Outcomes: created, invalid, not_found, intake_not_ready, not_available, rate_limited.';
