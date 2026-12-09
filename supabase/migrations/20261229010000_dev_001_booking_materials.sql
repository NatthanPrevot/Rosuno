-- DEV-001: booking materials (the optional written note, voice memo and documents of a Talk Now or scheduled booking,
-- and the attorney's access to them after accepting the Request; the owner's disclosure model of 2026-12-09).
--
-- The written note (consultation_requests.client_message) and the voice memo (an Intake resource) exist already. This
-- migration adds the documents and the disclosure:
--
-- 1. Documents of the booking are Intake resources of the new kind intake_document (PDF, PNG or JPEG; the S3 byte
--    ceiling and lifecycle; at most five per Intake), begun by intake_document_begin while the client's own Intake is a
--    draft, exactly as the voice memo is. They are not consultation documents (no Consultation exists yet) and do not
--    use the S10 window rules. resource_finalize_upload, resource_abandon_upload and resource_authorize_access are
--    replaced forward (latest: 20261213010000) with the new kind; every other branch is unchanged, the canonical lock
--    order and the grant re-read are kept.
-- 2. Disclosure to the attorney. Nothing of the note, the voice memo or the documents is disclosed before the Request
--    is accepted, and not afterwards unless ALL of these hold: (a) the Request is the attorney's own and accepted; (b)
--    the platform's disclosure switch is set (request_material_disclosure.enabled, off until staff with the policy
--    configuration grant set it, with the version code of the attestation text then in force); (c) the attorney has
--    recorded the attestation of that version for this Request (request_material_attestations); (d) the attorney is
--    approved at aal2. The wording of the attestation and what a conflict check requires are counsel's and the owner's:
--    only their version code is stored here, and nothing is decided here about either.
-- 3. attorney_request_materials_state / attorney_request_materials / attorney_attest_request_materials give the
--    attorney the state, the materials (the note text and the voice memo and document resources, each opened through
--    resource_authorize_access, which audits the access) and the attestation. Reading the materials is itself audited.
-- 4. staff_request_material_disclosure / staff_set_request_material_disclosure: the switch's read and its command
--    (manage_policy_configuration, global, aal2), audited.
-- Row level security is on for both new tables with every API role stripped of table privileges; each function is
-- EXECUTE for authenticated only, except the internal predicate, which is executable by no API role.

create table public.request_material_disclosure (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  attestation_version text check (attestation_version ~ '^[a-z0-9][a-z0-9_.-]{0,31}$'),
  changed_at timestamptz not null default clock_timestamp(),
  check (not enabled or attestation_version is not null)
);
insert into public.request_material_disclosure (singleton, enabled) values (true, false);

create table public.request_material_attestations (
  request_id uuid primary key references public.consultation_requests (id) on delete cascade,
  attorney_id uuid not null references public.attorney_profiles (id),
  attestation_version text not null check (attestation_version ~ '^[a-z0-9][a-z0-9_.-]{0,31}$'),
  attested_at timestamptz not null default clock_timestamp()
);

alter table public.request_material_disclosure enable row level security;
alter table public.request_material_attestations enable row level security;
revoke all on table public.request_material_disclosure from public, anon, authenticated, service_role;
revoke all on table public.request_material_attestations from public, anon, authenticated, service_role;

-- Internal: the Request id through which the user (an attorney) may open the Intake's materials now, or null.
create function public.request_materials_open(p_user uuid, p_intake_id uuid)
returns uuid
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select r.id
  from public.attorney_profiles as p
  join public.consultation_requests as r on r.selected_attorney_id = p.id
  join public.request_material_disclosure as d on d.enabled
  join public.request_material_attestations as a
    on a.request_id = r.id and a.attorney_id = p.id and a.attestation_version = d.attestation_version
  where p.user_id = p_user
    and p.profile_state = 'approved'
    and public.current_session_aal2() is true
    and r.intake_id = p_intake_id
    and r.state = 'accepted'
  limit 1;
$function$;

-- Begins the upload of a document of the caller's own draft Intake (as resource_begin_voice_memo).
create function public.intake_document_begin(
  p_intake_id uuid, p_mime_type text, p_byte_size bigint, p_content_digest text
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
  v_user uuid;
  v_client uuid;
  v_state text;
  v_resource uuid;
begin
  if p_intake_id is null
     or p_mime_type is null
     or p_mime_type not in ('application/pdf', 'image/png', 'image/jpeg')
     or p_byte_size is null
     or p_byte_size not between 1 and 1000000
     or p_content_digest is null
     or p_content_digest collate "C" !~ '^sha256:[0-9a-f]{64}$' then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  select l.user_id, l.client_id into v_user, v_client from public.lock_current_client() as l;
  if v_client is null then
    return query select 'not_found'::text, null::uuid;
    return;
  end if;
  select i.state into v_state
  from public.intakes as i
  where i.id = p_intake_id and i.client_id = v_client
  for share;
  if not found then
    return query select 'not_found'::text, null::uuid;
    return;
  end if;
  v_state := public.intake_expire_if_due(p_intake_id);
  if v_state <> 'draft' then
    return query select 'not_editable'::text, null::uuid;
    return;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('intake_document|' || p_intake_id::text), 7302);
  if (
    select count(*) from public.resources as r
    where r.intake_id = p_intake_id and r.resource_kind = 'intake_document' and r.visibility_state <> 'rejected'
  ) >= 5 then
    return query select 'rate_limited'::text, null::uuid;
    return;
  end if;
  v_resource := gen_random_uuid();
  insert into public.resources (
    id, resource_kind, owner_user_id, intake_id, consultation_id,
    storage_bucket, storage_object_path, mime_type, byte_size, content_digest,
    visibility_state, retention_state
  ) values (
    v_resource, 'intake_document', v_user, p_intake_id, null,
    'rosuno-private-resources', 'resources/' || v_resource::text || '/original',
    p_mime_type, p_byte_size, p_content_digest, 'pending', 'active'
  );
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references, jurisdiction_id, occurred_at
  ) values (
    v_user, 'client', 'resource_upload_started', 'resource', v_resource, null,
    jsonb_build_object('resource_kind', 'intake_document', 'visibility_state', 'pending',
      'mime_type', p_mime_type, 'byte_size', p_byte_size),
    null, null, null, statement_timestamp()
  );
  return query select 'created'::text, v_resource;
end;
$function$;

-- The caller's own Intake's available documents, oldest first.
create function public.client_intake_documents(p_intake_id uuid)
returns table (resource_id uuid, mime_type text, byte_size bigint, created_at timestamptz)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select r.id, r.mime_type, r.byte_size, r.created_at
  from public.resources as r
  join public.intakes as i on i.id = r.intake_id
  join public.client_profiles as c on c.id = i.client_id
  join public.users as u on u.id = c.user_id
  where r.intake_id = p_intake_id
    and r.resource_kind = 'intake_document'
    and r.visibility_state = 'available'
    and u.auth_user_id = auth.uid()
    and u.account_state = 'active'
  order by r.created_at, r.id
  limit 5;
$function$;

-- The attorney's view of one accepted Request's materials: state locked (the switch is off), attestation_required, or
-- open. No row for a Request that is not the caller's own or is not accepted.
create function public.attorney_request_materials_state(p_request_id uuid)
returns table (state text, attestation_version text, attested_at timestamptz)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    case
      when not d.enabled then 'locked'
      when a.request_id is null or a.attestation_version is distinct from d.attestation_version
        then 'attestation_required'
      else 'open'
    end,
    d.attestation_version,
    case when a.attestation_version is not distinct from d.attestation_version then a.attested_at end
  from public.attorney_profiles as p
  join public.users as u on u.id = p.user_id
  join public.consultation_requests as r on r.selected_attorney_id = p.id
  cross join public.request_material_disclosure as d
  left join public.request_material_attestations as a on a.request_id = r.id and a.attorney_id = p.id
  where r.id = p_request_id
    and u.auth_user_id = auth.uid()
    and u.account_state = 'active'
    and p.profile_state = 'approved'
    and public.current_session_aal2() is true
    and r.state = 'accepted';
$function$;

-- The materials themselves, only when the state is open: the note, the voice memo and the documents. Audited.
create function public.attorney_request_materials(p_request_id uuid)
returns table (kind text, resource_id uuid, mime_type text, byte_size bigint, duration_seconds integer, body text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_user uuid;
  v_intake uuid;
  v_message text;
begin
  select u.id, r.intake_id, r.client_message into v_user, v_intake, v_message
  from public.attorney_profiles as p
  join public.users as u on u.id = p.user_id
  join public.consultation_requests as r on r.selected_attorney_id = p.id
  where r.id = p_request_id
    and u.auth_user_id = auth.uid()
    and u.account_state = 'active'
    and public.request_materials_open(u.id, r.intake_id) = r.id;
  if v_user is null then
    return;
  end if;
  perform public.scheduling_audit(
    v_user, 'attorney', 'request_materials.view', 'consultation_request', p_request_id, null, null, null
  );
  if v_message is not null then
    return query select 'message'::text, null::uuid, null::text, null::bigint, null::integer, v_message;
  end if;
  return query
    select 'voice_memo'::text, x.id, x.mime_type, x.byte_size, m.duration_seconds, null::text
    from public.resources as x
    left join public.voice_memos as m on m.resource_id = x.id
    where x.intake_id = v_intake and x.resource_kind = 'voice_memo' and x.visibility_state = 'available'
    order by x.created_at, x.id
    limit 1;
  return query
    select 'document'::text, x.id, x.mime_type, x.byte_size, null::integer, null::text
    from public.resources as x
    where x.intake_id = v_intake and x.resource_kind = 'intake_document' and x.visibility_state = 'available'
    order by x.created_at, x.id
    limit 5;
end;
$function$;

-- Records the attorney's attestation of the version in force for one accepted Request of their own. Outcomes:
-- attested, unchanged, unavailable (the switch is off or the version differs), invalid, denied.
create function public.attorney_attest_request_materials(p_request_id uuid, p_version text)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_user uuid;
  v_attorney uuid;
  v_enabled boolean;
  v_version text;
  v_held text;
begin
  if p_request_id is null or p_version is null or p_version !~ '^[a-z0-9][a-z0-9_.-]{0,31}$' then
    return 'invalid';
  end if;
  select u.id, p.id into v_user, v_attorney
  from public.attorney_profiles as p
  join public.users as u on u.id = p.user_id
  join public.consultation_requests as r on r.selected_attorney_id = p.id
  where r.id = p_request_id
    and u.auth_user_id = auth.uid()
    and u.account_state = 'active'
    and p.profile_state = 'approved'
    and public.current_session_aal2() is true
    and r.state = 'accepted'
  for share of r;
  if v_user is null then
    return 'denied';
  end if;
  select d.enabled, d.attestation_version into v_enabled, v_version from public.request_material_disclosure as d;
  if not v_enabled or v_version is distinct from p_version then
    return 'unavailable';
  end if;
  select a.attestation_version into v_held from public.request_material_attestations as a
  where a.request_id = p_request_id;
  if v_held = p_version then
    return 'unchanged';
  end if;
  insert into public.request_material_attestations (request_id, attorney_id, attestation_version)
  values (p_request_id, v_attorney, p_version)
  on conflict (request_id) do update
    set attestation_version = excluded.attestation_version, attested_at = clock_timestamp();
  perform public.scheduling_audit(
    v_user, 'attorney', 'request_materials.attest', 'consultation_request', p_request_id, null,
    jsonb_build_object('attestation_version', p_version), null
  );
  return 'attested';
end;
$function$;

-- The disclosure switch: its state for staff with the policy configuration grant; no row without it.
create function public.staff_request_material_disclosure()
returns table (enabled boolean, attestation_version text, changed_at timestamptz)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select d.enabled, d.attestation_version, d.changed_at
  from public.request_material_disclosure as d
  where public.has_staff_capability('manage_policy_configuration', null, false) is true;
$function$;

-- Sets or clears the switch. Enabling needs the version code of the attestation text in force. Outcomes: applied,
-- unchanged, invalid, denied. Audited.
create function public.staff_set_request_material_disclosure(p_enabled boolean, p_version text)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_user uuid;
  v_before public.request_material_disclosure;
begin
  if p_enabled is null
     or (p_enabled and (p_version is null or p_version !~ '^[a-z0-9][a-z0-9_.-]{0,31}$'))
     or (not p_enabled and p_version is not null) then
    return 'invalid';
  end if;
  if public.has_staff_capability('manage_policy_configuration', null, false) is not true then
    return 'denied';
  end if;
  select u.id into v_user from public.users as u where u.auth_user_id = auth.uid() and u.account_state = 'active';
  select * into v_before from public.request_material_disclosure for update;
  if v_before.enabled = p_enabled and v_before.attestation_version is not distinct from p_version then
    return 'unchanged';
  end if;
  update public.request_material_disclosure
  set enabled = p_enabled,
      attestation_version = case when p_enabled then p_version else attestation_version end,
      changed_at = clock_timestamp();
  perform public.scheduling_audit(
    v_user, 'staff', 'request_material_disclosure.set', 'platform', null,
    jsonb_build_object('enabled', v_before.enabled, 'attestation_version', v_before.attestation_version),
    jsonb_build_object('enabled', p_enabled, 'attestation_version', p_version), null
  );
  return 'applied';
end;
$function$;

revoke all on function public.request_materials_open(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.intake_document_begin(uuid, text, bigint, text) from public, anon, authenticated, service_role;
revoke all on function public.client_intake_documents(uuid) from public, anon, authenticated, service_role;
revoke all on function public.attorney_request_materials_state(uuid) from public, anon, authenticated, service_role;
revoke all on function public.attorney_request_materials(uuid) from public, anon, authenticated, service_role;
revoke all on function public.attorney_attest_request_materials(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.staff_request_material_disclosure() from public, anon, authenticated, service_role;
revoke all on function public.staff_set_request_material_disclosure(boolean, text) from public, anon, authenticated, service_role;
grant execute on function public.intake_document_begin(uuid, text, bigint, text) to authenticated;
grant execute on function public.client_intake_documents(uuid) to authenticated;
grant execute on function public.attorney_request_materials_state(uuid) to authenticated;
grant execute on function public.attorney_request_materials(uuid) to authenticated;
grant execute on function public.attorney_attest_request_materials(uuid, text) to authenticated;
grant execute on function public.staff_request_material_disclosure() to authenticated;
grant execute on function public.staff_set_request_material_disclosure(boolean, text) to authenticated;

-- ---------------------------------------------------------------------------
-- The resource functions, replaced forward with the intake_document kind (latest: 20261213010000).
-- ---------------------------------------------------------------------------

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

-- resource_abandon_upload (latest: 20261203020000).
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
  if v_resource.resource_kind = 'practice_area_document'
     and public.attorney_assurance_met('application') is not true then
    return 'not_found';
  end if;
  v_actor_type := case v_resource.resource_kind
    when 'voice_memo' then 'client'
    when 'intake_document' then 'client'
    when 'verification_artifact' then 'staff'
    when 'practice_area_document' then 'attorney'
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

-- resource_authorize_access (latest: 20261203020000).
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
     or p_resource_kind not in ('voice_memo', 'verification_artifact', 'document', 'practice_area_document', 'intake_document') then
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

