-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes. Two batched staff reads, so a staff page asks for every listed jurisdiction once instead of once per
-- jurisdiction.
--
-- Found on hosted Staging (release 6): the staff approvals and policy pages read each jurisdiction's Regulatory Modes
-- with one call of staff_jurisdiction_regulatory_modes per jurisdiction (20261127140000_mvp_001_s11_policy_corrections),
-- and a jurisdiction-scoped staff member's policy and verification scopes with one has_staff_capability or
-- has_manage_attorney_verification_scope call per jurisdiction, one after another: about 600 database calls per page
-- with 52 jurisdictions, a time to first byte of about 10 seconds, and bursts that made unrelated public reads fail.
--
-- Added (both language sql, stable, security definer with the pinned search_path pg_catalog, pg_temp, every relation
-- and function named by schema, executable by authenticated only; anon, service_role and public hold nothing):
-- - staff_jurisdictions_regulatory_modes(p_jurisdiction_ids): for the given jurisdictions (1 to 1000 identifiers; a
--   null or empty array, more than 1000 identifiers or a null identifier answer nothing), exactly the rows
--   staff_jurisdiction_regulatory_modes answers for each of them, with the jurisdiction's id first: the Regulatory
--   Modes mapped to the jurisdiction, for staff holding manage_policy_configuration covering that jurisdiction at aal2
--   (has_staff_capability(..., jurisdiction, false), the same gate), at most 100 per jurisdiction in the same order
--   (code, id), ordered by jurisdiction id, at most 1000 rows in all. A jurisdiction the caller does not configure, an
--   unknown one and a caller without the capability answer nothing.
-- - staff_capability_jurisdictions(p_capability, p_jurisdiction_ids): of the given jurisdictions (the same bounds),
--   those for which has_staff_capability(p_capability, jurisdiction, false) answers true for the caller, ordered by
--   id: the same predicate, for the caller's own Auth identity only, that the pages asked once per jurisdiction. It
--   answers nothing for an aal1 session, an inactive User or Staff Profile, or a caller without a grant covering the
--   jurisdiction (a global grant covers every jurisdiction). has_manage_attorney_verification_scope(jurisdiction,
--   false) is has_staff_capability('manage_attorney_verification', jurisdiction, false) clause for clause, so the
--   verification pages use this read with that capability.
--
-- Neither function reveals anything the caller cannot already read one jurisdiction at a time: the per-jurisdiction
-- functions stay as they are and are still used for one jurisdiction. No relation, column, constraint, index, trigger,
-- policy, type, capability code, seed or default is added or changed, and no existing function is replaced, dropped
-- or altered. Nothing is written.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the two functions; nothing else
-- depends on them.

-- ---------------------------------------------------------------------------
-- The Regulatory Modes of many jurisdictions.
-- ---------------------------------------------------------------------------

create function public.staff_jurisdictions_regulatory_modes(p_jurisdiction_ids uuid[])
returns table (
  jurisdiction_id uuid,
  regulatory_mode_id uuid,
  code text,
  name text,
  status text,
  active_from timestamptz,
  active_until timestamptz,
  approval_status text
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  with asked as (
    select distinct a.id
    from unnest(p_jurisdiction_ids) as a(id)
    where p_jurisdiction_ids is not null
      and cardinality(p_jurisdiction_ids) between 1 and 1000
      and array_position(p_jurisdiction_ids, null) is null
  ),
  granted as (
    select a.id
    from asked as a
    where public.has_staff_capability('manage_policy_configuration', a.id, false)
  ),
  ranked as (
    select jm.jurisdiction_id, m.id as regulatory_mode_id, m.code, m.name, m.status, jm.active_from,
           jm.active_until, jm.approval_status,
           row_number() over (partition by jm.jurisdiction_id order by m.code, m.id) as position
    from granted as g
    join public.jurisdiction_regulatory_modes as jm on jm.jurisdiction_id = g.id
    join public.regulatory_modes as m on m.id = jm.regulatory_mode_id
  )
  select r.jurisdiction_id, r.regulatory_mode_id, r.code, r.name, r.status, r.active_from, r.active_until,
         r.approval_status
  from ranked as r
  where r.position <= 100
  order by r.jurisdiction_id, r.code, r.regulatory_mode_id
  limit 1000;
$function$;

-- ---------------------------------------------------------------------------
-- The jurisdictions among many that one capability covers for the caller.
-- ---------------------------------------------------------------------------

create function public.staff_capability_jurisdictions(p_capability text, p_jurisdiction_ids uuid[])
returns table (jurisdiction_id uuid)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select a.id
  from (
    select distinct u.id
    from unnest(p_jurisdiction_ids) as u(id)
    where p_capability is not null
      and p_jurisdiction_ids is not null
      and cardinality(p_jurisdiction_ids) between 1 and 1000
      and array_position(p_jurisdiction_ids, null) is null
  ) as a
  where public.has_staff_capability(p_capability, a.id, false)
  order by a.id
  limit 1000;
$function$;

-- ---------------------------------------------------------------------------
-- Function privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.staff_jurisdictions_regulatory_modes(uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.staff_jurisdictions_regulatory_modes(uuid[]) to authenticated;
revoke all on function public.staff_capability_jurisdictions(text, uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.staff_capability_jurisdictions(text, uuid[]) to authenticated;

comment on function public.staff_jurisdictions_regulatory_modes(uuid[]) is
  'DEV-001 release 6 staging fixes: for 1 to 1000 given jurisdictions, the rows staff_jurisdiction_regulatory_modes answers for each (the jurisdiction id, then mode id, code, name, status, the mapping''s active period and approval status; at most 100 per jurisdiction), for staff holding manage_policy_configuration covering that jurisdiction (aal2); ordered by jurisdiction, at most 1000 rows.';
comment on function public.staff_capability_jurisdictions(text, uuid[]) is
  'DEV-001 release 6 staging fixes: of 1 to 1000 given jurisdictions, those for which has_staff_capability(capability, jurisdiction, false) answers true for the caller (aal2, active User and Staff Profile, a covering grant), ordered by id. No caller identity parameter.';
