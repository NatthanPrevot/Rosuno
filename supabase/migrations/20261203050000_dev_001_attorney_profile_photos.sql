-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the attorney
-- profile photo (pass 5).
--
-- An attorney may add one profile photo, shown on the public profile and the directory card only while the attorney is
-- publicly listed (otherwise the design's initials stay). It is stored in the database, addressed by its own SHA-256
-- and served same-origin by the application (so the content security policy keeps img-src 'self'); the protected
-- storage bucket's signed links are on another origin and are not used.
--
-- Added:
-- - one policy type catalog row (reference data): profile_photo, "Attorney profile photo". Nothing is seeded. Its
--   parameters are exactly { "schema": "rosuno.profile_photo.v1", "review_required": bool, "acknowledgment_text":
--   text (1 to 1000) | null }, validated by profile_photo_parameters_valid (internal); policy_parameters_approvable
--   (20261203010000) is replaced forward with every branch kept and the profile_photo branch added. The platform-scope
--   version (jurisdiction null) policy_select_version selects governs; with no version, uploads are unavailable
--   (configuration_unavailable), and any consent wording is that configuration's, never this migration's;
-- - public.attorney_profile_photos: one row per Attorney Profile (PNG, JPEG or WebP; 1 to 900,000 bytes; 128 to 4096
--   pixels each side; the signature and the digest checked by the database), with its state pending_review, published
--   or rejected, the version it was saved under and when the configured acknowledgment was given. Row security on and
--   no privilege for any API role: every read and write is a function below. It is not an M4 relation;
-- - attorney_profile_photo_requirements, attorney_save_profile_photo, attorney_remove_profile_photo and
--   attorney_profile_photo_status (aal2, an active User, the caller's own profile that is not suspended or removed;
--   authenticated only): a save is pending review when the configuration requires review, published otherwise; at
--   most 10 saves in 24 hours (a fixed technical abuse limit); removal deletes the bytes; every change is audited with
--   the digest and size only, never the bytes;
-- - staff_decide_profile_photo (global manage_attorney_verification, aal2; never the caller's own profile) and
--   staff_attorney_profile_photo (a reviewer who may see the profile, compliance_profile_visible; authenticated only);
-- - attorney_profile_photo_content (anon and authenticated): the bytes of one photo by attorney and digest, public when
--   published and the attorney is publicly listed (public_attorney_profile answers), private to the owner at aal2 and
--   to a reviewer who may see the profile, otherwise nothing;
-- - public_attorney_photo_digests (anon and authenticated): for at most 50 attorneys, the digest and type of each
--   published photo of a publicly listed attorney.

-- ---------------------------------------------------------------------------
-- The policy type catalog row (reference data) and its validation.
-- ---------------------------------------------------------------------------

insert into public.policy_types (code, name)
values ('profile_photo', 'Attorney profile photo');

-- Whether profile_photo parameters are exactly { "schema": "rosuno.profile_photo.v1", "review_required": bool,
-- "acknowledgment_text": text (1 to 1000) | null }.
create function public.profile_photo_parameters_valid(p_parameters jsonb)
returns boolean
language sql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select coalesce(
    jsonb_typeof(p_parameters) = 'object'
    and (select count(*) from jsonb_object_keys(p_parameters)) = 3
    and p_parameters ?& array['schema', 'review_required', 'acknowledgment_text']
    and p_parameters -> 'schema' = '"rosuno.profile_photo.v1"'::jsonb
    and jsonb_typeof(p_parameters -> 'review_required') = 'boolean'
    and (
      jsonb_typeof(p_parameters -> 'acknowledgment_text') = 'null'
      or (
        jsonb_typeof(p_parameters -> 'acknowledgment_text') = 'string'
        and public.professional_text_within(p_parameters ->> 'acknowledgment_text', 1000)
      )
    ),
    false);
$function$;

-- Approval validation (20261203010000 with the profile_photo branch added; every other branch unchanged).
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
    when 'profile_photo' then coalesce(public.profile_photo_parameters_valid(p_parameters), false)
    else true
  end;
$function$;

-- The photo configuration in force (the platform scope): ('selected', version, review required, acknowledgment text),
-- ('none', ...) when there is no applicable version, or ('configuration_unavailable', ...) otherwise.
create function public.profile_photo_configuration()
returns table (outcome text, policy_version_id uuid, review_required boolean, acknowledgment_text text)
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
begin
  select s.outcome, s.policy_version_id into v_outcome, v_version
  from public.policy_select_version('profile_photo', null, null, clock_timestamp()) as s;
  if v_outcome = 'no_applicable_policy' then
    return query select 'none'::text, null::uuid, null::boolean, null::text;
    return;
  end if;
  if v_outcome is distinct from 'selected' or v_version is null then
    return query select 'configuration_unavailable'::text, null::uuid, null::boolean, null::text;
    return;
  end if;
  select v.parameters into v_parameters from public.policy_versions as v where v.id = v_version;
  if not coalesce(public.profile_photo_parameters_valid(v_parameters), false) then
    return query select 'configuration_unavailable'::text, null::uuid, null::boolean, null::text;
    return;
  end if;
  return query select
    'selected'::text,
    v_version,
    (v_parameters ->> 'review_required')::boolean,
    v_parameters ->> 'acknowledgment_text';
end;
$function$;

-- ---------------------------------------------------------------------------
-- The relation.
-- ---------------------------------------------------------------------------

create table public.attorney_profile_photos (
  attorney_id uuid primary key,
  sha256 text not null,
  media_type text not null,
  byte_size integer not null,
  width integer not null,
  height integer not null,
  content bytea not null,
  state text not null,
  policy_version_id uuid not null,
  acknowledged_at timestamptz,
  decided_at timestamptz,
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp(),
  constraint attorney_profile_photos_attorney_id_fkey
    foreign key (attorney_id)
    references public.attorney_profiles (id)
    on update restrict
    on delete restrict,
  constraint attorney_profile_photos_policy_version_id_fkey
    foreign key (policy_version_id)
    references public.policy_versions (id)
    on update restrict
    on delete restrict,
  constraint attorney_profile_photos_sha_check
    check (sha256 ~ '^[0-9a-f]{64}$'),
  constraint attorney_profile_photos_type_check
    check (media_type in ('image/png', 'image/jpeg', 'image/webp')),
  constraint attorney_profile_photos_size_check
    check (byte_size between 1 and 900000 and octet_length(content) = byte_size),
  constraint attorney_profile_photos_dimensions_check
    check (width between 128 and 4096 and height between 128 and 4096),
  constraint attorney_profile_photos_digest_check
    check (encode(pg_catalog.sha256(content), 'hex') = sha256),
  constraint attorney_profile_photos_signature_check
    check (
      (media_type = 'image/png' and substring(content from 1 for 8) = '\x89504e470d0a1a0a'::bytea)
      or (media_type = 'image/jpeg' and substring(content from 1 for 3) = '\xffd8ff'::bytea)
      or (media_type = 'image/webp' and substring(content from 1 for 4) = '\x52494646'::bytea
          and substring(content from 9 for 4) = '\x57454250'::bytea)
    ),
  constraint attorney_profile_photos_state_check
    check (state in ('pending_review', 'published', 'rejected'))
);

alter table public.attorney_profile_photos enable row level security;

create trigger attorney_profile_photos_set_updated_at
before update on public.attorney_profile_photos
for each row
execute function public.set_updated_at();

revoke all on table public.attorney_profile_photos from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The attorney's functions (aal2, the caller's own profile; authenticated only).
-- ---------------------------------------------------------------------------

-- The photo configuration in force for the caller (an attorney at aal2): its outcome, whether a photo is reviewed
-- before it is shown, and the acknowledgment text to confirm (configuration), or nothing.
create function public.attorney_profile_photo_requirements()
returns table (outcome text, review_required boolean, acknowledgment_text text)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
begin
  if public.current_session_aal2() is not true
     or not exists (
       select 1
       from public.attorney_profiles as p
       join public.users as u on u.id = p.user_id
       where u.auth_user_id = auth.uid()
         and u.account_state = 'active'
         and p.profile_state not in ('suspended', 'removed')
     ) then
    return;
  end if;
  return query
  select c.outcome, c.review_required, c.acknowledgment_text
  from public.profile_photo_configuration() as c;
end;
$function$;

-- Saves the caller's one profile photo (replacing any earlier one): applied with its digest, or invalid, denied,
-- configuration_unavailable or rate_limited.
create function public.attorney_save_profile_photo(
  p_media_type text,
  p_width integer,
  p_height integer,
  p_content_base64 text,
  p_acknowledged boolean
)
returns table (outcome text, sha256 text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_profile public.attorney_profiles;
  v_config record;
  v_bytes bytea;
  v_sha text;
  v_state text;
  v_before public.attorney_profile_photos;
begin
  if p_media_type is null
     or p_media_type not in ('image/png', 'image/jpeg', 'image/webp')
     or p_width is null
     or p_width not between 128 and 4096
     or p_height is null
     or p_height not between 128 and 4096
     or p_content_base64 is null
     or char_length(p_content_base64) not between 4 and 1200004 then
    return query select 'invalid'::text, null::text;
    return;
  end if;
  v_profile := public.lock_current_attorney_profile(false);
  if v_profile.id is null
     or v_profile.profile_state in ('suspended', 'removed') then
    return query select 'denied'::text, null::text;
    return;
  end if;
  select c.* into v_config from public.profile_photo_configuration() as c;
  if v_config.outcome is distinct from 'selected' then
    return query select 'configuration_unavailable'::text, null::text;
    return;
  end if;
  if v_config.acknowledgment_text is not null and p_acknowledged is not true then
    return query select 'invalid'::text, null::text;
    return;
  end if;
  if (
    select count(*) from public.audit_events as a
    where a.actor_user_id = v_profile.user_id
      and a.action_code = 'attorney_profile_photo.saved'
      and a.occurred_at > clock_timestamp() - interval '24 hours'
  ) >= 10 then
    return query select 'rate_limited'::text, null::text;
    return;
  end if;
  begin
    v_bytes := decode(p_content_base64, 'base64');
  exception
    when others then
      return query select 'invalid'::text, null::text;
      return;
  end;
  v_sha := encode(pg_catalog.sha256(v_bytes), 'hex');
  v_state := case when v_config.review_required then 'pending_review' else 'published' end;
  select p.* into v_before
  from public.attorney_profile_photos as p
  where p.attorney_id = v_profile.id
  for no key update;
  begin
    insert into public.attorney_profile_photos (
      attorney_id, sha256, media_type, byte_size, width, height, content, state, policy_version_id,
      acknowledged_at, decided_at
    ) values (
      v_profile.id, v_sha, p_media_type, octet_length(v_bytes), p_width, p_height, v_bytes, v_state,
      v_config.policy_version_id,
      case when v_config.acknowledgment_text is null then null else clock_timestamp() end,
      null
    )
    on conflict (attorney_id) do update
      set sha256 = excluded.sha256,
          media_type = excluded.media_type,
          byte_size = excluded.byte_size,
          width = excluded.width,
          height = excluded.height,
          content = excluded.content,
          state = excluded.state,
          policy_version_id = excluded.policy_version_id,
          acknowledged_at = excluded.acknowledged_at,
          decided_at = null;
  exception
    when check_violation then
      return query select 'invalid'::text, null::text;
      return;
  end;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_profile.user_id, 'attorney', 'attorney_profile_photo.saved', 'attorney_profile', v_profile.id,
    case when v_before.attorney_id is null then null
         else jsonb_build_object('sha256', v_before.sha256, 'state', v_before.state) end,
    jsonb_build_object(
      'sha256', v_sha, 'byte_size', octet_length(v_bytes), 'media_type', p_media_type, 'state', v_state,
      'policy_version_id', v_config.policy_version_id
    ),
    null, null, null, clock_timestamp()
  );
  return query select 'applied'::text, v_sha;
end;
$function$;

-- Removes the caller's profile photo (the bytes are deleted): applied, unchanged or denied.
create function public.attorney_remove_profile_photo()
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_before public.attorney_profile_photos;
begin
  v_profile := public.lock_current_attorney_profile(false);
  if v_profile.id is null
     or v_profile.profile_state = 'removed' then
    return 'denied';
  end if;
  delete from public.attorney_profile_photos as p
  where p.attorney_id = v_profile.id
  returning p.* into v_before;
  if v_before.attorney_id is null then
    return 'unchanged';
  end if;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_profile.user_id, 'attorney', 'attorney_profile_photo.removed', 'attorney_profile', v_profile.id,
    jsonb_build_object('sha256', v_before.sha256, 'state', v_before.state), null,
    null, null, null, clock_timestamp()
  );
  return 'applied';
end;
$function$;

-- The caller's own photo: its state, digest, type and last change (aal2), or nothing.
create function public.attorney_profile_photo_status()
returns table (state text, sha256 text, media_type text, updated_at timestamptz)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select p.state, p.sha256, p.media_type, p.updated_at
  from public.attorney_profile_photos as p
  join public.attorney_profiles as a on a.id = p.attorney_id
  join public.users as u on u.id = a.user_id
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active'
    and public.current_session_aal2() is true;
$function$;

-- ---------------------------------------------------------------------------
-- Staff (authenticated only).
-- ---------------------------------------------------------------------------

-- Publishes or rejects one pending photo, at the digest the caller saw (global manage_attorney_verification, aal2;
-- never the caller's own profile): applied, invalid, denied, locked or conflict.
create function public.staff_decide_profile_photo(
  p_attorney_id uuid,
  p_sha256 text,
  p_decision text,
  p_note text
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
  v_target public.attorney_profiles;
  v_photo public.attorney_profile_photos;
  v_state text;
begin
  if p_attorney_id is null
     or p_sha256 is null
     or p_sha256 !~ '^[0-9a-f]{64}$'
     or p_decision is null
     or p_decision not in ('publish', 'reject')
     or (p_note is not null and not public.professional_text_within(p_note, 500)) then
    return 'invalid';
  end if;
  v_staff := public.lock_current_verification_staff(null);
  if v_staff is null then
    return 'denied';
  end if;
  select p.* into v_target from public.attorney_profiles as p where p.id = p_attorney_id for share;
  if not found or v_target.user_id = v_staff then
    return 'denied';
  end if;
  select ph.* into v_photo
  from public.attorney_profile_photos as ph
  where ph.attorney_id = p_attorney_id
  for no key update;
  if not found or v_photo.sha256 is distinct from p_sha256 then
    return 'conflict';
  end if;
  if v_photo.state <> 'pending_review' then
    return 'locked';
  end if;
  v_state := case p_decision when 'publish' then 'published' else 'rejected' end;
  update public.attorney_profile_photos as ph
  set state = v_state, decided_at = clock_timestamp()
  where ph.attorney_id = p_attorney_id;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_staff, 'staff', 'attorney_profile_photo.decided', 'attorney_profile', p_attorney_id,
    jsonb_build_object('sha256', v_photo.sha256, 'state', v_photo.state),
    jsonb_build_object('sha256', v_photo.sha256, 'state', v_state, 'note', p_note),
    null, null, null, clock_timestamp()
  );
  return 'applied';
end;
$function$;

-- One attorney's photo state and digest for a reviewer who may see the profile (compliance_profile_visible), or
-- nothing.
create function public.staff_attorney_profile_photo(p_attorney_id uuid)
returns table (state text, sha256 text, media_type text, updated_at timestamptz)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select p.state, p.sha256, p.media_type, p.updated_at
  from public.attorney_profile_photos as p
  where p.attorney_id = p_attorney_id
    and public.compliance_profile_visible(p_attorney_id);
$function$;

-- ---------------------------------------------------------------------------
-- Delivery (anon and authenticated).
-- ---------------------------------------------------------------------------

-- The bytes of one photo by attorney and digest: public when published and the attorney is publicly listed; private
-- for the owner at aal2 and for a reviewer who may see the profile; otherwise nothing.
create function public.attorney_profile_photo_content(p_attorney_id uuid, p_sha256 text)
returns table (media_type text, content_base64 text, cache_class text)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_photo public.attorney_profile_photos;
  v_owner boolean;
begin
  if p_attorney_id is null or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    return;
  end if;
  select p.* into v_photo
  from public.attorney_profile_photos as p
  where p.attorney_id = p_attorney_id and p.sha256 = p_sha256;
  if not found then
    return;
  end if;
  if v_photo.state = 'published'
     and exists (select 1 from public.public_attorney_profile(p_attorney_id, null)) then
    return query select v_photo.media_type, encode(v_photo.content, 'base64'), 'public'::text;
    return;
  end if;
  select exists (
    select 1
    from public.attorney_profiles as a
    join public.users as u on u.id = a.user_id
    where a.id = p_attorney_id
      and u.auth_user_id = auth.uid()
      and u.account_state = 'active'
  ) and public.current_session_aal2() is true
  into v_owner;
  if v_owner or public.compliance_profile_visible(p_attorney_id) then
    return query select v_photo.media_type, encode(v_photo.content, 'base64'), 'private'::text;
  end if;
end;
$function$;

-- For at most 50 attorneys: the digest and type of each published photo of a publicly listed attorney.
create function public.public_attorney_photo_digests(p_attorney_ids uuid[])
returns table (attorney_id uuid, sha256 text, media_type text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select p.attorney_id, p.sha256, p.media_type
  from public.attorney_profile_photos as p
  where p_attorney_ids is not null
    and cardinality(p_attorney_ids) <= 50
    and p.attorney_id = any (p_attorney_ids)
    and p.state = 'published'
    and exists (select 1 from public.public_attorney_profile(p.attorney_id, null))
  order by p.attorney_id;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

do $privileges$
declare
  v_signature text;
begin
  foreach v_signature in array array[
    'public.profile_photo_parameters_valid(jsonb)',
    'public.profile_photo_configuration()'
  ]
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_signature);
  end loop;
  foreach v_signature in array array[
    'public.attorney_profile_photo_requirements()',
    'public.attorney_save_profile_photo(text, integer, integer, text, boolean)',
    'public.attorney_remove_profile_photo()',
    'public.attorney_profile_photo_status()',
    'public.staff_decide_profile_photo(uuid, text, text, text)',
    'public.staff_attorney_profile_photo(uuid)'
  ]
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_signature);
    execute format('grant execute on function %s to authenticated', v_signature);
  end loop;
  foreach v_signature in array array[
    'public.attorney_profile_photo_content(uuid, text)',
    'public.public_attorney_photo_digests(uuid[])'
  ]
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_signature);
    execute format('grant execute on function %s to anon, authenticated', v_signature);
  end loop;
end;
$privileges$;

comment on table public.attorney_profile_photos is
  'DEV-001: one attorney profile photo per profile (PNG, JPEG or WebP, checked by signature and digest; 128 to 4096 px), pending review, published or rejected; shown publicly only while the attorney is listed. No API-role privilege.';
comment on function public.attorney_save_profile_photo(text, integer, integer, text, boolean) is
  'DEV-001: saves the caller''s profile photo under the profile_photo configuration (aal2): applied | invalid | denied | configuration_unavailable | rate_limited; audited with the digest and size only.';
comment on function public.attorney_remove_profile_photo() is
  'DEV-001: deletes the caller''s profile photo and its bytes (aal2): applied | unchanged | denied; audited.';
comment on function public.attorney_profile_photo_status() is
  'DEV-001: the caller''s own profile photo state, digest, type and last change (aal2).';
comment on function public.attorney_profile_photo_requirements() is
  'DEV-001: the profile photo configuration in force for the caller (aal2): outcome, whether review is required, the acknowledgment text.';
comment on function public.staff_decide_profile_photo(uuid, text, text, text) is
  'DEV-001: publishes or rejects one pending profile photo (global manage_attorney_verification, aal2; never the caller''s own profile): applied | invalid | denied | locked | conflict; audited.';
comment on function public.staff_attorney_profile_photo(uuid) is
  'DEV-001: one attorney''s profile photo state and digest for a reviewer who may see the profile.';
comment on function public.attorney_profile_photo_content(uuid, text) is
  'DEV-001 (public): one profile photo''s bytes by attorney and digest: public when published and listed, private to the owner (aal2) and to a reviewer who may see the profile, otherwise nothing.';
comment on function public.public_attorney_photo_digests(uuid[]) is
  'DEV-001 (public): for at most 50 attorneys, the digest and type of each published photo of a publicly listed attorney.';
