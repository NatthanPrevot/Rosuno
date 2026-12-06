-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- staff management of the reference catalogs (release 6, pass 18c; the owner's direction of 2026-12-05,
-- DEC-20261205-REFERENCE-CATALOGS: a management page per jurisdiction; a practice-area library staff search, add, edit,
-- activate or deactivate, see by jurisdiction, delete when unused and retire when referenced; the Staging test
-- configuration retired safely, its dependencies shown first and its history kept).
--
-- Added (each security definer with the pinned search_path pg_catalog, pg_temp; no actor argument: the database
-- derives the caller; EXECUTE revoked from public, anon, authenticated and service_role, then granted to authenticated
-- only; every read answers nothing and every command answers denied below aal2, without an active Staff Profile or
-- without the capability named):
-- - Reads (stable; nothing written):
--   - staff_jurisdiction_overview(): one row per jurisdiction the caller configures (manage_jurisdiction_configuration,
--     manage_policy_configuration or authorize_jurisdiction_launch, a global grant or one for that jurisdiction), at
--     most 200, by name: the lifecycle state, the attorneys with a licence claim there (withdrawn claims left out), how
--     many of them are approved, whether anyone is listed there now (discovery_jurisdiction_listed), the required launch
--     gates and how many passed (each gate's latest evaluation), whether a launch authorization is active, how many of
--     the six core marketplace policies (eligibility, fee, payment flow, scheduling, bookability, referral) the
--     database's own selector (policy_select_version) selects there now, and how many Regulatory Modes are assigned now.
--   - staff_jurisdiction_management(p_jurisdiction_id): the same facts for one jurisdiction as one jsonb document, with
--     the capabilities the caller holds there, the Regulatory Modes assigned now, the outcome of the selector for each
--     policy that applies there (jurisdiction scope: eligibility, fee, payment_flow with no mode, scheduling,
--     bookability, referral, cancellation, refund, practice_area_request, complaint, engagement; platform scope: fee,
--     practice_area_request, profile_photo) and, only for a caller holding manage_policy_configuration for that scope,
--     the selected version's label, status, development flag, effective date and parameters; and per practice area with
--     any attorney record there, how many attorneys are authorised now, how many requests are open and how many were
--     denied. Null for anyone else or an unknown jurisdiction.
--   - staff_practice_area_library(): every practice area (at most 500, by name) for manage_jurisdiction_configuration
--     (global grant): its specializations and active specializations, the attorneys holding a current authorisation
--     and the jurisdictions they hold it in, the open requests, whether it has home page copy, and whether any record
--     of the four relations that hold attorney or catalog data about it (authorisations, requests, specializations,
--     home page copy) names it.
--   - staff_practice_area_jurisdictions(p_practice_area_id): per jurisdiction where any attorney record names the area
--     (at most 200, by name): the lifecycle state, the attorneys authorised now, the open requests and the denied ones.
--   - staff_catalog_references(p_kind, p_id): for p_kind 'practice_area' (manage_jurisdiction_configuration, global
--     grant) or 'jurisdiction' (the same capability, global or for that jurisdiction), every relation of the public
--     schema whose foreign key names the row, with the number of its rows that do (for a practice area also the rows
--     naming one of its specializations, marked via subcategory, and the policy versions whose parameters name it,
--     marked via parameters): the dependency summary shown before a delete or a retirement. Only relations with at
--     least one such row are answered.
-- - Commands (volatile; each locks the caller's User, Staff Profile and grant first through
--   lock_current_capability_staff, then writes one configuration audit event with the change):
--   - staff_rename_practice_area(p_practice_area_id, p_name): manage_jurisdiction_configuration (global grant).
--     Outcomes: applied, unchanged, invalid, denied, not_found. A practice area's code, id and history never change.
--   - staff_rename_practice_area_subcategory(p_subcategory_id, p_expected_updated_at, p_name): the same capability, at
--     the version the page showed. Outcomes: applied, unchanged, invalid, denied, not_found, conflict.
--   - staff_delete_practice_area(p_practice_area_id): the same capability; deletes the area only when no row anywhere
--     names it (no policy version's parameters name it, and every foreign key is restrict, so the database itself
--     refuses the delete of a referenced area: that answer is referenced, and nothing changes). Outcomes: applied, invalid, denied, not_found, referenced. A
--     referenced area is retired instead (staff_set_practice_area_active false: kept with its history, no longer
--     offered for new requests or in the client filter).
--   - staff_delete_jurisdiction(p_jurisdiction_id): the same capability (global grant, as creation), only for an
--     unsupported jurisdiction no row names (referenced otherwise, nothing changed; not_supported_state for any other
--     lifecycle state). A referenced jurisdiction is retired through the existing lifecycle change instead (suspended
--     closes it to the marketplace; its records and history stay).
--
-- No relation, column, constraint, index, trigger, policy, type, capability code, seed or default is added or changed,
-- and no existing function is replaced, dropped or altered. Practice-area specializations, home page copy, policy
-- versions, licences, requests and every history are never deleted here (their own guards stand).
--
-- Rollback is forward-only: a separately authorized corrective migration may drop these functions; the renames and
-- deletes recorded meanwhile stay recorded in the audit trail.

-- ---------------------------------------------------------------------------
-- Internal helpers (security invoker; no API-role privilege).
-- ---------------------------------------------------------------------------

-- Whether the caller holds any jurisdiction configuration capability for the jurisdiction (a global grant or one for
-- it), at aal2 (has_staff_capability's own rule).
create function public.staff_configures_jurisdiction(p_jurisdiction uuid)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select public.has_staff_capability('manage_jurisdiction_configuration', p_jurisdiction, false) is true
    or public.has_staff_capability('manage_policy_configuration', p_jurisdiction, false) is true
    or public.has_staff_capability('authorize_jurisdiction_launch', p_jurisdiction, false) is true;
$function$;

-- The selector's outcome for one policy type and scope now ('selected', 'no_applicable_policy', 'policy_conflict' or
-- an environment outcome) and the selected version.
create function public.staff_policy_selection(p_type text, p_jurisdiction uuid)
returns table (outcome text, policy_version_id uuid)
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select s.outcome, s.policy_version_id
  from public.policy_select_version(p_type, p_jurisdiction, null, clock_timestamp()) as s
  limit 1;
$function$;

-- ---------------------------------------------------------------------------
-- Jurisdiction reads.
-- ---------------------------------------------------------------------------

create function public.staff_jurisdiction_overview()
returns table (
  jurisdiction_id uuid,
  code text,
  name text,
  region_type text,
  lifecycle_state text,
  updated_at timestamptz,
  licensed_attorneys integer,
  approved_attorneys integer,
  listed boolean,
  required_gates integer,
  passed_gates integer,
  authorization_active boolean,
  core_policies_selected integer,
  regulatory_modes integer
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    j.id,
    j.code,
    j.name,
    j.region_type,
    j.lifecycle_state,
    j.updated_at,
    (
      select count(distinct l.attorney_id)::integer
      from public.licenses as l
      where l.jurisdiction_id = j.id and l.withdrawn_at is null
    ),
    (
      select count(distinct l.attorney_id)::integer
      from public.licenses as l
      join public.attorney_profiles as p on p.id = l.attorney_id
      where l.jurisdiction_id = j.id and l.withdrawn_at is null and p.profile_state = 'approved'
    ),
    public.discovery_jurisdiction_listed(j.id),
    (select count(*)::integer from public.launch_gates as g where g.jurisdiction_id = j.id and g.required),
    (
      select count(*)::integer
      from public.launch_gates as g
      where g.jurisdiction_id = j.id
        and g.required
        and (
          select e.evaluation_status
          from public.launch_gate_evaluations as e
          where e.launch_gate_id = g.id
          order by e.evaluated_at desc, e.id desc
          limit 1
        ) = 'passed'
    ),
    exists (
      select 1 from public.launch_authorizations as a
      where a.jurisdiction_id = j.id and a.revoked_at is null
    ),
    (
      select count(*)::integer
      from unnest(array['eligibility', 'fee', 'payment_flow', 'scheduling', 'bookability', 'referral']) as t (code)
      where (select s.outcome from public.staff_policy_selection(t.code, j.id) as s) = 'selected'
    ),
    (
      select count(*)::integer
      from public.jurisdiction_regulatory_modes as m
      where m.jurisdiction_id = j.id
        and m.active_from <= clock_timestamp()
        and (m.active_until is null or m.active_until > clock_timestamp())
    )
  from public.jurisdictions as j
  where public.staff_configures_jurisdiction(j.id)
  order by j.name collate "C", j.code collate "C"
  limit 200;
$function$;

create function public.staff_jurisdiction_management(p_jurisdiction_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_row public.jurisdictions;
  v_overview jsonb;
  v_policies jsonb := '[]'::jsonb;
  v_selection record;
  v_version public.policy_versions;
  v_scope record;
  v_may_read boolean;
begin
  if p_jurisdiction_id is null or not public.staff_configures_jurisdiction(p_jurisdiction_id) then
    return null;
  end if;
  select j.* into v_row from public.jurisdictions as j where j.id = p_jurisdiction_id;
  if not found then
    return null;
  end if;
  select to_jsonb(o) into v_overview
  from public.staff_jurisdiction_overview() as o
  where o.jurisdiction_id = p_jurisdiction_id;
  for v_scope in
    select x.type_code, x.platform, x.n
    from (
      values
        ('eligibility', false, 1), ('fee', false, 2), ('fee', true, 3), ('payment_flow', false, 4),
        ('scheduling', false, 5), ('bookability', false, 6), ('referral', false, 7), ('cancellation', false, 8),
        ('refund', false, 9), ('practice_area_request', false, 10), ('practice_area_request', true, 11),
        ('profile_photo', true, 12), ('complaint', false, 13), ('engagement', false, 14)
    ) as x (type_code, platform, n)
    order by x.n
  loop
    select s.outcome, s.policy_version_id into v_selection
    from public.staff_policy_selection(
      v_scope.type_code, case when v_scope.platform then null else p_jurisdiction_id end
    ) as s;
    v_may_read := public.has_staff_capability(
      'manage_policy_configuration', case when v_scope.platform then null else p_jurisdiction_id end, false
    ) is true;
    v_version := null;
    if v_selection.policy_version_id is not null and v_may_read then
      select v.* into v_version from public.policy_versions as v where v.id = v_selection.policy_version_id;
    end if;
    v_policies := v_policies || jsonb_build_array(jsonb_build_object(
      'type_code', v_scope.type_code,
      'scope', case when v_scope.platform then 'platform' else 'jurisdiction' end,
      'outcome', coalesce(v_selection.outcome, 'unavailable'),
      'readable', v_may_read,
      'version_id', case when v_may_read then v_selection.policy_version_id end,
      'version_label', v_version.version_label,
      'status', v_version.status,
      'development_only', v_version.development_only,
      'effective_from', v_version.effective_from,
      'parameters', v_version.parameters
    ));
  end loop;
  return jsonb_build_object(
    'jurisdiction', jsonb_build_object(
      'id', v_row.id, 'code', v_row.code, 'name', v_row.name, 'region_type', v_row.region_type,
      'lifecycle_state', v_row.lifecycle_state, 'updated_at', v_row.updated_at
    ),
    'overview', v_overview,
    'capabilities', jsonb_build_object(
      'manage_jurisdiction_configuration',
        public.has_staff_capability('manage_jurisdiction_configuration', p_jurisdiction_id, false) is true,
      'manage_policy_configuration',
        public.has_staff_capability('manage_policy_configuration', p_jurisdiction_id, false) is true,
      'authorize_jurisdiction_launch',
        public.has_staff_capability('authorize_jurisdiction_launch', p_jurisdiction_id, false) is true
    ),
    'regulatory_modes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', r.name, 'code', r.code, 'approval_status', m.approval_status, 'active_from', m.active_from
      ) order by r.name collate "C", r.code collate "C")
      from public.jurisdiction_regulatory_modes as m
      join public.regulatory_modes as r on r.id = m.regulatory_mode_id
      where m.jurisdiction_id = p_jurisdiction_id
        and m.active_from <= clock_timestamp()
        and (m.active_until is null or m.active_until > clock_timestamp())
    ), '[]'::jsonb),
    'policies', v_policies,
    'practice_areas', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', x.id, 'name', x.name, 'active', x.active, 'authorised', x.authorised, 'open_requests', x.open_requests,
        'denied', x.denied
      ) order by x.name collate "C", x.id)
      from (
        select
          a.id,
          a.name,
          a.active,
          (
            select count(distinct z.attorney_id)::integer
            from public.practice_area_authorisations as z
            where z.practice_area_id = a.id
              and z.jurisdiction_id = p_jurisdiction_id
              and z.status = 'authorised'
              and z.effective_from is not null
              and z.effective_from <= clock_timestamp()
              and (z.effective_until is null or z.effective_until > clock_timestamp())
          ) as authorised,
          (
            select count(*)::integer
            from public.practice_area_requests as q
            where q.practice_area_id = a.id
              and q.jurisdiction_id = p_jurisdiction_id
              and q.state in ('submitted', 'under_review', 'information_requested')
          ) as open_requests,
          (
            select count(*)::integer
            from public.practice_area_requests as q
            where q.practice_area_id = a.id
              and q.jurisdiction_id = p_jurisdiction_id
              and q.state = 'denied'
          ) as denied
        from public.practice_areas as a
        where exists (
            select 1 from public.practice_area_authorisations as z
            where z.practice_area_id = a.id and z.jurisdiction_id = p_jurisdiction_id
          )
          or exists (
            select 1 from public.practice_area_requests as q
            where q.practice_area_id = a.id and q.jurisdiction_id = p_jurisdiction_id and q.state <> 'draft'
          )
        order by a.name collate "C", a.id
        limit 200
      ) as x
    ), '[]'::jsonb)
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- Practice-area library reads.
-- ---------------------------------------------------------------------------

create function public.staff_practice_area_library()
returns table (
  practice_area_id uuid,
  code text,
  name text,
  active boolean,
  subcategories integer,
  active_subcategories integer,
  attorneys_authorised integer,
  jurisdictions_authorised integer,
  open_requests integer,
  has_presentation boolean,
  referenced boolean
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    a.id,
    a.code,
    a.name,
    a.active,
    (select count(*)::integer from public.practice_area_subcategories as c where c.practice_area_id = a.id),
    (
      select count(*)::integer from public.practice_area_subcategories as c
      where c.practice_area_id = a.id and c.active
    ),
    (
      select count(distinct z.attorney_id)::integer
      from public.practice_area_authorisations as z
      where z.practice_area_id = a.id
        and z.status = 'authorised'
        and z.effective_from is not null
        and z.effective_from <= clock_timestamp()
        and (z.effective_until is null or z.effective_until > clock_timestamp())
    ),
    (
      select count(distinct z.jurisdiction_id)::integer
      from public.practice_area_authorisations as z
      where z.practice_area_id = a.id
        and z.status = 'authorised'
        and z.effective_from is not null
        and z.effective_from <= clock_timestamp()
        and (z.effective_until is null or z.effective_until > clock_timestamp())
    ),
    (
      select count(*)::integer from public.practice_area_requests as q
      where q.practice_area_id = a.id and q.state in ('submitted', 'under_review', 'information_requested')
    ),
    exists (select 1 from public.practice_area_presentations as p where p.practice_area_id = a.id),
    exists (select 1 from public.practice_area_authorisations as z where z.practice_area_id = a.id)
      or exists (select 1 from public.practice_area_requests as q where q.practice_area_id = a.id)
      or exists (select 1 from public.practice_area_subcategories as c where c.practice_area_id = a.id)
      or exists (select 1 from public.practice_area_presentations as p where p.practice_area_id = a.id)
  from public.practice_areas as a
  where public.has_staff_capability('manage_jurisdiction_configuration', null, false) is true
  order by a.name collate "C", a.code collate "C"
  limit 500;
$function$;

create function public.staff_practice_area_jurisdictions(p_practice_area_id uuid)
returns table (
  jurisdiction_id uuid,
  name text,
  lifecycle_state text,
  authorised integer,
  open_requests integer,
  denied integer
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    j.id,
    j.name,
    j.lifecycle_state,
    (
      select count(distinct z.attorney_id)::integer
      from public.practice_area_authorisations as z
      where z.practice_area_id = p_practice_area_id
        and z.jurisdiction_id = j.id
        and z.status = 'authorised'
        and z.effective_from is not null
        and z.effective_from <= clock_timestamp()
        and (z.effective_until is null or z.effective_until > clock_timestamp())
    ),
    (
      select count(*)::integer from public.practice_area_requests as q
      where q.practice_area_id = p_practice_area_id
        and q.jurisdiction_id = j.id
        and q.state in ('submitted', 'under_review', 'information_requested')
    ),
    (
      select count(*)::integer from public.practice_area_requests as q
      where q.practice_area_id = p_practice_area_id and q.jurisdiction_id = j.id and q.state = 'denied'
    )
  from public.jurisdictions as j
  where p_practice_area_id is not null
    and public.has_staff_capability('manage_jurisdiction_configuration', null, false) is true
    and (
      exists (
        select 1 from public.practice_area_authorisations as z
        where z.practice_area_id = p_practice_area_id and z.jurisdiction_id = j.id
      )
      or exists (
        select 1 from public.practice_area_requests as q
        where q.practice_area_id = p_practice_area_id and q.jurisdiction_id = j.id and q.state <> 'draft'
      )
    )
  order by j.name collate "C", j.code collate "C"
  limit 200;
$function$;

-- Every public relation whose foreign key names the row, with the number of its rows that do (the catalog's own
-- constraints, so a relation added later is counted without a change here).
create function public.staff_catalog_references(p_kind text, p_id uuid)
returns table (relation_name text, via text, reference_count bigint)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_target regclass;
  v_fk record;
  v_count bigint;
begin
  if p_kind is null or p_id is null then
    return;
  end if;
  if p_kind = 'practice_area' then
    if public.has_staff_capability('manage_jurisdiction_configuration', null, false) is not true then
      return;
    end if;
    v_target := 'public.practice_areas'::regclass;
  elsif p_kind = 'jurisdiction' then
    if public.has_staff_capability('manage_jurisdiction_configuration', p_id, false) is not true then
      return;
    end if;
    v_target := 'public.jurisdictions'::regclass;
  else
    return;
  end if;
  for v_fk in
    select c.conrelid::regclass as rel, c.conrelid::regclass::text as rel_text, a.attname as col, c.confrelid
    from pg_catalog.pg_constraint as c
    join pg_catalog.pg_attribute as a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    join pg_catalog.pg_class as k on k.oid = c.conrelid
    join pg_catalog.pg_namespace as n on n.oid = k.relnamespace
    where c.contype = 'f'
      and cardinality(c.conkey) = 1
      and n.nspname = 'public'
      and (
        c.confrelid = v_target
        or (p_kind = 'practice_area' and c.confrelid = 'public.practice_area_subcategories'::regclass)
      )
    order by c.conrelid::regclass::text, a.attname
  loop
    if v_fk.confrelid = v_target then
      execute format('select count(*) from %s where %I = $1', v_fk.rel, v_fk.col) into v_count using p_id;
      if v_count > 0 then
        relation_name := replace(v_fk.rel_text, 'public.', '');
        via := null;
        reference_count := v_count;
        return next;
      end if;
    else
      execute format(
        'select count(*) from %s where %I in (select c.id from public.practice_area_subcategories as c where c.practice_area_id = $1)',
        v_fk.rel, v_fk.col
      ) into v_count using p_id;
      if v_count > 0 then
        relation_name := replace(v_fk.rel_text, 'public.', '');
        via := 'subcategory';
        reference_count := v_count;
        return next;
      end if;
    end if;
  end loop;
  -- A policy version's parameters may name a practice area by id (practice-area request requirements).
  if p_kind = 'practice_area' then
    select count(*) into v_count
    from public.policy_versions as v
    where strpos(v.parameters::text, p_id::text) > 0;
    if v_count > 0 then
      relation_name := 'policy_versions';
      via := 'parameters';
      reference_count := v_count;
      return next;
    end if;
  end if;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Commands (manage_jurisdiction_configuration, global grant, aal2; audited).
-- ---------------------------------------------------------------------------

create function public.staff_rename_practice_area(p_practice_area_id uuid, p_name text)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_staff uuid;
  v_before text;
begin
  if p_practice_area_id is null or p_name is null or not public.professional_text_within(p_name, 120) then
    return 'invalid';
  end if;
  v_staff := public.lock_current_capability_staff('manage_jurisdiction_configuration', null);
  if v_staff is null then
    return 'denied';
  end if;
  select a.name into v_before
  from public.practice_areas as a
  where a.id = p_practice_area_id
  for no key update;
  if not found then
    return 'not_found';
  end if;
  if v_before = p_name then
    return 'unchanged';
  end if;
  update public.practice_areas as a set name = p_name where a.id = p_practice_area_id;
  perform public.configuration_audit(
    v_staff, 'practice_area.renamed', 'practice_area', p_practice_area_id,
    jsonb_build_object('name', v_before), jsonb_build_object('name', p_name), null
  );
  return 'applied';
end;
$function$;

create function public.staff_rename_practice_area_subcategory(
  p_subcategory_id uuid,
  p_expected_updated_at timestamptz,
  p_name text
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_staff uuid;
  v_before public.practice_area_subcategories;
begin
  if p_subcategory_id is null
     or p_expected_updated_at is null
     or p_name is null
     or not public.professional_text_within(p_name, 120) then
    return 'invalid';
  end if;
  v_staff := public.lock_current_capability_staff('manage_jurisdiction_configuration', null);
  if v_staff is null then
    return 'denied';
  end if;
  select c.* into v_before
  from public.practice_area_subcategories as c
  where c.id = p_subcategory_id
  for no key update;
  if not found then
    return 'not_found';
  end if;
  if v_before.updated_at is distinct from p_expected_updated_at then
    return 'conflict';
  end if;
  if v_before.name = p_name then
    return 'unchanged';
  end if;
  update public.practice_area_subcategories as c set name = p_name where c.id = p_subcategory_id;
  perform public.configuration_audit(
    v_staff, 'practice_area_subcategory.renamed', 'practice_area_subcategory', p_subcategory_id,
    jsonb_build_object('name', v_before.name), jsonb_build_object('name', p_name), null
  );
  return 'applied';
end;
$function$;

create function public.staff_delete_practice_area(p_practice_area_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_staff uuid;
  v_before public.practice_areas;
begin
  if p_practice_area_id is null then
    return 'invalid';
  end if;
  v_staff := public.lock_current_capability_staff('manage_jurisdiction_configuration', null);
  if v_staff is null then
    return 'denied';
  end if;
  select a.* into v_before
  from public.practice_areas as a
  where a.id = p_practice_area_id
  for update;
  if not found then
    return 'not_found';
  end if;
  -- A policy version's parameters may name a practice area by id (practice-area request requirements): such an area
  -- is referenced too.
  if exists (
    select 1 from public.policy_versions as v
    where strpos(v.parameters::text, p_practice_area_id::text) > 0
  ) then
    return 'referenced';
  end if;
  -- Every foreign key naming a practice area (or one of its specializations, which are never deleted) is restrict:
  -- the database itself refuses the delete of a referenced area, and this block's savepoint undoes it.
  begin
    delete from public.practice_areas as a where a.id = p_practice_area_id;
  exception
    when foreign_key_violation or object_not_in_prerequisite_state then
      return 'referenced';
  end;
  perform public.configuration_audit(
    v_staff, 'practice_area.deleted', 'practice_area', p_practice_area_id,
    jsonb_build_object('code', v_before.code, 'name', v_before.name, 'active', v_before.active), null, null
  );
  return 'applied';
end;
$function$;

create function public.staff_delete_jurisdiction(p_jurisdiction_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_staff uuid;
  v_before public.jurisdictions;
begin
  if p_jurisdiction_id is null then
    return 'invalid';
  end if;
  v_staff := public.lock_current_capability_staff('manage_jurisdiction_configuration', null);
  if v_staff is null then
    return 'denied';
  end if;
  select j.* into v_before
  from public.jurisdictions as j
  where j.id = p_jurisdiction_id
  for update;
  if not found then
    return 'not_found';
  end if;
  if v_before.lifecycle_state <> 'unsupported' then
    return 'not_supported_state';
  end if;
  begin
    delete from public.jurisdictions as j where j.id = p_jurisdiction_id;
  exception
    when foreign_key_violation or object_not_in_prerequisite_state then
      return 'referenced';
  end;
  perform public.configuration_audit(
    v_staff, 'jurisdiction.deleted', 'jurisdiction', p_jurisdiction_id,
    jsonb_build_object(
      'code', v_before.code, 'name', v_before.name, 'region_type', v_before.region_type,
      'lifecycle_state', v_before.lifecycle_state
    ),
    null, null
  );
  return 'applied';
end;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.staff_configures_jurisdiction(uuid) from public, anon, authenticated, service_role;
revoke all on function public.staff_policy_selection(text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.staff_jurisdiction_overview() from public, anon, authenticated, service_role;
grant execute on function public.staff_jurisdiction_overview() to authenticated;
revoke all on function public.staff_jurisdiction_management(uuid) from public, anon, authenticated, service_role;
grant execute on function public.staff_jurisdiction_management(uuid) to authenticated;
revoke all on function public.staff_practice_area_library() from public, anon, authenticated, service_role;
grant execute on function public.staff_practice_area_library() to authenticated;
revoke all on function public.staff_practice_area_jurisdictions(uuid) from public, anon, authenticated, service_role;
grant execute on function public.staff_practice_area_jurisdictions(uuid) to authenticated;
revoke all on function public.staff_catalog_references(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.staff_catalog_references(text, uuid) to authenticated;
revoke all on function public.staff_rename_practice_area(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.staff_rename_practice_area(uuid, text) to authenticated;
revoke all on function public.staff_rename_practice_area_subcategory(uuid, timestamptz, text)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_rename_practice_area_subcategory(uuid, timestamptz, text) to authenticated;
revoke all on function public.staff_delete_practice_area(uuid) from public, anon, authenticated, service_role;
grant execute on function public.staff_delete_practice_area(uuid) to authenticated;
revoke all on function public.staff_delete_jurisdiction(uuid) from public, anon, authenticated, service_role;
grant execute on function public.staff_delete_jurisdiction(uuid) to authenticated;

comment on function public.staff_configures_jurisdiction(uuid) is
  'DEV-001 release 6 (internal): whether the caller holds manage_jurisdiction_configuration, manage_policy_configuration or authorize_jurisdiction_launch for the jurisdiction (global or for it) at aal2. Executable by no API role.';
comment on function public.staff_policy_selection(text, uuid) is
  'DEV-001 release 6 (internal): policy_select_version''s outcome and version for one type and scope now (no Regulatory Mode). Executable by no API role.';
comment on function public.staff_jurisdiction_overview() is
  'DEV-001 release 6: per jurisdiction the caller configures (at most 200, by name): lifecycle, licensed and approved attorneys, listed now, required and passed launch gates, active launch authorization, core policies selected now (of six) and Regulatory Modes assigned now. Persists nothing.';
comment on function public.staff_jurisdiction_management(uuid) is
  'DEV-001 release 6: one jurisdiction''s management facts (overview, capabilities, Regulatory Modes, the selector''s outcome per applicable policy with the version''s values for manage_policy_configuration holders only, practice areas with authorised attorneys and requests) as jsonb; null for anyone else. Persists nothing.';
comment on function public.staff_practice_area_library() is
  'DEV-001 release 6: every practice area (at most 500, by name) with its specialization counts, attorneys and jurisdictions authorised now, open requests, home page copy and whether anything references it, for manage_jurisdiction_configuration (global grant, aal2). Persists nothing.';
comment on function public.staff_practice_area_jurisdictions(uuid) is
  'DEV-001 release 6: per jurisdiction where an attorney record names the practice area (at most 200): lifecycle, attorneys authorised now, open and denied requests, for manage_jurisdiction_configuration (global grant, aal2). Persists nothing.';
comment on function public.staff_catalog_references(text, uuid) is
  'DEV-001 release 6: the dependency summary of a practice area (global manage_jurisdiction_configuration) or a jurisdiction (that capability for it): every public relation whose foreign key names the row (or, for a practice area, one of its specializations), with its count of such rows; only counts above zero. Persists nothing.';
comment on function public.staff_rename_practice_area(uuid, text) is
  'DEV-001 release 6 (manage_jurisdiction_configuration, global grant, aal2): renames a practice area (its code and id never change); audited. Outcomes: applied, unchanged, invalid, denied, not_found.';
comment on function public.staff_rename_practice_area_subcategory(uuid, timestamptz, text) is
  'DEV-001 release 6 (manage_jurisdiction_configuration, global grant, aal2): renames a specialization at the version seen; audited. Outcomes: applied, unchanged, invalid, denied, not_found, conflict.';
comment on function public.staff_delete_practice_area(uuid) is
  'DEV-001 release 6 (manage_jurisdiction_configuration, global grant, aal2): deletes a practice area no row references (the restrict foreign keys decide; a referenced area answers referenced and is retired instead); audited. Outcomes: applied, invalid, denied, not_found, referenced.';
comment on function public.staff_delete_jurisdiction(uuid) is
  'DEV-001 release 6 (manage_jurisdiction_configuration, global grant, aal2): deletes an unsupported jurisdiction no row references (referenced otherwise; not_supported_state in any other lifecycle state); audited. Outcomes: applied, invalid, denied, not_found, not_supported_state, referenced.';
