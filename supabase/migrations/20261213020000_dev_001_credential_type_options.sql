-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM):
-- configurable credential option lists (release 6, pass 17c1; the owner's directive of 2026-12-01: "Configurable license
-- types, insurance types", licence-type and coverage-type selectors in the application).
--
-- Added:
-- - public.credential_type_options: the options staff offer for a licence claim's licence type ('license_type') and
--   an insurance claim's type of cover ('coverage_type'), each a label (the claim's own text bounds: at most 80
--   characters, no edge spaces or control characters), a position in its list and, once retired, the instant it was
--   retired. Nothing is seeded: the lists start empty and staff add every option (the application offers staff a list
--   of general suggestions to add, which creates nothing by itself). A label is unique in its list (case-insensitive);
--   a list holds at most 50 active options and 200 options in all, retired ones included (fixed technical bounds, not
--   policy values). Rows are never deleted (an option is
--   retired instead, and may be restored), and an option keeps its id, list, creator and creation (the guard trigger,
--   every role); no API role reads or writes the relation directly.
-- - credential_type_options(kind) (authenticated; any caller with an active User): the active options of one list in
--   order, which the application offers as a selector with "Other (describe)" kept as free text. A claim stores the
--   text chosen or typed, exactly as before: attorney_save_license_claim and attorney_save_insurance_claim, their
--   bounds and the claims already recorded are unchanged, so renaming or retiring an option never changes a claim.
-- - staff_credential_type_options() (authenticated; manage_jurisdiction_configuration at aal2, the catalogue's own
--   capability, a global grant): every option of both lists, retired ones included.
-- - staff_create_credential_type_option(kind, label), staff_change_credential_type_option(id, version, label,
--   retired) and staff_move_credential_type_option(id, version, direction) (authenticated; the same capability):
--   add an option at the end of its list, rename it or retire or restore it, and move it one place up or down (it
--   trades positions with its neighbour). Each validates its arguments first (invalid), then locks the caller's User,
--   Staff Profile and grant (denied), and writes one configuration audit event; a stale version answers conflict.
--
-- No existing relation, column, constraint, index, trigger, policy, type, capability code, seed or default is changed,
-- and no existing function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the relation and its functions; the
-- claims recorded meanwhile keep their text.

-- ---------------------------------------------------------------------------
-- The relation.
-- ---------------------------------------------------------------------------

create table public.credential_type_options (
  id uuid primary key default gen_random_uuid(),
  option_kind text not null
    check (option_kind in ('license_type', 'coverage_type')),
  label text not null
    check (public.professional_text_within(label, 80)),
  sort_position integer not null
    check (sort_position between 1 and 1000),
  retired_at timestamptz,
  created_by_user_id uuid not null references public.users (id) on update restrict on delete restrict,
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp(),
  -- Checked at the end of each statement, so a move trades two positions in one update.
  constraint credential_type_options_position_key unique (option_kind, sort_position) deferrable initially immediate
);

create unique index credential_type_options_label_idx
  on public.credential_type_options (option_kind, lower(label));

create index credential_type_options_list_idx
  on public.credential_type_options (option_kind, sort_position, id);

alter table public.credential_type_options enable row level security;

create function public.credential_type_options_guard()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  if tg_op = 'TRUNCATE' or tg_op = 'DELETE' then
    raise exception 'public.credential_type_options rows are never deleted (an option is retired instead)'
      using errcode = '55000';
  end if;
  if new.id is distinct from old.id
     or new.option_kind is distinct from old.option_kind
     or new.created_by_user_id is distinct from old.created_by_user_id
     or new.created_at is distinct from old.created_at then
    raise exception 'a credential option keeps its id, list, creator and creation'
      using errcode = '55000';
  end if;
  return new;
end;
$function$;

create trigger credential_type_options_guard
before update or delete on public.credential_type_options
for each row
execute function public.credential_type_options_guard();

create trigger credential_type_options_no_truncate
before truncate on public.credential_type_options
for each statement
execute function public.credential_type_options_guard();

revoke all on table public.credential_type_options
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The reads.
-- ---------------------------------------------------------------------------

-- The active options of one list, in order, for any caller with an active User; nothing for anyone else or for an
-- unknown list.
create function public.credential_type_options(p_kind text)
returns table (option_id uuid, label text, sort_position integer)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select o.id, o.label, o.sort_position
  from public.credential_type_options as o
  where o.option_kind = p_kind
    and o.retired_at is null
    and exists (
      select 1 from public.users as u
      where u.auth_user_id = auth.uid()
        and u.account_state = 'active'
    )
  order by o.sort_position, o.label collate "C", o.id
  limit 50;
$function$;

-- Every option of both lists, retired ones included, for manage_jurisdiction_configuration (global grant, aal2).
create function public.staff_credential_type_options()
returns table (
  option_id uuid,
  option_kind text,
  label text,
  sort_position integer,
  retired_at timestamptz,
  updated_at timestamptz
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select o.id, o.option_kind, o.label, o.sort_position, o.retired_at, o.updated_at
  from public.credential_type_options as o
  where public.has_staff_capability('manage_jurisdiction_configuration', null, false) is true
  order by o.option_kind, o.sort_position, o.label collate "C", o.id
  limit 400;
$function$;

-- ---------------------------------------------------------------------------
-- The staff commands (manage_jurisdiction_configuration, global grant, aal2).
-- ---------------------------------------------------------------------------

-- Adds an option at the end of its list. Outcomes: created, invalid, denied, conflict (the label is in the list),
-- rate_limited (the list holds 50 active options, or 200 in all).
create function public.staff_create_credential_type_option(p_kind text, p_label text)
returns table (outcome text, option_id uuid)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_staff uuid;
  v_id uuid;
  v_position integer;
begin
  if p_kind is null
     or p_kind not in ('license_type', 'coverage_type')
     or p_label is null
     or not public.professional_text_within(p_label, 80) then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  v_staff := public.lock_current_capability_staff('manage_jurisdiction_configuration', null);
  if v_staff is null then
    return query select 'denied'::text, null::uuid;
    return;
  end if;
  -- One list's writes are serialized by its own transaction-scoped advisory lock.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('credential_type_options|' || p_kind), 7311);
  if (select count(*) from public.credential_type_options as o where o.option_kind = p_kind and o.retired_at is null) >= 50
     or (select count(*) from public.credential_type_options as o where o.option_kind = p_kind) >= 200 then
    return query select 'rate_limited'::text, null::uuid;
    return;
  end if;
  select coalesce(max(o.sort_position), 0) + 1 into v_position
  from public.credential_type_options as o
  where o.option_kind = p_kind;
  begin
    insert into public.credential_type_options (option_kind, label, sort_position, created_by_user_id)
    values (p_kind, p_label, v_position, v_staff)
    returning id into v_id;
  exception
    when unique_violation then
      return query select 'conflict'::text, null::uuid;
      return;
  end;
  perform public.configuration_audit(
    v_staff, 'credential_type_option.created', 'credential_type_option', v_id, null,
    jsonb_build_object('option_kind', p_kind, 'label', p_label, 'sort_position', v_position),
    null
  );
  return query select 'created'::text, v_id;
end;
$function$;

-- Renames an option, or retires or restores it, at the version the caller saw. Outcomes: applied, unchanged,
-- invalid, denied, not_found, conflict (another version, or the label is in the list), rate_limited (restoring an
-- option into a list that holds 50 active options).
create function public.staff_change_credential_type_option(
  p_option_id uuid,
  p_expected_updated_at timestamptz,
  p_label text,
  p_retired boolean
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
  v_before public.credential_type_options;
  v_retired_at timestamptz;
begin
  if p_option_id is null
     or p_expected_updated_at is null
     or p_label is null
     or not public.professional_text_within(p_label, 80)
     or p_retired is null then
    return 'invalid';
  end if;
  v_staff := public.lock_current_capability_staff('manage_jurisdiction_configuration', null);
  if v_staff is null then
    return 'denied';
  end if;
  select o.* into v_before
  from public.credential_type_options as o
  where o.id = p_option_id;
  if not found then
    return 'not_found';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('credential_type_options|' || v_before.option_kind), 7311
  );
  select o.* into v_before
  from public.credential_type_options as o
  where o.id = p_option_id
  for no key update;
  if v_before.updated_at is distinct from p_expected_updated_at then
    return 'conflict';
  end if;
  if v_before.label = p_label and (v_before.retired_at is not null) = p_retired then
    return 'unchanged';
  end if;
  if v_before.retired_at is not null
     and not p_retired
     and (select count(*) from public.credential_type_options as o
          where o.option_kind = v_before.option_kind and o.retired_at is null) >= 50 then
    return 'rate_limited';
  end if;
  v_retired_at := case
    when not p_retired then null
    when v_before.retired_at is not null then v_before.retired_at
    else clock_timestamp()
  end;
  begin
    update public.credential_type_options as o
    set label = p_label,
        retired_at = v_retired_at,
        updated_at = clock_timestamp()
    where o.id = v_before.id;
  exception
    when unique_violation then
      return 'conflict';
  end;
  perform public.configuration_audit(
    v_staff, 'credential_type_option.changed', 'credential_type_option', v_before.id,
    jsonb_build_object('label', v_before.label, 'retired', v_before.retired_at is not null),
    jsonb_build_object('label', p_label, 'retired', p_retired),
    null
  );
  return 'applied';
end;
$function$;

-- Moves an option one place up or down in its list (it trades positions with its neighbour), at the version the
-- caller saw. Outcomes: applied, unchanged (already first or last), invalid, denied, not_found, conflict.
create function public.staff_move_credential_type_option(
  p_option_id uuid,
  p_expected_updated_at timestamptz,
  p_direction text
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
  v_before public.credential_type_options;
  v_other public.credential_type_options;
  v_time timestamptz;
begin
  if p_option_id is null
     or p_expected_updated_at is null
     or p_direction is null
     or p_direction not in ('up', 'down') then
    return 'invalid';
  end if;
  v_staff := public.lock_current_capability_staff('manage_jurisdiction_configuration', null);
  if v_staff is null then
    return 'denied';
  end if;
  select o.* into v_before
  from public.credential_type_options as o
  where o.id = p_option_id;
  if not found then
    return 'not_found';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('credential_type_options|' || v_before.option_kind), 7311
  );
  select o.* into v_before
  from public.credential_type_options as o
  where o.id = p_option_id
  for no key update;
  if v_before.updated_at is distinct from p_expected_updated_at then
    return 'conflict';
  end if;
  if p_direction = 'up' then
    select o.* into v_other
    from public.credential_type_options as o
    where o.option_kind = v_before.option_kind
      and o.id <> v_before.id
      and (o.sort_position, o.id) < (v_before.sort_position, v_before.id)
    order by o.sort_position desc, o.id desc
    limit 1
    for no key update;
  else
    select o.* into v_other
    from public.credential_type_options as o
    where o.option_kind = v_before.option_kind
      and o.id <> v_before.id
      and (o.sort_position, o.id) > (v_before.sort_position, v_before.id)
    order by o.sort_position, o.id
    limit 1
    for no key update;
  end if;
  if v_other.id is null then
    return 'unchanged';
  end if;
  v_time := clock_timestamp();
  update public.credential_type_options as o
  set sort_position = case when o.id = v_before.id then v_other.sort_position else v_before.sort_position end,
      updated_at = v_time
  where o.id in (v_before.id, v_other.id);
  perform public.configuration_audit(
    v_staff, 'credential_type_option.moved', 'credential_type_option', v_before.id,
    jsonb_build_object('sort_position', v_before.sort_position),
    jsonb_build_object('sort_position', v_other.sort_position, 'direction', p_direction),
    null
  );
  return 'applied';
end;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.credential_type_options_guard()
  from public, anon, authenticated, service_role;
revoke all on function public.credential_type_options(text)
  from public, anon, authenticated, service_role;
grant execute on function public.credential_type_options(text) to authenticated;
revoke all on function public.staff_credential_type_options()
  from public, anon, authenticated, service_role;
grant execute on function public.staff_credential_type_options() to authenticated;
revoke all on function public.staff_create_credential_type_option(text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_create_credential_type_option(text, text) to authenticated;
revoke all on function public.staff_change_credential_type_option(uuid, timestamptz, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_change_credential_type_option(uuid, timestamptz, text, boolean)
  to authenticated;
revoke all on function public.staff_move_credential_type_option(uuid, timestamptz, text)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_move_credential_type_option(uuid, timestamptz, text) to authenticated;

comment on table public.credential_type_options is
  'DEV-001 release 6: the staff-configured options for a licence claim''s licence type and an insurance claim''s type of cover (label, position, retirement); nothing seeded; never deleted; read and written only through its functions. A claim stores the chosen or typed text, so an option''s change never changes a claim.';
comment on function public.credential_type_options_guard() is
  'DEV-001 release 6 (trigger, every role): credential options are never deleted or truncated, and keep their id, list, creator and creation.';
comment on function public.credential_type_options(text) is
  'DEV-001 release 6: the active options of one list (license_type or coverage_type), in order (at most 50), for any caller with an active User; nothing otherwise.';
comment on function public.staff_credential_type_options() is
  'DEV-001 release 6: every credential option of both lists, retired ones included (at most 400), for manage_jurisdiction_configuration (global grant, aal2); nothing for anyone else.';
comment on function public.staff_create_credential_type_option(text, text) is
  'DEV-001 release 6 (manage_jurisdiction_configuration, global grant, aal2): adds an option at the end of its list; audited. Outcomes: created, invalid, denied, conflict, rate_limited (50 active options, or 200 in all).';
comment on function public.staff_change_credential_type_option(uuid, timestamptz, text, boolean) is
  'DEV-001 release 6 (manage_jurisdiction_configuration, global grant, aal2): renames an option or retires or restores it at the version seen; audited. Outcomes: applied, unchanged, invalid, denied, not_found, conflict, rate_limited (restoring into a list of 50 active options).';
comment on function public.staff_move_credential_type_option(uuid, timestamptz, text) is
  'DEV-001 release 6 (manage_jurisdiction_configuration, global grant, aal2): moves an option one place up or down in its list (trading positions with its neighbour) at the version seen; audited. Outcomes: applied, unchanged, invalid, denied, not_found, conflict.';
