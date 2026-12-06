-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- staff-assisted authenticator recovery made strict (release 6, pass 18d; owner decision #40,
-- DEC-20261205-AUTHENTICATOR-RESET: the reset "must not create an MFA bypass"; owner decision #52,
-- DEC-20261206-AUTHENTICATOR-RECOVERY-CHECKS, 2026-12-06: both independently sourced identity checks, a call-back to
-- the phone number in the attorney's official state bar record and a confirmation through the officially listed email
-- address, must succeed; any alternative recovery method must follow an approved security policy; never a weaker
-- authentication bypass; within DEC-20261201-MFA-ACTIVATION).
--
-- Part 1, the session cutoff. staff_reset_attorney_authenticator (20261216030000) removes the account's factors and
-- ends its sessions in the identity provider's own relations, but an access token the provider signed before the
-- reset stays verifiable until it expires, and it still says "aal": "aal2". Until now the database read only that
-- claim, so such a token kept the attorney's second-factor privileges for the rest of its lifetime.
-- - public.session_predates_authenticator_reset() (internal: security invoker, stable, search_path pg_catalog, pg_temp;
--   executable by no API role): true only when the request's verified JWT claims name a subject (sub) whose account has
--   at least one recorded authenticator reset (public.authenticator_resets, through public.users.auth_user_id) and the
--   token's issue time (iat, seconds since the epoch) is missing, malformed or earlier than the latest reset's instant.
--   An iat is a whole second no later than the token's real issue time, so every token issued before the reset is
--   refused; a token issued after the reset within the same second is refused as well (fail closed; a new
--   second-factor session needs a new enrolment first). Missing or malformed claims or subject, and an account with no
--   reset, are false (the claims rule of current_session_aal2 is unchanged for them).
-- - public.current_session_aal2() (replaced forward from 20261118030000: signature, language, volatility, security
--   mode, search_path, owner and privileges kept; the body gains only the marked DEV-001 release 6 pass 18d lines):
--   true only when "aal" is exactly "aal2" and the session does not predate the account's latest authenticator reset.
--   Every second-factor gate reads it: attorney_assurance_met and lock_current_attorney_profile_preactivation at aal2,
--   lock_current_attorney_profile, every attorney read and write that requires aal2, and every staff predicate and
--   function (a staff account is never reset: the reset refuses any account holding a Staff Profile, so their answers
--   are unchanged). The single-factor path of attorney_assurance_met and lock_current_attorney_profile_preactivation
--   already refuses a reset account (its recorded enrolment is kept).
-- - public.account_session_reset_cutoff_met() (authenticated; security definer, stable, search_path pg_catalog,
--   pg_temp; no argument: the caller is the request's own session): for the caller's own active account, whether the
--   request's session meets the reset cutoff (true: no reset, or issued at or after the latest; false: issued before
--   it, or no readable issue time while a reset exists); null for a request with no subject or no active account. The
--   application's step-up gate asks it so a page treats such a token as the database does. It persists nothing and is
--   not audited (a read of the caller's own session, as account_authenticator_reset_notice).
--
-- Part 2, the two independently sourced checks (decision #52).
-- - public.authenticator_recovery_checks: one row per identity check a staff member performed before a reset, never
--   changed or deleted (guard trigger, every role; row security on, no policy, no API-role privilege): the attorney's
--   Attorney Profile and User, the staff member's User, the kind (bar_record_phone_callback: a call-back to the phone
--   number listed in the attorney's official state bar record; bar_record_email_confirmation: a confirmation received
--   through the email address listed there), where the contact was sourced (the bar record reference or address, as
--   text), the contact used, when the check was performed (not after it was recorded), its outcome (succeeded or
--   failed) and the staff member's notes. No other kind can be stored: an alternative verification needs an approved
--   alternative-recovery security policy, and no policy type for it exists (none is invented here).
-- - staff_record_authenticator_recovery_check(p_attorney_id, p_check_kind, p_contact_source, p_contact_used,
--   p_performed_at, p_outcome, p_notes) (authenticated; reset_attorney_authenticator, global grant, aal2, through
--   lock_current_capability_staff): validates every argument (invalid; the kind alternative answers
--   alternative_policy_unavailable once the caller is admitted), then refuses as the reset does (denied, not_found,
--   self_not_permitted, staff_not_permitted, account_not_active), records the check and one audit event
--   (attorney.authenticator_recovery_check: kind, outcome and instant; never the contact or the notes) and answers
--   created with the check's id.
-- - staff_reset_attorney_authenticator_checked(p_attorney_id, p_phone_check_id, p_email_check_id, p_policy_reference,
--   p_reason) (authenticated; the same capability and aal2): the only reset path. After the rules of the earlier reset
--   (invalid, denied, not_found, self_not_permitted, staff_not_permitted, account_not_active), both named checks must be
--   this attorney's, of the right kind each (checks_required), succeeded (check_failed), never used by an earlier
--   reset (check_already_used), and no failed check of the attorney may be recorded at or after the earlier of the two
--   (check_failed: a later failure puts the identity in doubt). It then removes every factor and ends every session of
--   the account exactly as before (provider_unavailable, nothing_to_reset), records the reset with both checks (each
--   usable once: unique), and one audit event (attorney.authenticator_reset, with both check ids), and answers created.
--   users.mfa_enrolled_at is never touched, and the cutoff above applies to every earlier token.
-- - staff_reset_attorney_authenticator (20261216030000; replaced forward, signature, privileges and owner kept): the
--   single configurable-method path is closed; it answers checks_required for every call and changes nothing.
-- - staff_attorney_authenticator (20261216030000; replaced forward, signature, privileges and owner kept): the facts
--   gain the attorney's latest 20 recovery checks (kind, outcome, performed and recorded instants, the source and
--   contact recorded, whether the caller recorded it and whether a reset used it; never the notes) and the alternative
--   path's state (not available, with its reason); the configurable method list is no longer answered.
-- - public.authenticator_resets: verification_method_option_id becomes nullable, and the columns phone_check_id and
--   email_check_id (each referencing a check, each unique) are added, with a check that every reset names either its
--   earlier method option (the rows 20261216030000 recorded) or both checks.
--
-- No other relation, column, constraint, index, trigger, policy, type, capability code, seed or default is added or
-- changed, and no other function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the 20261118030000 body of
-- current_session_aal2 and the 20261216030000 bodies of the two reset functions, and drop the added functions; the
-- recorded checks, resets and audit events stay as recorded.

-- ---------------------------------------------------------------------------
-- The cutoff.
-- ---------------------------------------------------------------------------

create function public.session_predates_authenticator_reset()
returns boolean
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_raw text;
  v_claims jsonb;
  v_sub uuid;
  v_reset timestamptz;
  v_issued timestamptz;
begin
  v_raw := nullif(current_setting('request.jwt.claims', true), '');
  if v_raw is null then
    return false;
  end if;
  begin
    v_claims := v_raw::jsonb;
  exception
    when others then
      return false;
  end;
  if jsonb_typeof(v_claims) is distinct from 'object'
     or jsonb_typeof(v_claims -> 'sub') is distinct from 'string' then
    return false;
  end if;
  begin
    v_sub := (v_claims ->> 'sub')::uuid;
  exception
    when others then
      return false;
  end;
  select max(r.created_at)
  into v_reset
  from public.users as u
  join public.authenticator_resets as r on r.attorney_user_id = u.id
  where u.auth_user_id = v_sub;
  if v_reset is null then
    return false;
  end if;
  if jsonb_typeof(v_claims -> 'iat') is distinct from 'number' then
    return true;
  end if;
  begin
    v_issued := to_timestamp((v_claims ->> 'iat')::double precision);
  exception
    when others then
      return true;
  end;
  return v_issued is null or v_issued < v_reset;
end;
$function$;

-- current_session_aal2 (latest: 20261118030000).
create or replace function public.current_session_aal2()
returns boolean
language plpgsql
stable
security invoker
set search_path = pg_catalog
as $function$
declare
  v_raw text;
  v_claims jsonb;
begin
  v_raw := nullif(current_setting('request.jwt.claims', true), '');
  if v_raw is null then
    return false;
  end if;
  begin
    v_claims := v_raw::jsonb;
  exception
    when others then
      return false;
  end;
  if jsonb_typeof(v_claims) is distinct from 'object'
     or jsonb_typeof(v_claims -> 'aal') is distinct from 'string' then
    return false;
  end if;
  -- DEV-001 release 6 pass 18d: a token issued before the account's latest authenticator reset is not second-factor.
  if (v_claims ->> 'aal') is distinct from 'aal2' then
    return false;
  end if;
  return public.session_predates_authenticator_reset() is false;
end;
$function$;

create function public.account_session_reset_cutoff_met()
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_auth uuid := auth.uid();
begin
  if v_auth is null
     or not exists (
       select 1 from public.users as u
       where u.auth_user_id = v_auth
         and u.account_state = 'active'
     ) then
    return null;
  end if;
  return public.session_predates_authenticator_reset() is false;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The recovery checks (decision #52).
-- ---------------------------------------------------------------------------

create table public.authenticator_recovery_checks (
  id uuid primary key default gen_random_uuid(),
  attorney_id uuid not null references public.attorney_profiles (id) on update restrict on delete restrict,
  attorney_user_id uuid not null references public.users (id) on update restrict on delete restrict,
  staff_user_id uuid not null references public.users (id) on update restrict on delete restrict,
  check_kind text not null
    check (check_kind in ('bar_record_phone_callback', 'bar_record_email_confirmation')),
  contact_source text not null
    check (public.professional_text_within(contact_source, 500)),
  contact_used text not null
    check (public.professional_text_within(contact_used, 320)),
  performed_at timestamptz not null,
  outcome text not null check (outcome in ('succeeded', 'failed')),
  notes text not null
    check (public.professional_text_within(notes, 2000)),
  created_at timestamptz not null default clock_timestamp(),
  constraint authenticator_recovery_checks_not_self check (attorney_user_id <> staff_user_id),
  constraint authenticator_recovery_checks_performed check (performed_at <= created_at)
);

create index authenticator_recovery_checks_attorney_idx
  on public.authenticator_recovery_checks (attorney_user_id, created_at desc);

alter table public.authenticator_recovery_checks enable row level security;

create function public.authenticator_recovery_checks_guard()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  raise exception 'public.authenticator_recovery_checks rows are never changed or deleted'
    using errcode = '55000';
end;
$function$;

create trigger authenticator_recovery_checks_guard
before update or delete on public.authenticator_recovery_checks
for each row
execute function public.authenticator_recovery_checks_guard();

create trigger authenticator_recovery_checks_no_truncate
before truncate on public.authenticator_recovery_checks
for each statement
execute function public.authenticator_recovery_checks_guard();

revoke all on table public.authenticator_recovery_checks from public, anon, authenticated, service_role;

alter table public.authenticator_resets
  alter column verification_method_option_id drop not null;
alter table public.authenticator_resets
  add column phone_check_id uuid
    references public.authenticator_recovery_checks (id) on update restrict on delete restrict,
  add column email_check_id uuid
    references public.authenticator_recovery_checks (id) on update restrict on delete restrict,
  add constraint authenticator_resets_verification_check
    check (verification_method_option_id is not null
           or (phone_check_id is not null and email_check_id is not null and phone_check_id <> email_check_id));

create unique index authenticator_resets_phone_check_key
  on public.authenticator_resets (phone_check_id) where phone_check_id is not null;
create unique index authenticator_resets_email_check_key
  on public.authenticator_resets (email_check_id) where email_check_id is not null;

create function public.staff_record_authenticator_recovery_check(
  p_attorney_id uuid,
  p_check_kind text,
  p_contact_source text,
  p_contact_used text,
  p_performed_at timestamptz,
  p_outcome text,
  p_notes text
)
returns table (outcome text, check_id uuid)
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
  v_id uuid;
begin
  if p_attorney_id is null
     or p_check_kind is null
     or p_check_kind not in ('bar_record_phone_callback', 'bar_record_email_confirmation', 'alternative')
     or p_contact_source is null
     or not public.professional_text_within(p_contact_source, 500)
     or p_contact_used is null
     or not public.professional_text_within(p_contact_used, 320)
     or p_performed_at is null
     or p_performed_at > clock_timestamp()
     or p_outcome is null
     or p_outcome not in ('succeeded', 'failed')
     or p_notes is null
     or not public.professional_text_within(p_notes, 2000) then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  v_staff := public.lock_current_capability_staff('reset_attorney_authenticator', null);
  if v_staff is null then
    return query select 'denied'::text, null::uuid;
    return;
  end if;
  -- No policy type for an alternative-recovery security policy exists, so the alternative path stays closed.
  if p_check_kind = 'alternative' then
    return query select 'alternative_policy_unavailable'::text, null::uuid;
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
  select u.* into v_user
  from public.users as u
  where u.id = v_profile.user_id
  for share;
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
  insert into public.authenticator_recovery_checks (
    attorney_id, attorney_user_id, staff_user_id, check_kind, contact_source, contact_used, performed_at, outcome,
    notes
  ) values (
    v_profile.id, v_user.id, v_staff, p_check_kind, p_contact_source, p_contact_used, p_performed_at, p_outcome,
    p_notes
  )
  returning id into v_id;
  perform public.configuration_audit(
    v_staff, 'attorney.authenticator_recovery_check', 'attorney_profile', v_profile.id,
    null,
    jsonb_build_object(
      'check_id', v_id, 'check_kind', p_check_kind, 'outcome', p_outcome, 'performed_at', p_performed_at
    ),
    null
  );
  return query select 'created'::text, v_id;
end;
$function$;

create function public.staff_reset_attorney_authenticator_checked(
  p_attorney_id uuid,
  p_phone_check_id uuid,
  p_email_check_id uuid,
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
  v_phone public.authenticator_recovery_checks;
  v_email public.authenticator_recovery_checks;
  v_factors integer;
  v_sessions integer := 0;
  v_id uuid;
begin
  if p_attorney_id is null
     or p_phone_check_id is null
     or p_email_check_id is null
     or p_phone_check_id = p_email_check_id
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
  select c.* into v_phone
  from public.authenticator_recovery_checks as c
  where c.id = p_phone_check_id
    and c.attorney_id = v_profile.id
    and c.attorney_user_id = v_user.id
    and c.check_kind = 'bar_record_phone_callback';
  select c.* into v_email
  from public.authenticator_recovery_checks as c
  where c.id = p_email_check_id
    and c.attorney_id = v_profile.id
    and c.attorney_user_id = v_user.id
    and c.check_kind = 'bar_record_email_confirmation';
  if v_phone.id is null or v_email.id is null then
    return query select 'checks_required'::text, null::uuid;
    return;
  end if;
  if v_phone.outcome <> 'succeeded'
     or v_email.outcome <> 'succeeded'
     or exists (
       select 1 from public.authenticator_recovery_checks as f
       where f.attorney_user_id = v_user.id
         and f.outcome = 'failed'
         and f.created_at >= least(v_phone.created_at, v_email.created_at)
     ) then
    return query select 'check_failed'::text, null::uuid;
    return;
  end if;
  if exists (
    select 1 from public.authenticator_resets as r
    where r.phone_check_id in (v_phone.id, v_email.id)
       or r.email_check_id in (v_phone.id, v_email.id)
  ) then
    return query select 'check_already_used'::text, null::uuid;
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
    verification_notes, policy_reference, reason, factors_removed, sessions_ended, phone_check_id, email_check_id
  ) values (
    v_user.id, v_profile.id, v_staff, null, 'Official bar record phone call-back and email confirmation',
    'Both independently sourced identity checks succeeded (recorded as recovery checks).',
    p_policy_reference, p_reason, v_factors, v_sessions, v_phone.id, v_email.id
  )
  returning id into v_id;
  perform public.configuration_audit(
    v_staff, 'attorney.authenticator_reset', 'attorney_profile', v_profile.id,
    jsonb_build_object('factors', v_factors, 'enrolment_recorded', v_user.mfa_enrolled_at is not null),
    jsonb_build_object(
      'reset_id', v_id, 'factors', 0, 'sessions_ended', v_sessions,
      'verification_method', 'bar_record_phone_callback+bar_record_email_confirmation',
      'phone_check_id', v_phone.id, 'email_check_id', v_email.id,
      'policy_reference', p_policy_reference,
      'enrolment_recorded', v_user.mfa_enrolled_at is not null
    ),
    null
  );
  return query select 'created'::text, v_id;
end;
$function$;

-- staff_reset_attorney_authenticator (latest: 20261216030000): the single configurable-method path is closed.
create or replace function public.staff_reset_attorney_authenticator(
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
begin
  -- DEV-001 release 6 pass 18d (decision #52): a reset needs both independently sourced checks
  -- (staff_reset_attorney_authenticator_checked); nothing is read or changed here.
  return query select 'checks_required'::text, null::uuid;
end;
$function$;

-- staff_attorney_authenticator (latest: 20261216030000).
create or replace function public.staff_attorney_authenticator(p_attorney_id uuid)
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
    -- DEV-001 release 6 pass 18d (decision #52): the recorded identity checks and the alternative path's state.
    'checks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'check_id', c.id, 'kind', c.check_kind, 'outcome', c.outcome, 'performed_at', c.performed_at,
        'recorded_at', c.created_at, 'source', c.contact_source, 'contact', c.contact_used,
        'by_you', c.staff_user_id = v_me,
        'used', exists (
          select 1 from public.authenticator_resets as r
          where r.phone_check_id = c.id or r.email_check_id = c.id
        )
      ) order by c.created_at desc, c.id)
      from (
        select x.* from public.authenticator_recovery_checks as x
        where x.attorney_user_id = v_user.id
        order by x.created_at desc, x.id
        limit 20
      ) as c
    ), '[]'::jsonb),
    'alternative_available', false
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.session_predates_authenticator_reset()
  from public, anon, authenticated, service_role;
revoke all on function public.current_session_aal2()
  from public, anon, authenticated, service_role;
revoke all on function public.account_session_reset_cutoff_met()
  from public, anon, authenticated, service_role;
grant execute on function public.account_session_reset_cutoff_met() to authenticated;

comment on function public.session_predates_authenticator_reset() is
  'DEV-001 release 6 pass 18d (internal): true only when the request JWT names a subject whose account has a recorded authenticator reset and the token''s iat is missing, malformed or earlier than the latest reset. Executable by no API role.';
comment on function public.current_session_aal2() is
  'Internal: true only when the request JWT claims are a JSON object with "aal" exactly "aal2" (Supabase Auth MFA). Missing or malformed claims are false. Executable by no API role. DEV-001 release 6 pass 18d: and false for a token issued before the account''s latest authenticator reset (session_predates_authenticator_reset).';
comment on function public.account_session_reset_cutoff_met() is
  'DEV-001 release 6 pass 18d (authenticated): for the caller''s own active account, whether the request''s session was issued at or after the account''s latest authenticator reset (true with no reset); null with no subject or no active account. Persists nothing.';

revoke all on function public.authenticator_recovery_checks_guard() from public, anon, authenticated, service_role;
revoke all on function public.staff_record_authenticator_recovery_check(uuid, text, text, text, timestamptz, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_record_authenticator_recovery_check(uuid, text, text, text, timestamptz, text, text)
  to authenticated;
revoke all on function public.staff_reset_attorney_authenticator_checked(uuid, uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_reset_attorney_authenticator_checked(uuid, uuid, uuid, text, text) to authenticated;
revoke all on function public.staff_reset_attorney_authenticator(uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_reset_attorney_authenticator(uuid, uuid, text, text, text) to authenticated;
revoke all on function public.staff_attorney_authenticator(uuid) from public, anon, authenticated, service_role;
grant execute on function public.staff_attorney_authenticator(uuid) to authenticated;

comment on table public.authenticator_recovery_checks is
  'DEV-001 release 6 pass 18d (owner decision #52): one row per identity check a staff member performed before an authenticator reset (a call-back to the phone number in the attorney''s official state bar record, or a confirmation through the email address listed there): where the contact was sourced, the contact used, when, the outcome and the notes; never changed or deleted; written and read only through its functions.';
comment on function public.authenticator_recovery_checks_guard() is
  'DEV-001 release 6 pass 18d (trigger, every role): authenticator recovery checks are never changed, deleted or truncated.';
comment on function public.staff_record_authenticator_recovery_check(uuid, text, text, text, timestamptz, text, text) is
  'DEV-001 release 6 pass 18d (owner decision #52; reset_attorney_authenticator, global grant, aal2): records one identity check (bar_record_phone_callback or bar_record_email_confirmation) with its source, contact, instant, outcome and notes; audited. The alternative kind answers alternative_policy_unavailable (no approved alternative-recovery security policy type exists). Outcomes: created, invalid, denied, alternative_policy_unavailable, not_found, self_not_permitted, staff_not_permitted, account_not_active.';
comment on function public.staff_reset_attorney_authenticator_checked(uuid, uuid, uuid, text, text) is
  'DEV-001 release 6 pass 18d (owner decisions #40 and #52; reset_attorney_authenticator, global grant, aal2): removes every factor and ends every session of an attorney account only when both independently sourced checks of that attorney succeeded, were never used before and no failed check followed; never the caller''s own account or any staff account; keeps users.mfa_enrolled_at; audited. Outcomes: created, invalid, denied, not_found, self_not_permitted, staff_not_permitted, account_not_active, checks_required, check_failed, check_already_used, nothing_to_reset, provider_unavailable.';
comment on function public.staff_reset_attorney_authenticator(uuid, uuid, text, text, text) is
  'DEV-001 release 6 (owner decision #40). DEV-001 release 6 pass 18d (owner decision #52): closed; answers checks_required and changes nothing (a reset needs staff_reset_attorney_authenticator_checked).';
comment on function public.staff_attorney_authenticator(uuid) is
  'DEV-001 release 6 (reset_attorney_authenticator, global grant, aal2): an attorney account''s two-step sign-in facts for the reset page (verified factor, factor count, recorded enrolment, own or staff account, past resets without notes) as jsonb; null for anyone else. Persists nothing. DEV-001 release 6 pass 18d: and the latest recovery checks (never their notes) and the alternative path''s state (not available); no method list.';
