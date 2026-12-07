-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- freshness of the authenticator recovery checks and the enrolment marker's backfill completed (release 6, pass 18e;
-- the security review of the release-6 migrations, findings M1 and L1; within DEC-20261206-AUTHENTICATOR-RECOVERY-CHECKS
-- and DEC-20261201-MFA-ACTIVATION).
--
-- M1, freshness. 20261217010000 recorded a check with any past performed_at and let a reset pair any two unused,
-- succeeded checks, however old: a backdated check, or one left unused from before an earlier reset, could support a
-- reset months later. AUTHENTICATOR_RECOVERY_CHECK_FRESHNESS, an engineering default of 24 hours (a constant named in
-- both functions below), now bounds both:
-- - staff_record_authenticator_recovery_check (replaced forward from 20261217010000: signature, language, volatility,
--   security mode, search_path, lock_timeout, owner and privileges kept; the body gains only the marked DEV-001
--   release 6 pass 18e lines): a check performed in the future is invalid (unchanged); a check performed more than 24
--   hours ago answers check_too_old once the caller is admitted, and nothing is recorded or audited.
-- - staff_reset_attorney_authenticator_checked (replaced forward from 20261217010000, the same kept): after the earlier
--   rules (invalid, denied, not_found, self_not_permitted, staff_not_permitted, account_not_active, checks_required,
--   check_failed, check_already_used), both named checks must have been performed and recorded within the last 24
--   hours and recorded after the attorney's latest earlier reset, if any; otherwise check_stale and nothing changes.
--
-- L1, the enrolment marker. 20261213010000 recorded users.mfa_enrolled_at at the time for accounts holding a verified
-- factor or with an attorney audit event, and later only lazily from an aal2 session; an account that enrolled, signed
-- in with its authenticator and then lost or removed the factor without an attorney action had no marker. The backfill
-- below (through the same transaction-local flag rosuno.mfa_record the users_mfa_enrolment_guard requires, set around
-- the updates only) records the marker, once, for every account that has none and either holds a verified factor now
-- (auth.mfa_factors status verified) or has ever had a session authenticated with an authenticator code
-- (auth.mfa_amr_claims authentication_method totp, joined to auth.sessions by session id), where those identity
-- provider relations exist. No trigger, function or privilege is added on any auth relation; nothing else is written.
--
-- No relation, column, constraint, index, trigger, policy, type, capability code, seed or default is added or changed,
-- and no other function is replaced, dropped or altered. The identity-verification method option list
-- (20261216030000) is kept with its rows and history; the application no longer offers it.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the 20261217010000 bodies of the
-- two functions; the markers recorded here and every recorded check, reset and audit event stay as recorded.

-- staff_record_authenticator_recovery_check (latest: 20261217010000).
create or replace function public.staff_record_authenticator_recovery_check(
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
  -- DEV-001 release 6 pass 18e: AUTHENTICATOR_RECOVERY_CHECK_FRESHNESS (engineering default).
  c_freshness constant interval := interval '24 hours';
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
  -- DEV-001 release 6 pass 18e: a check performed longer ago than the freshness window is never recorded.
  if p_performed_at < clock_timestamp() - c_freshness then
    return query select 'check_too_old'::text, null::uuid;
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

-- staff_reset_attorney_authenticator_checked (latest: 20261217010000).
create or replace function public.staff_reset_attorney_authenticator_checked(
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
  -- DEV-001 release 6 pass 18e: AUTHENTICATOR_RECOVERY_CHECK_FRESHNESS (engineering default).
  c_freshness constant interval := interval '24 hours';
  v_last_reset timestamptz;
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
  -- DEV-001 release 6 pass 18e: both checks performed and recorded within the freshness window, and recorded after the
  -- attorney's latest earlier reset (a check left unused from before a reset never pairs with a later one).
  select max(r.created_at) into v_last_reset
  from public.authenticator_resets as r
  where r.attorney_user_id = v_user.id;
  if v_phone.performed_at < clock_timestamp() - c_freshness
     or v_phone.created_at < clock_timestamp() - c_freshness
     or v_email.performed_at < clock_timestamp() - c_freshness
     or v_email.created_at < clock_timestamp() - c_freshness
     or (v_last_reset is not null
         and (v_phone.created_at <= v_last_reset or v_email.created_at <= v_last_reset)) then
    return query select 'check_stale'::text, null::uuid;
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

revoke all on function public.staff_record_authenticator_recovery_check(uuid, text, text, text, timestamptz, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_record_authenticator_recovery_check(uuid, text, text, text, timestamptz, text, text)
  to authenticated;
revoke all on function public.staff_reset_attorney_authenticator_checked(uuid, uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_reset_attorney_authenticator_checked(uuid, uuid, uuid, text, text) to authenticated;

comment on function public.staff_record_authenticator_recovery_check(uuid, text, text, text, timestamptz, text, text) is
  'DEV-001 release 6 pass 18d (owner decision #52; reset_attorney_authenticator, global grant, aal2): records one identity check (bar_record_phone_callback or bar_record_email_confirmation) with its source, contact, instant, outcome and notes; audited. The alternative kind answers alternative_policy_unavailable (no approved alternative-recovery security policy type exists). DEV-001 release 6 pass 18e: a check performed more than 24 hours ago (AUTHENTICATOR_RECOVERY_CHECK_FRESHNESS) answers check_too_old. Outcomes: created, invalid, denied, alternative_policy_unavailable, check_too_old, not_found, self_not_permitted, staff_not_permitted, account_not_active.';
comment on function public.staff_reset_attorney_authenticator_checked(uuid, uuid, uuid, text, text) is
  'DEV-001 release 6 pass 18d (owner decisions #40 and #52; reset_attorney_authenticator, global grant, aal2): removes every factor and ends every session of an attorney account only when both independently sourced checks of that attorney succeeded, were never used before and no failed check followed; never the caller''s own account or any staff account; keeps users.mfa_enrolled_at; audited. DEV-001 release 6 pass 18e: both checks performed and recorded within the last 24 hours (AUTHENTICATOR_RECOVERY_CHECK_FRESHNESS) and recorded after the attorney''s latest earlier reset, otherwise check_stale. Outcomes: created, invalid, denied, not_found, self_not_permitted, staff_not_permitted, account_not_active, checks_required, check_failed, check_already_used, check_stale, nothing_to_reset, provider_unavailable.';

-- The enrolment marker's backfill (L1): a verified factor now, or any session ever authenticated with an authenticator
-- code. The identity provider's relations are read only where they exist.
do $backfill$
begin
  perform pg_catalog.set_config('rosuno.mfa_record', 'on', true);
  if to_regclass('auth.mfa_factors') is not null then
    execute $sql$
      update public.users as u
      set mfa_enrolled_at = statement_timestamp()
      where u.mfa_enrolled_at is null
        and u.auth_user_id is not null
        and exists (
          select 1 from auth.mfa_factors as f
          where f.user_id = u.auth_user_id
            and f.status = 'verified'
        )
    $sql$;
  end if;
  if to_regclass('auth.mfa_amr_claims') is not null and to_regclass('auth.sessions') is not null then
    execute $sql$
      update public.users as u
      set mfa_enrolled_at = statement_timestamp()
      where u.mfa_enrolled_at is null
        and u.auth_user_id is not null
        and exists (
          select 1
          from auth.mfa_amr_claims as c
          join auth.sessions as s on s.id = c.session_id
          where s.user_id = u.auth_user_id
            and c.authentication_method = 'totp'
        )
    $sql$;
  end if;
  perform pg_catalog.set_config('rosuno.mfa_record', 'off', true);
end;
$backfill$;
