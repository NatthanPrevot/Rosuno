-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): practice-area
-- approval and expansion, 1 of 3 (pass 5): the foundation.
--
-- The owner's requirement keeps four things apart: an attorney's licensure (licenses, unchanged), Rosuno's approval of
-- an attorney for one practice area in one jurisdiction (the existing practice_area_authorisations row, the
-- "membership"; never a licence and never a specialist certification), subcategories of a practice area, and
-- professional certifications (out of scope here; nothing records or implies one).
--
-- This migration adds:
-- - one policy type catalog row (reference data, the S11 complaint precedent): practice_area_request, "Practice-area
--   request requirements". Nothing is seeded: no version, no question, no acknowledgment text, no document rule. With
--   no applicable version only the attorney's own statement is collected (optional);
-- - public.practice_area_subcategories: the subcategory catalogue of a practice area (code, name, active, and whether
--   an attorney needs staff approval to show it). Staff with a global manage_jurisdiction_configuration grant create
--   and change entries; code, area and creation never change and no entry is ever deleted;
-- - public.practice_area_requests: the attorney's dossier for one membership request (the initial application,
--   origin application, or a later supplemental request), of kind area or subcategories, with the owner's states
--   draft, submitted, under_review, information_requested, approved, denied and withdrawn; approved, denied and
--   withdrawn rows never change and no row is ever deleted;
-- - public.practice_area_request_events: the append-only history the attorney sees (event, who in role terms only,
--   the message to the attorney); staff identity and internal notes stay in audit_events only;
-- - public.attorney_practice_subcategories: an attorney's subcategory selections on one membership (selected,
--   approved, denied, removed); a subcategory is held when it is active and either approved, or selected and not
--   needing approval;
-- - public.practice_area_request_documents: the supporting documents linked to a request (protected resources of the
--   new kind practice_area_document; resources_kind_v2_check and resources_kind_context_v2_check are replaced by v3
--   checks with that one branch added);
-- - practice_area_request_parameters_valid and practice_area_request_requirements (internal): the configurable
--   requirements of a request (statement required, questions, documents, acknowledgments) per jurisdiction (the
--   platform scope when the jurisdiction has none) and practice area, read from the version policy_select_version
--   selects; a conflict, an unrecorded environment or invalid parameters answer configuration_unavailable;
--   policy_parameters_approvable (20261127210000) is replaced forward with every branch kept and the
--   practice_area_request branch added;
-- - practice_area_membership_current and practice_subcategories_held (internal): a current approved membership, and
--   the subcategories held on one;
-- - staff_create_practice_area_subcategory and staff_change_practice_area_subcategory: the catalogue writes, audited
--   through configuration_audit, as staff_create_practice_area.
--
-- No column, trigger or privilege of an M4 relation changes. Every new relation has row security on, no API role may
-- write it, and authenticated may only read it through its policy: the attorney reads their own rows; staff holding
-- manage_attorney_verification in the row's jurisdiction read everything but drafts. Every write is a security-definer
-- function (DEV-001 2 of 3).

-- ---------------------------------------------------------------------------
-- The policy type catalog row (reference data).
-- ---------------------------------------------------------------------------

insert into public.policy_types (code, name)
values ('practice_area_request', 'Practice-area request requirements');

-- ---------------------------------------------------------------------------
-- Relations.
-- ---------------------------------------------------------------------------

-- Whether a uuid array holds no null and no duplicate.
create function public.practice_area_ids_distinct(p_ids uuid[])
returns boolean
language sql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select p_ids is not null
    and array_position(p_ids, null) is null
    and cardinality(p_ids) = (select count(distinct x) from unnest(p_ids) as x);
$function$;

-- Whether a text array holds only distinct requirement keys.
create function public.practice_area_keys_valid(p_keys text[])
returns boolean
language sql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select p_keys is not null
    and array_position(p_keys, null) is null
    and cardinality(p_keys) = (select count(distinct x) from unnest(p_keys) as x)
    and not exists (select 1 from unnest(p_keys) as x where x collate "C" !~ '^[a-z][a-z0-9_]{1,39}$');
$function$;

create table public.practice_area_subcategories (
  id uuid primary key default gen_random_uuid(),
  practice_area_id uuid not null,
  code text not null,
  name text not null,
  active boolean not null,
  approval_required boolean not null,
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp(),
  constraint practice_area_subcategories_practice_area_id_fkey
    foreign key (practice_area_id)
    references public.practice_areas (id)
    on update restrict
    on delete restrict,
  constraint practice_area_subcategories_area_code_key
    unique (practice_area_id, code),
  constraint practice_area_subcategories_code_check
    check (code collate "C" ~ '^[a-z][a-z0-9_]{1,63}$'),
  constraint practice_area_subcategories_name_check
    check (name is not null and public.professional_text_within(name, 120))
);

alter table public.practice_area_subcategories enable row level security;

create table public.practice_area_requests (
  id uuid primary key default gen_random_uuid(),
  attorney_id uuid not null,
  jurisdiction_id uuid not null,
  practice_area_id uuid not null,
  authorisation_id uuid,
  origin text not null,
  request_kind text not null,
  state text not null,
  statement text,
  answers jsonb not null default '{}'::jsonb,
  acknowledged_keys text[] not null default '{}'::text[],
  subcategory_ids uuid[] not null default '{}'::uuid[],
  requirements jsonb,
  requirements_policy_version_id uuid,
  submitted_at timestamptz,
  decided_at timestamptz,
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp(),
  constraint practice_area_requests_attorney_id_fkey
    foreign key (attorney_id)
    references public.attorney_profiles (id)
    on update restrict
    on delete restrict,
  constraint practice_area_requests_jurisdiction_id_fkey
    foreign key (jurisdiction_id)
    references public.jurisdictions (id)
    on update restrict
    on delete restrict,
  constraint practice_area_requests_practice_area_id_fkey
    foreign key (practice_area_id)
    references public.practice_areas (id)
    on update restrict
    on delete restrict,
  constraint practice_area_requests_authorisation_id_fkey
    foreign key (authorisation_id)
    references public.practice_area_authorisations (id)
    on update restrict
    on delete restrict,
  constraint practice_area_requests_requirements_policy_version_id_fkey
    foreign key (requirements_policy_version_id)
    references public.policy_versions (id)
    on update restrict
    on delete restrict,
  constraint practice_area_requests_origin_check
    check (origin in ('application', 'supplemental')),
  constraint practice_area_requests_kind_check
    check (request_kind in ('area', 'subcategories')),
  constraint practice_area_requests_state_check
    check (state in ('draft', 'submitted', 'under_review', 'information_requested', 'approved', 'denied', 'withdrawn')),
  constraint practice_area_requests_statement_check
    check (statement is null or public.professional_text_within(statement, 8000)),
  constraint practice_area_requests_answers_check
    check (jsonb_typeof(answers) = 'object' and octet_length(answers::text) <= 65536),
  constraint practice_area_requests_acknowledged_keys_check
    check (cardinality(acknowledged_keys) <= 20 and public.practice_area_keys_valid(acknowledged_keys)),
  constraint practice_area_requests_subcategory_ids_check
    check (cardinality(subcategory_ids) <= 20 and public.practice_area_ids_distinct(subcategory_ids)),
  constraint practice_area_requests_requirements_check
    check (requirements is null or jsonb_typeof(requirements) = 'object'),
  constraint practice_area_requests_submitted_check
    check (
      state not in ('submitted', 'under_review', 'information_requested', 'approved', 'denied')
      or (submitted_at is not null and authorisation_id is not null)
    ),
  constraint practice_area_requests_decided_check
    check ((state in ('approved', 'denied')) = (decided_at is not null)),
  constraint practice_area_requests_subcategories_kind_check
    check (request_kind <> 'subcategories' or cardinality(subcategory_ids) >= 1),
  constraint practice_area_requests_application_kind_check
    check (origin <> 'application' or request_kind = 'area')
);

alter table public.practice_area_requests enable row level security;

-- One open request per attorney, jurisdiction, practice area and kind.
create unique index practice_area_requests_open_unique
  on public.practice_area_requests (attorney_id, jurisdiction_id, practice_area_id, request_kind)
  where state in ('draft', 'submitted', 'under_review', 'information_requested');
create index practice_area_requests_authorisation_idx
  on public.practice_area_requests (authorisation_id, created_at);
create index practice_area_requests_queue_idx
  on public.practice_area_requests (jurisdiction_id, state, submitted_at);
create index practice_area_requests_attorney_idx
  on public.practice_area_requests (attorney_id, created_at desc);

create table public.practice_area_request_events (
  id uuid primary key default gen_random_uuid(),
  request_id uuid,
  authorisation_id uuid,
  event_type text not null,
  actor_kind text not null,
  message_to_attorney text,
  occurred_at timestamptz not null default clock_timestamp(),
  constraint practice_area_request_events_request_id_fkey
    foreign key (request_id)
    references public.practice_area_requests (id)
    on update restrict
    on delete restrict,
  constraint practice_area_request_events_authorisation_id_fkey
    foreign key (authorisation_id)
    references public.practice_area_authorisations (id)
    on update restrict
    on delete restrict,
  constraint practice_area_request_events_subject_check
    check (num_nonnulls(request_id, authorisation_id) >= 1),
  constraint practice_area_request_events_type_check
    check (event_type in (
      'submitted', 'resubmitted', 'review_started', 'information_requested', 'approved', 'denied', 'withdrawn',
      'suspended', 'reinstated', 'revoked'
    )),
  constraint practice_area_request_events_actor_check
    check (actor_kind in ('attorney', 'staff', 'system')),
  constraint practice_area_request_events_message_check
    check (message_to_attorney is null or public.professional_text_within(message_to_attorney, 1000))
);

alter table public.practice_area_request_events enable row level security;

create index practice_area_request_events_authorisation_idx
  on public.practice_area_request_events (authorisation_id, occurred_at);
create index practice_area_request_events_request_idx
  on public.practice_area_request_events (request_id, occurred_at);

create table public.attorney_practice_subcategories (
  id uuid primary key default gen_random_uuid(),
  authorisation_id uuid not null,
  subcategory_id uuid not null,
  state text not null,
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp(),
  constraint attorney_practice_subcategories_authorisation_id_fkey
    foreign key (authorisation_id)
    references public.practice_area_authorisations (id)
    on update restrict
    on delete restrict,
  constraint attorney_practice_subcategories_subcategory_id_fkey
    foreign key (subcategory_id)
    references public.practice_area_subcategories (id)
    on update restrict
    on delete restrict,
  constraint attorney_practice_subcategories_key
    unique (authorisation_id, subcategory_id),
  constraint attorney_practice_subcategories_state_check
    check (state in ('selected', 'approved', 'denied', 'removed'))
);

alter table public.attorney_practice_subcategories enable row level security;

create table public.practice_area_request_documents (
  request_id uuid not null,
  resource_id uuid not null,
  created_at timestamptz not null default statement_timestamp(),
  constraint practice_area_request_documents_pkey
    primary key (request_id, resource_id),
  constraint practice_area_request_documents_resource_id_key
    unique (resource_id),
  constraint practice_area_request_documents_request_id_fkey
    foreign key (request_id)
    references public.practice_area_requests (id)
    on update restrict
    on delete restrict,
  constraint practice_area_request_documents_resource_id_fkey
    foreign key (resource_id)
    references public.resources (id)
    on update restrict
    on delete restrict
);

alter table public.practice_area_request_documents enable row level security;

-- Resources: the practice-area document kind (equal-or-stricter replacements of the S10 checks with one branch added).
alter table public.resources
  drop constraint resources_kind_v2_check,
  drop constraint resources_kind_context_v2_check;

alter table public.resources
  add constraint resources_kind_v3_check
    check (resource_kind in ('voice_memo', 'verification_artifact', 'document', 'practice_area_document')),
  add constraint resources_kind_context_v3_check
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
    );

-- ---------------------------------------------------------------------------
-- The guards (every role).
-- ---------------------------------------------------------------------------

create function public.practice_area_subcategories_guard()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  if tg_op = 'TRUNCATE' or tg_op = 'DELETE' then
    raise exception 'public.practice_area_subcategories rows are never deleted'
      using errcode = '55000';
  end if;
  if new.id is distinct from old.id
     or new.practice_area_id is distinct from old.practice_area_id
     or new.code is distinct from old.code
     or new.created_at is distinct from old.created_at then
    raise exception 'a subcategory keeps its identity, practice area, code and creation'
      using errcode = '55000';
  end if;
  return new;
end;
$function$;

create trigger practice_area_subcategories_guard
before update or delete on public.practice_area_subcategories
for each row
execute function public.practice_area_subcategories_guard();

create trigger practice_area_subcategories_no_truncate
before truncate on public.practice_area_subcategories
for each statement
execute function public.practice_area_subcategories_guard();

create trigger practice_area_subcategories_set_updated_at
before update on public.practice_area_subcategories
for each row
execute function public.set_updated_at();

create function public.practice_area_requests_guard()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  if tg_op = 'TRUNCATE' or tg_op = 'DELETE' then
    raise exception 'public.practice_area_requests rows are never deleted'
      using errcode = '55000';
  end if;
  if tg_op = 'INSERT' then
    if new.state not in ('draft', 'information_requested')
       or new.decided_at is not null
       or (new.state = 'draft' and (new.authorisation_id is not null or new.submitted_at is not null)) then
      raise exception 'a practice-area request is recorded as a draft or as an information request'
        using errcode = '23514';
    end if;
    return new;
  end if;
  if old.state in ('approved', 'denied', 'withdrawn') then
    raise exception 'a % practice-area request never changes', old.state
      using errcode = '55000';
  end if;
  if new.id is distinct from old.id
     or new.attorney_id is distinct from old.attorney_id
     or new.jurisdiction_id is distinct from old.jurisdiction_id
     or new.practice_area_id is distinct from old.practice_area_id
     or new.origin is distinct from old.origin
     or new.request_kind is distinct from old.request_kind
     or new.created_at is distinct from old.created_at
     or (old.authorisation_id is not null and new.authorisation_id is distinct from old.authorisation_id) then
    raise exception 'a practice-area request keeps its attorney, key, origin, kind, creation and membership'
      using errcode = '55000';
  end if;
  return new;
end;
$function$;

create trigger practice_area_requests_guard
before insert or update or delete on public.practice_area_requests
for each row
execute function public.practice_area_requests_guard();

create trigger practice_area_requests_no_truncate
before truncate on public.practice_area_requests
for each statement
execute function public.practice_area_requests_guard();

create trigger practice_area_requests_set_updated_at
before update on public.practice_area_requests
for each row
execute function public.set_updated_at();

create function public.practice_area_request_events_guard()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  raise exception 'public.practice_area_request_events rows are never changed or deleted'
    using errcode = '55000';
end;
$function$;

create trigger practice_area_request_events_guard
before update or delete on public.practice_area_request_events
for each row
execute function public.practice_area_request_events_guard();

create trigger practice_area_request_events_no_truncate
before truncate on public.practice_area_request_events
for each statement
execute function public.practice_area_request_events_guard();

create function public.attorney_practice_subcategories_guard()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  if tg_op = 'TRUNCATE' or tg_op = 'DELETE' then
    raise exception 'public.attorney_practice_subcategories rows are never deleted'
      using errcode = '55000';
  end if;
  if tg_op = 'INSERT' then
    if not exists (
      select 1
      from public.practice_area_authorisations as a
      join public.practice_area_subcategories as c on c.practice_area_id = a.practice_area_id
      where a.id = new.authorisation_id and c.id = new.subcategory_id
    ) then
      raise exception 'a subcategory selection belongs to its membership''s practice area'
        using errcode = '23514';
    end if;
    return new;
  end if;
  if new.id is distinct from old.id
     or new.authorisation_id is distinct from old.authorisation_id
     or new.subcategory_id is distinct from old.subcategory_id
     or new.created_at is distinct from old.created_at then
    raise exception 'a subcategory selection keeps its membership, subcategory and creation'
      using errcode = '55000';
  end if;
  return new;
end;
$function$;

create trigger attorney_practice_subcategories_guard
before insert or update or delete on public.attorney_practice_subcategories
for each row
execute function public.attorney_practice_subcategories_guard();

create trigger attorney_practice_subcategories_no_truncate
before truncate on public.attorney_practice_subcategories
for each statement
execute function public.attorney_practice_subcategories_guard();

create trigger attorney_practice_subcategories_set_updated_at
before update on public.attorney_practice_subcategories
for each row
execute function public.set_updated_at();

create function public.practice_area_request_documents_guard()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  raise exception 'a practice-area request document link is never changed'
    using errcode = '55000';
end;
$function$;

create trigger practice_area_request_documents_guard
before update on public.practice_area_request_documents
for each row
execute function public.practice_area_request_documents_guard();

create trigger practice_area_request_documents_no_truncate
before truncate on public.practice_area_request_documents
for each statement
execute function public.practice_area_request_documents_guard();

-- ---------------------------------------------------------------------------
-- Row policies (read only; every write is a security-definer function).
-- ---------------------------------------------------------------------------

create policy practice_area_subcategories_select on public.practice_area_subcategories
  for select to authenticated
  using (
    active
    or public.has_manage_attorney_verification_scope(null, true)
    or public.has_staff_capability('manage_jurisdiction_configuration', null, false)
  );

create policy practice_area_requests_select on public.practice_area_requests
  for select to authenticated
  using (
    exists (
      select 1
      from public.attorney_profiles as a
      join public.users as u on u.id = a.user_id
      where a.id = practice_area_requests.attorney_id
        and u.auth_user_id = (select auth.uid())
    )
    or (
      practice_area_requests.state <> 'draft'
      and public.has_manage_attorney_verification_scope(practice_area_requests.jurisdiction_id, false)
    )
  );

create policy practice_area_request_events_select on public.practice_area_request_events
  for select to authenticated
  using (
    (
      practice_area_request_events.request_id is not null
      and exists (
        select 1 from public.practice_area_requests as r
        where r.id = practice_area_request_events.request_id
      )
    )
    or (
      practice_area_request_events.request_id is null
      and exists (
        select 1 from public.practice_area_authorisations as a
        where a.id = practice_area_request_events.authorisation_id
      )
    )
  );

create policy attorney_practice_subcategories_select on public.attorney_practice_subcategories
  for select to authenticated
  using (
    exists (
      select 1 from public.practice_area_authorisations as a
      where a.id = attorney_practice_subcategories.authorisation_id
    )
  );

create policy practice_area_request_documents_select on public.practice_area_request_documents
  for select to authenticated
  using (
    exists (
      select 1 from public.practice_area_requests as r
      where r.id = practice_area_request_documents.request_id
    )
  );

revoke all on table public.practice_area_subcategories from public, anon, authenticated, service_role;
revoke all on table public.practice_area_requests from public, anon, authenticated, service_role;
revoke all on table public.practice_area_request_events from public, anon, authenticated, service_role;
revoke all on table public.attorney_practice_subcategories from public, anon, authenticated, service_role;
revoke all on table public.practice_area_request_documents from public, anon, authenticated, service_role;
grant select on table public.practice_area_subcategories to authenticated;
grant select on table public.practice_area_requests to authenticated;
grant select on table public.practice_area_request_events to authenticated;
grant select on table public.attorney_practice_subcategories to authenticated;
grant select on table public.practice_area_request_documents to authenticated;

-- ---------------------------------------------------------------------------
-- The configurable requirements (policy type practice_area_request).
-- ---------------------------------------------------------------------------

-- Whether practice_area_request parameters are exactly
--   { "schema": "rosuno.practice_area_request.v1", "default": <set> | null, "areas"?: { "<area code>": <set> } }
--   <set>  = { "area": <reqs> | null, "subcategories": <reqs> | null }
--   <reqs> = { "statement_required": bool,
--              "questions": [ { "key", "label" (1..200), "help" (null | ..500), "required": bool,
--                               "max_length" (1..4000) } ] (at most 20, unique keys),
--              "documents": { "required": bool, "max_count" (0..5; at least 1 when required) },
--              "acknowledgments": [ { "key", "text" (1..1000) } ] (at most 10, unique keys) }
-- Keys are lower-snake (2 to 40 characters); every text passes professional_text_within. The ceilings (20 questions,
-- 10 acknowledgments, 5 documents, 500 areas) are fixed technical bounds, not policy values.
create function public.practice_area_request_parameters_valid(p_parameters jsonb)
returns boolean
language plpgsql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_area record;
begin
  if jsonb_typeof(p_parameters) is distinct from 'object'
     or not (p_parameters ? 'schema')
     or not (p_parameters ? 'default')
     or exists (
       select 1 from jsonb_object_keys(p_parameters) as k
       where k not in ('schema', 'default', 'areas')
     )
     or p_parameters -> 'schema' is distinct from '"rosuno.practice_area_request.v1"'::jsonb
     or not public.practice_area_request_set_valid(p_parameters -> 'default', true) then
    return false;
  end if;
  if p_parameters ? 'areas' then
    if jsonb_typeof(p_parameters -> 'areas') is distinct from 'object'
       or (select count(*) from jsonb_object_keys(p_parameters -> 'areas')) > 500 then
      return false;
    end if;
    for v_area in select k.key, k.value from jsonb_each(p_parameters -> 'areas') as k loop
      if v_area.key collate "C" !~ '^[a-z][a-z0-9_]{1,63}$'
         or not public.practice_area_request_set_valid(v_area.value, false) then
        return false;
      end if;
    end loop;
  end if;
  return true;
exception
  when others then
    return false;
end;
$function$;

-- Whether one requirement set is { "area": <reqs> | null, "subcategories": <reqs> | null } (or JSON null where
-- allowed).
create function public.practice_area_request_set_valid(p_set jsonb, p_null_allowed boolean)
returns boolean
language plpgsql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  if p_set is null then
    return false;
  end if;
  if jsonb_typeof(p_set) = 'null' then
    return p_null_allowed;
  end if;
  return jsonb_typeof(p_set) = 'object'
    and (select count(*) from jsonb_object_keys(p_set)) = 2
    and p_set ? 'area'
    and p_set ? 'subcategories'
    and public.practice_area_request_reqs_valid(p_set -> 'area')
    and public.practice_area_request_reqs_valid(p_set -> 'subcategories');
end;
$function$;

-- Whether one requirement list is JSON null or the <reqs> object above.
create function public.practice_area_request_reqs_valid(p_reqs jsonb)
returns boolean
language plpgsql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_item jsonb;
  v_keys text[] := array[]::text[];
begin
  if p_reqs is null then
    return false;
  end if;
  if jsonb_typeof(p_reqs) = 'null' then
    return true;
  end if;
  if jsonb_typeof(p_reqs) is distinct from 'object'
     or (select count(*) from jsonb_object_keys(p_reqs)) <> 4
     or not (p_reqs ?& array['statement_required', 'questions', 'documents', 'acknowledgments'])
     or jsonb_typeof(p_reqs -> 'statement_required') is distinct from 'boolean'
     or jsonb_typeof(p_reqs -> 'questions') is distinct from 'array'
     or jsonb_array_length(p_reqs -> 'questions') > 20
     or jsonb_typeof(p_reqs -> 'acknowledgments') is distinct from 'array'
     or jsonb_array_length(p_reqs -> 'acknowledgments') > 10
     or jsonb_typeof(p_reqs -> 'documents') is distinct from 'object'
     or (select count(*) from jsonb_object_keys(p_reqs -> 'documents')) <> 2
     or not ((p_reqs -> 'documents') ?& array['required', 'max_count'])
     or jsonb_typeof(p_reqs #> '{documents,required}') is distinct from 'boolean'
     or jsonb_typeof(p_reqs #> '{documents,max_count}') is distinct from 'number'
     or (p_reqs #>> '{documents,max_count}') !~ '^[0-5]$'
     or ((p_reqs #>> '{documents,required}')::boolean and (p_reqs #>> '{documents,max_count}')::integer < 1) then
    return false;
  end if;
  for v_item in select q.value from jsonb_array_elements(p_reqs -> 'questions') as q loop
    if jsonb_typeof(v_item) is distinct from 'object'
       or (select count(*) from jsonb_object_keys(v_item)) <> 5
       or not (v_item ?& array['key', 'label', 'help', 'required', 'max_length'])
       or jsonb_typeof(v_item -> 'key') is distinct from 'string'
       or (v_item ->> 'key') collate "C" !~ '^[a-z][a-z0-9_]{1,39}$'
       or jsonb_typeof(v_item -> 'label') is distinct from 'string'
       or not public.professional_text_within(v_item ->> 'label', 200)
       or jsonb_typeof(v_item -> 'help') not in ('string', 'null')
       or not public.professional_text_within(v_item ->> 'help', 500)
       or jsonb_typeof(v_item -> 'required') is distinct from 'boolean'
       or jsonb_typeof(v_item -> 'max_length') is distinct from 'number'
       or (v_item ->> 'max_length') !~ '^[1-9][0-9]{0,3}$'
       or (v_item ->> 'max_length')::integer > 4000
       or (v_item ->> 'key') = any (v_keys) then
      return false;
    end if;
    v_keys := v_keys || (v_item ->> 'key');
  end loop;
  v_keys := array[]::text[];
  for v_item in select a.value from jsonb_array_elements(p_reqs -> 'acknowledgments') as a loop
    if jsonb_typeof(v_item) is distinct from 'object'
       or (select count(*) from jsonb_object_keys(v_item)) <> 2
       or not (v_item ?& array['key', 'text'])
       or jsonb_typeof(v_item -> 'key') is distinct from 'string'
       or (v_item ->> 'key') collate "C" !~ '^[a-z][a-z0-9_]{1,39}$'
       or jsonb_typeof(v_item -> 'text') is distinct from 'string'
       or not public.professional_text_within(v_item ->> 'text', 1000)
       or (v_item ->> 'key') = any (v_keys) then
      return false;
    end if;
    v_keys := v_keys || (v_item ->> 'key');
  end loop;
  return true;
end;
$function$;

-- The requirements of one request kind for a practice area in a jurisdiction: ('selected', version, requirements or
-- null) for the version policy_select_version picks for the jurisdiction, or for the platform scope when the
-- jurisdiction has no applicable version; ('none', null, null) when neither scope has one; otherwise
-- ('configuration_unavailable', null, null) (a conflict, an unrecorded or mismatched environment, invalid parameters).
create function public.practice_area_request_requirements(
  p_jurisdiction uuid,
  p_area uuid,
  p_kind text
)
returns table (outcome text, policy_version_id uuid, requirements jsonb)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_outcome text;
  v_version uuid;
  v_parameters jsonb;
  v_code text;
  v_set jsonb;
begin
  if p_area is null or p_kind is null or p_kind not in ('area', 'subcategories') then
    return query select 'configuration_unavailable'::text, null::uuid, null::jsonb;
    return;
  end if;
  select s.outcome, s.policy_version_id into v_outcome, v_version
  from public.policy_select_version('practice_area_request', p_jurisdiction, null, clock_timestamp()) as s;
  if v_outcome = 'no_applicable_policy' and p_jurisdiction is not null then
    select s.outcome, s.policy_version_id into v_outcome, v_version
    from public.policy_select_version('practice_area_request', null, null, clock_timestamp()) as s;
  end if;
  if v_outcome = 'no_applicable_policy' then
    return query select 'none'::text, null::uuid, null::jsonb;
    return;
  end if;
  if v_outcome is distinct from 'selected' or v_version is null then
    return query select 'configuration_unavailable'::text, null::uuid, null::jsonb;
    return;
  end if;
  select v.parameters into v_parameters from public.policy_versions as v where v.id = v_version;
  if not coalesce(public.practice_area_request_parameters_valid(v_parameters), false) then
    return query select 'configuration_unavailable'::text, null::uuid, null::jsonb;
    return;
  end if;
  select a.code into v_code from public.practice_areas as a where a.id = p_area;
  if v_code is not null and (v_parameters -> 'areas') ? v_code then
    v_set := v_parameters -> 'areas' -> v_code;
  else
    v_set := v_parameters -> 'default';
  end if;
  return query select
    'selected'::text,
    v_version,
    case when v_set is null or jsonb_typeof(v_set) = 'null' then null::jsonb
         else nullif(v_set -> p_kind, 'null'::jsonb) end;
end;
$function$;


-- Approval validation (20261127210000 with the practice_area_request branch added; every other branch unchanged).
create or replace function public.policy_parameters_approvable(
  p_policy_type_code text,
  p_jurisdiction_id uuid,
  p_parameters jsonb
)
returns boolean
language sql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select case p_policy_type_code
    when 'fee' then
      case
        when p_jurisdiction_id is null then public.pricing_platform_parameters_valid(p_parameters)
        else public.pricing_fee_parameters_valid(p_parameters)
      end
    when 'referral' then
      coalesce(
        jsonb_typeof(p_parameters) = 'object'
        and (
          not (p_parameters ? 'request_message_maximum_characters')
          or public.pricing_integer_within(p_parameters -> 'request_message_maximum_characters', 1, 20000)
        )
        and (
          not (p_parameters ? 'outcome_codes')
          or (
            jsonb_typeof(p_parameters -> 'outcome_codes') = 'array'
            and jsonb_array_length(p_parameters -> 'outcome_codes') between 1 and 100
            and not exists (
              select 1 from jsonb_array_elements(p_parameters -> 'outcome_codes') as c
              where jsonb_typeof(c) <> 'string' or (c #>> '{}') collate "C" !~ '^[a-z][a-z0-9_]{1,63}$'
            )
            and (select count(distinct c) from jsonb_array_elements_text(p_parameters -> 'outcome_codes') as c)
                = jsonb_array_length(p_parameters -> 'outcome_codes')
          )
        ),
        false)
    when 'payment_flow' then public.payment_flow_parameters_valid(p_parameters)
    when 'engagement' then public.engagement_parameters_valid(p_parameters)
    when 'scheduling' then
      coalesce(
        jsonb_typeof(p_parameters) is distinct from 'object'
        or (
          (
            not (p_parameters ? 'consultation_join_window_seconds')
            or public.pricing_integer_within(p_parameters -> 'consultation_join_window_seconds', 0, 86400)
          )
          and (
            not (p_parameters ? 'consultation_overrun_seconds')
            or public.pricing_integer_within(p_parameters -> 'consultation_overrun_seconds', 0, 86400)
          )
          and public.policy_optional_whole_within(p_parameters, 'hold_response_window_seconds', 1, 2592000)
          and public.policy_optional_whole_within(p_parameters, 'hold_pre_slot_interval_seconds', 0, 2592000)
          and public.policy_optional_whole_within(p_parameters, 'pending_hold_cap', 1, 10000)
          and public.policy_optional_whole_within(p_parameters, 'minimum_notice_seconds', 0, 31536000)
          and public.policy_optional_whole_within(
            p_parameters, 'instant_request_response_window_seconds', 1, 2592000)
          and public.policy_optional_whole_within(
            p_parameters, 'scheduled_request_response_window_seconds', 1, 2592000)
        ),
        false)
    when 'notification' then
      coalesce(
        jsonb_typeof(p_parameters) is distinct from 'object'
        or public.notification_parameters_valid(p_parameters),
        false)
    when 'eligibility' then coalesce(public.eligibility_parameters_valid(p_parameters), false)
    when 'bookability' then
      coalesce(
        jsonb_typeof(p_parameters) = 'object'
        and public.pricing_integer_within(p_parameters -> 'presence_window_seconds', 1, 86400),
        false)
    when 'complaint' then coalesce(public.complaint_parameters_valid(p_parameters), false)
    when 'practice_area_request' then coalesce(public.practice_area_request_parameters_valid(p_parameters), false)
    else true
  end;
$function$;


-- ---------------------------------------------------------------------------
-- Memberships (internal reads).
-- ---------------------------------------------------------------------------

-- Whether the attorney holds a current approved membership for the practice area in the jurisdiction at an instant:
-- status authorised, effective from on or before it, not yet ended, and the practice area active.
create function public.practice_area_membership_current(
  p_attorney uuid,
  p_jurisdiction uuid,
  p_area uuid,
  p_at timestamptz
)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select exists (
    select 1
    from public.practice_area_authorisations as z
    join public.practice_areas as a on a.id = z.practice_area_id
    where z.attorney_id = p_attorney
      and z.jurisdiction_id = p_jurisdiction
      and z.practice_area_id = p_area
      and z.status = 'authorised'
      and z.effective_from is not null
      and z.effective_from <= p_at
      and (z.effective_until is null or z.effective_until > p_at)
      and a.active
  );
$function$;

-- The names of the subcategories held on one membership (active, and approved, or selected without needing
-- approval), by name.
create function public.practice_subcategories_held(p_authorisation uuid)
returns text[]
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select coalesce(array_agg(c.name order by c.name collate "C", c.code collate "C"), array[]::text[])
  from public.attorney_practice_subcategories as s
  join public.practice_area_subcategories as c on c.id = s.subcategory_id
  where s.authorisation_id = p_authorisation
    and c.active
    and (s.state = 'approved' or (s.state = 'selected' and not c.approval_required));
$function$;

-- ---------------------------------------------------------------------------
-- The subcategory catalogue (staff with a global manage_jurisdiction_configuration grant, aal2; audited).
-- ---------------------------------------------------------------------------

create function public.staff_create_practice_area_subcategory(
  p_practice_area_id uuid,
  p_code text,
  p_name text,
  p_approval_required boolean
)
returns table (outcome text, subcategory_id uuid)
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
begin
  if p_practice_area_id is null
     or p_code is null
     or not (p_code collate "C" ~ '^[a-z][a-z0-9_]{1,63}$')
     or p_name is null
     or not public.professional_text_within(p_name, 120)
     or p_approval_required is null then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  v_staff := public.lock_current_capability_staff('manage_jurisdiction_configuration', null);
  if v_staff is null then
    return query select 'denied'::text, null::uuid;
    return;
  end if;
  perform 1 from public.practice_areas as a where a.id = p_practice_area_id for share;
  if not found then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  begin
    insert into public.practice_area_subcategories (practice_area_id, code, name, active, approval_required)
    values (p_practice_area_id, p_code, p_name, true, p_approval_required)
    returning id into v_id;
  exception
    when unique_violation then
      return query select 'conflict'::text, null::uuid;
      return;
  end;
  perform public.configuration_audit(
    v_staff, 'practice_area_subcategory.created', 'practice_area_subcategory', v_id, null,
    jsonb_build_object(
      'practice_area_id', p_practice_area_id, 'code', p_code, 'name', p_name, 'active', true,
      'approval_required', p_approval_required
    ),
    null
  );
  return query select 'created'::text, v_id;
end;
$function$;

create function public.staff_change_practice_area_subcategory(
  p_subcategory_id uuid,
  p_expected_updated_at timestamptz,
  p_active boolean,
  p_approval_required boolean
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
     or p_active is null
     or p_approval_required is null then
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
  if v_before.active = p_active and v_before.approval_required = p_approval_required then
    return 'unchanged';
  end if;
  update public.practice_area_subcategories as c
  set active = p_active,
      approval_required = p_approval_required
  where c.id = v_before.id;
  perform public.configuration_audit(
    v_staff, 'practice_area_subcategory.changed', 'practice_area_subcategory', v_before.id,
    jsonb_build_object('active', v_before.active, 'approval_required', v_before.approval_required),
    jsonb_build_object('active', p_active, 'approval_required', p_approval_required),
    null
  );
  return 'applied';
end;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

do $privileges$
declare
  v_signature text;
begin
  foreach v_signature in array array[
    'public.practice_area_ids_distinct(uuid[])',
    'public.practice_area_keys_valid(text[])',
    'public.practice_area_subcategories_guard()',
    'public.practice_area_requests_guard()',
    'public.practice_area_request_events_guard()',
    'public.attorney_practice_subcategories_guard()',
    'public.practice_area_request_documents_guard()',
    'public.practice_area_request_parameters_valid(jsonb)',
    'public.practice_area_request_set_valid(jsonb, boolean)',
    'public.practice_area_request_reqs_valid(jsonb)',
    'public.practice_area_request_requirements(uuid, uuid, text)',
    'public.practice_area_membership_current(uuid, uuid, uuid, timestamptz)',
    'public.practice_subcategories_held(uuid)'
  ]
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_signature);
  end loop;
  foreach v_signature in array array[
    'public.staff_create_practice_area_subcategory(uuid, text, text, boolean)',
    'public.staff_change_practice_area_subcategory(uuid, timestamptz, boolean, boolean)'
  ]
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_signature);
    execute format('grant execute on function %s to authenticated', v_signature);
  end loop;
end;
$privileges$;

comment on table public.practice_area_subcategories is
  'DEV-001: the subcategories of a practice area; approval_required marks those an attorney shows only after staff approval. Never deleted; code, area and creation fixed.';
comment on table public.practice_area_requests is
  'DEV-001: an attorney''s request for Rosuno approval of a practice area (kind area) or of approval-required subcategories (kind subcategories) in one jurisdiction, with its dossier; not a licence and not a specialist certification. Approved, denied and withdrawn requests never change; none is deleted.';
comment on table public.practice_area_request_events is
  'DEV-001: the append-only practice-area history the attorney sees (role terms and the message to the attorney only; staff identity and notes stay in audit_events).';
comment on table public.attorney_practice_subcategories is
  'DEV-001: an attorney''s subcategory selections on one membership (selected, approved, denied, removed); held when active and approved, or selected without needing approval.';
comment on table public.practice_area_request_documents is
  'DEV-001: supporting documents (protected resources of kind practice_area_document) linked to a practice-area request.';
comment on function public.practice_area_request_parameters_valid(jsonb) is
  'DEV-001 (internal): whether practice_area_request policy parameters have exactly the rosuno.practice_area_request.v1 shape.';
comment on function public.practice_area_request_requirements(uuid, uuid, text) is
  'DEV-001 (internal): the requirements of a request kind for a practice area in a jurisdiction (platform scope when the jurisdiction has none): selected with its version, none, or configuration_unavailable.';
comment on function public.practice_area_membership_current(uuid, uuid, uuid, timestamptz) is
  'DEV-001 (internal): whether the attorney holds a current approved (authorised, in its effective window) membership for an active practice area in the jurisdiction.';
comment on function public.practice_subcategories_held(uuid) is
  'DEV-001 (internal): the names of the subcategories held on one membership.';
comment on function public.staff_create_practice_area_subcategory(uuid, text, text, boolean) is
  'DEV-001: creates an active subcategory of a practice area (global manage_jurisdiction_configuration, aal2): created | invalid | denied | conflict; audited.';
comment on function public.staff_change_practice_area_subcategory(uuid, timestamptz, boolean, boolean) is
  'DEV-001: switches a subcategory on or off and whether it needs approval, at the version the caller saw (global manage_jurisdiction_configuration, aal2): applied | unchanged | invalid | denied | not_found | conflict; audited.';
