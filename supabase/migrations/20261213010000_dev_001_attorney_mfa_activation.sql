-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): attorney
-- two-step authentication as a marketplace-activation and privileged-access requirement (release 6, pass 17c1; the
-- owner's adopted decision DEC-20261201-MFA-ACTIVATION of 2026-12-01, which clarifies MVP-001 S2 and amends MBS
-- section 5 as quoted; the decision text is the owner's and is not restated here).
--
-- What changes, and nothing else:
-- - The enrolment marker. public.users.mfa_enrolled_at records, once, that the account has enrolled a verified second
--   factor: written from a session verified with a second factor (aal2) by account_record_mfa_enrolment (the
--   application calls it after a factor is verified, after each step-up and on every gate pass while it is absent) and
--   by the database itself whenever an attorney acts from such a session (lock_current_attorney_profile, through which
--   every aal2 attorney write passes, records it through the internal account_record_mfa_enrolment_of), never cleared
--   or changed afterwards and never present on a new account (users_mfa_enrolment_guard, every role, which also lets
--   it be written only while those recording paths or this migration's backfill have set the transaction-local flag
--   rosuno.mfa_record). It is backfilled here for every account
--   that holds a verified factor (auth.mfa_factors, where that relation exists) and for every account that has acted
--   as an attorney (an audit event with actor_type attorney: until this migration every such write needed aal2, so
--   the account enrolled a factor at some point, even if it was removed since). Removing a factor needs an aal2
--   session (the identity provider's own rule) and account recovery never touches factors or the marker, so once the
--   marker is set single-factor access never returns.
-- - Attorney session assurance. Two internal helpers, attorney_assurance_met (a predicate for the reads) and
--   lock_current_attorney_profile_preactivation (the lock for the writes), answer exactly as current_session_aal2 and
--   lock_current_attorney_profile do at aal2; at aal1 they admit only the caller's own active User whose account has
--   never enrolled (no enrolment marker, no verified factor in auth.mfa_factors, which fails closed when it cannot be
--   read, and no Staff Profile of any state), and only an Attorney Profile in the stages of the call's scope:
--   'application' (applicant or under_review) and 'preparation' (applicant, under_review, or approved, which can never
--   have been listed while unenrolled). The functions that use them, each replaced forward byte-for-byte from its
--   latest definition with only the marked DEV-001 release 6 lines, are exactly (with resource_abandon_upload, whose
--   practice-area-document branch now follows the rule of the begin and finalize branches, and the recording lock
--   below, 40 functions):
--     application: attorney_save_license_claim, attorney_save_insurance_claim, attorney_replace_flagged_license,
--       attorney_replace_flagged_insurance, attorney_withdraw_flagged_claim, attorney_save_practice_area_request,
--       attorney_submit_practice_area_request, attorney_withdraw_practice_area_request,
--       attorney_set_practice_subcategory, resource_begin_practice_area_document,
--       attorney_detach_practice_area_document, attorney_submit_application, and the practice-area-document branches
--       of resource_finalize_upload, resource_abandon_upload, resource_authorize_access and
--       has_resource_metadata_access (the owner's own
--       application documents only; a consultation document, a voice memo and a verification artifact are unchanged);
--     preparation: attorney_save_profile_details, attorney_save_profile_photo, attorney_remove_profile_photo,
--       attorney_set_consultation_offer, attorney_withdraw_consultation_offer, attorney_create_availability_rule,
--       attorney_deactivate_availability_rule, attorney_create_blackout, attorney_remove_blackout, and the reads
--       attorney_application_history, attorney_listing_readiness, attorney_practice_area_standing,
--       attorney_profile_photo_status, attorney_profile_photo_content (the owner's private copy),
--       attorney_profile_photo_requirements, attorney_consultation_offers, attorney_consultation_offer_options and
--       attorney_schedule_calendar (which, at aal1, answers availability windows and Blackouts only: no client Hold
--       or Booking).
--   Each function keeps its own stage rules, outcomes, locks, bounds and audit events. Every other attorney function
--   (requests and their decisions, consultations, media, messages, consultation documents, payments and earnings,
--   reviews, complaints, compliance, notifications, Talk Now's intent and presence, the legacy practice-area writes
--   attorney_request_practice_area and attorney_change_practice_area_request) and every staff function, predicate and
--   row policy still requires aal2 exactly as before: current_session_aal2 is not changed, and
--   lock_current_attorney_profile is replaced only to record the enrolment marker (the recording lock: the same lock,
--   then, for an Attorney Profile at aal2, account_record_mfa_enrolment_of, which takes the account's row only when no
--   other transaction holds it, so concurrent first actions never deadlock). attorney_start_application is unchanged
--   (aal1, as before).
-- - Listing, bookability and Talk Now. An attorney is listed (discovery_attorney_listed, discovery_jurisdiction_listed,
--   the presented set discovery_presented_set_filtered and the public profile public_attorney_profile, which every
--   public read, booking start, card, rating, filter, referral and staff count goes through) only once the account
--   has recorded a verified second factor: the account's state, not the attorney's session, so a listing and its
--   scheduled availability stay while the attorney is signed out; Talk Now still needs the attorney's present aal2
--   session (attorney_set_instant_intent and scheduling_touch_session are unchanged). request_create refuses a
--   Request (not_available, not_listed) for an attorney without the marker before anything is written, which no
--   Referral made through the directory can reach.
--
-- Replaced forward (signature, volatility, security mode, search_path, lock timeout, owner and privileges kept); their
-- comments are restated at the end with one DEV-001 release 6 sentence appended (lock_current_attorney_profile, which
-- had none, gains one). Added: the column, its guard trigger and function, the command account_record_mfa_enrolment
-- (EXECUTE for authenticated only) and the internal helpers account_record_mfa_enrolment_of,
-- account_has_verified_factor, attorney_assurance_met and lock_current_attorney_profile_preactivation (executable by
-- no API role). No other relation, column, constraint, index, trigger, policy, type, capability code,
-- seed or default is added or changed, and no other function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies (every
-- attorney function at aal2 again, listing without the marker); the marker and the records written meanwhile stay as
-- recorded.

-- ---------------------------------------------------------------------------
-- The enrolment marker.
-- ---------------------------------------------------------------------------

alter table public.users add column mfa_enrolled_at timestamptz;

create function public.users_mfa_enrolment_guard()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  if tg_op = 'INSERT' then
    if new.mfa_enrolled_at is not null then
      raise exception 'a new account has no recorded second-factor enrolment'
        using errcode = '23514';
    end if;
    return new;
  end if;
  if old.mfa_enrolled_at is not null
     and new.mfa_enrolled_at is distinct from old.mfa_enrolled_at then
    raise exception 'a recorded second-factor enrolment is never changed or cleared'
      using errcode = '55000';
  end if;
  -- Recorded only by its own paths (account_record_mfa_enrolment_of and this migration's backfill), which set the
  -- transaction-local flag around their one update.
  if old.mfa_enrolled_at is null
     and new.mfa_enrolled_at is not null
     and coalesce(current_setting('rosuno.mfa_record', true), '') <> 'on' then
    raise exception 'a second-factor enrolment is recorded only by its recording path'
      using errcode = '42501';
  end if;
  return new;
end;
$function$;

create trigger users_mfa_enrolment_guard
before insert or update of mfa_enrolled_at on public.users
for each row
execute function public.users_mfa_enrolment_guard();

-- Records the enrolment marker of one active account that has none, with one audit event, from a session verified with
-- a second factor (aal2) only: true when recorded now. With p_wait the account's row is waited for; without it (the
-- attorney lock's path, whose caller already holds the row for share) it is taken only when no other transaction holds
-- it, so two concurrent first actions never deadlock (the marker is then recorded by the next action or gate pass).
-- The update alone sets the transaction-local flag the guard requires.
create function public.account_record_mfa_enrolment_of(p_account uuid, p_wait boolean)
returns boolean
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_user uuid;
  v_time timestamptz;
begin
  if p_account is null or public.current_session_aal2() is not true then
    return false;
  end if;
  if p_wait is true then
    select u.id into v_user
    from public.users as u
    where u.id = p_account
      and u.account_state = 'active'
      and u.mfa_enrolled_at is null
    for no key update;
  else
    select u.id into v_user
    from public.users as u
    where u.id = p_account
      and u.account_state = 'active'
      and u.mfa_enrolled_at is null
    for no key update skip locked;
  end if;
  if v_user is null then
    return false;
  end if;
  v_time := clock_timestamp();
  perform pg_catalog.set_config('rosuno.mfa_record', 'on', true);
  update public.users as u
  set mfa_enrolled_at = v_time
  where u.id = v_user;
  perform pg_catalog.set_config('rosuno.mfa_record', 'off', true);
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_user,
    case
      when exists (select 1 from public.attorney_profiles as p where p.user_id = v_user) then 'attorney'
      when exists (select 1 from public.staff_profiles as s where s.user_id = v_user) then 'staff'
      else 'client'
    end,
    'account_mfa_enrolment_recorded', 'user', v_user,
    jsonb_build_object('mfa_enrolled_at', null),
    jsonb_build_object('mfa_enrolled_at', v_time),
    null, null, null, v_time
  );
  return true;
end;
$function$;

-- Records, once, that the caller's own account has enrolled a verified second factor. Only from a session verified
-- with one (aal2); the caller's own active User, locked first. Outcomes: recorded (written now, with one audit event),
-- already_recorded (nothing written), denied (aal1, no session, or no active User).
create function public.account_record_mfa_enrolment()
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_user uuid;
  v_recorded timestamptz;
begin
  if public.current_session_aal2() is not true then
    return 'denied';
  end if;
  select u.id, u.mfa_enrolled_at
  into v_user, v_recorded
  from public.users as u
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active'
  for no key update;
  if not found then
    return 'denied';
  end if;
  if v_recorded is not null then
    return 'already_recorded';
  end if;
  if public.account_record_mfa_enrolment_of(v_user, true) is not true then
    return 'denied';
  end if;
  return 'recorded';
end;
$function$;

-- The backfill: every account that holds a verified factor (the identity provider's relation, where it exists), and
-- every account that has acted as an attorney (each such write needed aal2 until now).
do $backfill$
begin
  perform pg_catalog.set_config('rosuno.mfa_record', 'on', true);
  if to_regclass('auth.mfa_factors') is not null then
    update public.users as u
    set mfa_enrolled_at = statement_timestamp()
    where u.mfa_enrolled_at is null
      and exists (
        select 1 from auth.mfa_factors as f
        where f.user_id = u.auth_user_id
          and f.status = 'verified'
      );
  end if;
  update public.users as u
  set mfa_enrolled_at = statement_timestamp()
  where u.mfa_enrolled_at is null
    and exists (
      select 1 from public.audit_events as e
      where e.actor_user_id = u.id
        and e.actor_type = 'attorney'
    );
  perform pg_catalog.set_config('rosuno.mfa_record', 'off', true);
end;
$backfill$;

-- ---------------------------------------------------------------------------
-- Attorney session assurance: the helpers.
-- ---------------------------------------------------------------------------

-- lock_current_attorney_profile (latest: 20261118030000): the recording lock.
create or replace function public.lock_current_attorney_profile(for_change boolean)
returns public.attorney_profiles
language plpgsql
volatile
security invoker
set search_path = pg_catalog
as $function$
declare
  v_user uuid;
  v_profile public.attorney_profiles;
begin
  if public.current_session_aal2() is not true then
    return v_profile;
  end if;
  v_user := public.lock_current_active_user();
  if v_user is null then
    return v_profile;
  end if;
  if for_change then
    select p.* into v_profile
    from public.attorney_profiles as p
    where p.user_id = v_user
    for no key update;
  else
    select p.* into v_profile
    from public.attorney_profiles as p
    where p.user_id = v_user
    for share;
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): an attorney acting from a session verified with a second factor
  -- records the account's enrolment (once, never cleared), whether or not the application recorded it.
  if v_profile.id is not null then
    perform public.account_record_mfa_enrolment_of(v_user, false);
  end if;
  return v_profile;
end;
$function$;

-- Whether the account holds a verified second factor in the identity provider's own relation: true or false, or null
-- when that cannot be read (no such relation, no privilege, or any other failure), which every caller treats as
-- enrolled (fails closed).
create function public.account_has_verified_factor(p_auth_user_id uuid)
returns boolean
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  if p_auth_user_id is null then
    return null;
  end if;
  return exists (
    select 1 from auth.mfa_factors as f
    where f.user_id = p_auth_user_id
      and f.status = 'verified'
  );
exception
  when others then
    return null;
end;
$function$;

-- The assurance of an attorney read in a scope: true at aal2; at aal1 only for the caller's own active User whose
-- account has never enrolled (no marker, no verified factor, no Staff Profile) and whose Attorney Profile is in the
-- scope's stages ('application': applicant or under_review; 'preparation': those or approved). Anything else, an
-- unknown scope included, is false.
create function public.attorney_assurance_met(p_scope text)
returns boolean
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_auth uuid := auth.uid();
  v_user uuid;
  v_recorded timestamptz;
  v_state text;
begin
  if public.current_session_aal2() is true then
    return true;
  end if;
  if v_auth is null or p_scope is null or p_scope not in ('application', 'preparation') then
    return false;
  end if;
  select u.id, u.mfa_enrolled_at
  into v_user, v_recorded
  from public.users as u
  where u.auth_user_id = v_auth
    and u.account_state = 'active';
  if not found
     or v_recorded is not null
     or exists (select 1 from public.staff_profiles as s where s.user_id = v_user)
     or public.account_has_verified_factor(v_auth) is not false then
    return false;
  end if;
  select p.profile_state into v_state
  from public.attorney_profiles as p
  where p.user_id = v_user;
  return coalesce(
    v_state in ('applicant', 'under_review') or (p_scope = 'preparation' and v_state = 'approved'),
    false);
end;
$function$;

-- The attorney write lock in a scope: at aal2 exactly lock_current_attorney_profile; at aal1 the caller's own active
-- User (locked for share first, so a concurrent recording of the marker either waits or is seen), refused (the
-- all-null profile) once the account has enrolled (marker, verified factor) or holds a Staff Profile, and the
-- caller's Attorney Profile locked as lock_current_attorney_profile locks it, refused unless it is in the scope's
-- stages.
create function public.lock_current_attorney_profile_preactivation(for_change boolean, p_scope text)
returns public.attorney_profiles
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_user uuid;
  v_recorded timestamptz;
  v_profile public.attorney_profiles;
  v_none public.attorney_profiles;
begin
  if public.current_session_aal2() is true then
    return public.lock_current_attorney_profile(for_change);
  end if;
  if p_scope is null or p_scope not in ('application', 'preparation') then
    return v_none;
  end if;
  v_user := public.lock_current_active_user();
  if v_user is null then
    return v_none;
  end if;
  select u.mfa_enrolled_at into v_recorded
  from public.users as u
  where u.id = v_user;
  if v_recorded is not null
     or exists (select 1 from public.staff_profiles as s where s.user_id = v_user)
     or public.account_has_verified_factor(auth.uid()) is not false then
    return v_none;
  end if;
  if for_change then
    select p.* into v_profile
    from public.attorney_profiles as p
    where p.user_id = v_user
    for no key update;
  else
    select p.* into v_profile
    from public.attorney_profiles as p
    where p.user_id = v_user
    for share;
  end if;
  if v_profile.id is null
     or not (v_profile.profile_state in ('applicant', 'under_review')
             or (p_scope = 'preparation' and v_profile.profile_state = 'approved')) then
    return v_none;
  end if;
  return v_profile;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The application scope: own application, claims, corrections, practice-area requests and their documents.
-- ---------------------------------------------------------------------------

-- attorney_save_license_claim (latest: 20261210030000).
create or replace function public.attorney_save_license_claim(
  p_license_id uuid,
  p_expected_updated_at timestamptz,
  p_jurisdiction_id uuid,
  p_license_number text,
  p_license_type text,
  p_effective_from date,
  p_effective_until date
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_before public.licenses;
  v_after public.licenses;
  v_time timestamptz;
begin
  if (p_license_id is null) is distinct from (p_expected_updated_at is null)
     or p_jurisdiction_id is null
     or p_license_number is null
     or not public.professional_text_within(p_license_number, 64)
     or not public.professional_text_within(p_license_type, 80)
     or (p_effective_from is not null and p_effective_until is not null
         and p_effective_until < p_effective_from) then
    return 'invalid';
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (application scope).
  v_profile := public.lock_current_attorney_profile_preactivation(false, 'application');
  if v_profile.id is null
     or v_profile.profile_state in ('suspended', 'removed') then
    return 'denied';
  end if;
  -- DEV-001 release 5: an approved attorney may add a claim, and revise an unreviewed one under the applicant
  -- stage's own rule below.
  if v_profile.profile_state not in ('applicant', 'approved') then
    return 'locked';
  end if;
  if p_expected_updated_at is null then
    -- DEV-001 release 5: fixed technical abuse bounds (not policy values): at most 60 current licence claims per
    -- profile (a withdrawn claim is not current) and at most 20 created for the profile in any 24 hours.
    if (select count(*) from public.licenses as l
        where l.attorney_id = v_profile.id
          and not exists (select 1 from public.attorney_claim_withdrawals as w where w.license_id = l.id)) >= 60
       or (select count(*) from public.licenses as l
           where l.attorney_id = v_profile.id and l.created_at > clock_timestamp() - interval '24 hours') >= 20 then
      return 'rate_limited';
    end if;
    p_license_id := gen_random_uuid();
    begin
      insert into public.licenses (
        id, attorney_id, jurisdiction_id, license_number, license_type,
        effective_from, effective_until
      ) values (
        p_license_id, v_profile.id, p_jurisdiction_id, p_license_number,
        p_license_type, p_effective_from, p_effective_until
      )
      returning * into v_after;
    exception
      when unique_violation then
        return 'conflict';
      when foreign_key_violation or check_violation then
        return 'invalid';
    end;
  else
    select l.* into v_before
    from public.licenses as l
    where l.id = p_license_id and l.attorney_id = v_profile.id
    for no key update;
    if not found then
      return 'denied';
    end if;
    if v_before.reported_status is not null
       or exists (
         select 1 from public.verification_evidence_subjects as s
         where s.license_id = v_before.id
       ) then
      return 'locked';
    end if;
    if v_before.updated_at is distinct from p_expected_updated_at then
      return 'conflict';
    end if;
    begin
      update public.licenses as l
      set jurisdiction_id = p_jurisdiction_id,
          license_number = p_license_number,
          license_type = p_license_type,
          effective_from = p_effective_from,
          effective_until = p_effective_until
      where l.id = v_before.id
      returning l.* into v_after;
    exception
      when unique_violation then
        return 'conflict';
      when foreign_key_violation or check_violation then
        return 'invalid';
    end;
  end if;
  v_time := clock_timestamp();
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_profile.user_id, 'attorney',
    case when v_before.id is null
      then 'attorney_claim_recorded' else 'attorney_claim_revised' end,
    'license', v_after.id,
    case when v_before.id is null then null else jsonb_build_object(
      'jurisdiction_id', v_before.jurisdiction_id,
      'license_number', v_before.license_number,
      'license_type', v_before.license_type,
      'effective_from', v_before.effective_from,
      'effective_until', v_before.effective_until
    ) end,
    jsonb_build_object(
      'jurisdiction_id', v_after.jurisdiction_id,
      'license_number', v_after.license_number,
      'license_type', v_after.license_type,
      'effective_from', v_after.effective_from,
      'effective_until', v_after.effective_until
    ),
    null, null, v_after.jurisdiction_id, v_time
  );
  return 'applied';
end;
$function$;

-- attorney_save_insurance_claim (latest: 20261210030000).
create or replace function public.attorney_save_insurance_claim(
  p_record_id uuid,
  p_expected_updated_at timestamptz,
  p_jurisdiction_id uuid,
  p_carrier_name text,
  p_policy_reference text,
  p_coverage_type text,
  p_per_occurrence_limit_minor bigint,
  p_aggregate_limit_minor bigint,
  p_currency_code text,
  p_coverage_from date,
  p_coverage_until date
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_before public.insurance_records;
  v_after public.insurance_records;
  v_time timestamptz;
begin
  if (p_record_id is null) is distinct from (p_expected_updated_at is null)
     or p_jurisdiction_id is null
     or p_carrier_name is null
     or not public.professional_text_within(p_carrier_name, 120)
     or not public.professional_text_within(p_policy_reference, 80)
     or not public.professional_text_within(p_coverage_type, 80)
     or (p_per_occurrence_limit_minor is not null
         and p_per_occurrence_limit_minor not between 0 and 9000000000000)
     or (p_aggregate_limit_minor is not null
         and p_aggregate_limit_minor not between 0 and 9000000000000)
     or (p_currency_code is not null and p_currency_code !~ '^[A-Z]{3}$')
     or ((p_per_occurrence_limit_minor is not null
          or p_aggregate_limit_minor is not null)
         and p_currency_code is null)
     or (p_coverage_from is not null and p_coverage_until is not null
         and p_coverage_until < p_coverage_from) then
    return 'invalid';
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (application scope).
  v_profile := public.lock_current_attorney_profile_preactivation(false, 'application');
  if v_profile.id is null
     or v_profile.profile_state in ('suspended', 'removed') then
    return 'denied';
  end if;
  -- DEV-001 release 5: an approved attorney may add a claim, and revise an unreviewed one under the applicant
  -- stage's own rule below.
  if v_profile.profile_state not in ('applicant', 'approved') then
    return 'locked';
  end if;
  if p_expected_updated_at is null then
    -- DEV-001 release 5: fixed technical abuse bounds (not policy values): at most 60 current insurance claims per
    -- profile (a withdrawn claim is not current) and at most 20 created for the profile in any 24 hours.
    if (select count(*) from public.insurance_records as i
        where i.attorney_id = v_profile.id
          and not exists (select 1 from public.attorney_claim_withdrawals as w where w.insurance_record_id = i.id)) >= 60
       or (select count(*) from public.insurance_records as i
           where i.attorney_id = v_profile.id and i.created_at > clock_timestamp() - interval '24 hours') >= 20 then
      return 'rate_limited';
    end if;
    p_record_id := gen_random_uuid();
    begin
      insert into public.insurance_records (
        id, attorney_id, jurisdiction_id, carrier_name, policy_reference,
        coverage_type, per_occurrence_limit_minor, aggregate_limit_minor,
        currency_code, coverage_from, coverage_until
      ) values (
        p_record_id, v_profile.id, p_jurisdiction_id, p_carrier_name,
        p_policy_reference, p_coverage_type, p_per_occurrence_limit_minor,
        p_aggregate_limit_minor, p_currency_code, p_coverage_from,
        p_coverage_until
      )
      returning * into v_after;
    exception
      when unique_violation then
        return 'conflict';
      when foreign_key_violation or check_violation then
        return 'invalid';
    end;
  else
    select i.* into v_before
    from public.insurance_records as i
    where i.id = p_record_id and i.attorney_id = v_profile.id
    for no key update;
    if not found then
      return 'denied';
    end if;
    if exists (
      select 1 from public.verification_evidence_subjects as s
      where s.insurance_record_id = v_before.id
    ) then
      return 'locked';
    end if;
    if v_before.updated_at is distinct from p_expected_updated_at then
      return 'conflict';
    end if;
    begin
      update public.insurance_records as i
      set jurisdiction_id = p_jurisdiction_id,
          carrier_name = p_carrier_name,
          policy_reference = p_policy_reference,
          coverage_type = p_coverage_type,
          per_occurrence_limit_minor = p_per_occurrence_limit_minor,
          aggregate_limit_minor = p_aggregate_limit_minor,
          currency_code = p_currency_code,
          coverage_from = p_coverage_from,
          coverage_until = p_coverage_until
      where i.id = v_before.id
      returning i.* into v_after;
    exception
      when unique_violation then
        return 'conflict';
      when foreign_key_violation or check_violation then
        return 'invalid';
    end;
  end if;
  v_time := clock_timestamp();
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_profile.user_id, 'attorney',
    case when v_before.id is null
      then 'attorney_claim_recorded' else 'attorney_claim_revised' end,
    'insurance_record', v_after.id,
    case when v_before.id is null then null else jsonb_build_object(
      'jurisdiction_id', v_before.jurisdiction_id,
      'carrier_name', v_before.carrier_name,
      'policy_reference', v_before.policy_reference,
      'coverage_type', v_before.coverage_type,
      'per_occurrence_limit_minor', v_before.per_occurrence_limit_minor,
      'aggregate_limit_minor', v_before.aggregate_limit_minor,
      'currency_code', v_before.currency_code,
      'coverage_from', v_before.coverage_from,
      'coverage_until', v_before.coverage_until
    ) end,
    jsonb_build_object(
      'jurisdiction_id', v_after.jurisdiction_id,
      'carrier_name', v_after.carrier_name,
      'policy_reference', v_after.policy_reference,
      'coverage_type', v_after.coverage_type,
      'per_occurrence_limit_minor', v_after.per_occurrence_limit_minor,
      'aggregate_limit_minor', v_after.aggregate_limit_minor,
      'currency_code', v_after.currency_code,
      'coverage_from', v_after.coverage_from,
      'coverage_until', v_after.coverage_until
    ),
    null, null, v_after.jurisdiction_id, v_time
  );
  return 'applied';
end;
$function$;

-- attorney_replace_flagged_license (latest: 20261211010000).
create or replace function public.attorney_replace_flagged_license(
  p_license_id uuid,
  p_expected_updated_at timestamptz,
  p_jurisdiction_id uuid,
  p_license_number text,
  p_license_type text,
  p_effective_from date,
  p_effective_until date
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_check text;
  v_after public.licenses;
begin
  if p_license_id is null
     or p_expected_updated_at is null
     or p_jurisdiction_id is null
     or p_license_number is null
     or not public.professional_text_within(p_license_number, 64)
     or not public.professional_text_within(p_license_type, 80)
     or (p_effective_from is not null and p_effective_until is not null
         and p_effective_until < p_effective_from) then
    return 'invalid';
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (application scope).
  v_profile := public.lock_current_attorney_profile_preactivation(false, 'application');
  if v_profile.id is null
     or v_profile.profile_state in ('suspended', 'removed') then
    return 'denied';
  end if;
  if v_profile.profile_state <> 'applicant' then
    return 'locked';
  end if;
  v_check := public.attorney_flagged_claim_lock(v_profile.id, 'license', p_license_id, p_expected_updated_at);
  if v_check <> 'ok' then
    return v_check;
  end if;
  begin
    -- DEV-001 release 5 (pass 16d): the flagged claim leaves the licence key first, so the corrected claim may keep
    -- its jurisdiction and number; a refused insert undoes the mark with it, and attorney_flagged_claim_withdraw below
    -- records the withdrawal with this instant.
    update public.licenses as l set withdrawn_at = clock_timestamp() where l.id = p_license_id;
    insert into public.licenses (
      id, attorney_id, jurisdiction_id, license_number, license_type,
      effective_from, effective_until
    ) values (
      gen_random_uuid(), v_profile.id, p_jurisdiction_id, p_license_number,
      p_license_type, p_effective_from, p_effective_until
    )
    returning * into v_after;
  exception
    when unique_violation then
      return 'conflict';
    when foreign_key_violation or check_violation then
      return 'invalid';
  end;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_profile.user_id, 'attorney', 'attorney_claim_recorded',
    'license', v_after.id,
    null,
    jsonb_build_object(
      'jurisdiction_id', v_after.jurisdiction_id,
      'license_number', v_after.license_number,
      'license_type', v_after.license_type,
      'effective_from', v_after.effective_from,
      'effective_until', v_after.effective_until
    ),
    'applicant_correction', null, v_after.jurisdiction_id, clock_timestamp()
  );
  perform public.attorney_flagged_claim_withdraw(v_profile, 'license', p_license_id, v_after.id);
  return 'applied';
end;
$function$;

-- attorney_replace_flagged_insurance (latest: 20261210020000).
create or replace function public.attorney_replace_flagged_insurance(
  p_record_id uuid,
  p_expected_updated_at timestamptz,
  p_jurisdiction_id uuid,
  p_carrier_name text,
  p_policy_reference text,
  p_coverage_type text,
  p_per_occurrence_limit_minor bigint,
  p_aggregate_limit_minor bigint,
  p_currency_code text,
  p_coverage_from date,
  p_coverage_until date
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_check text;
  v_after public.insurance_records;
begin
  if p_record_id is null
     or p_expected_updated_at is null
     or p_jurisdiction_id is null
     or p_carrier_name is null
     or not public.professional_text_within(p_carrier_name, 120)
     or not public.professional_text_within(p_policy_reference, 80)
     or not public.professional_text_within(p_coverage_type, 80)
     or (p_per_occurrence_limit_minor is not null
         and p_per_occurrence_limit_minor not between 0 and 9000000000000)
     or (p_aggregate_limit_minor is not null
         and p_aggregate_limit_minor not between 0 and 9000000000000)
     or (p_currency_code is not null and p_currency_code !~ '^[A-Z]{3}$')
     or ((p_per_occurrence_limit_minor is not null
          or p_aggregate_limit_minor is not null)
         and p_currency_code is null)
     or (p_coverage_from is not null and p_coverage_until is not null
         and p_coverage_until < p_coverage_from) then
    return 'invalid';
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (application scope).
  v_profile := public.lock_current_attorney_profile_preactivation(false, 'application');
  if v_profile.id is null
     or v_profile.profile_state in ('suspended', 'removed') then
    return 'denied';
  end if;
  if v_profile.profile_state <> 'applicant' then
    return 'locked';
  end if;
  v_check := public.attorney_flagged_claim_lock(v_profile.id, 'insurance', p_record_id, p_expected_updated_at);
  if v_check <> 'ok' then
    return v_check;
  end if;
  begin
    insert into public.insurance_records (
      id, attorney_id, jurisdiction_id, carrier_name, policy_reference,
      coverage_type, per_occurrence_limit_minor, aggregate_limit_minor,
      currency_code, coverage_from, coverage_until
    ) values (
      gen_random_uuid(), v_profile.id, p_jurisdiction_id, p_carrier_name,
      p_policy_reference, p_coverage_type, p_per_occurrence_limit_minor,
      p_aggregate_limit_minor, p_currency_code, p_coverage_from,
      p_coverage_until
    )
    returning * into v_after;
  exception
    when unique_violation then
      return 'conflict';
    when foreign_key_violation or check_violation then
      return 'invalid';
  end;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_profile.user_id, 'attorney', 'attorney_claim_recorded',
    'insurance_record', v_after.id,
    null,
    jsonb_build_object(
      'jurisdiction_id', v_after.jurisdiction_id,
      'carrier_name', v_after.carrier_name,
      'policy_reference', v_after.policy_reference,
      'coverage_type', v_after.coverage_type,
      'per_occurrence_limit_minor', v_after.per_occurrence_limit_minor,
      'aggregate_limit_minor', v_after.aggregate_limit_minor,
      'currency_code', v_after.currency_code,
      'coverage_from', v_after.coverage_from,
      'coverage_until', v_after.coverage_until
    ),
    'applicant_correction', null, v_after.jurisdiction_id, clock_timestamp()
  );
  perform public.attorney_flagged_claim_withdraw(v_profile, 'insurance', p_record_id, v_after.id);
  return 'applied';
end;
$function$;

-- attorney_withdraw_flagged_claim (latest: 20261210020000).
create or replace function public.attorney_withdraw_flagged_claim(
  p_kind text,
  p_record_id uuid,
  p_expected_updated_at timestamptz
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_check text;
begin
  if p_kind is null
     or p_kind not in ('license', 'insurance')
     or p_record_id is null
     or p_expected_updated_at is null then
    return 'invalid';
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (application scope).
  v_profile := public.lock_current_attorney_profile_preactivation(false, 'application');
  if v_profile.id is null
     or v_profile.profile_state in ('suspended', 'removed') then
    return 'denied';
  end if;
  if v_profile.profile_state <> 'applicant' then
    return 'locked';
  end if;
  v_check := public.attorney_flagged_claim_lock(v_profile.id, p_kind, p_record_id, p_expected_updated_at);
  if v_check <> 'ok' then
    return v_check;
  end if;
  perform public.attorney_flagged_claim_withdraw(v_profile, p_kind, p_record_id, null);
  return 'applied';
end;
$function$;

-- attorney_save_practice_area_request (latest: 20261203020000).
create or replace function public.attorney_save_practice_area_request(
  p_request_id uuid,
  p_expected_updated_at timestamptz,
  p_jurisdiction_id uuid,
  p_practice_area_id uuid,
  p_request_kind text,
  p_statement text,
  p_answers jsonb,
  p_acknowledged_keys text[],
  p_subcategory_ids uuid[]
)
returns table (outcome text, request_id uuid, updated_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_profile public.attorney_profiles;
  v_request public.practice_area_requests;
  v_membership public.practice_area_authorisations;
  v_after public.practice_area_requests;
  v_selected record;
  v_answers jsonb := coalesce(p_answers, '{}'::jsonb);
  v_acks text[] := coalesce(p_acknowledged_keys, array[]::text[]);
  v_subs uuid[] := coalesce(p_subcategory_ids, array[]::uuid[]);
  v_origin text;
begin
  if p_jurisdiction_id is null
     or p_practice_area_id is null
     or p_request_kind is null
     or p_request_kind not in ('area', 'subcategories')
     or (p_request_id is null) <> (p_expected_updated_at is null)
     or (p_statement is not null and not public.professional_text_within(p_statement, 8000))
     or jsonb_typeof(v_answers) is distinct from 'object'
     or octet_length(v_answers::text) > 65536
     or cardinality(v_acks) > 20
     or not public.practice_area_keys_valid(v_acks)
     or cardinality(v_subs) > 20
     or not public.practice_area_ids_distinct(v_subs)
     or (p_request_kind = 'subcategories' and cardinality(v_subs) = 0)
     or exists (
       select 1 from jsonb_each(v_answers) as e
       where jsonb_typeof(e.value) is distinct from 'string'
          or e.key collate "C" !~ '^[a-z][a-z0-9_]{1,39}$'
     ) then
    return query select 'invalid'::text, null::uuid, null::timestamptz;
    return;
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (application scope).
  v_profile := public.lock_current_attorney_profile_preactivation(false, 'application');
  if v_profile.id is null
     or v_profile.profile_state in ('suspended', 'removed') then
    return query select 'denied'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if p_request_id is not null then
    select r.* into v_request
    from public.practice_area_requests as r
    where r.id = p_request_id and r.attorney_id = v_profile.id;
    if not found then
      return query select 'denied'::text, null::uuid, null::timestamptz;
      return;
    end if;
    if v_request.jurisdiction_id is distinct from p_jurisdiction_id
       or v_request.practice_area_id is distinct from p_practice_area_id
       or v_request.request_kind is distinct from p_request_kind then
      return query select 'invalid'::text, null::uuid, null::timestamptz;
      return;
    end if;
  end if;
  select z.* into v_membership
  from public.practice_area_authorisations as z
  where z.attorney_id = v_profile.id
    and z.jurisdiction_id = p_jurisdiction_id
    and z.practice_area_id = p_practice_area_id
  for no key update;
  if p_request_id is null then
    if v_profile.profile_state = 'under_review' then
      return query select 'locked'::text, null::uuid, null::timestamptz;
      return;
    end if;
    v_origin := case v_profile.profile_state
      when 'applicant' then 'application'
      when 'approved' then 'supplemental'
    end;
    if v_origin is null then
      return query select 'denied'::text, null::uuid, null::timestamptz;
      return;
    end if;
    if v_origin = 'application' and p_request_kind <> 'area' then
      return query select 'invalid'::text, null::uuid, null::timestamptz;
      return;
    end if;
    if (
      select count(*) from public.practice_area_requests as r
      where r.attorney_id = v_profile.id
        and r.created_at > clock_timestamp() - interval '24 hours'
    ) >= 20 then
      return query select 'rate_limited'::text, null::uuid, null::timestamptz;
      return;
    end if;
  else
    select r.* into v_request
    from public.practice_area_requests as r
    where r.id = p_request_id
    for no key update;
    if v_request.state not in ('draft', 'information_requested') then
      return query select 'locked'::text, null::uuid, null::timestamptz;
      return;
    end if;
    if v_request.updated_at is distinct from p_expected_updated_at then
      return query select 'conflict'::text, null::uuid, null::timestamptz;
      return;
    end if;
    if v_request.state = 'draft'
       and ((v_request.origin = 'application' and v_profile.profile_state <> 'applicant')
            or (v_request.origin = 'supplemental' and v_profile.profile_state <> 'approved')) then
      return query select 'locked'::text, null::uuid, null::timestamptz;
      return;
    end if;
  end if;
  perform 1
  from public.practice_areas as a
  where a.id = p_practice_area_id and a.active
  for share;
  if not found then
    return query select 'invalid'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if p_request_kind = 'area' and v_membership.status in ('authorised', 'suspended') then
    return query select 'conflict'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if p_request_kind = 'subcategories' and v_membership.status is distinct from 'authorised' then
    return query select 'locked'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if exists (
    select 1 from unnest(v_subs) as x(id)
    where not exists (
      select 1 from public.practice_area_subcategories as c
      where c.id = x.id
        and c.practice_area_id = p_practice_area_id
        and c.active
        and (p_request_kind = 'area' or c.approval_required)
    )
  ) or (
    p_request_kind = 'subcategories' and exists (
      select 1 from public.attorney_practice_subcategories as s
      where s.authorisation_id = v_membership.id
        and s.subcategory_id = any (v_subs)
        and s.state = 'approved'
    )
  ) then
    return query select 'invalid'::text, null::uuid, null::timestamptz;
    return;
  end if;
  select r.* into v_selected
  from public.practice_area_request_requirements(p_jurisdiction_id, p_practice_area_id, p_request_kind) as r;
  if v_selected.outcome is distinct from 'selected' and v_selected.outcome is distinct from 'none' then
    return query select 'configuration_unavailable'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if exists (
    select 1 from jsonb_each_text(v_answers) as e
    where not exists (
      select 1 from jsonb_array_elements(coalesce(v_selected.requirements -> 'questions', '[]'::jsonb)) as q
      where q.value ->> 'key' = e.key
        and public.professional_text_within(e.value, (q.value ->> 'max_length')::integer)
    )
  ) or exists (
    select 1 from unnest(v_acks) as k(key)
    where not exists (
      select 1 from jsonb_array_elements(coalesce(v_selected.requirements -> 'acknowledgments', '[]'::jsonb)) as a
      where a.value ->> 'key' = k.key
    )
  ) then
    return query select 'invalid'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if p_request_id is null then
    begin
      insert into public.practice_area_requests (
        attorney_id, jurisdiction_id, practice_area_id, origin, request_kind, state, statement, answers,
        acknowledged_keys, subcategory_ids, requirements, requirements_policy_version_id
      ) values (
        v_profile.id, p_jurisdiction_id, p_practice_area_id, v_origin, p_request_kind, 'draft', p_statement,
        v_answers, v_acks, v_subs, v_selected.requirements, v_selected.policy_version_id
      )
      returning * into v_after;
    exception
      when unique_violation then
        return query select 'conflict'::text, null::uuid, null::timestamptz;
        return;
      when foreign_key_violation or check_violation then
        return query select 'invalid'::text, null::uuid, null::timestamptz;
        return;
    end;
  else
    update public.practice_area_requests as r
    set statement = p_statement,
        answers = v_answers,
        acknowledged_keys = v_acks,
        subcategory_ids = v_subs,
        requirements = v_selected.requirements,
        requirements_policy_version_id = v_selected.policy_version_id
    where r.id = v_request.id
    returning r.* into v_after;
  end if;
  perform public.practice_area_audit(
    v_profile.user_id, 'attorney', 'practice_area_request.saved', 'practice_area_request', v_after.id,
    case when v_request.id is null then null else jsonb_build_object('state', v_request.state) end,
    jsonb_build_object(
      'state', v_after.state,
      'request_kind', v_after.request_kind,
      'origin', v_after.origin,
      'practice_area_id', v_after.practice_area_id,
      'requirements_policy_version_id', v_after.requirements_policy_version_id,
      'answers_sha256', encode(sha256(convert_to(v_after.answers::text, 'UTF8')), 'hex'),
      'subcategory_ids', to_jsonb(v_after.subcategory_ids)
    ),
    v_after.jurisdiction_id
  );
  return query select
    (case when v_request.id is null then 'created' else 'applied' end)::text,
    v_after.id,
    v_after.updated_at;
end;
$function$;

-- attorney_submit_practice_area_request (latest: 20261203020000).
create or replace function public.attorney_submit_practice_area_request(
  p_request_id uuid,
  p_expected_updated_at timestamptz
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_request public.practice_area_requests;
  v_check text;
begin
  if p_request_id is null or p_expected_updated_at is null then
    return 'invalid';
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (application scope).
  v_profile := public.lock_current_attorney_profile_preactivation(false, 'application');
  if v_profile.id is null
     or v_profile.profile_state in ('suspended', 'removed') then
    return 'denied';
  end if;
  select r.* into v_request
  from public.practice_area_requests as r
  where r.id = p_request_id and r.attorney_id = v_profile.id;
  if not found then
    return 'denied';
  end if;
  perform 1
  from public.practice_area_authorisations as z
  where z.attorney_id = v_request.attorney_id
    and z.jurisdiction_id = v_request.jurisdiction_id
    and z.practice_area_id = v_request.practice_area_id
  for no key update;
  select r.* into v_request
  from public.practice_area_requests as r
  where r.id = p_request_id
  for no key update;
  if v_request.state not in ('draft', 'information_requested')
     or (v_request.state = 'draft'
         and (v_request.origin = 'application' or v_profile.profile_state <> 'approved')) then
    return 'locked';
  end if;
  if v_request.updated_at is distinct from p_expected_updated_at then
    return 'conflict';
  end if;
  v_check := public.practice_area_request_submit_check(v_request);
  if v_check <> 'ok' then
    return v_check;
  end if;
  perform public.practice_area_request_apply_submission(v_request, v_profile.user_id);
  return 'applied';
end;
$function$;

-- attorney_withdraw_practice_area_request (latest: 20261203020000).
create or replace function public.attorney_withdraw_practice_area_request(
  p_request_id uuid,
  p_expected_updated_at timestamptz
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_request public.practice_area_requests;
begin
  if p_request_id is null or p_expected_updated_at is null then
    return 'invalid';
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (application scope).
  v_profile := public.lock_current_attorney_profile_preactivation(false, 'application');
  if v_profile.id is null
     or v_profile.profile_state in ('suspended', 'removed') then
    return 'denied';
  end if;
  select r.* into v_request
  from public.practice_area_requests as r
  where r.id = p_request_id and r.attorney_id = v_profile.id;
  if not found then
    return 'denied';
  end if;
  perform 1
  from public.practice_area_authorisations as z
  where z.attorney_id = v_request.attorney_id
    and z.jurisdiction_id = v_request.jurisdiction_id
    and z.practice_area_id = v_request.practice_area_id
  for no key update;
  select r.* into v_request
  from public.practice_area_requests as r
  where r.id = p_request_id
  for no key update;
  if v_request.state not in ('draft', 'submitted', 'under_review', 'information_requested') then
    return 'locked';
  end if;
  if v_request.updated_at is distinct from p_expected_updated_at then
    return 'conflict';
  end if;
  update public.practice_area_requests as r
  set state = 'withdrawn'
  where r.id = v_request.id;
  if v_request.authorisation_id is not null and v_request.request_kind = 'area' then
    update public.practice_area_authorisations as z
    set status = 'withdrawn'
    where z.id = v_request.authorisation_id
      and z.status = 'requested';
  end if;
  perform public.practice_area_event(v_request.id, v_request.authorisation_id, 'withdrawn', 'attorney', null);
  perform public.practice_area_audit(
    v_profile.user_id, 'attorney', 'practice_area_request.withdrawn', 'practice_area_request', v_request.id,
    jsonb_build_object('state', v_request.state),
    jsonb_build_object('state', 'withdrawn', 'authorisation_id', v_request.authorisation_id),
    v_request.jurisdiction_id
  );
  return 'applied';
end;
$function$;

-- attorney_set_practice_subcategory (latest: 20261203020000).
create or replace function public.attorney_set_practice_subcategory(
  p_authorisation_id uuid,
  p_subcategory_id uuid,
  p_selected boolean
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_membership public.practice_area_authorisations;
  v_sub public.practice_area_subcategories;
  v_current public.attorney_practice_subcategories;
  v_state text;
begin
  if p_authorisation_id is null or p_subcategory_id is null or p_selected is null then
    return 'invalid';
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (application scope).
  v_profile := public.lock_current_attorney_profile_preactivation(false, 'application');
  if v_profile.id is null
     or v_profile.profile_state in ('suspended', 'removed') then
    return 'denied';
  end if;
  select z.* into v_membership
  from public.practice_area_authorisations as z
  where z.id = p_authorisation_id and z.attorney_id = v_profile.id
  for no key update;
  if not found then
    return 'denied';
  end if;
  if v_membership.status is distinct from 'authorised' then
    return 'locked';
  end if;
  select c.* into v_sub
  from public.practice_area_subcategories as c
  where c.id = p_subcategory_id and c.practice_area_id = v_membership.practice_area_id;
  if not found or (p_selected and (not v_sub.active or v_sub.approval_required)) then
    return 'invalid';
  end if;
  select s.* into v_current
  from public.attorney_practice_subcategories as s
  where s.authorisation_id = v_membership.id and s.subcategory_id = v_sub.id
  for no key update;
  if p_selected then
    if v_current.state in ('selected', 'approved') then
      return 'unchanged';
    end if;
    v_state := 'selected';
  else
    if v_current.state is null or v_current.state not in ('selected', 'approved') then
      return 'unchanged';
    end if;
    v_state := 'removed';
  end if;
  insert into public.attorney_practice_subcategories (authorisation_id, subcategory_id, state)
  values (v_membership.id, v_sub.id, v_state)
  on conflict (authorisation_id, subcategory_id) do update set state = excluded.state;
  perform public.practice_area_audit(
    v_profile.user_id, 'attorney', 'practice_area_subcategory_selection.changed', 'practice_area_authorisation',
    v_membership.id,
    jsonb_build_object('subcategory_id', v_sub.id, 'state', v_current.state),
    jsonb_build_object('subcategory_id', v_sub.id, 'state', v_state),
    v_membership.jurisdiction_id
  );
  return 'applied';
end;
$function$;

-- resource_begin_practice_area_document (latest: 20261203020000).
create or replace function public.resource_begin_practice_area_document(
  p_request_id uuid,
  p_mime_type text,
  p_byte_size bigint,
  p_content_digest text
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
  v_request public.practice_area_requests;
  v_resource uuid;
  v_linked integer;
begin
  if p_request_id is null
     or p_mime_type is null
     or p_mime_type not in ('application/pdf', 'image/png', 'image/jpeg')
     or p_byte_size is null
     or p_byte_size not between 1 and 1000000
     or p_content_digest is null
     or p_content_digest collate "C" !~ '^sha256:[0-9a-f]{64}$' then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (application scope).
  v_profile := public.lock_current_attorney_profile_preactivation(false, 'application');
  if v_profile.id is null
     or v_profile.profile_state in ('suspended', 'removed') then
    return query select 'denied'::text, null::uuid;
    return;
  end if;
  select r.* into v_request
  from public.practice_area_requests as r
  where r.id = p_request_id and r.attorney_id = v_profile.id
  for no key update;
  if not found then
    return query select 'denied'::text, null::uuid;
    return;
  end if;
  if v_request.state not in ('draft', 'information_requested') then
    return query select 'locked'::text, null::uuid;
    return;
  end if;
  select count(*) into v_linked
  from public.practice_area_request_documents as d
  join public.resources as r on r.id = d.resource_id
  where d.request_id = v_request.id
    and r.visibility_state <> 'rejected';
  if coalesce((v_request.requirements #>> '{documents,max_count}')::integer, 0) <= v_linked then
    return query select 'locked'::text, null::uuid;
    return;
  end if;
  v_resource := gen_random_uuid();
  insert into public.resources (
    id, resource_kind, owner_user_id, intake_id, consultation_id,
    storage_bucket, storage_object_path, mime_type, byte_size, content_digest,
    visibility_state, retention_state
  ) values (
    v_resource, 'practice_area_document', v_profile.user_id, null, null,
    'rosuno-private-resources', 'resources/' || v_resource::text || '/original',
    p_mime_type, p_byte_size, p_content_digest,
    'pending', 'active'
  );
  insert into public.practice_area_request_documents (request_id, resource_id)
  values (v_request.id, v_resource);
  perform public.practice_area_audit(
    v_profile.user_id, 'attorney', 'resource_upload_started', 'resource', v_resource,
    null,
    jsonb_build_object(
      'resource_kind', 'practice_area_document',
      'visibility_state', 'pending',
      'mime_type', p_mime_type,
      'byte_size', p_byte_size,
      'request_id', v_request.id
    ),
    v_request.jurisdiction_id
  );
  return query select 'created'::text, v_resource;
end;
$function$;

-- attorney_detach_practice_area_document (latest: 20261203020000).
create or replace function public.attorney_detach_practice_area_document(
  p_request_id uuid,
  p_resource_id uuid
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_request public.practice_area_requests;
begin
  if p_request_id is null or p_resource_id is null then
    return 'invalid';
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (application scope).
  v_profile := public.lock_current_attorney_profile_preactivation(false, 'application');
  if v_profile.id is null
     or v_profile.profile_state in ('suspended', 'removed') then
    return 'denied';
  end if;
  select r.* into v_request
  from public.practice_area_requests as r
  where r.id = p_request_id and r.attorney_id = v_profile.id
  for no key update;
  if not found then
    return 'denied';
  end if;
  if v_request.state not in ('draft', 'information_requested') then
    return 'locked';
  end if;
  delete from public.practice_area_request_documents as d
  where d.request_id = v_request.id and d.resource_id = p_resource_id;
  if not found then
    return 'not_found';
  end if;
  perform public.practice_area_audit(
    v_profile.user_id, 'attorney', 'practice_area_request.document_detached', 'practice_area_request', v_request.id,
    jsonb_build_object('resource_id', p_resource_id),
    null,
    v_request.jurisdiction_id
  );
  return 'applied';
end;
$function$;

-- attorney_submit_application (latest: 20261205010000).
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
  -- DEV-001 pass 7: the applicant's Notification, sourced from this submission's audit event.
  perform public.notification_emit(
    v_before.user_id, 'application_submitted', 'attorney_profile.application_submitted', v_event
  );
  return 'applied';
end;
$function$;

-- resource_finalize_upload (latest: 20261203020000).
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
     or p_resource_kind not in ('voice_memo', 'verification_artifact', 'document', 'practice_area_document') then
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
  if v_resource.resource_kind = 'voice_memo' then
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

-- has_resource_metadata_access (latest: 20261203020000).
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
        r.resource_kind not in ('document', 'practice_area_document')
        or public.current_session_aal2() is true
        -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (application scope).
        or (r.resource_kind = 'practice_area_document' and public.attorney_assurance_met('application') is true)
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

-- ---------------------------------------------------------------------------
-- The preparation scope: profile text and photo, fees, availability, and the reads of the applicant workspace.
-- ---------------------------------------------------------------------------

-- attorney_save_profile_details (latest: 20261210030000).
create or replace function public.attorney_save_profile_details(
  p_expected_state text,
  p_display_name text,
  p_headline text,
  p_bio text,
  p_years_experience integer
)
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
begin
  if p_expected_state is null
     -- DEV-001 release 5: and under_review (the headline and biography only).
     or p_expected_state not in ('applicant', 'under_review', 'approved')
     or not public.professional_text_within(p_display_name, 120)
     or not public.professional_text_within(p_headline, 160)
     or not public.professional_text_within(p_bio, 2000)
     or (p_years_experience is not null
         and p_years_experience not between 0 and 80) then
    return 'invalid';
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (preparation scope).
  v_before := public.lock_current_attorney_profile_preactivation(true, 'preparation');
  if v_before.id is null
     or v_before.profile_state in ('suspended', 'removed') then
    return 'denied';
  end if;
  if v_before.profile_state is distinct from p_expected_state then
    return 'locked';
  end if;
  if p_expected_state = 'approved'
     and p_years_experience is distinct from v_before.years_experience then
    return 'invalid';
  end if;
  -- DEV-001 release 5: under review the display name and years of experience stay as submitted.
  if p_expected_state = 'under_review'
     and (p_display_name is distinct from v_before.display_name
          or p_years_experience is distinct from v_before.years_experience) then
    return 'invalid';
  end if;
  update public.attorney_profiles as p
  set display_name = p_display_name,
      headline = p_headline,
      bio = p_bio,
      years_experience = p_years_experience
  where p.id = v_before.id
  returning p.* into v_after;
  v_time := clock_timestamp();
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_before.user_id, 'attorney', 'attorney_profile_details_revised',
    'attorney_profile', v_before.id,
    jsonb_build_object(
      'display_name', v_before.display_name,
      'headline', v_before.headline,
      'bio', v_before.bio,
      'years_experience', v_before.years_experience
    ),
    jsonb_build_object(
      'display_name', v_after.display_name,
      'headline', v_after.headline,
      'bio', v_after.bio,
      'years_experience', v_after.years_experience
    ),
    -- DEV-001 release 5: and under review.
    case when p_expected_state in ('approved', 'under_review') then 'presentation_only' end,
    null, null, v_time
  );
  return 'applied';
end;
$function$;

-- attorney_save_profile_photo (latest: 20261203050000).
create or replace function public.attorney_save_profile_photo(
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
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (preparation scope).
  v_profile := public.lock_current_attorney_profile_preactivation(false, 'preparation');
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

-- attorney_remove_profile_photo (latest: 20261203050000).
create or replace function public.attorney_remove_profile_photo()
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
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (preparation scope).
  v_profile := public.lock_current_attorney_profile_preactivation(false, 'preparation');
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

-- attorney_set_consultation_offer (latest: 20261210030000).
create or replace function public.attorney_set_consultation_offer(
  p_modality text,
  p_duration_minutes integer,
  p_listed_price_minor bigint,
  p_currency_code text
)
returns table (outcome text, offer_id uuid)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_profile public.attorney_profiles;
  v_now timestamptz;
  v_selection text;
  v_platform uuid;
  v_parameters jsonb;
  v_current public.attorney_consultation_offers;
  v_id uuid;
begin
  if p_modality is null
     or p_modality !~ '^[a-z][a-z0-9_]{1,31}$'
     or p_duration_minutes is null
     or p_duration_minutes not between 1 and 1440
     or p_listed_price_minor is null
     or p_listed_price_minor not between 1 and 1000000000000
     or p_currency_code is null
     or p_currency_code !~ '^[A-Z]{3}$' then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (preparation scope).
  v_profile := public.lock_current_attorney_profile_preactivation(true, 'preparation');
  -- DEV-001 release 5: an applicant, under-review or approved profile (offers are public only once listed).
  if v_profile.id is null
     or v_profile.profile_state is null
     or v_profile.profile_state not in ('applicant', 'under_review', 'approved') then
    return query select 'denied'::text, null::uuid;
    return;
  end if;
  v_now := clock_timestamp();
  select p.outcome, p.policy_version_id, p.parameters
  into v_selection, v_platform, v_parameters
  from public.pricing_platform_policy(v_now) as p;
  if v_selection is distinct from 'selected' then
    return query select 'options_unavailable'::text, null::uuid;
    return;
  end if;
  if not ((v_parameters -> 'permitted_modalities') ? p_modality)
     or not ((v_parameters -> 'permitted_durations_minutes') @> to_jsonb(p_duration_minutes)) then
    return query select 'not_permitted'::text, null::uuid;
    return;
  end if;
  if not (p_currency_code = any (public.attorney_offer_allowed_currencies(v_profile.id, v_now))) then
    return query select 'currency_not_allowed'::text, null::uuid;
    return;
  end if;
  select o.* into v_current
  from public.attorney_consultation_offers as o
  where o.attorney_id = v_profile.id
    and o.modality = p_modality
    and o.duration_minutes = p_duration_minutes
    and o.currency_code = p_currency_code
    and o.withdrawn_at is null
  for update;
  if v_current.id is not null and v_current.listed_price_minor = p_listed_price_minor then
    return query select 'unchanged'::text, v_current.id;
    return;
  end if;
  if (v_current.id is null
      and (select count(*) from public.attorney_consultation_offers as o
           where o.attorney_id = v_profile.id and o.withdrawn_at is null) >= 200)
     or (select count(*) from public.attorney_consultation_offers as o
         where o.attorney_id = v_profile.id and o.created_at > v_now - interval '24 hours') >= 200 then
    return query select 'rate_limited'::text, null::uuid;
    return;
  end if;
  begin
    if v_current.id is not null then
      update public.attorney_consultation_offers as o
      set withdrawn_at = v_now
      where o.id = v_current.id;
    end if;
    insert into public.attorney_consultation_offers (
      attorney_id, modality, duration_minutes, listed_price_minor, currency_code, created_at
    ) values (
      v_profile.id, p_modality, p_duration_minutes, p_listed_price_minor, p_currency_code, v_now
    )
    returning id into v_id;
  exception
    when unique_violation then
      return query select 'conflict'::text, null::uuid;
      return;
  end;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_profile.user_id, 'attorney',
    case when v_current.id is null then 'consultation_offer.created' else 'consultation_offer.replaced' end,
    'attorney_consultation_offer', v_id,
    case when v_current.id is null then null
         else jsonb_build_object(
           'offer_id', v_current.id,
           'listed_price_minor', v_current.listed_price_minor
         )
    end,
    jsonb_build_object(
      'attorney_id', v_profile.id,
      'modality', p_modality,
      'duration_minutes', p_duration_minutes,
      'listed_price_minor', p_listed_price_minor,
      'currency_code', p_currency_code
    ),
    null,
    jsonb_build_array(jsonb_build_object('policy_type_code', 'fee', 'policy_version_id', v_platform)),
    null, clock_timestamp()
  );
  return query select
    case when v_current.id is null then 'created' else 'replaced' end::text,
    v_id;
end;
$function$;

-- attorney_withdraw_consultation_offer (latest: 20261210030000).
create or replace function public.attorney_withdraw_consultation_offer(p_offer_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_offer public.attorney_consultation_offers;
  v_now timestamptz;
begin
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (preparation scope).
  v_profile := public.lock_current_attorney_profile_preactivation(true, 'preparation');
  -- DEV-001 release 5: an applicant, under-review or approved profile (offers are public only once listed).
  if v_profile.id is null
     or v_profile.profile_state is null
     or v_profile.profile_state not in ('applicant', 'under_review', 'approved') then
    return 'denied';
  end if;
  if p_offer_id is null then
    return 'not_found';
  end if;
  select o.* into v_offer
  from public.attorney_consultation_offers as o
  where o.id = p_offer_id
    and o.attorney_id = v_profile.id
  for update;
  if not found then
    return 'not_found';
  end if;
  if v_offer.withdrawn_at is not null then
    return 'already_withdrawn';
  end if;
  v_now := clock_timestamp();
  update public.attorney_consultation_offers as o
  set withdrawn_at = v_now
  where o.id = p_offer_id;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_profile.user_id, 'attorney', 'consultation_offer.withdrawn', 'attorney_consultation_offer', p_offer_id,
    jsonb_build_object('withdrawn_at', null),
    jsonb_build_object(
      'attorney_id', v_profile.id,
      'modality', v_offer.modality,
      'duration_minutes', v_offer.duration_minutes,
      'listed_price_minor', v_offer.listed_price_minor,
      'currency_code', v_offer.currency_code,
      'withdrawn_at', v_now
    ),
    null, null, null, clock_timestamp()
  );
  return 'withdrawn';
end;
$function$;

-- attorney_create_availability_rule (latest: 20261120020000).
create or replace function public.attorney_create_availability_rule(
  p_rule_kind text,
  p_timezone_name text,
  p_weekday integer,
  p_specific_date date,
  p_local_start_time time,
  p_local_end_time time,
  p_effective_from date,
  p_effective_until date
)
returns table (outcome text, rule_id uuid)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_today date := (clock_timestamp() at time zone 'UTC')::date;
  v_id uuid;
begin
  if p_rule_kind is null
     or p_rule_kind not in ('recurring', 'one_time')
     or p_timezone_name is null
     or char_length(p_timezone_name) not between 1 and 64
     or p_local_start_time is null
     or p_local_end_time is null
     or p_local_start_time >= p_local_end_time
     or (p_rule_kind = 'recurring' and (
           p_weekday is null or p_weekday not between 1 and 7
           or p_specific_date is not null
           or p_effective_from is null
           or p_effective_from not between v_today - 1 and v_today + 3653
           or (p_effective_until is not null
               and p_effective_until not between p_effective_from and v_today + 3653)))
     or (p_rule_kind = 'one_time' and (
           p_weekday is not null
           or p_specific_date is null
           or p_specific_date not between v_today - 1 and v_today + 3653
           or p_effective_from is not null
           or p_effective_until is not null))
     or not exists (
       select 1 from pg_catalog.pg_timezone_names as z where z.name = p_timezone_name
     ) then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (preparation scope).
  v_profile := public.lock_current_attorney_profile_preactivation(true, 'preparation');
  if v_profile.id is null or v_profile.profile_state in ('suspended', 'removed') then
    return query select 'denied'::text, null::uuid;
    return;
  end if;
  if (select count(*) from public.availability_rules as r
      where r.attorney_id = v_profile.id and r.active) >= 200 then
    return query select 'rate_limited'::text, null::uuid;
    return;
  end if;
  begin
    insert into public.availability_rules (
      attorney_id, rule_kind, timezone_name, weekday, specific_date,
      local_start_time, local_end_time, effective_from, effective_until, active
    ) values (
      v_profile.id, p_rule_kind, p_timezone_name, p_weekday, p_specific_date,
      p_local_start_time, p_local_end_time, p_effective_from, p_effective_until, true
    )
    returning id into v_id;
  exception
    when check_violation then
      return query select 'invalid'::text, null::uuid;
      return;
  end;
  perform public.scheduling_audit(
    v_profile.user_id, 'attorney', 'availability_rule.created', 'availability_rule', v_id,
    null,
    jsonb_build_object(
      'rule_kind', p_rule_kind,
      'timezone_name', p_timezone_name,
      'weekday', p_weekday,
      'specific_date', p_specific_date,
      'local_start_time', p_local_start_time,
      'local_end_time', p_local_end_time,
      'effective_from', p_effective_from,
      'effective_until', p_effective_until
    ),
    null
  );
  return query select 'created'::text, v_id;
end;
$function$;

-- attorney_deactivate_availability_rule (latest: 20261120020000).
create or replace function public.attorney_deactivate_availability_rule(p_rule_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_active boolean;
begin
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (preparation scope).
  v_profile := public.lock_current_attorney_profile_preactivation(true, 'preparation');
  if v_profile.id is null or v_profile.profile_state in ('suspended', 'removed') then
    return 'denied';
  end if;
  if p_rule_id is null then
    return 'not_found';
  end if;
  select r.active into v_active
  from public.availability_rules as r
  where r.id = p_rule_id
    and r.attorney_id = v_profile.id
  for update;
  if not found then
    return 'not_found';
  end if;
  if not v_active then
    return 'already_inactive';
  end if;
  update public.availability_rules as r
  set active = false
  where r.id = p_rule_id;
  perform public.scheduling_audit(
    v_profile.user_id, 'attorney', 'availability_rule.deactivated', 'availability_rule', p_rule_id,
    jsonb_build_object('active', true), jsonb_build_object('active', false), null
  );
  return 'deactivated';
end;
$function$;

-- attorney_create_blackout (latest: 20261120020000).
create or replace function public.attorney_create_blackout(
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_reason_code text
)
returns table (outcome text, blackout_id uuid)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_now timestamptz := clock_timestamp();
  v_id uuid;
begin
  if p_starts_at is null
     or p_ends_at is null
     or p_starts_at >= p_ends_at
     or p_ends_at <= v_now
     or p_ends_at - p_starts_at > interval '366 days'
     or p_starts_at > v_now + interval '3653 days'
     or (p_reason_code is not null and p_reason_code !~ '^[a-z][a-z0-9_]{1,39}$') then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (preparation scope).
  v_profile := public.lock_current_attorney_profile_preactivation(true, 'preparation');
  if v_profile.id is null or v_profile.profile_state in ('suspended', 'removed') then
    return query select 'denied'::text, null::uuid;
    return;
  end if;
  if (select count(*) from public.blackouts as b
      where b.attorney_id = v_profile.id and b.ends_at > v_now) >= 500 then
    return query select 'rate_limited'::text, null::uuid;
    return;
  end if;
  insert into public.blackouts (attorney_id, starts_at, ends_at, reason_code)
  values (v_profile.id, p_starts_at, p_ends_at, p_reason_code)
  returning id into v_id;
  perform public.scheduling_audit(
    v_profile.user_id, 'attorney', 'blackout.created', 'blackout', v_id,
    null,
    jsonb_build_object('starts_at', p_starts_at, 'ends_at', p_ends_at, 'reason_code', p_reason_code),
    null
  );
  return query select 'created'::text, v_id;
end;
$function$;

-- attorney_remove_blackout (latest: 20261120020000).
create or replace function public.attorney_remove_blackout(p_blackout_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_blackout public.blackouts;
begin
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (preparation scope).
  v_profile := public.lock_current_attorney_profile_preactivation(true, 'preparation');
  if v_profile.id is null or v_profile.profile_state in ('suspended', 'removed') then
    return 'denied';
  end if;
  if p_blackout_id is null then
    return 'not_found';
  end if;
  select b.* into v_blackout
  from public.blackouts as b
  where b.id = p_blackout_id
    and b.attorney_id = v_profile.id
  for update;
  if not found then
    return 'not_found';
  end if;
  if v_blackout.starts_at <= clock_timestamp() then
    return 'not_removable';
  end if;
  delete from public.blackouts as b where b.id = p_blackout_id;
  perform public.scheduling_audit(
    v_profile.user_id, 'attorney', 'blackout.removed', 'blackout', p_blackout_id,
    jsonb_build_object(
      'starts_at', v_blackout.starts_at,
      'ends_at', v_blackout.ends_at,
      'reason_code', v_blackout.reason_code
    ),
    null, null
  );
  return 'removed';
end;
$function$;

-- attorney_application_history (latest: 20261208030000).
create or replace function public.attorney_application_history()
returns table (
  occurred_at timestamptz,
  event_kind text,
  stage_before text,
  stage_after text
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  with me as (
    select p.id
    from public.attorney_profiles as p
    join public.users as u on u.id = p.user_id
    where u.auth_user_id = auth.uid()
      and u.account_state = 'active'
      and p.profile_state in ('applicant', 'under_review', 'approved')
      -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (preparation scope).
      and public.attorney_assurance_met('preparation') is true
  )
  select
    e.occurred_at,
    case e.action_code
      when 'attorney_application_submitted' then 'submitted'
      when 'attorney_information_requested' then 'information_requested'
      else 'stage_changed'
    end,
    e.before_snapshot ->> 'profile_state',
    e.after_snapshot ->> 'profile_state'
  from me
  join public.audit_events as e
    on e.resource_type = 'attorney_profile'
    and e.resource_id = me.id
    and e.action_code in (
      'attorney_application_submitted',
      'attorney_information_requested',
      'attorney_profile_state_changed'
    )
  order by e.occurred_at desc, e.id desc
  limit 51;
$function$;

-- attorney_listing_readiness (latest: 20261210040000).
create or replace function public.attorney_listing_readiness()
returns table (
  jurisdiction_id uuid,
  waitlist boolean,
  -- DEV-001 release 5: Rosuno is paused there (restricted or suspended: closed to the marketplace, not the waitlist).
  paused boolean,
  listed boolean,
  name_presentable boolean,
  assessment text,
  factors jsonb,
  practice_areas jsonb,
  public_offers integer,
  offered_window boolean
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  with me as (
    select p.id, p.display_name
    from public.attorney_profiles as p
    join public.users as u on u.id = p.user_id
    where u.auth_user_id = auth.uid()
      and u.account_state = 'active'
      and p.profile_state in ('applicant', 'under_review', 'approved')
      -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (preparation scope).
      and public.attorney_assurance_met('preparation') is true
  ),
  licensed as (
    select
      me.id as attorney_id,
      me.display_name,
      j.id as jurisdiction_id,
      j.name as jurisdiction_name,
      j.lifecycle_state
    from me
    join public.jurisdictions as j
      on j.id in (
        select l.jurisdiction_id from public.licenses as l where l.attorney_id = me.id
          -- DEV-001 release 5: a licence claim the attorney withdrew is no longer on file.
          and not exists (select 1 from public.attorney_claim_withdrawals as w where w.license_id = l.id)
      )
    order by j.name collate "C", j.id
    limit 20
  ),
  assessed as materialized (
    select
      x.attorney_id,
      x.display_name,
      x.jurisdiction_id,
      x.jurisdiction_name,
      x.lifecycle_state,
      public.eligibility_assessment(x.attorney_id, x.jurisdiction_id, null, clock_timestamp()) as result,
      public.discovery_attorney_listed(x.attorney_id, x.jurisdiction_id) as listed
    from licensed as x
  )
  select
    s.jurisdiction_id,
    s.lifecycle_state = 'waitlist',
    -- DEV-001 release 5: closed to the marketplace (jurisdiction_marketplace_closed), other than by the waitlist.
    public.jurisdiction_marketplace_closed(s.jurisdiction_id) and s.lifecycle_state <> 'waitlist',
    s.listed,
    public.discovery_presentable_text(s.display_name) is not null,
    case
      when (s.result ->> 'verifiable') = 'true' then s.result ->> 'result'
      else 'unverifiable'
    end,
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'factor', f.value ->> 'factor',
            'outcome', f.value ->> 'outcome',
            'reason', f.value ->> 'reason',
            'records', coalesce(
              (
                select jsonb_agg(
                  jsonb_build_object(
                    'id', r.value ->> 'id',
                    'outcome', r.value ->> 'outcome',
                    'reason', r.value ->> 'reason'
                  )
                  order by r.ordinality
                )
                from jsonb_array_elements(
                  case
                    when jsonb_typeof(f.value -> 'records') = 'array' then f.value -> 'records'
                    else '[]'::jsonb
                  end
                ) with ordinality as r
              ),
              '[]'::jsonb
            )
          )
          order by f.ordinality
        )
        from jsonb_array_elements(
          case
            when jsonb_typeof(s.result -> 'factor_results') = 'array' then s.result -> 'factor_results'
            else '[]'::jsonb
          end
        ) with ordinality as f
      ),
      '[]'::jsonb
    ),
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'practice_area_id', z.practice_area_id,
            'status', z.status,
            'shown_in_area_filter',
            case
              when s.listed
                and public.practice_area_membership_current(
                  s.attorney_id, s.jurisdiction_id, z.practice_area_id, clock_timestamp()
                )
              then (
                public.eligibility_assessment(
                  s.attorney_id, s.jurisdiction_id, z.practice_area_id, clock_timestamp()
                ) ->> 'result'
              ) = 'eligible'
              else false
            end
          )
          order by z.practice_area_id
        )
        from (
          select a.practice_area_id, a.status
          from public.practice_area_authorisations as a
          where a.attorney_id = s.attorney_id
            and a.jurisdiction_id = s.jurisdiction_id
          order by a.practice_area_id
          limit 50
        ) as z
      ),
      '[]'::jsonb
    ),
    (
      select count(*)::integer
      from (
        select 1
        from public.pricing_platform_policy(clock_timestamp()) as pp
        cross join public.pricing_fee_policy(s.jurisdiction_id, clock_timestamp()) as fp
        cross join public.pricing_attorney_offers(s.attorney_id) as o
        cross join lateral public.pricing_quote(
          s.attorney_id, s.jurisdiction_id, o.modality, o.duration_minutes, clock_timestamp()
        ) as q
        where pp.outcome = 'selected'
          and fp.outcome = 'selected'
          and o.currency_code = (fp.parameters ->> 'currency_code')
          and (pp.parameters -> 'permitted_modalities') ? o.modality
          and (pp.parameters -> 'permitted_durations_minutes') @> to_jsonb(o.duration_minutes)
          and q.outcome = 'priced'
          and q.currency_code = o.currency_code
          and q.attorney_listed_price_minor = o.listed_price_minor
        limit 100
      ) as c
    ),
    exists (
      select 1 from public.scheduling_offered_windows(s.attorney_id, s.jurisdiction_id, 1)
    )
  from assessed as s
  order by s.jurisdiction_name collate "C", s.jurisdiction_id;
$function$;

-- attorney_practice_area_standing (latest: 20261210040000).
create or replace function public.attorney_practice_area_standing()
returns table (
  authorisation_id uuid,
  jurisdiction_id uuid,
  jurisdiction_code text,
  jurisdiction_name text,
  jurisdiction_waitlist boolean,
  license_on_file boolean,
  practice_area_id uuid,
  practice_area_name text,
  status text,
  effective_from timestamptz,
  effective_until timestamptz,
  updated_at timestamptz,
  held_subcategories text[],
  open_request_id uuid,
  open_request_state text,
  area_result text,
  area_reasons text[],
  listed boolean
)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_profile public.attorney_profiles;
  v_now timestamptz := clock_timestamp();
begin
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (preparation scope).
  if public.attorney_assurance_met('preparation') is not true then
    return;
  end if;
  select p.* into v_profile
  from public.attorney_profiles as p
  join public.users as u on u.id = p.user_id
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active';
  if not found then
    return;
  end if;
  return query
  select
    z.id,
    z.jurisdiction_id,
    j.code,
    j.name,
    j.lifecycle_state = 'waitlist',
    exists (
      select 1 from public.licenses as l
      where l.attorney_id = v_profile.id and l.jurisdiction_id = z.jurisdiction_id
        -- DEV-001 release 5: a licence claim the attorney withdrew is no longer on file.
        and not exists (select 1 from public.attorney_claim_withdrawals as w where w.license_id = l.id)
    ),
    z.practice_area_id,
    a.name,
    z.status,
    z.effective_from,
    z.effective_until,
    z.updated_at,
    public.practice_subcategories_held(z.id),
    o.id,
    o.state,
    e.assessment ->> 'result',
    coalesce(
      array(
        select f ->> 'reason'
        from jsonb_array_elements(e.assessment -> 'factor_results') as f
        where (f ->> 'outcome') not in ('pass', 'not_required', 'not_applicable')
        order by f ->> 'factor'
      ),
      array[]::text[]
    ),
    (
      v_profile.profile_state = 'approved'
      and public.practice_area_membership_current(v_profile.id, z.jurisdiction_id, z.practice_area_id, v_now)
      and (e.assessment ->> 'result') = 'eligible'
      -- DEV-001 release 5: the jurisdiction not on the waitlist, restricted or suspended (the directory's own rule).
      and not public.jurisdiction_marketplace_closed(z.jurisdiction_id)
      and public.discovery_presentable_text(v_profile.display_name) is not null
    )
  from public.practice_area_authorisations as z
  join public.jurisdictions as j on j.id = z.jurisdiction_id
  join public.practice_areas as a on a.id = z.practice_area_id
  cross join lateral (
    select public.eligibility_assessment(v_profile.id, z.jurisdiction_id, z.practice_area_id, v_now) as assessment
  ) as e
  left join lateral (
    select r.id, r.state
    from public.practice_area_requests as r
    where r.authorisation_id = z.id
      and r.state in ('submitted', 'under_review', 'information_requested')
    order by (r.request_kind = 'area') desc, r.created_at desc, r.id
    limit 1
  ) as o on true
  where z.attorney_id = v_profile.id
  order by j.name collate "C", a.name collate "C", z.id;
end;
$function$;

-- attorney_profile_photo_status (latest: 20261203050000).
create or replace function public.attorney_profile_photo_status()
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
    -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (preparation scope).
    and public.attorney_assurance_met('preparation') is true;
$function$;

-- attorney_profile_photo_content (latest: 20261203050000).
create or replace function public.attorney_profile_photo_content(p_attorney_id uuid, p_sha256 text)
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
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (preparation scope).
  ) and public.attorney_assurance_met('preparation') is true
  into v_owner;
  if v_owner or public.compliance_profile_visible(p_attorney_id) then
    return query select v_photo.media_type, encode(v_photo.content, 'base64'), 'private'::text;
  end if;
end;
$function$;

-- attorney_profile_photo_requirements (latest: 20261203050000).
create or replace function public.attorney_profile_photo_requirements()
returns table (outcome text, review_required boolean, acknowledgment_text text)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
begin
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (preparation scope).
  if public.attorney_assurance_met('preparation') is not true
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

-- attorney_consultation_offers (latest: 20261210030000).
create or replace function public.attorney_consultation_offers()
returns table (
  offer_id uuid,
  modality text,
  duration_minutes integer,
  listed_price_minor bigint,
  currency_code text,
  created_at timestamptz,
  withdrawn_at timestamptz,
  permitted boolean
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  with me as (
    select p.id
    from public.attorney_profiles as p
    join public.users as u on u.id = p.user_id
    where u.auth_user_id = auth.uid()
      and u.account_state = 'active'
      -- DEV-001 release 5: an applicant, under-review or approved profile.
      and p.profile_state in ('applicant', 'under_review', 'approved')
      -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (preparation scope).
      and public.attorney_assurance_met('preparation') is true
  ),
  platform as (
    select x.outcome, x.parameters
    from public.pricing_platform_policy(clock_timestamp()) as x
  )
  select
    o.id,
    o.modality,
    o.duration_minutes,
    o.listed_price_minor,
    o.currency_code::text,
    o.created_at,
    o.withdrawn_at,
    coalesce(
      pl.outcome = 'selected'
      and (pl.parameters -> 'permitted_modalities') ? o.modality
      and (pl.parameters -> 'permitted_durations_minutes') @> to_jsonb(o.duration_minutes),
      false)
  from me
  join public.attorney_consultation_offers as o on o.attorney_id = me.id
  cross join platform as pl
  order by o.withdrawn_at is not null, o.modality, o.duration_minutes, o.currency_code, o.created_at desc, o.id
  limit 500;
$function$;

-- attorney_consultation_offer_options (latest: 20261210030000).
create or replace function public.attorney_consultation_offer_options()
returns table (
  options_configured boolean,
  permitted_durations_minutes integer[],
  permitted_modalities text[],
  allowed_currencies text[]
)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_attorney uuid;
  v_now timestamptz := clock_timestamp();
  v_selection text;
  v_parameters jsonb;
  v_durations integer[] := array[]::integer[];
  v_modalities text[] := array[]::text[];
begin
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (preparation scope).
  if public.attorney_assurance_met('preparation') is not true then
    return;
  end if;
  select p.id into v_attorney
  from public.attorney_profiles as p
  join public.users as u on u.id = p.user_id
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active'
    -- DEV-001 release 5: an applicant, under-review or approved profile.
    and p.profile_state in ('applicant', 'under_review', 'approved');
  if v_attorney is null then
    return;
  end if;
  select x.outcome, x.parameters into v_selection, v_parameters
  from public.pricing_platform_policy(v_now) as x;
  if v_selection = 'selected' then
    select coalesce(array_agg((d #>> '{}')::numeric::integer order by (d #>> '{}')::numeric::integer), array[]::integer[])
    into v_durations
    from jsonb_array_elements(v_parameters -> 'permitted_durations_minutes') as d;
    select coalesce(array_agg(m order by m), array[]::text[])
    into v_modalities
    from jsonb_array_elements_text(v_parameters -> 'permitted_modalities') as m;
  end if;
  return query select
    coalesce(v_selection = 'selected', false),
    v_durations,
    v_modalities,
    public.attorney_offer_allowed_currencies(v_attorney, v_now);
end;
$function$;

-- attorney_schedule_calendar (latest: 20261120020000).
create or replace function public.attorney_schedule_calendar(p_from_date date, p_day_count integer)
returns table (
  entry_kind text,
  entry_id uuid,
  starts_at timestamptz,
  ends_at timestamptz,
  timezone_name text,
  local_date date,
  entry_state text,
  reason_code text
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  with me as (
    select p.id
    from public.attorney_profiles as p
    join public.users as u on u.id = p.user_id
    where u.auth_user_id = auth.uid()
      and u.account_state = 'active'
      -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): aal1 too, for a never-enrolled account (preparation scope).
      and public.attorney_assurance_met('preparation') is true
      and p_from_date is not null
      and p_day_count between 1 and 31
      and p_from_date between (statement_timestamp() at time zone 'UTC')::date - 31
                          and (statement_timestamp() at time zone 'UTC')::date + 3653
  ),
  span as (
    select
      (p_from_date - 1)::timestamp at time zone 'UTC' as lo,
      (p_from_date + p_day_count + 1)::timestamp at time zone 'UTC' as hi
  ),
  entries as (
    select 'window'::text as kind, w.rule_id as id, w.window_start as s, w.window_end as e,
           w.timezone_name as zone, w.local_date as day, 'available'::text as state, null::text as reason
    from me
    cross join lateral public.scheduling_expand_availability(
      me.id, p_from_date, p_from_date + p_day_count - 1
    ) as w
    union all
    select 'blackout', b.id, b.starts_at, b.ends_at, null, null,
           case when b.starts_at > statement_timestamp() then 'removable' else 'started' end,
           b.reason_code
    from me
    cross join span
    join public.blackouts as b on b.attorney_id = me.id
    where b.starts_at < span.hi and b.ends_at > span.lo
    union all
    select 'hold', h.id, h.slot_start_at, h.slot_end_at, null, null, 'held', null
    from me
    cross join span
    join public.slot_holds as h on h.attorney_id = me.id
    where h.released_at is null
      and h.expires_at > statement_timestamp()
      and h.slot_start_at < span.hi and h.slot_end_at > span.lo
      -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): client Holds and Bookings only at aal2.
      and public.current_session_aal2() is true
    union all
    select 'booking', b.id, b.starts_at, b.ends_at, null, null, 'confirmed', null
    from me
    cross join span
    join public.bookings as b on b.attorney_id = me.id
    where b.status = 'confirmed'
      and b.starts_at < span.hi and b.ends_at > span.lo
      -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): client Holds and Bookings only at aal2.
      and public.current_session_aal2() is true
  )
  select e.kind, e.id, e.s, e.e, e.zone, e.day, e.state, e.reason
  from entries as e
  order by e.s, e.kind, e.id
  limit 2000;
$function$;

-- ---------------------------------------------------------------------------
-- Listing and requests: a recorded verified second factor.
-- ---------------------------------------------------------------------------

-- discovery_attorney_listed (latest: 20261210040000).
create or replace function public.discovery_attorney_listed(p_attorney uuid, p_jurisdiction uuid)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select p_attorney is not null
    and p_jurisdiction is not null
    -- DEV-001 release 5: a jurisdiction on the waitlist, restricted or suspended lists nobody.
    and not public.jurisdiction_marketplace_closed(p_jurisdiction)
    and exists (
      select 1
      from (
        select p.id, p.display_name
        from public.attorney_profiles as p
        join public.users as u on u.id = p.user_id
        where p.profile_state = 'approved'
          and u.account_state = 'active'
          -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): listed only with a recorded second factor.
          and u.mfa_enrolled_at is not null
          and exists (
            select 1 from public.licenses as l
            where l.attorney_id = p.id and l.jurisdiction_id = p_jurisdiction
          )
        order by p.id
        limit 500
      ) as c
      where c.id = p_attorney
        and public.discovery_presentable_text(c.display_name) is not null
        and (public.eligibility_assessment(c.id, p_jurisdiction, null, clock_timestamp()) ->> 'result')
            = 'eligible'
    );
$function$;

-- discovery_jurisdiction_listed (latest: 20261210040000).
create or replace function public.discovery_jurisdiction_listed(p_jurisdiction uuid)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  -- MVP-001 S11 (MB section 22): a jurisdiction on the waitlist is never listed.
  -- DEV-001 release 5: nor a restricted or suspended one.
  select not public.jurisdiction_marketplace_closed(p_jurisdiction) and exists (
    select 1
    from (
      select p.id, p.display_name
      from public.attorney_profiles as p
      join public.users as u on u.id = p.user_id
      where p.profile_state = 'approved'
        and u.account_state = 'active'
        -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): listed only with a recorded second factor.
        and u.mfa_enrolled_at is not null
        and exists (
          select 1 from public.licenses as l
          where l.attorney_id = p.id and l.jurisdiction_id = p_jurisdiction
        )
      order by p.id
      limit 500
    ) as c
    where public.discovery_presentable_text(c.display_name) is not null
      and (public.eligibility_assessment(c.id, p_jurisdiction, null, clock_timestamp()) ->> 'result')
          = 'eligible'
  );
$function$;

-- discovery_presented_set_filtered (latest: 20261212010000).
create or replace function public.discovery_presented_set_filtered(
  p_jurisdiction uuid,
  p_practice_area uuid,
  p_availability text,
  p_referral uuid,
  p_modality text,
  p_duration_minutes integer,
  p_max_listed_price_minor bigint
)
returns table (
  attorney_id uuid,
  display_name text,
  headline text,
  years_experience smallint,
  presentable boolean,
  passes_practice_area boolean,
  available_now boolean,
  has_scheduled_availability boolean,
  passes_availability boolean,
  passes_offer boolean,
  display_position integer
)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_now timestamptz := clock_timestamp();
  -- DEV-001 pass 6: the client's offer refinements and the policies they are read against.
  v_refined boolean := num_nonnulls(p_modality, p_duration_minutes, p_max_listed_price_minor) > 0;
  v_platform jsonb;
  v_currency text;
begin
  -- DEV-001 pass 6: a malformed refinement presents nobody.
  if (p_modality is not null and p_modality collate "C" !~ '^[a-z][a-z0-9_]{1,31}$')
     or (p_duration_minutes is not null and p_duration_minutes not between 1 and 1440)
     or (p_max_listed_price_minor is not null
         and p_max_listed_price_minor not between 1 and 1000000000000) then
    return;
  end if;
  -- DEV-001 pass 6: a refinement is read against the selected platform and jurisdiction fee policies; without
  -- both, or for a modality or duration the platform does not permit, nobody is presented (never broadened).
  -- DEV-001 release 6 (pass 17b2): both are read for every call (the bookable start reads them too).
  select x.parameters into v_platform
  from public.pricing_platform_policy(v_now) as x
  where x.outcome = 'selected';
  select f.parameters ->> 'currency_code' into v_currency
  from public.pricing_fee_policy(p_jurisdiction, v_now) as f
  where f.outcome = 'selected';
  if v_refined then
    if v_platform is null
       or v_currency is null
       or (p_modality is not null and not ((v_platform -> 'permitted_modalities') ? p_modality))
       or (p_duration_minutes is not null
           and not ((v_platform -> 'permitted_durations_minutes') @> to_jsonb(p_duration_minutes))) then
      return;
    end if;
  end if;
  -- MVP-001 S11 (MB section 22): a jurisdiction on the waitlist presents nobody.
  -- DEV-001 release 5: nor a restricted or suspended one.
  if p_jurisdiction is null
     or public.jurisdiction_marketplace_closed(p_jurisdiction)
     or p_availability is null
     or p_availability not in ('any', 'instant', 'scheduled')
     or (p_practice_area is not null
         and not exists (
           select 1 from public.practice_areas as a where a.id = p_practice_area and a.active
         )) then
    return;
  end if;
  return query
  with candidates as (
    select p.id, p.display_name, p.headline, p.years_experience
    from public.attorney_profiles as p
    join public.users as u on u.id = p.user_id
    where p.profile_state = 'approved'
      and u.account_state = 'active'
      -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): listed only with a recorded second factor.
      and u.mfa_enrolled_at is not null
      and exists (
        select 1 from public.licenses as l
        where l.attorney_id = p.id and l.jurisdiction_id = p_jurisdiction
      )
    order by p.id
    limit 500
  ),
  eligible as (
    select c.*
    from candidates as c
    where case
      when p_referral is null then
        (public.eligibility_assessment(c.id, p_jurisdiction, null, v_now) ->> 'result') = 'eligible'
      else exists (
        select 1 from public.referral_eligible_pool_entries as e
        where e.referral_id = p_referral and e.attorney_id = c.id
      )
    end
  ),
  flagged as (
    select
      e.id,
      e.display_name,
      e.headline,
      e.years_experience,
      public.discovery_presentable_text(e.display_name) is not null as presentable,
      (p_practice_area is null
       or (public.practice_area_membership_current(e.id, p_jurisdiction, p_practice_area, v_now)
           and (public.eligibility_assessment(e.id, p_jurisdiction, p_practice_area, v_now) ->> 'result')
               = 'eligible')) as passes_practice_area,
      public.discovery_available_now(e.id) as available_now,
      -- DEV-001 release 6 (pass 17b2): a bookable start in the horizon (not an offered window).
      public.booking_first_start(e.id, p_jurisdiction, v_platform, v_currency, v_now) is not null as has_scheduled,
      (not v_refined
       or public.discovery_offer_passes(
            e.id, p_jurisdiction, v_currency, v_platform,
            p_modality, p_duration_minutes, p_max_listed_price_minor, v_now
          )) as passes_offer
    from eligible as e
  ),
  judged as (
    select
      f.*,
      (p_availability = 'any'
       or (p_availability = 'instant' and f.available_now)
       or (p_availability = 'scheduled' and f.has_scheduled)) as passes_availability
    from flagged as f
  ),
  ordered as (
    select
      j.id,
      row_number() over (
        order by lower(j.display_name) collate "C", j.display_name collate "C", j.id
      )::integer as position
    from judged as j
    where j.presentable and j.passes_practice_area and j.passes_availability and j.passes_offer
  )
  select
    j.id,
    j.display_name,
    j.headline,
    j.years_experience,
    j.presentable,
    j.passes_practice_area,
    j.available_now,
    j.has_scheduled,
    j.passes_availability,
    j.passes_offer,
    o.position
  from judged as j
  left join ordered as o on o.id = j.id
  order by o.position nulls last, j.id;
end;
$function$;

-- public_attorney_profile (latest: 20261210040000).
create or replace function public.public_attorney_profile(p_attorney_id uuid, p_jurisdiction_id uuid)
returns table (
  attorney_id uuid,
  display_name text,
  headline text,
  bio text,
  years_experience smallint,
  jurisdictions jsonb,
  practice_areas text[],
  available_now boolean,
  upcoming_windows jsonb
)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_profile public.attorney_profiles;
  v_listed jsonb;
  v_areas text[];
  v_windows jsonb := '[]'::jsonb;
begin
  if p_attorney_id is null then
    return;
  end if;
  select p.* into v_profile
  from public.attorney_profiles as p
  join public.users as u on u.id = p.user_id
  where p.id = p_attorney_id
    and p.profile_state = 'approved'
    and u.account_state = 'active'
    -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): listed only with a recorded second factor.
    and u.mfa_enrolled_at is not null;
  if not found or public.discovery_presentable_text(v_profile.display_name) is null then
    return;
  end if;
  select coalesce(
           jsonb_agg(jsonb_build_object('id', x.id, 'code', x.code, 'name', x.name)
                     order by x.name collate "C", x.code collate "C"),
           '[]'::jsonb)
  into v_listed
  from (
    select j.id, j.code, j.name
    from public.jurisdictions as j
    -- MVP-001 S11 (MB section 22): a jurisdiction on the waitlist is never listed.
    -- DEV-001 release 5: nor a restricted or suspended one.
    where not public.jurisdiction_marketplace_closed(j.id)
      and exists (
        select 1 from public.licenses as l
        where l.attorney_id = p_attorney_id and l.jurisdiction_id = j.id
      )
      and (public.eligibility_assessment(p_attorney_id, j.id, null, clock_timestamp()) ->> 'result')
          = 'eligible'
    order by j.name collate "C", j.code collate "C"
    limit 20
  ) as x;
  if jsonb_array_length(v_listed) = 0
     or (p_jurisdiction_id is not null
         and not exists (
           select 1 from jsonb_array_elements(v_listed) as e
           where e ->> 'id' = p_jurisdiction_id::text
         )) then
    return;
  end if;
  if p_jurisdiction_id is not null then
    v_areas := public.discovery_practice_area_names(p_attorney_id, p_jurisdiction_id);
    select coalesce(
             jsonb_agg(jsonb_build_object('starts_at', w.window_start, 'ends_at', w.window_end)
                       order by w.window_start),
             '[]'::jsonb)
    into v_windows
    from public.scheduling_offered_windows(p_attorney_id, p_jurisdiction_id, 5) as w;
  else
    select coalesce(array_agg(distinct n.name order by n.name), array[]::text[])
    into v_areas
    from jsonb_array_elements(v_listed) as e
    cross join lateral unnest(
      public.discovery_practice_area_names(p_attorney_id, (e ->> 'id')::uuid)
    ) as n(name);
  end if;
  return query select
    v_profile.id,
    v_profile.display_name,
    public.discovery_presentable_text(v_profile.headline),
    public.discovery_presentable_text(v_profile.bio),
    v_profile.years_experience,
    v_listed,
    v_areas,
    public.discovery_available_now(v_profile.id),
    v_windows;
end;
$function$;

-- request_create (latest: 20261210040000).
create or replace function public.request_create(
  p_referral_id uuid,
  p_path text,
  p_modality text,
  p_duration_minutes integer,
  p_slot_start timestamptz,
  p_client_message text
)
returns table (outcome text, request_id uuid, problem text)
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
  v_intake uuid;
  v_state text;
  v_referral public.referrals;
  v_path text;
  v_area uuid;
  v_now timestamptz;
  v_refusal text;
  v_problem text;
  v_selection text;
  v_referral_policy uuid;
  v_limit record;
  v_window record;
  v_request uuid;
  v_evaluation uuid;
  v_area_evaluation uuid;
  v_result text;
  v_bookability uuid;
  v_bookability_result text;
  v_slot_end timestamptz;
  v_quote record;
  v_calculated timestamptz;
  v_fee uuid;
  v_hold_outcome text;
  v_hold uuid;
  v_hold_problem text;
  v_final_state text := 'created';
  v_policy_references jsonb;
  v_flow record;
begin
  if p_referral_id is null
     or p_path is null
     or p_path not in ('instant', 'scheduled')
     or p_modality is null
     or p_modality !~ '^[a-z][a-z0-9_]{1,31}$'
     or p_duration_minutes is null
     or p_duration_minutes not between 1 and 1440
     or (p_path = 'scheduled' and p_slot_start is null)
     or (p_path = 'instant' and p_slot_start is not null)
     or (p_client_message is not null and btrim(p_client_message) = '') then
    return query select 'invalid'::text, null::uuid, null::text;
    return;
  end if;
  -- Beyond the technical ceiling (PS-A1), longer than any configurable maximum.
  if p_client_message is not null and char_length(p_client_message) > 20000 then
    return query select 'message_too_long'::text, null::uuid, null::text;
    return;
  end if;
  select l.user_id, l.client_id into v_user, v_client from public.lock_current_client() as l;
  if v_client is null then
    return query select 'not_found'::text, null::uuid, null::text;
    return;
  end if;
  select r.intake_id into v_intake
  from public.referrals as r
  join public.intakes as i on i.id = r.intake_id
  where r.id = p_referral_id
    and i.client_id = v_client;
  if not found then
    return query select 'not_found'::text, null::uuid, null::text;
    return;
  end if;
  perform 1
  from public.intakes as i
  where i.id = v_intake
    and i.client_id = v_client
  for update;
  v_state := public.intake_expire_if_due(v_intake);
  if v_state is null or v_state not in ('submitted', 'active') then
    return query select 'intake_not_ready'::text, null::uuid, null::text;
    return;
  end if;
  select r.* into v_referral
  from public.referrals as r
  where r.id = p_referral_id
  for update;
  if exists (select 1 from public.consultation_requests as q where q.referral_id = p_referral_id) then
    return query select 'already_requested'::text, null::uuid, null::text;
    return;
  end if;
  if v_referral.outcome_code is not null or v_referral.attorney_id is null then
    return query select 'not_available'::text, null::uuid, 'referral_ended'::text;
    return;
  end if;
  -- DEV-001 release 5: no Request (scheduled or Talk Now) in a jurisdiction on the waitlist, restricted or suspended,
  -- read under a share lock on the jurisdiction so that a concurrent lifecycle change either waits for this Request or
  -- is seen here.
  perform 1
  from public.jurisdictions as j
  where j.id = v_referral.jurisdiction_id
  for share;
  if public.jurisdiction_marketplace_closed(v_referral.jurisdiction_id) then
    return query select 'not_available'::text, null::uuid, 'jurisdiction_closed'::text;
    return;
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): no Request (scheduled or Talk Now) for an attorney whose
  -- account has not recorded a verified second factor: the directory never lists one, and the marker is never
  -- cleared, so this refuses only a Referral made otherwise.
  if not exists (
    select 1
    from public.attorney_profiles as p
    join public.users as u on u.id = p.user_id
    where p.id = v_referral.attorney_id
      and u.mfa_enrolled_at is not null
  ) then
    return query select 'not_available'::text, null::uuid, 'not_listed'::text;
    return;
  end if;
  v_path := public.request_referral_path(p_referral_id);
  if v_path is distinct from p_path then
    return query select 'invalid'::text, null::uuid, null::text;
    return;
  end if;
  select case
    when p.client_filter_context ->> 'practice_area_id'
         ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then (p.client_filter_context ->> 'practice_area_id')::uuid
  end
  into v_area
  from public.referral_presentations as p
  where p.referral_id = p_referral_id
    and p.attorney_id = v_referral.attorney_id
  limit 1;
  -- The attorney's scheduling lock before any Request or Hold row (S4 lock order).
  perform public.scheduling_lock_attorney(v_referral.attorney_id);
  begin
    v_now := clock_timestamp();

    -- 1. The referral policy of the Referral's jurisdiction.
    select s.outcome, s.policy_version_id
    into v_selection, v_referral_policy
    from public.policy_select_version('referral', v_referral.jurisdiction_id, null, v_now) as s;
    if v_selection is distinct from 'selected' or v_referral_policy is null then
      v_refusal := 'policy_unavailable';
      raise exception 'request refused' using errcode = 'RS601';
    end if;

    -- 1a. The message limit of that referral policy (PS-A3 section 3.3), only when a message is given.
    if p_client_message is not null then
      select l.outcome, l.maximum_characters
      into v_limit
      from public.request_message_limit(v_referral_policy) as l;
      if v_limit.outcome = 'absent' then
        v_refusal := 'message_not_permitted';
        raise exception 'request refused' using errcode = 'RS601';
      end if;
      if v_limit.outcome is distinct from 'set' then
        v_refusal := 'policy_unavailable';
        raise exception 'request refused' using errcode = 'RS601';
      end if;
      if char_length(p_client_message) > v_limit.maximum_characters then
        v_refusal := 'message_too_long';
        raise exception 'request refused' using errcode = 'RS601';
      end if;
    end if;

    -- 2. The response window for the path.
    select w.outcome, w.policy_version_id, w.window_seconds
    into v_window
    from public.request_response_window(v_referral.jurisdiction_id, p_path, v_now) as w;
    if v_window.outcome is distinct from 'selected' then
      v_refusal := 'policy_unavailable';
      raise exception 'request refused' using errcode = 'RS601';
    end if;

    -- 3. The Request, with its duration and the client's message as given.
    insert into public.consultation_requests (
      intake_id, client_id, selected_attorney_id, referral_id, request_path,
      referral_policy_version_id, requested_modality, requested_duration_minutes, client_message,
      state, response_deadline_at
    ) values (
      v_intake, v_client, v_referral.attorney_id, p_referral_id, p_path,
      v_referral_policy, p_modality, p_duration_minutes, p_client_message,
      'created', clock_timestamp() + make_interval(secs => v_window.window_seconds)
    )
    returning id into v_request;

    -- 4. Fresh eligibility (jurisdiction context, and the filtered practice-area context).
    select d.evaluation_id, d.result
    into v_evaluation, v_result
    from public.eligibility_record_decision_point(
      v_referral.attorney_id, v_referral.jurisdiction_id, null, v_now
    ) as d;
    if v_result is distinct from 'eligible' then
      v_refusal := 'not_available';
      v_problem := 'not_eligible';
      raise exception 'request refused' using errcode = 'RS601';
    end if;
    if v_area is not null then
      select d.evaluation_id, d.result
      into v_area_evaluation, v_result
      from public.eligibility_record_decision_point(
        v_referral.attorney_id, v_referral.jurisdiction_id, v_area, v_now
      ) as d;
      if v_result is distinct from 'eligible' then
        v_refusal := 'not_available';
        v_problem := 'not_eligible';
        raise exception 'request refused' using errcode = 'RS601';
      end if;
      v_evaluation := v_area_evaluation;
    end if;

    -- 5. Fresh Bookability for the Request.
    if p_path = 'scheduled' then
      v_slot_end := p_slot_start + make_interval(mins => p_duration_minutes);
    end if;
    select b.result, b.evaluation_id
    into v_bookability_result, v_bookability
    from public.scheduling_evaluate_bookability(
      v_referral.attorney_id, v_evaluation, 'consultation_request', v_request,
      p_modality, p_slot_start, v_slot_end
    ) as b;
    if v_bookability_result is distinct from 'bookable' then
      v_refusal := 'not_available';
      select f ->> 'reason' into v_problem
      from public.bookability_evaluations as e
      cross join lateral jsonb_array_elements(e.constraint_results) with ordinality as x(f, n)
      where e.id = v_bookability
        and (f ->> 'passed') is distinct from 'true'
      order by x.n
      limit 1;
      v_problem := coalesce(v_problem, 'not_bookable');
      raise exception 'request refused' using errcode = 'RS601';
    end if;

    -- 6. The quote from the attorney's current offer and the Fee Calculation.
    select q.* into v_quote
    from public.pricing_quote(
      v_referral.attorney_id, v_referral.jurisdiction_id, p_modality, p_duration_minutes, v_now
    ) as q;
    if v_quote.outcome is distinct from 'priced' then
      v_refusal := coalesce(v_quote.outcome, 'policy_unavailable');
      raise exception 'request refused' using errcode = 'RS601';
    end if;
    v_calculated := clock_timestamp();
    insert into public.fee_calculations (
      consultation_request_id, fee_policy_version_id, attorney_listed_price_minor,
      platform_fee_minor, client_fee_minor, tax_or_other_required_fee_minor,
      total_client_amount_minor, currency_code, quote_valid_until, calculated_at,
      supersedes_fee_calculation_id, calculation_snapshot
    ) values (
      v_request, v_quote.fee_policy_version_id, v_quote.attorney_listed_price_minor,
      v_quote.platform_fee_minor, v_quote.client_fee_minor, v_quote.tax_or_other_required_fee_minor,
      v_quote.total_client_amount_minor, v_quote.currency_code,
      v_calculated + make_interval(secs => v_quote.quote_validity_seconds), v_calculated,
      null, v_quote.calculation_snapshot
    )
    returning id into v_fee;

    -- 7. Scheduled: the Hold (exactly the offer's duration), then slot_held.
    if p_path = 'scheduled' then
      select a.outcome, a.hold_id, a.problem
      into v_hold_outcome, v_hold, v_hold_problem
      from public.scheduling_acquire_hold(v_request, p_slot_start, v_slot_end) as a;
      if v_hold_outcome is distinct from 'held' then
        v_refusal := case
          when v_hold_outcome in ('not_available', 'cap_reached', 'too_late', 'policy_unavailable')
            then v_hold_outcome
          else 'not_available'
        end;
        v_problem := v_hold_problem;
        raise exception 'request refused' using errcode = 'RS601';
      end if;
      update public.consultation_requests as r
      set state = 'slot_held'
      where r.id = v_request;
      v_final_state := 'slot_held';
    end if;

    -- 7a. MVP-001 S7 (G-3 seam): when the payment_flow policy selected for the Referral's jurisdiction and its
    -- single active Regulatory Mode authorizes the scheduled path at the attorney's acceptance (no authorization
    -- before the decision), the scheduled Request moves slot_held -> awaiting_attorney now (DM section 9). Anything
    -- else (no selectable flow, authorization before the decision, the instant path) leaves the state as it is.
    if p_path = 'scheduled' then
      select f.* into v_flow
      from public.payment_flow_for_path(v_referral.jurisdiction_id, 'scheduled', v_now) as f;
      if v_flow.outcome = 'selected' and v_flow.authorization_timing = 'at_attorney_acceptance' then
        update public.consultation_requests as r
        set state = 'awaiting_attorney'
        where r.id = v_request;
        v_final_state := 'awaiting_attorney';
      end if;
    end if;

    -- 8. One audit event.
    select case when jsonb_typeof(e.policy_references) = 'array' then e.policy_references else '[]'::jsonb end
    into v_policy_references
    from public.eligibility_evaluations as e
    where e.id = v_evaluation;
    v_policy_references := coalesce(v_policy_references, '[]'::jsonb) || jsonb_build_array(
      jsonb_build_object('policy_type_code', 'referral', 'policy_version_id', v_referral_policy),
      jsonb_build_object('policy_type_code', 'fee', 'policy_version_id', v_quote.fee_policy_version_id),
      jsonb_build_object(
        'policy_type_code', 'fee',
        'policy_version_id', v_quote.calculation_snapshot -> 'inputs' -> 'platform_fee_policy_version_id'
      ),
      jsonb_build_object('policy_type_code', 'scheduling', 'policy_version_id', v_window.policy_version_id)
    );
    if v_final_state = 'awaiting_attorney' then
      v_policy_references := v_policy_references || jsonb_build_array(
        jsonb_build_object('policy_type_code', 'payment_flow', 'policy_version_id', v_flow.policy_version_id)
      );
    end if;
    insert into public.audit_events (
      actor_user_id, actor_type, action_code, resource_type, resource_id,
      before_snapshot, after_snapshot, reason_code, policy_references,
      jurisdiction_id, occurred_at
    ) values (
      v_user, 'client', 'consultation_request.created', 'consultation_request', v_request,
      null,
      jsonb_build_object(
        'referral_id', p_referral_id,
        'intake_id', v_intake,
        'attorney_id', v_referral.attorney_id,
        'request_path', p_path,
        'requested_modality', p_modality,
        'duration_minutes', p_duration_minutes,
        'state', v_final_state,
        'eligibility_evaluation_id', v_evaluation,
        'bookability_evaluation_id', v_bookability,
        'fee_calculation_id', v_fee,
        'offer_id', v_quote.calculation_snapshot -> 'inputs' -> 'offer' -> 'id',
        'hold_id', v_hold,
        'attorney_listed_price_minor', v_quote.attorney_listed_price_minor,
        'platform_fee_minor', v_quote.platform_fee_minor,
        'client_fee_minor', v_quote.client_fee_minor,
        'tax_or_other_required_fee_minor', v_quote.tax_or_other_required_fee_minor,
        'total_client_amount_minor', v_quote.total_client_amount_minor,
        'currency_code', v_quote.currency_code,
        'quote_valid_until', v_calculated + make_interval(secs => v_quote.quote_validity_seconds)
      ),
      null, v_policy_references, v_referral.jurisdiction_id, clock_timestamp()
    );
  exception
    when sqlstate 'RS601' then
      return query select v_refusal, null::uuid, v_problem;
      return;
    when unique_violation then
      return query select 'already_requested'::text, null::uuid, null::text;
      return;
    when foreign_key_violation then
      return query select 'not_available'::text, null::uuid, null::text;
      return;
  end;
  return query select 'created'::text, v_request, null::text;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments of the added objects.
-- ---------------------------------------------------------------------------

revoke all on function public.users_mfa_enrolment_guard()
  from public, anon, authenticated, service_role;
revoke all on function public.account_record_mfa_enrolment_of(uuid, boolean)
  from public, anon, authenticated, service_role;
revoke all on function public.account_record_mfa_enrolment()
  from public, anon, authenticated, service_role;
grant execute on function public.account_record_mfa_enrolment() to authenticated;
revoke all on function public.account_has_verified_factor(uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.attorney_assurance_met(text)
  from public, anon, authenticated, service_role;
revoke all on function public.lock_current_attorney_profile_preactivation(boolean, text)
  from public, anon, authenticated, service_role;

comment on column public.users.mfa_enrolled_at is
  'DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): when the account''s enrolment of a verified second factor was first recorded (from an aal2 session by account_record_mfa_enrolment or by an attorney''s own action through lock_current_attorney_profile, or by this migration''s backfill); written once, never changed or cleared, never present on a new account. Its presence ends single-factor attorney access for good and is required for listing.';
comment on function public.users_mfa_enrolment_guard() is
  'DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION; trigger, every role): a new account carries no enrolment marker, a recorded marker is never changed or cleared, and a marker is written only under the transaction-local flag rosuno.mfa_record that its recording paths (account_record_mfa_enrolment_of, the backfill) set.';
comment on function public.account_record_mfa_enrolment_of(uuid, boolean) is
  'DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION; internal): records the enrolment marker of one active account that has none, with one audit event, from an aal2 session only (waiting for the account''s row, or taking it only when free); true when recorded now. Executable by no API role.';
comment on function public.account_record_mfa_enrolment() is
  'DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): records once, from a session verified with a second factor (aal2), that the caller''s own active account has enrolled one; audited. Outcomes: recorded, already_recorded, denied. Takes no identity argument.';
comment on function public.account_has_verified_factor(uuid) is
  'DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION; internal): whether the account holds a verified second factor in auth.mfa_factors; null when that cannot be read, which callers treat as enrolled. Executable by no API role.';
comment on function public.attorney_assurance_met(text) is
  'DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION; internal): true at aal2; at aal1 only for the caller''s own active account that has never enrolled a second factor (no marker, no verified factor, no Staff Profile) with an Attorney Profile in the scope''s stages (application: applicant, under_review; preparation: those or approved). Executable by no API role.';
comment on function public.lock_current_attorney_profile_preactivation(boolean, text) is
  'DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION; internal): lock_current_attorney_profile at aal2; at aal1 the same lock only for a never-enrolled account (no marker, no verified factor, no Staff Profile) whose Attorney Profile is in the scope''s stages, otherwise the all-null profile. Executable by no API role.';

-- ---------------------------------------------------------------------------
-- The replaced functions' comments, restated: each existing comment with its DEV-001 release 6 sentence.
-- ---------------------------------------------------------------------------

comment on function public.attorney_save_license_claim(uuid,timestamp with time zone,uuid,text,text,date,date) is
  'Caller''s own license claim insert or guarded revision with atomic audit; in the applicant or approved stage, a revision only of a claim review staff have not checked yet (DEV-001 release 5), a new claim within the fixed bounds of 60 current and 20 per 24 hours (rate_limited). DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant or under-review profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile); otherwise as before.';
comment on function public.attorney_save_insurance_claim(uuid,timestamp with time zone,uuid,text,text,text,bigint,bigint,text,date,date) is
  'Caller''s own insurance claim insert or guarded revision with atomic audit; in the applicant or approved stage, a revision only of a claim review staff have not checked yet (DEV-001 release 5), a new claim within the fixed bounds of 60 current and 20 per 24 hours (rate_limited). DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant or under-review profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile); otherwise as before.';
comment on function public.attorney_replace_flagged_license(uuid,timestamp with time zone,uuid,text,text,date,date) is
  'DEV-001 release 5: the caller''s own applicant-stage Attorney Profile at aal2 replaces one of its own flagged licence claims with a corrected claim (pass 16d: the flagged claim is marked withdrawn first, so the corrected claim may keep the same jurisdiction and number; then a new licence row under the claim write''s rules, with no evidence, for review staff to verify, then the withdrawal of the flagged one), atomically and audited; the flagged claim''s content and its evidence stay unchanged. Outcomes: applied, invalid, denied, locked, conflict. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant or under-review profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile); otherwise as before.';
comment on function public.attorney_replace_flagged_insurance(uuid,timestamp with time zone,uuid,text,text,text,bigint,bigint,text,date,date) is
  'DEV-001 release 5: the caller''s own applicant-stage Attorney Profile at aal2 replaces one of its own flagged insurance claims with a corrected claim (a new insurance record under the claim write''s rules, then the withdrawal of the flagged one), atomically and audited; the flagged claim and its evidence stay unchanged. Outcomes: applied, invalid, denied, locked, conflict. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant or under-review profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile); otherwise as before.';
comment on function public.attorney_withdraw_flagged_claim(text,uuid,timestamp with time zone) is
  'DEV-001 release 5: the caller''s own applicant-stage Attorney Profile at aal2 withdraws one of its own licence or insurance claims that review staff flagged (the latest evidence records a discrepancy), at the version it saw; the claim and its evidence stay unchanged. Outcomes: applied, invalid, denied, locked, conflict. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant or under-review profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile); otherwise as before.';
comment on function public.attorney_save_practice_area_request(uuid,timestamp with time zone,uuid,uuid,text,text,jsonb,text[],uuid[]) is
  'DEV-001: creates or revises one of the caller''s own practice-area requests (aal2), snapshotting the requirements in force: created | applied | invalid | denied | locked | conflict | configuration_unavailable | rate_limited. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant or under-review profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile); otherwise as before.';
comment on function public.attorney_submit_practice_area_request(uuid,timestamp with time zone) is
  'DEV-001: submits one of the caller''s own supplemental drafts or information-requested requests (aal2): applied | invalid | denied | locked | conflict | configuration_unavailable | requirements_changed | incomplete. Never approves anything. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant or under-review profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile); otherwise as before.';
comment on function public.attorney_withdraw_practice_area_request(uuid,timestamp with time zone) is
  'DEV-001: withdraws one of the caller''s own open practice-area requests (aal2), with its requested membership: applied | invalid | denied | locked | conflict. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant or under-review profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile); otherwise as before.';
comment on function public.attorney_set_practice_subcategory(uuid,uuid,boolean) is
  'DEV-001: selects or removes an ordinary subcategory, or removes an approved one, on one of the caller''s own approved memberships (aal2): applied | unchanged | invalid | denied | locked. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant or under-review profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile); otherwise as before.';
comment on function public.resource_begin_practice_area_document(uuid,text,bigint,text) is
  'DEV-001: begins one supporting document upload for one of the caller''s own editable practice-area requests whose requirements allow documents (aal2): created | invalid | denied | locked. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant or under-review profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile); otherwise as before.';
comment on function public.attorney_detach_practice_area_document(uuid,uuid) is
  'DEV-001: detaches one supporting document from one of the caller''s own editable practice-area requests (aal2): applied | invalid | denied | locked | not_found. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant or under-review profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile); otherwise as before.';
comment on function public.attorney_submit_application() is
  'Caller''s own applicant profile to under_review with atomic audit. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant or under-review profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile); otherwise as before.';
comment on function public.resource_finalize_upload(uuid) is
  'MVP-001 S3 and S10: the caller''s own pending resource becomes available once its context is still valid and (where the storage schema exists) its object is stored at its exact path with its recorded size and type; a document is then shared with the Consultation''s other participant through one grant and that participant is notified. Audited. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant or under-review profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile); otherwise as before.';
comment on function public.resource_abandon_upload(uuid) is
  'MVP-001 S3 and S10: the caller''s own pending resource is marked rejected when its bytes could not be stored or confirmed. Audited with the uploader''s role. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): a practice-area document only under the rule that begins and finalizes it (aal2, or aal1 for the caller''s own applicant or under-review profile while its account has never enrolled a second factor).';
comment on function public.lock_current_attorney_profile(boolean) is
  'DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION; internal): the caller''s own Attorney Profile locked for change or for share at aal2 only (otherwise the all-null profile), recording the account''s second-factor enrolment once when it is not yet recorded (account_record_mfa_enrolment_of, without waiting for another transaction). Executable by no API role.';
comment on function public.resource_authorize_access(uuid,text) is
  'MVP-001 S3 and S10 (PS section 29; IMP section 13): decides access to one resource for the caller''s own identity (principal, capability, relationship, active grant locked FOR SHARE and read again at clock time, visibility, retention, Legal Hold) and only then answers its object path for a short-lived signed URL. A document: its uploader or the recipient of an active consultation grant, each a participant of its Consultation, the attorney at aal2. Unknown and unauthorized look alike. Audited. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant or under-review profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile); otherwise as before.';
comment on function public.has_resource_metadata_access(uuid) is
  'Read-only current-caller Resource-metadata predicate: direct owner, Client-owned Intake relationship, or currently valid recipient-specific Sharing Grant, except that no grant discloses an Intake resource to an attorney (counsel-gated, MVP-001 S3) or a verification artifact to anyone. It does not authorize Storage bytes and does not expose raw Storage paths. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant or under-review profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile); otherwise as before.';
comment on function public.attorney_save_profile_details(text,text,text,text,integer) is
  'Caller''s own Attorney Profile details with atomic audit; actor from auth.uid(); rows locked User -> profile. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so; otherwise as before.';
comment on function public.attorney_save_profile_photo(text,integer,integer,text,boolean) is
  'DEV-001: saves the caller''s profile photo under the profile_photo configuration (aal2): applied | invalid | denied | configuration_unavailable | rate_limited; audited with the digest and size only. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so; otherwise as before.';
comment on function public.attorney_remove_profile_photo() is
  'DEV-001: deletes the caller''s profile photo and its bytes (aal2): applied | unchanged | denied; audited. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so; otherwise as before.';
comment on function public.attorney_set_consultation_offer(text,integer,bigint,text) is
  'MVP-001 S6 (PS-A3 section 4; DEV-001 release 5): the caller''s own applicant, under-review or approved Attorney Profile at aal2 sets the price of a permitted modality and duration in an allowed currency: creates the offer, or withdraws the current one for the same pair and currency and creates the new one atomically; audited once; shown to nobody until the profile is listed. Outcomes: created, replaced, unchanged, invalid, denied, options_unavailable, not_permitted, currency_not_allowed, rate_limited, conflict. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so; otherwise as before.';
comment on function public.attorney_withdraw_consultation_offer(uuid) is
  'MVP-001 S6 (PS-A3 section 4; DEV-001 release 5): the caller''s own applicant, under-review or approved Attorney Profile at aal2 withdraws one of its current offers; audited once. Outcomes: withdrawn, already_withdrawn, not_found, denied. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so; otherwise as before.';
comment on function public.attorney_create_availability_rule(text,text,integer,date,time without time zone,time without time zone,date,date) is
  'MVP-001 S4: creates a recurring (ISO weekday, effective dates) or one-time availability rule in an IANA time zone for the caller''s own Attorney Profile at aal2. Audited. Outcomes: created, invalid, denied, rate_limited. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so; otherwise as before.';
comment on function public.attorney_deactivate_availability_rule(uuid) is
  'MVP-001 S4: deactivates one of the caller''s own availability rules at aal2. Audited. Outcomes: deactivated, already_inactive, not_found, denied. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so; otherwise as before.';
comment on function public.attorney_create_blackout(timestamp with time zone,timestamp with time zone,text) is
  'MVP-001 S4: records a Blackout range for the caller''s own Attorney Profile at aal2. Audited. Outcomes: created, invalid, denied, rate_limited. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so; otherwise as before.';
comment on function public.attorney_remove_blackout(uuid) is
  'MVP-001 S4: removes one of the caller''s own Blackouts before it starts, at aal2. Audited. Outcomes: removed, not_removable, not_found, denied. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so; otherwise as before.';
comment on function public.attorney_application_history() is
  'DEV-001 attorney application history (pass 11): the caller''s own newest 51 application audit events (submitted, information_requested, stage_changed) with the occurrence instant and the profile stage before and after; never the actor, a staff note or a message; the authorization of the attorney''s own application read (an active User''s own applicant, under_review or approved Attorney Profile at aal2); authenticated only. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so; otherwise as before.';
comment on function public.attorney_listing_readiness() is
  'DEV-001 attorney listing readiness (release 4; release 5: the paused state, and withdrawn licence claims left out): for the caller''s own Attorney Profile, per licensed jurisdiction (at most 20), whether it is listed now (discovery_attorney_listed), the waitlist state, whether Rosuno is paused there (restricted or suspended), whether the display name is presentable, the live eligibility result with each factor''s and record''s outcome and reason code (never a policy value, version or evidence id), each membership''s status and whether the practice-area filter shows it, the number of visible current offers and whether a window is offered; an active User''s own applicant, under_review or approved Attorney Profile at aal2; authenticated only. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so; otherwise as before.';
comment on function public.attorney_practice_area_standing() is
  'DEV-001: the caller''s own practice-area memberships (aal2) with jurisdiction restrictions, held subcategories, the open request, the engine result and reasons, and whether each is listed. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so; otherwise as before.';
comment on function public.attorney_profile_photo_status() is
  'DEV-001: the caller''s own profile photo state, digest, type and last change (aal2). DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so; otherwise as before.';
comment on function public.attorney_profile_photo_content(uuid,text) is
  'DEV-001 (public): one profile photo''s bytes by attorney and digest: public when published and listed, private to the owner (aal2) and to a reviewer who may see the profile, otherwise nothing. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so; otherwise as before.';
comment on function public.attorney_profile_photo_requirements() is
  'DEV-001: the profile photo configuration in force for the caller (aal2): outcome, whether review is required, the acknowledgment text. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so; otherwise as before.';
comment on function public.attorney_consultation_offers() is
  'MVP-001 S6 (PS-A3 section 4; DEV-001 release 5): the caller''s own offers (applicant, under-review or approved profile, aal2), current first then the withdrawn history (at most 500), each with whether the platform-scope Fee Policy permits its modality and duration now. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so; otherwise as before.';
comment on function public.attorney_consultation_offer_options() is
  'MVP-001 S6 (PS-A3 section 4; DEV-001 release 5): for the caller''s own applicant, under-review or approved profile at aal2: whether the platform-scope Fee Policy is configured, its permitted durations and modalities, and the currencies the attorney may offer in. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so; otherwise as before.';
comment on function public.attorney_schedule_calendar(date,integer) is
  'MVP-001 S4: the caller''s own calendar (availability windows, Blackouts, active Holds, confirmed Bookings) for 1..31 local days, at aal2. No client, Request or Intake detail. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller''s own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so, and then without any client Hold or Booking; otherwise as before.';
comment on function public.discovery_attorney_listed(uuid,uuid) is
  'DEV-001 (internal): whether the attorney is listed in the jurisdiction now (the jurisdiction not on the waitlist, restricted or suspended (release 5); among the first 500 candidates by profile id; presentable display name; eligible now). DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): only an attorney whose account has recorded a verified second factor (users.mfa_enrolled_at, written once) is listed or may be requested.';
comment on function public.discovery_jurisdiction_listed(uuid) is
  'MVP-001 S5 (internal): whether any attorney is listed in the jurisdiction now. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): only an attorney whose account has recorded a verified second factor (users.mfa_enrolled_at, written once) is listed or may be requested.';
comment on function public.discovery_presented_set_filtered(uuid,uuid,text,uuid,text,integer,bigint) is
  'DEV-001 (internal): discovery_presented_set with the client''s offer refinements (modality, duration, listed-price ceiling): filter attribution with passes_offer and display positions (order display_name_then_id among the survivors); a malformed or unpermitted refinement or a missing platform or fee policy presents nobody. DEV-001 release 6: has_scheduled_availability (and the scheduled filter) is a bookable start in the horizon (booking_first_start). Persists nothing. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): only an attorney whose account has recorded a verified second factor (users.mfa_enrolled_at, written once) is listed or may be requested.';
comment on function public.public_attorney_profile(uuid,uuid) is
  'MVP-001 S5 (public): one listed attorney''s allowlisted public profile with listed jurisdictions, practice areas, Available Now and up to 5 offered windows; an unlisted and an unknown id answer identically (no row). Persists nothing. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): only an attorney whose account has recorded a verified second factor (users.mfa_enrolled_at, written once) is listed or may be requested.';
comment on function public.request_create(uuid,text,text,integer,timestamp with time zone,text) is
  'MVP-001 S6: the client''s Consultation Request from one of their own Referrals, with fresh eligibility and Bookability, the immutable Fee Calculation from the attorney''s current offer and the Fee Policies, the recorded duration and optional message (PS-A3), the Hold for a scheduled Request, and one audit event; any refusal leaves nothing. Outcomes: created, invalid, not_found, intake_not_ready, already_requested, not_available, price_unavailable, price_not_permitted, duration_not_permitted, modality_not_permitted, policy_unavailable, message_not_permitted, message_too_long, cap_reached, too_late. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): only an attorney whose account has recorded a verified second factor (users.mfa_enrolled_at, written once) is listed or may be requested.';
