-- DEV-001 modernization: platform-wide operational defaults (consultation timing and scheduling). Capability E, grant DEV-001.
-- No policy value is introduced: no row is inserted, and no default lives in code or in this file.
--
-- policy_select_version (latest definition: the database as of 20261227020000; search_path from 20261127160000) now
-- resolves the scheduling policy family in two steps. A jurisdiction's own scheduling version (its override) wins, exactly
-- as before. Where the jurisdiction has none (no_applicable_policy at that scope), the version for all jurisdictions
-- (jurisdiction_id null, no regulatory mode) applies, with the same effective-period, status, development-only and
-- environment predicates. A conflict at either scope stays policy_conflict (never silently resolved), every other
-- policy type keeps the exact-scope rule, and a jurisdiction-free call is unchanged.
-- Consultations and requests freeze the selected version id and their own values at creation, as before, so no
-- commitment already admitted changes. Same signature, language, volatility, security mode, search_path, owner and
-- privileges (no API role). Rollback is forward-only: a separately authorized corrective migration restores the body.

create or replace function public.policy_select_version(
  p_policy_type_code text,
  p_jurisdiction_id uuid,
  p_regulatory_mode_id uuid,
  p_as_of timestamptz
)
returns table (outcome text, policy_version_id uuid, development_only boolean)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_status text;
  v_class text;
  v_count integer;
  v_id uuid;
  v_dev boolean;
  v_try integer;
begin
  v_status := public.rosuno_environment_status();
  if v_status <> 'ok' then
    return query select v_status, null::uuid, null::boolean;
    return;
  end if;
  if p_policy_type_code is null or p_as_of is null then
    return query select 'invalid'::text, null::uuid, null::boolean;
    return;
  end if;
  v_class := public.rosuno_environment_class();
  for v_try in 1..2 loop
    select count(*), (array_agg(v.id order by v.id))[1], bool_or(v.development_only)
    into v_count, v_id, v_dev
    from public.policy_versions as v
    where v.policy_type_code = p_policy_type_code
      and v.jurisdiction_id is not distinct from (case when v_try = 1 then p_jurisdiction_id end)
      and v.regulatory_mode_id is not distinct from (case when v_try = 1 then p_regulatory_mode_id end)
      and v.effective_from is not null
      and v.effective_from <= p_as_of
      and (v.effective_until is null or v.effective_until > p_as_of)
      and (
        (
          not v.development_only
          and v.status = 'active'
          and v.approved_at is not null
          and v.approved_by_user_id is not null
          and exists (
            select 1 from public.policy_authority_references as r
            where r.policy_version_id = v.id
              and r.verification_status = 'verified'
              and r.verified_by_user_id is not null
          )
        )
        or (
          v.development_only
          and v.status = 'draft'
          and v_class in ('development', 'staging')
        )
      );
    exit when v_count > 0
      or not (p_policy_type_code = 'scheduling' and p_jurisdiction_id is not null);
  end loop;
  if v_count = 0 then
    return query select 'no_applicable_policy'::text, null::uuid, null::boolean;
  elsif v_count > 1 then
    return query select 'policy_conflict'::text, null::uuid, null::boolean;
  else
    return query select 'selected'::text, v_id, v_dev;
  end if;
end;
$function$;

comment on function public.policy_select_version(text, uuid, uuid, timestamptz) is
  'PS-A2 section 5 (DEV-001 platform defaults): the single applicable policy version for a type, jurisdiction and regulatory-mode scope at an instant; the scheduling family falls back to the version for all jurisdictions where the jurisdiction has no version of its own. Or environment_unrecorded, environment_mismatch, no_applicable_policy or policy_conflict.';

-- staff_jurisdiction_management (latest definition 20261220010000): each jurisdiction-scope policy answers `inherited`, true
-- when the selected version is the one for all jurisdictions (the platform default) and not the jurisdiction's own.
-- Only that boolean is added; the capability checks, the values shown to policy-configuration holders only and every
-- other key are unchanged. Same signature, language, volatility, security mode, search_path, owner and privileges.

create or replace function public.staff_jurisdiction_management(p_jurisdiction_id uuid)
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
  v_inherited boolean;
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
        ('payment', false, 5), ('scheduling', false, 6), ('bookability', true, 7), ('referral', false, 8),
        ('cancellation', false, 9), ('refund', false, 10), ('practice_area_request', false, 11),
        ('practice_area_request', true, 12), ('profile_photo', true, 13), ('complaint', false, 14),
        ('engagement', false, 15)
    ) as x (type_code, platform, n)
    -- DEV-001 release 6 staging fixes: bookability is platform-wide (n = 7); the payment policy every booking's
    -- payment selects for the active Regulatory Mode is listed after the payment flow (n = 5)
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
    v_inherited := false;
    if v_selection.policy_version_id is not null and not v_scope.platform then
      select v.jurisdiction_id is null into v_inherited from public.policy_versions as v where v.id = v_selection.policy_version_id;
    end if;
    if v_selection.policy_version_id is not null and v_may_read then
      select v.* into v_version from public.policy_versions as v where v.id = v_selection.policy_version_id;
    end if;
    v_policies := v_policies || jsonb_build_array(jsonb_build_object(
      'type_code', v_scope.type_code,
      'scope', case when v_scope.platform then 'platform' else 'jurisdiction' end,
      'outcome', coalesce(v_selection.outcome, 'unavailable'),
      'readable', v_may_read,
      'version_id', case when v_may_read then v_selection.policy_version_id end,
      'inherited', coalesce(v_inherited, false),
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
    -- Readiness: whether consultations are offered in this jurisdiction now (the PS-A7 gate's own predicate).
    'timing_ready', public.consultation_timing_configured(p_jurisdiction_id, clock_timestamp()),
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
-- The platform defaults overview (staff read): the platform-wide scheduling versions and, per jurisdiction the
-- caller configures, whether it inherits the platform default or has its own version and whether its effective
-- consultation timing is complete. Reads only; nothing is written.
-- ---------------------------------------------------------------------------

create or replace function public.staff_platform_defaults_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_defaults jsonb;
  v_rows jsonb;
begin
  if public.has_staff_capability('manage_policy_configuration', null, false) is not true then
    return null;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', d.id, 'label', d.version_label, 'status', d.status, 'development_only', d.development_only,
    'effective_from', d.effective_from, 'effective_until', d.effective_until,
    'in_effect', d.effective_from <= clock_timestamp()
      and (d.effective_until is null or d.effective_until > clock_timestamp())
  ) order by d.effective_from desc, d.created_at desc), '[]'::jsonb)
  into v_defaults
  from (
    select v.* from public.policy_versions as v
    where v.policy_type_code = 'scheduling' and v.jurisdiction_id is null
    order by v.effective_from desc, v.created_at desc
    limit 5
  ) as d;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', x.id, 'name', x.name, 'code', x.code, 'lifecycle_state', x.lifecycle_state,
    'inherited', x.inherited, 'has_selection', x.version_id is not null,
    'timing_ready', public.consultation_timing_configured(x.id, clock_timestamp())
  ) order by x.name collate "C", x.id), '[]'::jsonb)
  into v_rows
  from (
    select j.id, j.name, j.code, j.lifecycle_state, s.policy_version_id as version_id,
      coalesce((select pv.jurisdiction_id is null from public.policy_versions as pv where pv.id = s.policy_version_id), false) as inherited
    from public.jurisdictions as j
    left join lateral public.staff_policy_selection('scheduling', j.id) as s on true
    where public.staff_configures_jurisdiction(j.id)
    limit 200
  ) as x;
  return jsonb_build_object('defaults', v_defaults, 'jurisdictions', v_rows);
end;
$function$;

revoke all on function public.staff_platform_defaults_overview() from public, anon, authenticated, service_role;
grant execute on function public.staff_platform_defaults_overview() to authenticated;
comment on function public.staff_platform_defaults_overview() is
  'DEV-001 platform operational defaults: for a global policy-configuration holder, the platform-wide scheduling versions (newest five) and per jurisdiction the caller configures whether the effective scheduling version is inherited and whether its consultation timing is complete. Reads only.';
