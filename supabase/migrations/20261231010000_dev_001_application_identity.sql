-- DEV-001: the attorney application's identity step.
--
-- Configuration-driven and OFF until configured: nothing here is seeded or defaulted. For a jurisdiction, staff holding
-- manage_jurisdiction_configuration there may require an identity check, name the accepted identification types (each
-- says whether a back side is needed) and say whether a date of birth is collected. With no setting, no identity step
-- exists for that jurisdiction. Which types, where a date of birth is justified and how long files are kept are the
-- owner's decisions; nothing in this migration decides them.
--
-- Added: identity_requirements, attorney_identity_items, attorney_identity_item_documents (no API role touches them
-- directly); the identity_document resource kind (private bucket, a PDF, PNG or JPEG, owned by the applicant); the
-- functions staff_identity_requirements, staff_set_identity_requirements, attorney_identity_state,
-- attorney_save_identity_item, resource_begin_identity_document, attorney_resubmit_identity_item,
-- staff_identity_package, staff_decide_identity_item and the internal identity_items_incomplete.
--
-- Replaced forward from their latest bodies, with the identity branches added and every other rule unchanged:
-- resource_finalize_upload (20261229010000), resource_abandon_upload (20261229010000), resource_authorize_access
-- (20261229040000), has_resource_metadata_access (20261213010000) and attorney_submit_application (20261213010000).
-- A file is readable only by its owner and, once the item is no longer a draft, by staff holding the verification scope
-- for the item's jurisdiction (never on their own profile); every access is audited by resource_authorize_access.

create table public.identity_requirements (
  jurisdiction_id uuid primary key references public.jurisdictions (id),
  required boolean not null,
  date_of_birth_required boolean not null,
  id_types jsonb not null,
  changed_at timestamptz not null default clock_timestamp(),
  changed_by_user_id uuid references public.users (id),
  constraint identity_requirements_types_check check (jsonb_typeof(id_types) = 'array' and jsonb_array_length(id_types) <= 12)
);

create table public.attorney_identity_items (
  id uuid primary key default gen_random_uuid(),
  attorney_id uuid not null references public.attorney_profiles (id),
  jurisdiction_id uuid not null references public.jurisdictions (id),
  id_type text not null check (id_type collate "C" ~ '^[a-z_]{2,40}$'),
  date_of_birth date,
  state text not null default 'draft' check (state in ('draft', 'submitted', 'information_requested', 'accepted')),
  staff_note text check (staff_note is null or char_length(staff_note) between 1 and 500),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (attorney_id, jurisdiction_id)
);

create table public.attorney_identity_item_documents (
  resource_id uuid primary key references public.resources (id),
  item_id uuid not null references public.attorney_identity_items (id),
  side text not null check (side in ('front', 'back'))
);
create index attorney_identity_item_documents_item_idx on public.attorney_identity_item_documents (item_id);

alter table public.identity_requirements enable row level security;
alter table public.attorney_identity_items enable row level security;
alter table public.attorney_identity_item_documents enable row level security;
revoke all on table public.identity_requirements from public, anon, authenticated, service_role;
revoke all on table public.attorney_identity_items from public, anon, authenticated, service_role;
revoke all on table public.attorney_identity_item_documents from public, anon, authenticated, service_role;

alter table public.resources
  drop constraint resources_kind_v4_check,
  drop constraint resources_kind_context_v4_check;
alter table public.resources
  add constraint resources_kind_v5_check
    check (resource_kind in ('voice_memo', 'verification_artifact', 'document', 'practice_area_document', 'intake_document', 'identity_document')),
  add constraint resources_kind_context_v5_check
    check (
      (resource_kind = 'voice_memo' and mime_type in ('audio/webm', 'audio/mp4') and intake_id is not null and consultation_id is null)
      or (resource_kind = 'verification_artifact' and mime_type in ('application/pdf', 'image/png', 'image/jpeg') and intake_id is null and consultation_id is null)
      or (resource_kind = 'document' and mime_type in ('application/pdf', 'image/png', 'image/jpeg') and intake_id is null and consultation_id is not null)
      or (resource_kind = 'practice_area_document' and mime_type in ('application/pdf', 'image/png', 'image/jpeg') and intake_id is null and consultation_id is null)
      or (resource_kind = 'intake_document' and mime_type in ('application/pdf', 'image/png', 'image/jpeg') and intake_id is not null and consultation_id is null)
      or (resource_kind = 'identity_document' and mime_type in ('application/pdf', 'image/png', 'image/jpeg') and intake_id is null and consultation_id is null)
    );

-- Internal: is any identity item the attorney still owes complete? A jurisdiction counts when the attorney holds a
-- licence claim there and its requirement is on.
create function public.identity_items_incomplete(p_attorney uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select exists (
    select 1
    from public.identity_requirements as q
    where q.required
      and exists (select 1 from public.licenses as l where l.attorney_id = p_attorney and l.jurisdiction_id = q.jurisdiction_id)
      and not exists (
        select 1
        from public.attorney_identity_items as i
        join lateral (
          select t.value as t
          from jsonb_array_elements(q.id_types) as t(value)
          where t.value ->> 'code' = i.id_type
        ) as ty on true
        where i.attorney_id = p_attorney
          and i.jurisdiction_id = q.jurisdiction_id
          and (not q.date_of_birth_required or i.date_of_birth is not null)
          and exists (
            select 1 from public.attorney_identity_item_documents as d
            join public.resources as r on r.id = d.resource_id
            where d.item_id = i.id and d.side = 'front' and r.visibility_state = 'available'
          )
          and (
            coalesce((ty.t ->> 'back_required')::boolean, false) is not true
            or exists (
              select 1 from public.attorney_identity_item_documents as d
              join public.resources as r on r.id = d.resource_id
              where d.item_id = i.id and d.side = 'back' and r.visibility_state = 'available'
            )
          )
      )
  );
$function$;
revoke all on function public.identity_items_incomplete(uuid) from public, anon, authenticated, service_role;

-- Staff: the identity setting of a jurisdiction (manage_jurisdiction_configuration there).
create function public.staff_identity_requirements(p_jurisdiction uuid)
returns table (required boolean, date_of_birth_required boolean, id_types jsonb, changed_at timestamptz)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select q.required, q.date_of_birth_required, q.id_types, q.changed_at
  from public.identity_requirements as q
  where q.jurisdiction_id = p_jurisdiction
    and public.has_staff_capability('manage_jurisdiction_configuration', p_jurisdiction, false) is true;
$function$;

-- Outcomes: applied, unchanged, invalid, denied. Audited.
create function public.staff_set_identity_requirements(
  p_jurisdiction uuid,
  p_required boolean,
  p_date_of_birth_required boolean,
  p_id_types jsonb
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_user uuid;
  v_before public.identity_requirements;
  v_type jsonb;
  v_codes text[] := '{}';
begin
  if p_jurisdiction is null or p_required is null or p_date_of_birth_required is null
     or p_id_types is null or jsonb_typeof(p_id_types) <> 'array' or jsonb_array_length(p_id_types) > 12
     or (p_required and jsonb_array_length(p_id_types) = 0) then
    return 'invalid';
  end if;
  for v_type in select value from jsonb_array_elements(p_id_types) loop
    if jsonb_typeof(v_type) <> 'object'
       or (v_type ->> 'code') is null or (v_type ->> 'code') collate "C" !~ '^[a-z_]{2,40}$'
       or (v_type ->> 'label') is null or char_length(v_type ->> 'label') not between 1 and 60
       or jsonb_typeof(v_type -> 'back_required') <> 'boolean'
       or (v_type ->> 'code') = any (v_codes)
       or (select count(*) from jsonb_object_keys(v_type)) <> 3 then
      return 'invalid';
    end if;
    v_codes := v_codes || (v_type ->> 'code');
  end loop;
  if public.has_staff_capability('manage_jurisdiction_configuration', p_jurisdiction, false) is not true then
    return 'denied';
  end if;
  if not exists (select 1 from public.jurisdictions as j where j.id = p_jurisdiction) then
    return 'invalid';
  end if;
  select u.id into v_user from public.users as u where u.auth_user_id = auth.uid() and u.account_state = 'active';
  select * into v_before from public.identity_requirements as q where q.jurisdiction_id = p_jurisdiction for update;
  if found and v_before.required = p_required and v_before.date_of_birth_required = p_date_of_birth_required
     and v_before.id_types = p_id_types then
    return 'unchanged';
  end if;
  insert into public.identity_requirements as q (jurisdiction_id, required, date_of_birth_required, id_types, changed_by_user_id)
  values (p_jurisdiction, p_required, p_date_of_birth_required, p_id_types, v_user)
  on conflict (jurisdiction_id) do update
    set required = excluded.required, date_of_birth_required = excluded.date_of_birth_required,
        id_types = excluded.id_types, changed_at = clock_timestamp(), changed_by_user_id = excluded.changed_by_user_id;
  perform public.scheduling_audit(
    v_user, 'staff', 'identity_requirements.set', 'jurisdiction', p_jurisdiction,
    case when v_before.jurisdiction_id is null then null
      else jsonb_build_object('required', v_before.required, 'date_of_birth_required', v_before.date_of_birth_required, 'id_types', v_before.id_types) end,
    jsonb_build_object('required', p_required, 'date_of_birth_required', p_date_of_birth_required, 'id_types', p_id_types), null
  );
  return 'applied';
end;
$function$;

-- The applicant's own identity step: one entry per jurisdiction they hold a licence claim in that requires it.
create function public.attorney_identity_state()
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_profile public.attorney_profiles;
begin
  v_profile := public.lock_current_attorney_profile_preactivation(false, 'application');
  if v_profile.id is null then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'jurisdiction_id', q.jurisdiction_id,
      'jurisdiction_name', j.name,
      'date_of_birth_required', q.date_of_birth_required,
      'id_types', q.id_types,
      'item', (
        select jsonb_build_object(
          'id', i.id, 'id_type', i.id_type, 'date_of_birth', i.date_of_birth, 'state', i.state, 'staff_note', i.staff_note,
          'documents', coalesce((
            select jsonb_agg(jsonb_build_object('resource_id', d.resource_id, 'side', d.side) order by d.side)
            from public.attorney_identity_item_documents as d
            join public.resources as r on r.id = d.resource_id
            where d.item_id = i.id and r.visibility_state in ('pending', 'available')
          ), '[]'::jsonb)
        )
        from public.attorney_identity_items as i
        where i.attorney_id = v_profile.id and i.jurisdiction_id = q.jurisdiction_id
      )
    ) order by j.name)
    from public.identity_requirements as q
    join public.jurisdictions as j on j.id = q.jurisdiction_id
    where q.required
      and exists (select 1 from public.licenses as l where l.attorney_id = v_profile.id and l.jurisdiction_id = q.jurisdiction_id)
  ), '[]'::jsonb);
end;
$function$;

-- Outcomes: applied, invalid, denied, locked.
create function public.attorney_save_identity_item(p_jurisdiction uuid, p_id_type text, p_date_of_birth date)
returns table (outcome text, item_id uuid)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_req public.identity_requirements;
  v_item public.attorney_identity_items;
begin
  if p_jurisdiction is null or p_id_type is null then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  v_profile := public.lock_current_attorney_profile_preactivation(true, 'application');
  if v_profile.id is null or v_profile.profile_state in ('suspended', 'removed') then
    return query select 'denied'::text, null::uuid;
    return;
  end if;
  select * into v_req from public.identity_requirements as q where q.jurisdiction_id = p_jurisdiction and q.required;
  if not found
     or not exists (select 1 from public.licenses as l where l.attorney_id = v_profile.id and l.jurisdiction_id = p_jurisdiction)
     or not exists (select 1 from jsonb_array_elements(v_req.id_types) as t(value) where t.value ->> 'code' = p_id_type)
     or (v_req.date_of_birth_required and (p_date_of_birth is null or p_date_of_birth > current_date - interval '18 years' or p_date_of_birth < date '1900-01-01'))
     or (not v_req.date_of_birth_required and p_date_of_birth is not null) then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  select * into v_item from public.attorney_identity_items as i
  where i.attorney_id = v_profile.id and i.jurisdiction_id = p_jurisdiction for update;
  if found and v_item.state not in ('draft', 'information_requested') then
    return query select 'locked'::text, v_item.id;
    return;
  end if;
  if not found then
    insert into public.attorney_identity_items (attorney_id, jurisdiction_id, id_type, date_of_birth)
    values (v_profile.id, p_jurisdiction, p_id_type, p_date_of_birth)
    returning * into v_item;
  else
    update public.attorney_identity_items
    set id_type = p_id_type, date_of_birth = p_date_of_birth, updated_at = clock_timestamp()
    where id = v_item.id returning * into v_item;
    -- A back side is dropped when the new type needs none.
    if not coalesce((select (t.value ->> 'back_required')::boolean from jsonb_array_elements(v_req.id_types) as t(value) where t.value ->> 'code' = p_id_type), false) then
      update public.resources set visibility_state = 'rejected'
      where id in (select d.resource_id from public.attorney_identity_item_documents as d where d.item_id = v_item.id and d.side = 'back')
        and visibility_state in ('pending', 'available');
    end if;
  end if;
  perform public.scheduling_audit(v_profile.user_id, 'attorney', 'identity_item.saved', 'attorney_identity_item', v_item.id,
    null, jsonb_build_object('jurisdiction_id', p_jurisdiction, 'id_type', p_id_type), null);
  return query select 'applied'::text, v_item.id;
end;
$function$;

-- Outcomes: created, invalid, denied, locked.
create function public.resource_begin_identity_document(
  p_item uuid, p_side text, p_mime_type text, p_byte_size bigint, p_content_digest text
)
returns table (outcome text, resource_id uuid)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_profile public.attorney_profiles;
  v_item public.attorney_identity_items;
  v_req public.identity_requirements;
  v_resource uuid;
  v_back boolean;
begin
  if p_item is null or p_side is null or p_side not in ('front', 'back')
     or p_mime_type is null or p_mime_type not in ('application/pdf', 'image/png', 'image/jpeg')
     or p_byte_size is null or p_byte_size not between 1 and 1000000
     or p_content_digest is null or p_content_digest collate "C" !~ '^sha256:[0-9a-f]{64}$' then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  v_profile := public.lock_current_attorney_profile_preactivation(false, 'application');
  if v_profile.id is null or v_profile.profile_state in ('suspended', 'removed') then
    return query select 'denied'::text, null::uuid;
    return;
  end if;
  select * into v_item from public.attorney_identity_items as i
  where i.id = p_item and i.attorney_id = v_profile.id for no key update;
  if not found then
    return query select 'denied'::text, null::uuid;
    return;
  end if;
  if v_item.state not in ('draft', 'information_requested') then
    return query select 'locked'::text, null::uuid;
    return;
  end if;
  select * into v_req from public.identity_requirements as q where q.jurisdiction_id = v_item.jurisdiction_id;
  select coalesce((t.value ->> 'back_required')::boolean, false) into v_back
  from jsonb_array_elements(v_req.id_types) as t(value) where t.value ->> 'code' = v_item.id_type;
  if p_side = 'back' and coalesce(v_back, false) is not true then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  -- A new file for a side replaces the previous one (kept, no longer shown).
  update public.resources set visibility_state = 'rejected'
  where id in (select d.resource_id from public.attorney_identity_item_documents as d where d.item_id = v_item.id and d.side = p_side)
    and visibility_state in ('pending', 'available');
  v_resource := gen_random_uuid();
  insert into public.resources (
    id, resource_kind, owner_user_id, intake_id, consultation_id,
    storage_bucket, storage_object_path, mime_type, byte_size, content_digest, visibility_state, retention_state
  ) values (
    v_resource, 'identity_document', v_profile.user_id, null, null,
    'rosuno-private-resources', 'resources/' || v_resource::text || '/original',
    p_mime_type, p_byte_size, p_content_digest, 'pending', 'active'
  );
  insert into public.attorney_identity_item_documents (resource_id, item_id, side) values (v_resource, v_item.id, p_side);
  perform public.scheduling_audit(v_profile.user_id, 'attorney', 'resource_upload_started', 'resource', v_resource,
    null, jsonb_build_object('resource_kind', 'identity_document', 'side', p_side, 'mime_type', p_mime_type, 'byte_size', p_byte_size), null);
  return query select 'created'::text, v_resource;
end;
$function$;

-- The applicant sends a corrected item back (only the item changes; the application stays under review).
-- Outcomes: applied, invalid (incomplete), denied, locked.
create function public.attorney_resubmit_identity_item(p_item uuid)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_item public.attorney_identity_items;
begin
  v_profile := public.lock_current_attorney_profile_preactivation(false, 'application');
  if v_profile.id is null or p_item is null then
    return 'denied';
  end if;
  select * into v_item from public.attorney_identity_items as i
  where i.id = p_item and i.attorney_id = v_profile.id for update;
  if not found then
    return 'denied';
  end if;
  if v_item.state <> 'information_requested' then
    return 'locked';
  end if;
  if public.identity_items_incomplete(v_profile.id) then
    return 'invalid';
  end if;
  update public.attorney_identity_items set state = 'submitted', staff_note = null, updated_at = clock_timestamp() where id = v_item.id;
  perform public.scheduling_audit(v_profile.user_id, 'attorney', 'identity_item.resubmitted', 'attorney_identity_item', v_item.id, null, null, null);
  return 'applied';
end;
$function$;

-- Staff: the identity items of one applicant, in jurisdictions where the caller holds the verification scope (never
-- the caller's own profile). Dates of birth appear here only.
create function public.staff_identity_package(p_attorney uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', i.id, 'jurisdiction_id', i.jurisdiction_id, 'jurisdiction_name', j.name, 'id_type', i.id_type,
    'id_type_label', coalesce((select t.value ->> 'label' from jsonb_array_elements(q.id_types) as t(value) where t.value ->> 'code' = i.id_type), i.id_type),
    'date_of_birth', i.date_of_birth, 'state', i.state, 'staff_note', i.staff_note,
    'documents', coalesce((
      select jsonb_agg(jsonb_build_object('resource_id', d.resource_id, 'side', d.side) order by d.side)
      from public.attorney_identity_item_documents as d
      join public.resources as r on r.id = d.resource_id
      where d.item_id = i.id and r.visibility_state = 'available'
    ), '[]'::jsonb)
  ) order by j.name), '[]'::jsonb)
  from public.attorney_identity_items as i
  join public.jurisdictions as j on j.id = i.jurisdiction_id
  left join public.identity_requirements as q on q.jurisdiction_id = i.jurisdiction_id
  where i.attorney_id = p_attorney
    and i.state <> 'draft'
    and public.has_manage_attorney_verification_scope(i.jurisdiction_id, false)
    and not exists (select 1 from public.attorney_profiles as p where p.id = i.attorney_id and p.user_id = (select u.id from public.users as u where u.auth_user_id = auth.uid()));
$function$;

-- Staff records the outcome of reviewing one item: accepted, or information_requested with a note the applicant sees.
-- Outcomes: applied, invalid, denied, locked.
create function public.staff_decide_identity_item(p_item uuid, p_decision text, p_note text)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_user uuid;
  v_item public.attorney_identity_items;
begin
  if p_item is null or p_decision is null or p_decision not in ('accepted', 'information_requested')
     or (p_decision = 'information_requested' and (p_note is null or char_length(p_note) not between 1 and 500)) then
    return 'invalid';
  end if;
  select u.id into v_user from public.users as u where u.auth_user_id = auth.uid() and u.account_state = 'active';
  select * into v_item from public.attorney_identity_items as i where i.id = p_item for update;
  if not found
     or public.has_manage_attorney_verification_scope(v_item.jurisdiction_id, false) is not true
     or exists (select 1 from public.attorney_profiles as p where p.id = v_item.attorney_id and p.user_id = v_user) then
    return 'denied';
  end if;
  if v_item.state <> 'submitted' then
    return 'locked';
  end if;
  update public.attorney_identity_items
  set state = p_decision, staff_note = case when p_decision = 'information_requested' then p_note else null end,
      updated_at = clock_timestamp()
  where id = v_item.id;
  perform public.scheduling_audit(v_user, 'staff', 'identity_item.' || p_decision, 'attorney_identity_item', v_item.id,
    jsonb_build_object('state', v_item.state), jsonb_build_object('state', p_decision), null);
  return 'applied';
end;
$function$;

revoke all on function public.staff_identity_requirements(uuid) from public, anon, authenticated, service_role;
revoke all on function public.staff_set_identity_requirements(uuid, boolean, boolean, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.attorney_identity_state() from public, anon, authenticated, service_role;
revoke all on function public.attorney_save_identity_item(uuid, text, date) from public, anon, authenticated, service_role;
revoke all on function public.resource_begin_identity_document(uuid, text, text, bigint, text) from public, anon, authenticated, service_role;
revoke all on function public.attorney_resubmit_identity_item(uuid) from public, anon, authenticated, service_role;
revoke all on function public.staff_identity_package(uuid) from public, anon, authenticated, service_role;
revoke all on function public.staff_decide_identity_item(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.staff_identity_requirements(uuid) to authenticated;
grant execute on function public.staff_set_identity_requirements(uuid, boolean, boolean, jsonb) to authenticated;
grant execute on function public.attorney_identity_state() to authenticated;
grant execute on function public.attorney_save_identity_item(uuid, text, date) to authenticated;
grant execute on function public.resource_begin_identity_document(uuid, text, text, bigint, text) to authenticated;
grant execute on function public.attorney_resubmit_identity_item(uuid) to authenticated;
grant execute on function public.staff_identity_package(uuid) to authenticated;
grant execute on function public.staff_decide_identity_item(uuid, text, text) to authenticated;

-- ---- Replaced forward (identity branches added) ----

create or replace function public.resource_finalize_upload(p_resource_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_user uuid;
  v_client uuid;
  v_actor_type text;
  v_resource public.resources;
  v_intake_state text;
  v_stored boolean;
  v_kind text;
  v_consultation uuid;
begin
  if p_resource_id is null then
    return 'not_found';
  end if;
  select r.resource_kind, r.consultation_id into v_kind, v_consultation
  from public.resources as r
  where r.id = p_resource_id;
  if v_kind = 'document' then
    return public.document_finalize_upload(p_resource_id, v_consultation);
  end if;
  v_user := public.lock_current_active_user();
  if v_user is null then
    return 'not_found';
  end if;
  select r.* into v_resource
  from public.resources as r
  where r.id = p_resource_id
    and r.owner_user_id = v_user
  for update;
  if not found then
    return 'not_found';
  end if;
  if v_resource.visibility_state <> 'pending' then
    return 'not_pending';
  end if;
  if v_resource.resource_kind = 'voice_memo' then
    select l.client_id into v_client from public.lock_current_client() as l;
    if v_client is null then
      return 'not_found';
    end if;
    select i.state into v_intake_state
    from public.intakes as i
    where i.id = v_resource.intake_id
      and i.client_id = v_client
    for share;
    if not found then
      return 'not_found';
    end if;
    v_intake_state := public.intake_expire_if_due(v_resource.intake_id);
    if v_intake_state <> 'draft' then
      return 'not_editable';
    end if;
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('voice_memo|' || v_resource.intake_id::text), 7301
    );
    if exists (
      select 1
      from public.resources as other
      where other.intake_id = v_resource.intake_id
        and other.resource_kind = 'voice_memo'
        and other.visibility_state = 'available'
    ) then
      return 'already_exists';
    end if;
    v_actor_type := 'client';
  elsif v_resource.resource_kind = 'intake_document' then
    -- DEV-001 (booking materials): as the voice memo, while the client's own Intake is a draft.
    select l.client_id into v_client from public.lock_current_client() as l;
    if v_client is null then
      return 'not_found';
    end if;
    select i.state into v_intake_state
    from public.intakes as i
    where i.id = v_resource.intake_id
      and i.client_id = v_client
    for share;
    if not found then
      return 'not_found';
    end if;
    v_intake_state := public.intake_expire_if_due(v_resource.intake_id);
    if v_intake_state <> 'draft' then
      return 'not_editable';
    end if;
    v_actor_type := 'client';
  elsif v_resource.resource_kind = 'verification_artifact' then
    if public.has_manage_attorney_verification_scope(null, true) is not true then
      return 'denied';
    end if;
    v_actor_type := 'staff';
  elsif v_resource.resource_kind = 'identity_document' then
    -- DEV-001 identity step: the owner (application scope), while the linked item is editable.
    if public.attorney_assurance_met('application') is not true then
      return 'denied';
    end if;
    if not exists (
      select 1
      from public.attorney_identity_item_documents as d
      join public.attorney_identity_items as q on q.id = d.item_id
      where d.resource_id = v_resource.id
        and q.attorney_id in (select p.id from public.attorney_profiles as p where p.user_id = v_user)
        and q.state in ('draft', 'information_requested')
    ) then
      return 'not_editable';
    end if;
    v_actor_type := 'attorney';
  elsif v_resource.resource_kind = 'practice_area_document' then
    -- DEV-001 pass 5: the owner at aal2, while the linked request is editable.
    -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (application scope).
    if public.attorney_assurance_met('application') is not true then
      return 'denied';
    end if;
    if not exists (
      select 1
      from public.practice_area_request_documents as d
      join public.practice_area_requests as q on q.id = d.request_id
      where d.resource_id = v_resource.id
        and q.attorney_id in (select p.id from public.attorney_profiles as p where p.user_id = v_user)
        and q.state in ('draft', 'information_requested')
    ) then
      return 'not_editable';
    end if;
    v_actor_type := 'attorney';
  else
    return 'not_found';
  end if;
  if to_regclass('storage.objects') is not null then
    execute
      'select exists (select 1 from storage.objects as o where o.bucket_id = $1 and o.name = $2 '
      || 'and o.metadata ->> ''size'' = $3 and o.metadata ->> ''mimetype'' = $4)'
      into v_stored
      using v_resource.storage_bucket, v_resource.storage_object_path,
        v_resource.byte_size::text, v_resource.mime_type;
    if v_stored is not true then
      return 'not_stored';
    end if;
  end if;
  update public.resources
  set visibility_state = 'available'
  where id = v_resource.id;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_user, v_actor_type, 'resource_upload_completed', 'resource', v_resource.id,
    jsonb_build_object('visibility_state', 'pending'),
    jsonb_build_object(
      'resource_kind', v_resource.resource_kind,
      'visibility_state', 'available'
    ),
    null, null, null, statement_timestamp()
  );
  return 'available';
end;
$function$;
create or replace function public.resource_abandon_upload(p_resource_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_user uuid;
  v_resource public.resources;
  v_actor_type text;
begin
  if p_resource_id is null then
    return 'not_found';
  end if;
  v_user := public.lock_current_active_user();
  if v_user is null then
    return 'not_found';
  end if;
  select r.* into v_resource
  from public.resources as r
  where r.id = p_resource_id
    and r.owner_user_id = v_user
  for update;
  if not found then
    return 'not_found';
  end if;
  if v_resource.visibility_state <> 'pending' then
    return 'not_pending';
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): a practice-area document under the rule that begins and finalizes
  -- it: aal2, or aal1 for a never-enrolled account (application scope).
  if v_resource.resource_kind in ('practice_area_document', 'identity_document')
     and public.attorney_assurance_met('application') is not true then
    return 'not_found';
  end if;
  v_actor_type := case v_resource.resource_kind
    when 'voice_memo' then 'client'
    when 'intake_document' then 'client'
    when 'verification_artifact' then 'staff'
    when 'practice_area_document' then 'attorney'
    when 'identity_document' then 'attorney'
    else (
      select case when x.client_user_id = v_user then 'client' else 'attorney' end
      from public.consultation_context(v_resource.consultation_id) as x
    )
  end;
  update public.resources
  set visibility_state = 'rejected'
  where id = v_resource.id;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_user,
    coalesce(v_actor_type, 'client'),
    'resource_upload_abandoned', 'resource', v_resource.id,
    jsonb_build_object('visibility_state', 'pending'),
    jsonb_build_object(
      'resource_kind', v_resource.resource_kind,
      'visibility_state', 'rejected'
    ),
    null, null, null, statement_timestamp()
  );
  return 'rejected';
end;
$function$;
create or replace function public.resource_authorize_access(p_resource_id uuid, p_resource_kind text)
returns table (outcome text, object_path text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_identity_item public.attorney_identity_items;
  v_user uuid;
  v_resource public.resources;
  v_authorized boolean := false;
  v_actor_type text;
  v_jurisdiction uuid;
  v_context record;
  v_pa_request public.practice_area_requests;
begin
  if p_resource_id is null
     or p_resource_kind is null
     or p_resource_kind not in ('voice_memo', 'verification_artifact', 'document', 'practice_area_document', 'intake_document', 'identity_document') then
    return query select 'refused'::text, null::text;
    return;
  end if;
  v_user := public.lock_current_active_user();
  if v_user is null then
    return query select 'refused'::text, null::text;
    return;
  end if;
  select r.* into v_resource
  from public.resources as r
  where r.id = p_resource_id
    and r.resource_kind = p_resource_kind
  for share;
  if not found then
    return query select 'refused'::text, null::text;
    return;
  end if;
  if v_resource.resource_kind = 'intake_document' then
    -- DEV-001 (booking materials): the client who owns the Intake, or the attorney of an accepted Request for it once
    -- the disclosure switch is set and the attorney's attestation is recorded.
    v_actor_type := 'client';
    v_authorized := exists (
      select 1
      from public.intakes as i
      join public.client_profiles as c on c.id = i.client_id
      where i.id = v_resource.intake_id
        and c.user_id = v_user
    );
    if not v_authorized and public.request_materials_open(v_user, v_resource.intake_id) is not null then
      v_actor_type := 'attorney';
      v_authorized := true;
    end if;
    -- DEV-001 (document removal): a document the client removed before submitting is retained but opens for no one.
    if exists (select 1 from public.intake_document_removals as x where x.resource_id = v_resource.id) then
      v_authorized := false;
    end if;
  elsif v_resource.resource_kind = 'voice_memo' then
    v_actor_type := 'client';
    v_authorized := exists (
      select 1
      from public.intakes as i
      join public.client_profiles as c on c.id = i.client_id
      where i.id = v_resource.intake_id
        and c.user_id = v_user
    ) or (
      not exists (
        select 1 from public.attorney_profiles as p where p.user_id = v_user
      )
      and exists (
        select 1
        from public.resource_sharing_grants as g
        where g.resource_id = v_resource.id
          and g.recipient_user_id = v_user
          and g.granted_at <= statement_timestamp()
          and (g.expires_at is null or g.expires_at > statement_timestamp())
          and (g.revoked_at is null or g.revoked_at > statement_timestamp())
      )
    );
    -- DEV-001 (booking materials): and the attorney of an accepted Request for the Intake under the same conditions.
    if not v_authorized and public.request_materials_open(v_user, v_resource.intake_id) is not null then
      v_actor_type := 'attorney';
      v_authorized := true;
    end if;
  elsif v_resource.resource_kind = 'document' then
    select x.* into v_context from public.consultation_context(v_resource.consultation_id) as x;
    if v_user = v_context.client_user_id then
      v_actor_type := 'client';
    elsif v_user = v_context.attorney_user_id
          and public.current_session_aal2() is true
          and exists (
            select 1 from public.attorney_profiles as p
            where p.id = v_context.attorney_id and p.user_id = v_user and p.profile_state = 'approved'
          ) then
      v_actor_type := 'attorney';
    end if;
    if v_actor_type is not null then
      v_jurisdiction := v_context.jurisdiction_id;
      if v_resource.owner_user_id = v_user then
        v_authorized := true;
      else
        -- The recipient's grants of this document are locked by identity alone (waiting for a revocation in
        -- progress), then read again at clock_timestamp(): a revocation committed while this access waited is honoured.
        perform 1
        from public.resource_sharing_grants as g
        where g.resource_id = v_resource.id
          and g.recipient_user_id = v_user
          and g.context_type = 'consultation'
          and g.context_id = v_resource.consultation_id
          and g.purpose_code = 'consultation_document_exchange'
        for share;
        v_authorized := exists (
          select 1
          from public.resource_sharing_grants as g
          where g.resource_id = v_resource.id
            and g.recipient_user_id = v_user
            and g.context_type = 'consultation'
            and g.context_id = v_resource.consultation_id
            and g.purpose_code = 'consultation_document_exchange'
            and g.granted_at <= clock_timestamp()
            and (g.expires_at is null or g.expires_at > clock_timestamp())
            and (g.revoked_at is null or g.revoked_at > clock_timestamp())
        );
      end if;
    end if;
  elsif v_resource.resource_kind = 'identity_document' then
    -- DEV-001 identity step: the owner (application scope), or verification staff in the item's jurisdiction once the
    -- item is no longer a draft (never on their own attorney profile). Every access is audited below.
    select q.* into v_identity_item
    from public.attorney_identity_item_documents as d
    join public.attorney_identity_items as q on q.id = d.item_id
    where d.resource_id = v_resource.id;
    v_jurisdiction := v_identity_item.jurisdiction_id;
    if v_resource.owner_user_id = v_user and public.attorney_assurance_met('application') is true then
      v_actor_type := 'attorney';
      v_authorized := true;
    elsif v_identity_item.id is not null
          and v_identity_item.state <> 'draft'
          and public.has_manage_attorney_verification_scope(v_identity_item.jurisdiction_id, false)
          and not exists (
            select 1 from public.attorney_profiles as p
            where p.id = v_identity_item.attorney_id and p.user_id = v_user
          ) then
      v_actor_type := 'staff';
      v_authorized := true;
    end if;
  elsif v_resource.resource_kind = 'practice_area_document' then
    -- DEV-001 pass 5: the owner at aal2, or verification staff in the request's jurisdiction once it is no longer a
    -- draft (never on their own attorney profile).
    select q.* into v_pa_request
    from public.practice_area_request_documents as d
    join public.practice_area_requests as q on q.id = d.request_id
    where d.resource_id = v_resource.id;
    v_jurisdiction := v_pa_request.jurisdiction_id;
    -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (application scope).
    if v_resource.owner_user_id = v_user and public.attorney_assurance_met('application') is true then
      v_actor_type := 'attorney';
      v_authorized := true;
    elsif v_pa_request.id is not null
          and v_pa_request.state <> 'draft'
          and public.has_manage_attorney_verification_scope(v_pa_request.jurisdiction_id, false)
          and not exists (
            select 1 from public.attorney_profiles as p
            where p.id = v_pa_request.attorney_id and p.user_id = v_user
          ) then
      v_actor_type := 'staff';
      v_authorized := true;
    end if;
  else
    v_actor_type := 'staff';
    select e.jurisdiction_id into v_jurisdiction
    from public.verification_evidence as e
    where e.source_type = 'uploaded_artifact'
      and e.source_reference = v_resource.id::text
      and public.has_manage_attorney_verification_scope(e.jurisdiction_id, false)
      and not exists (
        select 1
        from public.verification_evidence_subjects as s
        join public.attorney_profiles as p
          on p.id = coalesce(
            (select l.attorney_id from public.licenses as l where l.id = s.license_id),
            (select x.attorney_id from public.insurance_records as x where x.id = s.insurance_record_id),
            (select d.attorney_id from public.discipline_records as d where d.id = s.discipline_record_id),
            (select a.attorney_id from public.practice_area_authorisations as a
              where a.id = s.practice_area_authorisation_id)
          )
        where s.verification_evidence_id = e.id
          and p.user_id = v_user
      )
    limit 1;
    v_authorized := found;
  end if;
  if not v_authorized then
    return query select 'refused'::text, null::text;
    return;
  end if;
  if v_resource.visibility_state <> 'available' or v_resource.retention_state <> 'active' then
    return query select 'not_available'::text, null::text;
    return;
  end if;
  if public.resource_under_legal_hold(v_resource.id) then
    return query select 'held'::text, null::text;
    return;
  end if;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_user, v_actor_type, 'resource_access_authorized', 'resource', v_resource.id,
    null,
    jsonb_build_object(
      'resource_kind', v_resource.resource_kind,
      'access', 'signed_url'
    ),
    null, null, v_jurisdiction, statement_timestamp()
  );
  return query select 'authorized'::text, v_resource.storage_object_path;
end;
$function$;
create or replace function public.has_resource_metadata_access(required_resource_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select exists (
    select 1
    from public.resources as r
    join public.users as caller
      on caller.auth_user_id = auth.uid()
    where r.id = required_resource_id
      and (
        r.resource_kind not in ('document', 'practice_area_document', 'identity_document')
        or public.current_session_aal2() is true
        -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (application scope).
        or (r.resource_kind in ('practice_area_document', 'identity_document') and public.attorney_assurance_met('application') is true)
        or not exists (
          select 1 from public.attorney_profiles as p where p.user_id = caller.id
        )
      )
      and (
        r.owner_user_id = caller.id
        -- DEV-001 pass 5: verification staff in a practice-area document's request jurisdiction once it is no longer
        -- a draft (never on their own attorney profile).
        or (
          r.resource_kind = 'practice_area_document'
          and exists (
            select 1
            from public.practice_area_request_documents as d
            join public.practice_area_requests as q on q.id = d.request_id
            where d.resource_id = r.id
              and q.state <> 'draft'
              and public.has_manage_attorney_verification_scope(q.jurisdiction_id, false)
              and not exists (
                select 1 from public.attorney_profiles as p
                where p.id = q.attorney_id and p.user_id = caller.id
              )
          )
        )
        or (
          r.resource_kind = 'identity_document'
          and exists (
            select 1
            from public.attorney_identity_item_documents as d
            join public.attorney_identity_items as q on q.id = d.item_id
            where d.resource_id = r.id
              and q.state <> 'draft'
              and public.has_manage_attorney_verification_scope(q.jurisdiction_id, false)
              and not exists (
                select 1 from public.attorney_profiles as p
                where p.id = q.attorney_id and p.user_id = caller.id
              )
          )
        )
        or exists (
          select 1
          from public.intakes as i
          join public.client_profiles as c
            on c.id = i.client_id
          where i.id = r.intake_id
            and c.user_id = caller.id
        )
        or (
          r.resource_kind <> 'verification_artifact'
          and not (
            r.intake_id is not null
            and exists (
              select 1
              from public.attorney_profiles as p
              where p.user_id = caller.id
            )
          )
          and exists (
            select 1
            from public.resource_sharing_grants as g
            where g.resource_id = r.id
              and g.recipient_user_id = caller.id
              and g.granted_at <= statement_timestamp()
              and (
                g.expires_at is null
                or g.expires_at > statement_timestamp()
              )
              and (
                g.revoked_at is null
                or g.revoked_at > statement_timestamp()
              )
          )
        )
      )
  );
$function$;
create or replace function public.attorney_submit_application()
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_before public.attorney_profiles;
  v_after public.attorney_profiles;
  v_time timestamptz;
  v_draft public.practice_area_requests;
  v_request public.practice_area_requests;
  v_event uuid;
begin
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (application scope).
  v_before := public.lock_current_attorney_profile_preactivation(true, 'application');
  if v_before.id is null
     or v_before.profile_state in ('suspended', 'removed') then
    return 'denied';
  end if;
  if v_before.profile_state <> 'applicant' then
    return 'locked';
  end if;
  -- DEV-001 pass 5: every application draft of the caller is checked first, with its membership and itself locked;
  -- any refusal answers invalid and leaves everything as it was.
  for v_draft in
    select r.* from public.practice_area_requests as r
    where r.attorney_id = v_before.id and r.state = 'draft' and r.origin = 'application'
    order by r.created_at, r.id
  loop
    perform 1
    from public.practice_area_authorisations as z
    where z.attorney_id = v_draft.attorney_id
      and z.jurisdiction_id = v_draft.jurisdiction_id
      and z.practice_area_id = v_draft.practice_area_id
    for no key update;
    select r.* into v_request
    from public.practice_area_requests as r
    where r.id = v_draft.id
    for no key update;
    if public.practice_area_request_submit_check(v_request) <> 'ok' then
      return 'invalid';
    end if;
  end loop;
  -- DEV-001 identity step: where a jurisdiction the applicant claims requires an identity check, its item must be
  -- complete first (any refusal: invalid, nothing changed).
  if public.identity_items_incomplete(v_before.id) then
    return 'invalid';
  end if;
  update public.attorney_profiles as p
  set profile_state = 'under_review'
  where p.id = v_before.id
  returning p.* into v_after;
  v_time := clock_timestamp();
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_before.user_id, 'attorney', 'attorney_application_submitted',
    'attorney_profile', v_before.id,
    jsonb_build_object('profile_state', v_before.profile_state),
    jsonb_build_object('profile_state', v_after.profile_state),
    null, null, null, v_time
  )
  returning id into v_event;
  -- DEV-001 pass 5: then each application draft is submitted with its membership, event and audit event.
  for v_request in
    select r.* from public.practice_area_requests as r
    where r.attorney_id = v_before.id and r.state = 'draft' and r.origin = 'application'
    order by r.created_at, r.id
  loop
    perform public.practice_area_request_apply_submission(v_request, v_before.user_id);
  end loop;
  update public.attorney_identity_items
  set state = 'submitted', updated_at = v_time
  where attorney_id = v_before.id and state in ('draft', 'information_requested');
  -- DEV-001 pass 7: the applicant's Notification, sourced from this submission's audit event.
  perform public.notification_emit(
    v_before.user_id, 'application_submitted', 'attorney_profile.application_submitted', v_event
  );
  return 'applied';
end;
$function$;
