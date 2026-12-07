-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- staff-assisted lost-authenticator recovery for attorneys (release 6, pass 18c; owner decision #40, approved
-- 2026-12-05: "staff-assisted lost-authenticator recovery workflow. It must be appropriately permissioned,
-- identity-verified under approved policy, audited, and require secure replacement enrollment. It must not create an
-- MFA bypass."; within DEC-20261201-MFA-ACTIVATION: once enrolled, a second factor stays required and is not bypassable
-- by factor removal or recovery).
--
-- Added:
-- - The capability catalogue row reset_attorney_authenticator (reference data; grants stay configuration rows the
--   owner records through the existing capability administration; nothing is granted here).
-- - A third staff-configured option list on public.credential_type_options: 'identity_verification_method', the
--   methods staff may record as the identity check before a reset (nothing seeded: the list starts empty and staff with
--   manage_jurisdiction_configuration add the methods the approved policy names; with no active method, no reset is
--   possible). The list's check constraint is replaced with the same two kinds plus this one;
--   staff_create_credential_type_option is replaced forward (signature, privileges and every rule kept; the kind list
--   gains the new kind); credential_type_options(kind), the read any active User may call, is replaced forward to
--   answer only the two credential lists (the identity methods are a staff list); staff_credential_type_options is
--   replaced forward with a bound of 600 rows (three lists of at most 200).
-- - public.authenticator_resets: one row per reset, never changed or deleted (guard trigger, every role): the attorney's
--   User and Attorney Profile, the staff member's User, the identity-verification method chosen (its option and the
--   label as recorded), the staff member's verification notes, the policy reference the staff member followed, the
--   reason, how many factors were removed and how many sessions were ended, and the instant. Row security on, no
--   policy, no API-role privilege: it is written and read only through the functions below.
-- - staff_reset_attorney_authenticator(p_attorney_id, p_method_option_id, p_verification_notes, p_policy_reference,
--   p_reason) (authenticated; reset_attorney_authenticator, a global grant, at aal2 through
--   lock_current_capability_staff): validates every argument first (invalid), then locks the caller (denied), the
--   Attorney Profile and its User (not_found), and refuses: the caller's own account (self_not_permitted), any account
--   holding a Staff Profile in any state (staff_not_permitted: this path never resets a staff member's factors), an
--   account that is not active (account_not_active), a method that is not an active identity-verification option
--   (method_not_available), and an account with no factor at all (nothing_to_reset). It then removes every factor of
--   the account from the identity provider's own relation (auth.mfa_factors, whose challenges follow by its own
--   cascade) and ends every session of the account (auth.sessions, where that relation exists; its refresh tokens and
--   assurance claims follow by their own cascade), records the reset row and one audit event
--   (attorney.authenticator_reset), and answers created with the reset's id. When the identity provider's relations
--   cannot be changed (no relation, no privilege) nothing at all is changed or recorded (provider_unavailable).
--   users.mfa_enrolled_at is never touched: the recorded enrolment stays, so the account is never again a
--   never-enrolled principal (attorney_assurance_met and lock_current_attorney_profile_preactivation refuse its
--   single-factor sessions, as before), every attorney function that needs a verified factor keeps refusing it, and
--   only a new factor the attorney enrols and verifies (the identity provider's own enrolment, then a verified code:
--   aal2) restores its access. Nobody can reset their own factors (staff_not_permitted and self_not_permitted; an
--   attorney holds no staff capability).
-- - staff_attorney_authenticator(p_attorney_id) (authenticated; the same capability; stable): the facts the reset page
--   shows as one jsonb document: the profile's name and stage, the account's state, whether the account holds a
--   verified factor and how many factors it holds, whether an enrolment is recorded, whether the account is the
--   caller's own or holds a Staff Profile, the past resets (instant, method, whether the caller recorded it; never the
--   notes), and the active identity-verification methods. Null for anyone else.
-- - account_authenticator_reset_notice() (authenticated; stable): for the caller's own account only, the instant of
--   its latest reset while the account holds no verified factor (null otherwise), so the sign-in security page can say
--   "Set up your new authenticator".
--
-- Replaced forward: the three credential option functions named above (each body copied from 20261213020000 with only
-- the marked DEV-001 release 6 pass 18c lines changed). No other relation, column, constraint, index, trigger, policy,
-- type, seed or default is added or changed, and no other function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the reset command and reads (the
-- recorded resets and their audit events stay) and restore the two-kind list; no recorded enrolment is affected.

-- ---------------------------------------------------------------------------
-- Capability catalog (reference data; grants stay configuration rows).
-- ---------------------------------------------------------------------------

insert into public.capability_definitions (capability_code)
values ('reset_attorney_authenticator');

-- ---------------------------------------------------------------------------
-- The identity-verification method list (a third credential option list).
-- ---------------------------------------------------------------------------

alter table public.credential_type_options
  drop constraint credential_type_options_option_kind_check;
alter table public.credential_type_options
  add constraint credential_type_options_option_kind_check
    check (option_kind in ('license_type', 'coverage_type', 'identity_verification_method'));

create or replace function public.credential_type_options(p_kind text)
returns table (option_id uuid, label text, sort_position integer)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select o.id, o.label, o.sort_position
  from public.credential_type_options as o
  where o.option_kind = p_kind
    -- DEV-001 release 6 pass 18c: the credential lists only (the identity methods are a staff list).
    and o.option_kind in ('license_type', 'coverage_type')
    and o.retired_at is null
    and exists (
      select 1 from public.users as u
      where u.auth_user_id = auth.uid()
        and u.account_state = 'active'
    )
  order by o.sort_position, o.label collate "C", o.id
  limit 50;
$function$;

create or replace function public.staff_credential_type_options()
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
  -- DEV-001 release 6 pass 18c: three lists of at most 200 options.
  limit 600;
$function$;

create or replace function public.staff_create_credential_type_option(p_kind text, p_label text)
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
     -- DEV-001 release 6 pass 18c: the identity-verification method list.
     or p_kind not in ('license_type', 'coverage_type', 'identity_verification_method')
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

-- ---------------------------------------------------------------------------
-- The reset record.
-- ---------------------------------------------------------------------------

create table public.authenticator_resets (
  id uuid primary key default gen_random_uuid(),
  attorney_user_id uuid not null references public.users (id) on update restrict on delete restrict,
  attorney_id uuid not null references public.attorney_profiles (id) on update restrict on delete restrict,
  staff_user_id uuid not null references public.users (id) on update restrict on delete restrict,
  verification_method_option_id uuid not null
    references public.credential_type_options (id) on update restrict on delete restrict,
  verification_method_label text not null
    check (public.professional_text_within(verification_method_label, 80)),
  verification_notes text not null
    check (public.professional_text_within(verification_notes, 2000)),
  policy_reference text not null
    check (public.professional_text_within(policy_reference, 300)),
  reason text not null
    check (public.professional_text_within(reason, 2000)),
  factors_removed integer not null check (factors_removed >= 1),
  sessions_ended integer not null check (sessions_ended >= 0),
  created_at timestamptz not null default clock_timestamp(),
  constraint authenticator_resets_not_self check (attorney_user_id <> staff_user_id)
);

create index authenticator_resets_attorney_idx
  on public.authenticator_resets (attorney_user_id, created_at desc);

alter table public.authenticator_resets enable row level security;

create function public.authenticator_resets_guard()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  raise exception 'public.authenticator_resets rows are never changed or deleted'
    using errcode = '55000';
end;
$function$;

create trigger authenticator_resets_guard
before update or delete on public.authenticator_resets
for each row
execute function public.authenticator_resets_guard();

create trigger authenticator_resets_no_truncate
before truncate on public.authenticator_resets
for each statement
execute function public.authenticator_resets_guard();

revoke all on table public.authenticator_resets from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The reset (reset_attorney_authenticator, global grant, aal2; audited).
-- ---------------------------------------------------------------------------

create function public.staff_reset_attorney_authenticator(
  p_attorney_id uuid,
  p_method_option_id uuid,
  p_verification_notes text,
  p_policy_reference text,
  p_reason text
)
returns table (outcome text, reset_id uuid)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_staff uuid;
  v_profile public.attorney_profiles;
  v_user public.users;
  v_method public.credential_type_options;
  v_factors integer;
  v_sessions integer := 0;
  v_id uuid;
begin
  if p_attorney_id is null
     or p_method_option_id is null
     or p_verification_notes is null
     or not public.professional_text_within(p_verification_notes, 2000)
     or p_policy_reference is null
     or not public.professional_text_within(p_policy_reference, 300)
     or p_reason is null
     or not public.professional_text_within(p_reason, 2000) then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  v_staff := public.lock_current_capability_staff('reset_attorney_authenticator', null);
  if v_staff is null then
    return query select 'denied'::text, null::uuid;
    return;
  end if;
  select p.* into v_profile
  from public.attorney_profiles as p
  where p.id = p_attorney_id
  for share;
  if not found then
    return query select 'not_found'::text, null::uuid;
    return;
  end if;
  if v_profile.user_id = v_staff then
    return query select 'self_not_permitted'::text, null::uuid;
    return;
  end if;
  -- The account's row is held until the end, so no enrolment recording or other reset interleaves.
  select u.* into v_user
  from public.users as u
  where u.id = v_profile.user_id
  for update;
  if not found or v_user.auth_user_id is null then
    return query select 'not_found'::text, null::uuid;
    return;
  end if;
  if exists (select 1 from public.staff_profiles as s where s.user_id = v_user.id) then
    return query select 'staff_not_permitted'::text, null::uuid;
    return;
  end if;
  if v_user.account_state is distinct from 'active' then
    return query select 'account_not_active'::text, null::uuid;
    return;
  end if;
  select o.* into v_method
  from public.credential_type_options as o
  where o.id = p_method_option_id
    and o.option_kind = 'identity_verification_method'
    and o.retired_at is null
  for share;
  if not found then
    return query select 'method_not_available'::text, null::uuid;
    return;
  end if;
  -- The identity provider's own relations: every factor of the account, then every session. Any failure undoes both
  -- (this block's savepoint) and records nothing.
  begin
    if to_regclass('auth.mfa_factors') is null then
      return query select 'provider_unavailable'::text, null::uuid;
      return;
    end if;
    execute 'delete from auth.mfa_factors where user_id = $1' using v_user.auth_user_id;
    get diagnostics v_factors = row_count;
    if v_factors = 0 then
      return query select 'nothing_to_reset'::text, null::uuid;
      return;
    end if;
    if to_regclass('auth.sessions') is not null then
      execute 'delete from auth.sessions where user_id = $1' using v_user.auth_user_id;
      get diagnostics v_sessions = row_count;
    end if;
  exception
    when insufficient_privilege or undefined_table or undefined_column then
      return query select 'provider_unavailable'::text, null::uuid;
      return;
  end;
  insert into public.authenticator_resets (
    attorney_user_id, attorney_id, staff_user_id, verification_method_option_id, verification_method_label,
    verification_notes, policy_reference, reason, factors_removed, sessions_ended
  ) values (
    v_user.id, v_profile.id, v_staff, v_method.id, v_method.label,
    p_verification_notes, p_policy_reference, p_reason, v_factors, v_sessions
  )
  returning id into v_id;
  perform public.configuration_audit(
    v_staff, 'attorney.authenticator_reset', 'attorney_profile', v_profile.id,
    jsonb_build_object('factors', v_factors, 'enrolment_recorded', v_user.mfa_enrolled_at is not null),
    jsonb_build_object(
      'reset_id', v_id, 'factors', 0, 'sessions_ended', v_sessions,
      'verification_method', v_method.label, 'policy_reference', p_policy_reference,
      'enrolment_recorded', v_user.mfa_enrolled_at is not null
    ),
    null
  );
  return query select 'created'::text, v_id;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The reads.
-- ---------------------------------------------------------------------------

create function public.staff_attorney_authenticator(p_attorney_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_me uuid;
  v_profile public.attorney_profiles;
  v_user public.users;
  v_factors integer;
begin
  if p_attorney_id is null
     or public.has_staff_capability('reset_attorney_authenticator', null, false) is not true then
    return null;
  end if;
  select u.id into v_me from public.users as u where u.auth_user_id = auth.uid();
  select p.* into v_profile from public.attorney_profiles as p where p.id = p_attorney_id;
  if not found then
    return null;
  end if;
  select u.* into v_user from public.users as u where u.id = v_profile.user_id;
  begin
    execute 'select count(*)::integer from auth.mfa_factors where user_id = $1' into v_factors
      using v_user.auth_user_id;
  exception
    when others then
      v_factors := null;
  end;
  return jsonb_build_object(
    'attorney_id', v_profile.id,
    'display_name', v_profile.display_name,
    'profile_state', v_profile.profile_state,
    'account_state', v_user.account_state,
    'has_verified_factor', public.account_has_verified_factor(v_user.auth_user_id),
    'factor_count', v_factors,
    'enrolment_recorded', v_user.mfa_enrolled_at is not null,
    'is_self', v_user.id = v_me,
    'is_staff', exists (select 1 from public.staff_profiles as s where s.user_id = v_user.id),
    'resets', coalesce((
      select jsonb_agg(jsonb_build_object(
        'reset_id', r.id, 'at', r.created_at, 'method', r.verification_method_label,
        'by_you', r.staff_user_id = v_me, 'factors_removed', r.factors_removed
      ) order by r.created_at desc, r.id)
      from (
        select x.* from public.authenticator_resets as x
        where x.attorney_user_id = v_user.id
        order by x.created_at desc, x.id
        limit 20
      ) as r
    ), '[]'::jsonb),
    'methods', coalesce((
      select jsonb_agg(jsonb_build_object('option_id', o.id, 'label', o.label) order by o.sort_position, o.id)
      from public.credential_type_options as o
      where o.option_kind = 'identity_verification_method' and o.retired_at is null
    ), '[]'::jsonb)
  );
end;
$function$;

create function public.account_authenticator_reset_notice()
returns timestamptz
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select r.created_at
  from public.users as u
  join public.authenticator_resets as r on r.attorney_user_id = u.id
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active'
    and public.account_has_verified_factor(u.auth_user_id) is false
  order by r.created_at desc, r.id
  limit 1;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.authenticator_resets_guard() from public, anon, authenticated, service_role;
revoke all on function public.staff_reset_attorney_authenticator(uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_reset_attorney_authenticator(uuid, uuid, text, text, text) to authenticated;
revoke all on function public.staff_attorney_authenticator(uuid) from public, anon, authenticated, service_role;
grant execute on function public.staff_attorney_authenticator(uuid) to authenticated;
revoke all on function public.account_authenticator_reset_notice() from public, anon, authenticated, service_role;
grant execute on function public.account_authenticator_reset_notice() to authenticated;

comment on table public.credential_type_options is
  'DEV-001 release 6: the staff-configured options for a licence claim''s licence type and an insurance claim''s type of cover (label, position, retirement); nothing seeded; never deleted; read and written only through its functions. A claim stores the chosen or typed text, so an option''s change never changes a claim. DEV-001 release 6 pass 18c: also the identity-verification methods staff may record before an authenticator reset (a staff list; nothing seeded).';
comment on function public.credential_type_options(text) is
  'DEV-001 release 6: the active options of one list (license_type or coverage_type), in order (at most 50), for any caller with an active User; nothing otherwise. DEV-001 release 6 pass 18c: never the identity-verification methods.';
comment on function public.staff_credential_type_options() is
  'DEV-001 release 6: every credential option of the lists, retired ones included, for manage_jurisdiction_configuration (global grant, aal2); nothing for anyone else. DEV-001 release 6 pass 18c: three lists (identity_verification_method added), at most 600 rows.';
comment on function public.staff_create_credential_type_option(text, text) is
  'DEV-001 release 6 (manage_jurisdiction_configuration, global grant, aal2): adds an option at the end of its list; audited. Outcomes: created, invalid, denied, conflict, rate_limited (50 active options, or 200 in all). DEV-001 release 6 pass 18c: the identity_verification_method list too.';
comment on table public.authenticator_resets is
  'DEV-001 release 6 (owner decision #40): one row per staff-assisted authenticator reset of an attorney account (method, notes, policy reference, reason, factors removed, sessions ended); never changed or deleted; written and read only through its functions.';
comment on function public.authenticator_resets_guard() is
  'DEV-001 release 6 (trigger, every role): authenticator resets are never changed, deleted or truncated.';
comment on function public.staff_reset_attorney_authenticator(uuid, uuid, text, text, text) is
  'DEV-001 release 6 (owner decision #40; reset_attorney_authenticator, global grant, aal2): removes every factor and ends every session of an attorney account after a recorded identity check (an active identity-verification method, notes, the policy reference and a reason); never the caller''s own account or any staff account; keeps users.mfa_enrolled_at, so only a newly enrolled and verified factor restores access; audited. Outcomes: created, invalid, denied, not_found, self_not_permitted, staff_not_permitted, account_not_active, method_not_available, nothing_to_reset, provider_unavailable.';
comment on function public.staff_attorney_authenticator(uuid) is
  'DEV-001 release 6 (reset_attorney_authenticator, global grant, aal2): an attorney account''s two-step sign-in facts for the reset page (verified factor, factor count, recorded enrolment, own or staff account, past resets without notes, active identity-verification methods) as jsonb; null for anyone else. Persists nothing.';
comment on function public.account_authenticator_reset_notice() is
  'DEV-001 release 6: for the caller''s own active account, the instant of its latest authenticator reset while it holds no verified factor; null otherwise. Persists nothing.';
