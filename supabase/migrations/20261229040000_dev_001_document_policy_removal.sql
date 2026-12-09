-- DEV-001: administratively configurable document limits and client removal of a booking document before submission.
--
-- 1. intake_document_policy (one row): the number of documents an Intake may hold (1 to 20, default 5) and the byte
--    ceiling of one document (1 to 1000000, default 1000000). 1000000 bytes is the platform's protected-storage
--    ceiling (a table constraint on resources and the transport); a larger ceiling is an infrastructure change and
--    is not made here. The accepted types (PDF, PNG, JPEG) are fixed. Staff with the policy configuration grant read
--    and set the policy (audited); a change applies to uploads begun afterwards and never touches stored documents.
-- 2. intake_document_removals (append-only): the client removes a document of their own Intake while it is a draft.
--    Removal is a record, not a deletion: the stored object and the resource row are retained (record retention, legal
--    holds), but the document is no longer listed, counted, opened by anyone or disclosed to the attorney. Every
--    document ever begun on an Intake is also bounded at twice the limit, so removing and re-adding cannot grow storage.
-- Row level security on with every API role stripped of table privileges; each function is EXECUTE for authenticated
-- only, except the internal guard, which no API role can execute.

create table public.intake_document_policy (
  singleton boolean primary key default true check (singleton),
  max_documents integer not null default 5 check (max_documents between 1 and 20),
  max_bytes integer not null default 1000000 check (max_bytes between 1 and 1000000),
  changed_at timestamptz not null default clock_timestamp()
);
insert into public.intake_document_policy (singleton) values (true);

create table public.intake_document_removals (
  resource_id uuid primary key references public.resources (id),
  intake_id uuid not null references public.intakes (id),
  removed_by_user_id uuid not null references public.users (id),
  removed_at timestamptz not null default clock_timestamp()
);

alter table public.intake_document_policy enable row level security;
alter table public.intake_document_removals enable row level security;
revoke all on table public.intake_document_policy from public, anon, authenticated, service_role;
revoke all on table public.intake_document_removals from public, anon, authenticated, service_role;

-- Correction of the booking materials migration (20261229010000), which added the intake_document kind to the
-- functions but not to the resource checks: an equal-or-stricter replacement of the v3 checks with the one branch
-- added (a PDF, PNG or JPEG on an Intake and on no consultation).
alter table public.resources
  drop constraint resources_kind_v3_check,
  drop constraint resources_kind_context_v3_check;

alter table public.resources
  add constraint resources_kind_v4_check
    check (resource_kind in ('voice_memo', 'verification_artifact', 'document', 'practice_area_document', 'intake_document')),
  add constraint resources_kind_context_v4_check
    check (
      (
        resource_kind = 'voice_memo'
        and mime_type in ('audio/webm', 'audio/mp4')
        and intake_id is not null
        and consultation_id is null
      )
      or (
        resource_kind = 'verification_artifact'
        and mime_type in ('application/pdf', 'image/png', 'image/jpeg')
        and intake_id is null
        and consultation_id is null
      )
      or (
        resource_kind = 'document'
        and mime_type in ('application/pdf', 'image/png', 'image/jpeg')
        and intake_id is null
        and consultation_id is not null
      )
      or (
        resource_kind = 'practice_area_document'
        and mime_type in ('application/pdf', 'image/png', 'image/jpeg')
        and intake_id is null
        and consultation_id is null
      )
      or (
        resource_kind = 'intake_document'
        and mime_type in ('application/pdf', 'image/png', 'image/jpeg')
        and intake_id is not null
        and consultation_id is null
      )
    );

create function public.intake_document_removal_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $function$
begin
  raise exception 'public.intake_document_removals rows are append-only' using errcode = '55000';
end;
$function$;
revoke all on function public.intake_document_removal_guard() from public, anon, authenticated, service_role;
create trigger intake_document_removals_append_only
before update or delete on public.intake_document_removals
for each row execute function public.intake_document_removal_guard();
create trigger intake_document_removals_no_truncate
before truncate on public.intake_document_removals
for each statement execute function public.intake_document_removal_guard();

-- The limits the booking form shows the client (any active signed-in user).
create function public.intake_document_limits()
returns table (max_documents integer, max_bytes integer)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select d.max_documents, d.max_bytes
  from public.intake_document_policy as d
  where exists (select 1 from public.users as u where u.auth_user_id = auth.uid() and u.account_state = 'active');
$function$;

create function public.staff_intake_document_policy()
returns table (max_documents integer, max_bytes integer, changed_at timestamptz)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select d.max_documents, d.max_bytes, d.changed_at
  from public.intake_document_policy as d
  where public.has_staff_capability('manage_policy_configuration', null, false) is true;
$function$;

-- Outcomes: applied, unchanged, invalid, denied. Audited.
create function public.staff_set_intake_document_policy(p_max_documents integer, p_max_bytes integer)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_user uuid;
  v_before public.intake_document_policy;
begin
  if p_max_documents is null or p_max_documents not between 1 and 20
     or p_max_bytes is null or p_max_bytes not between 1 and 1000000 then
    return 'invalid';
  end if;
  if public.has_staff_capability('manage_policy_configuration', null, false) is not true then
    return 'denied';
  end if;
  select u.id into v_user from public.users as u where u.auth_user_id = auth.uid() and u.account_state = 'active';
  select * into v_before from public.intake_document_policy for update;
  if v_before.max_documents = p_max_documents and v_before.max_bytes = p_max_bytes then
    return 'unchanged';
  end if;
  update public.intake_document_policy
  set max_documents = p_max_documents, max_bytes = p_max_bytes, changed_at = clock_timestamp();
  perform public.scheduling_audit(
    v_user, 'staff', 'intake_document_policy.set', 'platform', null,
    jsonb_build_object('max_documents', v_before.max_documents, 'max_bytes', v_before.max_bytes),
    jsonb_build_object('max_documents', p_max_documents, 'max_bytes', p_max_bytes), null
  );
  return 'applied';
end;
$function$;

-- The client removes one available document of their own Intake while it is a draft. Outcomes: removed, unchanged
-- (already removed), not_found, not_editable (the Intake was submitted or has ended). Audited; nothing is deleted.
create function public.intake_document_remove(p_resource_id uuid)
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
  v_resource public.resources;
  v_state text;
begin
  if p_resource_id is null then
    return 'not_found';
  end if;
  select l.user_id, l.client_id into v_user, v_client from public.lock_current_client() as l;
  if v_client is null then
    return 'not_found';
  end if;
  select r.* into v_resource
  from public.resources as r
  where r.id = p_resource_id and r.resource_kind = 'intake_document' and r.visibility_state = 'available'
  for share;
  if not found then
    return 'not_found';
  end if;
  select i.state into v_state
  from public.intakes as i
  where i.id = v_resource.intake_id and i.client_id = v_client
  for share;
  if not found then
    return 'not_found';
  end if;
  v_state := public.intake_expire_if_due(v_resource.intake_id);
  if v_state <> 'draft' then
    return 'not_editable';
  end if;
  if exists (select 1 from public.intake_document_removals as x where x.resource_id = v_resource.id) then
    return 'unchanged';
  end if;
  insert into public.intake_document_removals (resource_id, intake_id, removed_by_user_id)
  values (v_resource.id, v_resource.intake_id, v_user);
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references, jurisdiction_id, occurred_at
  ) values (
    v_user, 'client', 'intake_document_removed', 'resource', v_resource.id,
    jsonb_build_object('resource_kind', 'intake_document', 'visibility_state', 'available'),
    jsonb_build_object('removed', true, 'retained', true),
    null, null, null, statement_timestamp()
  );
  return 'removed';
end;
$function$;

-- Replaced forward (booking materials, 20261229010000): configured limits, removal-aware count.
create or replace function public.intake_document_begin(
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
  v_max integer;
  v_max_bytes bigint;
begin
  if p_intake_id is null
     or p_mime_type is null
     or p_mime_type not in ('application/pdf', 'image/png', 'image/jpeg')
     or p_byte_size is null
     or p_byte_size not between 1 and 1000000 -- the S3 ceiling; the configured limit is checked below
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
  select d.max_documents, d.max_bytes into v_max, v_max_bytes from public.intake_document_policy as d;
  if p_byte_size > v_max_bytes then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  -- The documents the client keeps count against the limit; every document ever begun on the Intake (removed ones
  -- too, which are retained) is bounded at twice the limit so that removing and re-adding cannot grow storage.
  if (
    select count(*) from public.resources as r
    where r.intake_id = p_intake_id and r.resource_kind = 'intake_document' and r.visibility_state <> 'rejected'
      and not exists (select 1 from public.intake_document_removals as x where x.resource_id = r.id)
  ) >= v_max
  or (
    select count(*) from public.resources as r
    where r.intake_id = p_intake_id and r.resource_kind = 'intake_document' and r.visibility_state <> 'rejected'
  ) >= v_max * 2 then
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

-- Replaced forward: removed documents are not listed.
create or replace function public.client_intake_documents(p_intake_id uuid)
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
    and not exists (select 1 from public.intake_document_removals as x where x.resource_id = r.id)
  order by r.created_at, r.id
  limit 20;
$function$;

-- Replaced forward: removed documents are not disclosed to the attorney.
create or replace function public.attorney_request_materials(p_request_id uuid)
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
      and not exists (select 1 from public.intake_document_removals as g where g.resource_id = x.id)
    order by x.created_at, x.id
    limit 20;
end;
$function$;

-- Replaced forward: a removed document opens for no one.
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

revoke all on function public.intake_document_limits() from public, anon, authenticated, service_role;
revoke all on function public.staff_intake_document_policy() from public, anon, authenticated, service_role;
revoke all on function public.staff_set_intake_document_policy(integer, integer) from public, anon, authenticated, service_role;
revoke all on function public.intake_document_remove(uuid) from public, anon, authenticated, service_role;
grant execute on function public.intake_document_limits() to authenticated;
grant execute on function public.staff_intake_document_policy() to authenticated;
grant execute on function public.staff_set_intake_document_policy(integer, integer) to authenticated;
grant execute on function public.intake_document_remove(uuid) to authenticated;
