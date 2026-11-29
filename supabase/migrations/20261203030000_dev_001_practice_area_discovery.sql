-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): practice-area
-- approval and expansion, 3 of 3 (pass 5): discovery.
--
-- The owner's requirement: an attorney appears under a practice area only with a current Rosuno approval for it
-- (a current approved membership: authorised, in its effective window, the practice area active), whatever the
-- eligibility policy says about practice-area authorisation, and still only when the engine finds them eligible in
-- that practice-area context. A jurisdiction-wide listing does not yet require any approved practice area (an owner
-- decision, recorded in the decision register).
--
-- Replaced forward (signature, volatility, security mode, search_path, owner, privileges and comment kept; only the
-- marked line changed):
-- - discovery_presented_set (20261127110000): passes_practice_area also requires
--   practice_area_membership_current; this also governs the presented set recorded when a Referral is created;
-- - discovery_practice_area_names (20261121020000): the authorised status test becomes
--   practice_area_membership_current (the effective window and the area's activity now count).
--
-- Added: public_attorney_practice_areas(p_attorney_id, p_jurisdiction_id) (anon and authenticated): for a listed
-- attorney (exactly when public_attorney_profile answers), each practice area offered on Rosuno in the jurisdiction
-- (current approved membership and eligible in that context) with the names of the subcategories held on it; at
-- most 50, by name. Nothing else of the attorney, the membership or its history is answered, and nothing for an
-- unlisted, unknown or null attorney or jurisdiction.

-- ---------------------------------------------------------------------------
-- Discovery (replaced forward).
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
declare
  v_now timestamptz := clock_timestamp();
begin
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
      exists (select 1 from public.scheduling_offered_windows(e.id, p_jurisdiction, 1)) as has_scheduled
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
    where j.presentable and j.passes_practice_area and j.passes_availability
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
    o.position
  from judged as j
  left join ordered as o on o.id = j.id
  order by o.position nulls last, j.id;
end;
$function$;

create or replace function public.discovery_practice_area_names(p_attorney uuid, p_jurisdiction uuid)
returns text[]
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select coalesce(array_agg(x.name order by x.name collate "C", x.code collate "C"), array[]::text[])
  from (
    select a.name, a.code
    from public.practice_areas as a
    join public.practice_area_authorisations as z
      on z.practice_area_id = a.id
     and z.attorney_id = p_attorney
     and z.jurisdiction_id = p_jurisdiction
     and public.practice_area_membership_current(p_attorney, p_jurisdiction, a.id, clock_timestamp())
    where a.active
      and (public.eligibility_assessment(p_attorney, p_jurisdiction, a.id, clock_timestamp()) ->> 'result')
          = 'eligible'
    order by a.name collate "C", a.code collate "C"
    limit 50
  ) as x;
$function$;

-- ---------------------------------------------------------------------------
-- The public read.
-- ---------------------------------------------------------------------------

create function public.public_attorney_practice_areas(p_attorney_id uuid, p_jurisdiction_id uuid)
returns table (practice_area_name text, subcategory_names text[])
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select x.name, x.held
  from (
    select a.name, a.code, public.practice_subcategories_held(z.id) as held
    from public.practice_area_authorisations as z
    join public.practice_areas as a on a.id = z.practice_area_id
    where p_attorney_id is not null
      and p_jurisdiction_id is not null
      and z.attorney_id = p_attorney_id
      and z.jurisdiction_id = p_jurisdiction_id
      and exists (select 1 from public.public_attorney_profile(p_attorney_id, p_jurisdiction_id))
      and public.practice_area_membership_current(p_attorney_id, p_jurisdiction_id, a.id, clock_timestamp())
      and (public.eligibility_assessment(p_attorney_id, p_jurisdiction_id, a.id, clock_timestamp()) ->> 'result')
          = 'eligible'
    order by a.name collate "C", a.code collate "C"
    limit 50
  ) as x
  order by x.name collate "C", x.code collate "C";
$function$;

revoke all on function public.public_attorney_practice_areas(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.public_attorney_practice_areas(uuid, uuid) to anon, authenticated;

comment on function public.public_attorney_practice_areas(uuid, uuid) is
  'DEV-001 (public): for a listed attorney, the practice areas offered on Rosuno in the jurisdiction (current approved membership, eligible in that context) with the subcategories held; Rosuno approval, not a licence and not a specialist certification. At most 50. Persists nothing.';
