-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- client-facing choices offer only what the marketplace can serve (release 6, pass 18d; the owner's direction of
-- 2026-12-05 after the reference catalogs: the public practice-area filter lists only areas a client can find an
-- attorney for, and a client's legal-matter form offers only jurisdictions open for booking, under the marketplace rule
-- discovery and booking have used since release 5).
--
-- Why: the reference catalogs (20261216010000) made the practice-area library and the fifty states and the District of
-- Columbia ordinary configuration rows. public_discovery_filters listed every active practice area (the whole library)
-- and client_intake_jurisdictions every jurisdiction (including every unsupported one), so a client could pick a
-- filter or a matter location for which nobody can ever be listed.
--
-- What changes, and nothing else (both replaced forward from their latest definitions, signature, language,
-- volatility, security mode, search_path, owner and privileges kept, each body copied with only the marked DEV-001
-- release 6 pass 18d lines added):
-- - public_discovery_filters (20261121020000): the jurisdiction rows are unchanged; a practice area is listed only
--   while it is active and at least one approved attorney holds a current authorisation for it in a jurisdiction where
--   that attorney is listed now (discovery_attorney_listed, the listing rule every public read uses) and is eligible
--   for it there now (the eligibility engine, as the directory's own practice-area filter decides). The function stays
--   bounded (200 areas).
-- - client_intake_jurisdictions (20261115140653, search_path pinned by 20261127160000): for the caller's own active
--   client, only the jurisdictions in which at least one attorney is listed now (discovery_jurisdiction_listed, which
--   leaves out a jurisdiction closed to the marketplace and one where nobody is listed, as the public jurisdiction
--   filter does), considered among the jurisdictions where an approved attorney holds a licence (as that filter). The
--   answers a client saves are validated exactly as before (client_save_intake_revision is unchanged), so an Intake
--   that already names another jurisdiction stays valid.
--
-- No relation, column, constraint, index, trigger, policy, type, capability code, seed or default is added or changed,
-- and no other function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the two earlier bodies; nothing
-- is recorded by this migration.

-- public_discovery_filters (latest: 20261121020000).
create or replace function public.public_discovery_filters()
returns table (filter_kind text, id uuid, code text, name text)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
begin
  return query
  select 'jurisdiction'::text, j.id, j.code, j.name
  from (
    select x.id, x.code, x.name
    from public.jurisdictions as x
    where exists (
      select 1
      from public.licenses as l
      join public.attorney_profiles as p on p.id = l.attorney_id
      where l.jurisdiction_id = x.id
        and p.profile_state = 'approved'
    )
    order by x.name collate "C", x.code collate "C"
    limit 100
  ) as j
  where public.discovery_jurisdiction_listed(j.id)
  order by j.name collate "C", j.code collate "C";
  return query
  select 'practice_area'::text, a.id, a.code, a.name
  from public.practice_areas as a
  where a.active
    -- DEV-001 release 6 pass 18d: only an area a client can find a listed, eligible attorney for.
    and exists (
      select 1
      from public.practice_area_authorisations as z
      join public.attorney_profiles as p on p.id = z.attorney_id
      where z.practice_area_id = a.id
        and p.profile_state = 'approved'
        and public.practice_area_membership_current(z.attorney_id, z.jurisdiction_id, a.id, clock_timestamp())
        and public.discovery_attorney_listed(z.attorney_id, z.jurisdiction_id)
        and (public.eligibility_assessment(z.attorney_id, z.jurisdiction_id, a.id, clock_timestamp()) ->> 'result')
            = 'eligible'
    )
  order by a.name collate "C", a.code collate "C"
  limit 200;
end;
$function$;

-- client_intake_jurisdictions (latest: 20261115140653; search_path 20261127160000).
create or replace function public.client_intake_jurisdictions()
returns table (id uuid, code text, name text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select j.id, j.code, j.name
  from public.jurisdictions as j
  where exists (
    select 1
    from public.users as u
    join public.client_profiles as c on c.user_id = u.id
    where u.auth_user_id = (select auth.uid())
      and u.account_state = 'active'
  )
    -- DEV-001 release 6 pass 18d: only a jurisdiction open for booking, where an attorney is listed now.
    and exists (
      select 1
      from public.licenses as l
      join public.attorney_profiles as p on p.id = l.attorney_id
      where l.jurisdiction_id = j.id
        and p.profile_state = 'approved'
    )
    and public.discovery_jurisdiction_listed(j.id)
  order by j.name collate "C", j.code collate "C";
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.public_discovery_filters()
  from public, anon, authenticated, service_role;
grant execute on function public.public_discovery_filters() to anon, authenticated;
revoke all on function public.client_intake_jurisdictions()
  from public, anon, authenticated, service_role;
grant execute on function public.client_intake_jurisdictions() to authenticated;

comment on function public.public_discovery_filters() is
  'MVP-001 S5 (public): jurisdictions with at least one listed attorney and active practice areas (id, code, name). Persists nothing. DEV-001 release 6 pass 18d: a practice area only while an approved attorney is listed and eligible for it in some jurisdiction now.';
comment on function public.client_intake_jurisdictions() is
  'DEV-001 release 6 pass 18d (authenticated): for the caller''s own active client, the jurisdictions open for booking (at least one attorney listed now), by name; nothing otherwise. Persists nothing.';
