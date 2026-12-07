-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes. The staff jurisdiction page and readiness count resolve each policy the way the marketplace does at
-- runtime.
--
-- Found on hosted Staging (release 6): staff_policy_selection (20261216020000_dev_001_catalog_management.sql) asked
-- the selector (policy_select_version) for every policy with no Regulatory Mode. At runtime the payment flow, payment,
-- engagement, cancellation and refund versions are selected for the jurisdiction's single active Regulatory Mode
-- (payment_regulatory_mode, then policy_select_version with that mode: payment_flow_for_path,
-- client_authorize_payment, attorney_accept_request and communication_window). Versions bound to a mode therefore read
-- "Not decided" on the staff page and the core count stopped at 5 of 6 where the marketplace selects them. Bookability
-- was asked per jurisdiction, while every runtime reader (the Talk Now presence window: scheduling_policy
-- ('bookability', null, ...)) selects only the jurisdiction-neutral version.
--
-- The launch gate is not affected: launch_gates_passed, staff_grant_launch_authorization and
-- staff_change_jurisdiction_lifecycle read only the staff-recorded gate evaluations and the launch authorization, and
-- production_financial_gate is called by the payment functions with the mode they resolved. This read only displays.
--
-- Replaced forward (signature, return type, security mode, search_path, owner and privileges kept; privileges are
-- restated below unchanged; comments restated with one sentence appended):
-- - staff_policy_selection(p_type, p_jurisdiction) (internal, security invoker, stable, executable by no API role):
--   for a jurisdiction and one of payment_flow, payment, engagement, cancellation or refund, the jurisdiction's active
--   Regulatory Mode first (payment_regulatory_mode now; its refusal regulatory_mode_unavailable or
--   regulatory_mode_conflict is the answer, no version), then policy_select_version for the jurisdiction and that
--   mode; bookability always jurisdiction-neutral (no jurisdiction, no mode); every other type as before (the given
--   scope, no mode). The selector itself keeps its environment rule: a production-class database never selects a
--   development-only version, and nothing selects in an unrecorded or mismatched environment.
-- - staff_jurisdiction_management(p_jurisdiction_id): the body of 20261216020000 byte-for-byte, except that the
--   bookability entry is answered with scope platform (its readable flag follows the platform capability, as the
--   platform fee does), and that the payment policy (jurisdiction scope, resolved for the active Regulatory Mode like
--   the payment flow) is listed right after the payment flow: every booking's payment selects it, and the page did not
--   show it. The overview (staff_jurisdiction_overview, unchanged) counts the six core policies through
--   staff_policy_selection and so follows the runtime resolution with no change of its own.
--
-- No relation, column, constraint, index, trigger, policy, type, capability code, seed or default is added or changed,
-- and no other function is added, replaced, dropped or altered. Nothing is written: both functions stay stable reads.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the two earlier bodies.

-- ---------------------------------------------------------------------------
-- The selection helper (latest definition 20261216020000_dev_001_catalog_management.sql).
-- ---------------------------------------------------------------------------

create or replace function public.staff_policy_selection(p_type text, p_jurisdiction uuid)
returns table (outcome text, policy_version_id uuid)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_now timestamptz := clock_timestamp();
  v_mode record;
begin
  if p_jurisdiction is not null and p_type in ('payment_flow', 'payment', 'engagement', 'cancellation', 'refund') then
    select m.outcome, m.regulatory_mode_id into v_mode
    from public.payment_regulatory_mode(p_jurisdiction, v_now) as m;
    if v_mode.outcome is distinct from 'selected' or v_mode.regulatory_mode_id is null then
      return query select coalesce(v_mode.outcome, 'regulatory_mode_unavailable'), null::uuid;
      return;
    end if;
    return query
    select s.outcome, s.policy_version_id
    from public.policy_select_version(p_type, p_jurisdiction, v_mode.regulatory_mode_id, v_now) as s
    limit 1;
    return;
  end if;
  return query
  select s.outcome, s.policy_version_id
  from public.policy_select_version(
    p_type, case when p_type = 'bookability' then null else p_jurisdiction end, null, v_now
  ) as s
  limit 1;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The management document (latest definition 20261216020000_dev_001_catalog_management.sql).
-- ---------------------------------------------------------------------------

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
-- Privileges (unchanged, restated) and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.staff_policy_selection(text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.staff_jurisdiction_management(uuid) from public, anon, authenticated, service_role;
grant execute on function public.staff_jurisdiction_management(uuid) to authenticated;

comment on function public.staff_policy_selection(text, uuid) is
  'DEV-001 release 6 (internal): policy_select_version''s outcome and version for one type and scope now (no Regulatory Mode). Executable by no API role. DEV-001 release 6 staging fixes: resolved as the marketplace does at runtime: payment_flow, payment, engagement, cancellation and refund for the jurisdiction''s active Regulatory Mode (payment_regulatory_mode; its refusal otherwise), bookability jurisdiction-neutral, every other type for the given scope with no mode.';
comment on function public.staff_jurisdiction_overview() is
  'DEV-001 release 6: per jurisdiction the caller configures (at most 200, by name): lifecycle, licensed and approved attorneys, listed now, required and passed launch gates, active launch authorization, core policies selected now (of six) and Regulatory Modes assigned now. Persists nothing. DEV-001 release 6 staging fixes: the core policies are counted as the marketplace resolves them (staff_policy_selection: the payment flow for the active Regulatory Mode, bookability platform-wide).';
comment on function public.staff_jurisdiction_management(uuid) is
  'DEV-001 release 6: one jurisdiction''s management facts (overview, capabilities, Regulatory Modes, the selector''s outcome per applicable policy with the version''s values for manage_policy_configuration holders only, practice areas with authorised attorneys and requests) as jsonb; null for anyone else. Persists nothing. DEV-001 release 6 staging fixes: each policy resolved as the marketplace does (staff_policy_selection), bookability answered with scope platform, and the payment policy listed after the payment flow.';
