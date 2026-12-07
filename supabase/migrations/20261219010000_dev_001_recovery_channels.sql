-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- authenticator recovery's verification channels and the replacement enrolment bound to the recovery event (release 6,
-- pass 18g; owner decisions #54 and #55 of 2026-12-06, DEC-20261206-RECOVERY-CHANNELS-AND-PUBLIC-READ-LIMITS, which
-- supersedes the contact-method requirements of decision #52, DEC-20261206-AUTHENTICATOR-RECOVERY-CHECKS; within
-- DEC-20261205-AUTHENTICATOR-RESET and DEC-20261201-MFA-ACTIVATION).
--
-- Decision #54, the two checks. One authorized administrator (reset_attorney_authenticator, global grant, aal2) may
-- complete the whole recovery; both a phone check and an email check must succeed; recovery contact information must
-- have been established independently or verified securely before the recovery; newly supplied or recently changed
-- contact information is never trusted; the alternative path stays closed until an approved security policy exists.
-- - Phone. No SMS provider is integrated (an SMS integration needs a new provider), so the staff-assisted telephone
--   call-back is kept for release 6 and recorded by staff_record_authenticator_phone_check with its source type:
--   bar_record (the number listed in the official bar record, with the record's reference; the only path on which
--   staff type a number) or account_verified_phone (the phone number the identity provider verified on the account at
--   least 30 days ago with no pending or recent change, read from auth.users by the database; staff type nothing).
--   Any other source, or a typed number without a bar record reference, is invalid.
-- - Email. The staff-asserted email confirmation is replaced by an automated, system-verified, single-use code:
--   staff_begin_authenticator_email_check opens a challenge to the attorney's Rosuno account email (only when the
--   identity provider confirmed it more than 30 days ago, no change is pending or was requested in the last 30 days,
--   and its email identity names the same address and was not created or updated in the last 30 days:
--   AUTHENTICATOR_RECOVERY_CONTACT_SETTLED, an engineering default; see account_recovery_contact) or to the official
--   bar-listed email address with the bar record's reference;
--   authenticator_email_challenge_arm (service_role only: the server, never a staff session) stores only the SHA-256
--   of the code the server generated (bound to the challenge id), with a 15-minute expiry
--   (AUTHENTICATOR_EMAIL_CODE_LIFETIME) and answers the destination once, so the server sends the code at once and
--   keeps it nowhere; staff_verify_authenticator_email_code accepts the code the attorney reads back, at most 5 tries
--   (AUTHENTICATOR_EMAIL_CODE_ATTEMPTS), once; a correct, unexpired, unused code records the email check (kind
--   email_code), an exhausted challenge records a failed one. No code, hash or token is ever written to an audit
--   event or a job. An attorney is not required to have a publicly listed email address.
-- - staff_record_authenticator_recovery_check (20261218010000) is closed forward: after its earlier validation and
--   admission it answers superseded (the alternative kind still alternative_policy_unavailable) and records nothing.
-- - staff_reset_attorney_authenticator_checked (20261218010000; signature, language, volatility, security mode,
--   search_path, lock_timeout, owner and privileges kept) now names a phone call-back recorded with its source type and
--   an email_code check; every earlier rule (single use, a later failure, the 24-hour freshness, recorded after the
--   latest reset, staff and own accounts refused) is kept.
--
-- Decision #55, the replacement enrolment. A reset also creates one replacement-enrolment grant bound to that reset
-- and that attorney account (public.authenticator_replacement_grants: 72 hours, AUTHENTICATOR_REPLACEMENT_LIFETIME;
-- single use), supersedes every earlier unused grant and voids every open email challenge.
-- authenticator_replacement_grant_arm (service_role only) stores only the SHA-256 of the link token the server
-- generated and answers the email address the email check proved, so the server sends the link at once and keeps the
-- token nowhere; a grant is armed once, within 15 minutes of its reset, and never re-sent: a new recovery is needed.
-- The attorney, signed in with the password (aal1), opens the link: account_replacement_enrolment_status reads it,
-- account_replacement_enrolment_begin removes every factor the account holds (all were enrolled after the reset,
-- outside a redeemed link), the attorney enrols and verifies a new authenticator, and
-- account_redeem_replacement_enrolment records the factor that verified the request's own session (auth.sessions
-- factor_id of the JWT session_id, verified, created after the reset) as the approved replacement, consumes the grant
-- and removes every other factor.
-- - public.session_meets_authenticator_recovery() (internal): true with no reset; otherwise only when the token was
--   issued at or after the latest reset (session_predates_authenticator_reset, unchanged) and the latest reset's grant
--   was redeemed, and then only for a session verified with a verified factor that is the approved one or was created
--   after the redemption (the attorney may later add or rotate an authenticator, with the trust of an account never
--   reset). current_session_aal2 (every second-factor gate: attorney_assurance_met, lock_current_attorney_profile,
--   every attorney and staff function) and account_session_reset_cutoff_met (the application's gate) are replaced
--   forward to use it. A password-only session, a factor enrolled outside the link and an expired or unredeemed grant
--   therefore never give second-factor privileges while the reset is open; the enrolment marker is kept, so
--   single-factor access never returns.
-- - A reset after an unredeemed replacement (the grant expired, or the link was never used) is allowed even when the
--   account holds no factor: authenticator_resets gains reissues_reset_id, and its factor count check becomes
--   "at least one factor removed, or a re-issue of the latest unredeemed reset" (each reset re-issued at most once).
-- - account_authenticator_replacement() and account_authenticator_reset_notice() (replaced forward) tell the attorney
--   that a replacement is pending; staff_attorney_authenticator (replaced forward) adds the recovery contacts, the open
--   email challenge, the latest replacement and each check's source type.
--
-- No Supabase auth hook or dashboard setting is needed: the database reads the identity provider's own relations
-- (auth.users, auth.mfa_factors, auth.sessions) where they exist and fails closed otherwise. No other relation,
-- column, constraint, index, trigger, policy, type, capability code, seed or default is added or changed, and no other
-- function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the 20261218010000 bodies of the
-- two recovery functions and the 20261217010000 bodies of current_session_aal2 and account_session_reset_cutoff_met;
-- every recorded check, challenge, reset, grant and audit event stays as recorded.

-- ---------------------------------------------------------------------------
-- The email challenges (decision #54).
-- ---------------------------------------------------------------------------

create table public.authenticator_email_challenges (
  id uuid primary key default gen_random_uuid(),
  attorney_id uuid not null references public.attorney_profiles (id) on update restrict on delete restrict,
  attorney_user_id uuid not null references public.users (id) on update restrict on delete restrict,
  staff_user_id uuid not null references public.users (id) on update restrict on delete restrict,
  destination_kind text not null check (destination_kind in ('account_email', 'bar_record_email')),
  destination_address text not null
    check (char_length(destination_address) between 3 and 320),
  source_reference text
    check (source_reference is null or public.professional_text_within(source_reference, 500)),
  code_hash text check (code_hash is null or code_hash ~ '^[0-9a-f]{64}$'),
  armed_at timestamptz,
  expires_at timestamptz,
  attempts integer not null default 0 check (attempts between 0 and 5),
  verified_at timestamptz,
  voided_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  constraint authenticator_email_challenges_not_self check (attorney_user_id <> staff_user_id),
  constraint authenticator_email_challenges_source
    check ((destination_kind = 'bar_record_email') = (source_reference is not null)),
  constraint authenticator_email_challenges_armed
    check ((code_hash is null) = (armed_at is null) and (armed_at is null) = (expires_at is null)
           and (expires_at is null or expires_at > armed_at)),
  constraint authenticator_email_challenges_verified
    check (verified_at is null or (armed_at is not null and voided_at is null))
);

create index authenticator_email_challenges_attorney_idx
  on public.authenticator_email_challenges (attorney_user_id, created_at desc);

alter table public.authenticator_email_challenges enable row level security;

-- Never deleted; an update may only arm, count an attempt, verify or void, each once (attempts only grow).
create function public.authenticator_email_challenges_guard()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  if tg_op <> 'UPDATE' then
    raise exception 'public.authenticator_email_challenges rows are never deleted'
      using errcode = '55000';
  end if;
  if new.id is distinct from old.id
     or new.attorney_id is distinct from old.attorney_id
     or new.attorney_user_id is distinct from old.attorney_user_id
     or new.staff_user_id is distinct from old.staff_user_id
     or new.destination_kind is distinct from old.destination_kind
     or new.destination_address is distinct from old.destination_address
     or new.source_reference is distinct from old.source_reference
     or new.created_at is distinct from old.created_at
     or (old.code_hash is not null and new.code_hash is distinct from old.code_hash)
     or (old.armed_at is not null and new.armed_at is distinct from old.armed_at)
     or (old.expires_at is not null and new.expires_at is distinct from old.expires_at)
     or new.attempts < old.attempts
     or (old.verified_at is not null and new.verified_at is distinct from old.verified_at)
     or (old.voided_at is not null and new.voided_at is distinct from old.voided_at) then
    raise exception 'an authenticator email challenge is only armed, tried, verified or voided, each once'
      using errcode = '55000';
  end if;
  return new;
end;
$function$;

create trigger authenticator_email_challenges_guard
before update or delete on public.authenticator_email_challenges
for each row
execute function public.authenticator_email_challenges_guard();

create trigger authenticator_email_challenges_no_truncate
before truncate on public.authenticator_email_challenges
for each statement
execute function public.authenticator_email_challenges_guard();

revoke all on table public.authenticator_email_challenges from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The checks: the email code kind, the source type and the challenge.
-- ---------------------------------------------------------------------------

alter table public.authenticator_recovery_checks
  drop constraint authenticator_recovery_checks_check_kind_check;
alter table public.authenticator_recovery_checks
  add constraint authenticator_recovery_checks_check_kind_check
    check (check_kind in ('bar_record_phone_callback', 'bar_record_email_confirmation', 'email_code'));
alter table public.authenticator_recovery_checks
  add column source_type text,
  add column email_challenge_id uuid
    references public.authenticator_email_challenges (id) on update restrict on delete restrict,
  add constraint authenticator_recovery_checks_source_check
    check ((check_kind = 'email_code'
            and source_type in ('account_email', 'bar_record_email')
            and email_challenge_id is not null)
           or (check_kind = 'bar_record_phone_callback'
               and email_challenge_id is null
               and (source_type is null or source_type in ('bar_record', 'account_verified_phone')))
           or (check_kind = 'bar_record_email_confirmation'
               and source_type is null
               and email_challenge_id is null));

create unique index authenticator_recovery_checks_challenge_key
  on public.authenticator_recovery_checks (email_challenge_id) where email_challenge_id is not null;

-- ---------------------------------------------------------------------------
-- The resets: a re-issue after an unredeemed replacement.
-- ---------------------------------------------------------------------------

alter table public.authenticator_resets
  drop constraint authenticator_resets_factors_removed_check;
alter table public.authenticator_resets
  add column reissues_reset_id uuid
    references public.authenticator_resets (id) on update restrict on delete restrict,
  add constraint authenticator_resets_factors_removed_check
    check (factors_removed >= 1 or (factors_removed = 0 and reissues_reset_id is not null));

create unique index authenticator_resets_reissues_key
  on public.authenticator_resets (reissues_reset_id) where reissues_reset_id is not null;

-- ---------------------------------------------------------------------------
-- The replacement-enrolment grants (decision #55).
-- ---------------------------------------------------------------------------

create table public.authenticator_replacement_grants (
  id uuid primary key default gen_random_uuid(),
  reset_id uuid not null unique
    references public.authenticator_resets (id) on update restrict on delete restrict,
  attorney_user_id uuid not null references public.users (id) on update restrict on delete restrict,
  destination_address text not null
    check (char_length(destination_address) between 3 and 320),
  token_hash text check (token_hash is null or token_hash ~ '^[0-9a-f]{64}$'),
  armed_at timestamptz,
  expires_at timestamptz not null,
  approved_factor_id uuid,
  consumed_at timestamptz,
  superseded_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  constraint authenticator_replacement_grants_armed check ((token_hash is null) = (armed_at is null)),
  constraint authenticator_replacement_grants_consumed
    check ((approved_factor_id is null) = (consumed_at is null)
           and (consumed_at is null or (armed_at is not null and superseded_at is null))),
  constraint authenticator_replacement_grants_expiry check (expires_at > created_at)
);

create unique index authenticator_replacement_grants_token_key
  on public.authenticator_replacement_grants (token_hash) where token_hash is not null;
create index authenticator_replacement_grants_attorney_idx
  on public.authenticator_replacement_grants (attorney_user_id, created_at desc);

alter table public.authenticator_replacement_grants enable row level security;

-- Never deleted; an update may only arm, redeem or supersede, each once.
create function public.authenticator_replacement_grants_guard()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  if tg_op <> 'UPDATE' then
    raise exception 'public.authenticator_replacement_grants rows are never deleted'
      using errcode = '55000';
  end if;
  if new.id is distinct from old.id
     or new.reset_id is distinct from old.reset_id
     or new.attorney_user_id is distinct from old.attorney_user_id
     or new.destination_address is distinct from old.destination_address
     or new.expires_at is distinct from old.expires_at
     or new.created_at is distinct from old.created_at
     or (old.token_hash is not null and new.token_hash is distinct from old.token_hash)
     or (old.armed_at is not null and new.armed_at is distinct from old.armed_at)
     or (old.approved_factor_id is not null and new.approved_factor_id is distinct from old.approved_factor_id)
     or (old.consumed_at is not null and new.consumed_at is distinct from old.consumed_at)
     or (old.superseded_at is not null and new.superseded_at is distinct from old.superseded_at) then
    raise exception 'an authenticator replacement grant is only armed, redeemed or superseded, each once'
      using errcode = '55000';
  end if;
  return new;
end;
$function$;

create trigger authenticator_replacement_grants_guard
before update or delete on public.authenticator_replacement_grants
for each row
execute function public.authenticator_replacement_grants_guard();

create trigger authenticator_replacement_grants_no_truncate
before truncate on public.authenticator_replacement_grants
for each statement
execute function public.authenticator_replacement_grants_guard();

revoke all on table public.authenticator_replacement_grants from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Internal helpers.
-- ---------------------------------------------------------------------------

-- The account's own recovery contact on one channel ('email' or 'phone'), as the identity provider holds it, only
-- when it is verified and settled (AUTHENTICATOR_RECOVERY_CONTACT_SETTLED, 30 days):
-- - the email: confirmed more than 30 days ago (auth.users.email_confirmed_at), no change pending (email_change empty)
--   and none requested in the last 30 days (email_change_sent_at, which the identity provider keeps after a change is
--   confirmed), and exactly one email identity (auth.identities, provider 'email') naming the same address, created
--   and last updated more than 30 days ago (the identity provider rewrites that identity when the address changes,
--   including a change made through its administration interface, which sets no email_change_sent_at). This is
--   deliberately conservative: if the identity provider also refreshes the identity's updated_at at sign-in, a
--   recently signed-in account's email is not offered and the official bar-listed email is used instead;
-- - the phone: confirmed more than 30 days ago with no change pending or requested in the last 30 days.
-- Null otherwise, and whenever the identity provider's relations cannot be read (fails closed).
create function public.account_recovery_contact(p_auth_user_id uuid, p_channel text)
returns text
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  -- AUTHENTICATOR_RECOVERY_CONTACT_SETTLED (engineering default).
  c_settled constant interval := interval '30 days';
  v_address text;
  v_identities integer;
  v_settled integer;
begin
  if p_auth_user_id is null or p_channel is null then
    return null;
  end if;
  if p_channel = 'email' then
    execute
      'select u.email from auth.users as u
       where u.id = $1
         and u.email is not null
         and u.email_confirmed_at is not null
         and u.email_confirmed_at < clock_timestamp() - $2
         and coalesce(u.email_change, '''') = ''''
         and (u.email_change_sent_at is null or u.email_change_sent_at < clock_timestamp() - $2)'
      into v_address
      using p_auth_user_id, c_settled;
    if v_address is null then
      return null;
    end if;
    execute
      'select count(*)::integer,
              count(*) filter (
                where lower(i.identity_data ->> ''email'') = lower($2)
                  and i.created_at < clock_timestamp() - $3
                  and i.updated_at < clock_timestamp() - $3
              )::integer
       from auth.identities as i
       where i.user_id = $1
         and i.provider = ''email'''
      into v_identities, v_settled
      using p_auth_user_id, v_address, c_settled;
    if v_identities is distinct from 1 or v_settled is distinct from 1 then
      return null;
    end if;
  elsif p_channel = 'phone' then
    execute
      'select u.phone from auth.users as u
       where u.id = $1
         and coalesce(u.phone, '''') <> ''''
         and u.phone_confirmed_at is not null
         and u.phone_confirmed_at < clock_timestamp() - $2
         and coalesce(u.phone_change, '''') = ''''
         and (u.phone_change_sent_at is null or u.phone_change_sent_at < clock_timestamp() - $2)'
      into v_address
      using p_auth_user_id, c_settled;
  else
    return null;
  end if;
  if v_address is null or char_length(v_address) < 3 or char_length(v_address) > 320 then
    return null;
  end if;
  return v_address;
exception
  when others then
    return null;
end;
$function$;

-- Whether the request's session meets the account's authenticator recovery: true with no subject or no reset. With a
-- reset, the token must have been issued at or after the latest reset (session_predates_authenticator_reset), and:
-- - while the latest reset's replacement grant is not redeemed (pending, expired or superseded, or a reset without a
--   grant, which only a reset recorded before this migration could be and which no persistent environment holds),
--   no session counts: a new authorized recovery is needed;
-- - once it is redeemed, the session's own factor (auth.sessions.factor_id of the JWT session_id) must be verified
--   and be either the approved factor or one created after the redemption (an authenticator the attorney later adds
--   or rotates to, which the identity provider lets only a verified session add while a verified factor exists): the
--   same trust as an account that was never reset. A factor that predates the redemption never counts (redemption
--   removed every other factor).
-- Anything unreadable is false.
create function public.session_meets_authenticator_recovery()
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
  v_reset uuid;
  v_approved uuid;
  v_redeemed timestamptz;
  v_session uuid;
  v_factor uuid;
  v_verified boolean;
begin
  v_raw := nullif(current_setting('request.jwt.claims', true), '');
  if v_raw is null then
    return true;
  end if;
  begin
    v_claims := v_raw::jsonb;
  exception
    when others then
      return true;
  end;
  if jsonb_typeof(v_claims) is distinct from 'object'
     or jsonb_typeof(v_claims -> 'sub') is distinct from 'string' then
    return true;
  end if;
  begin
    v_sub := (v_claims ->> 'sub')::uuid;
  exception
    when others then
      return true;
  end;
  select r.id into v_reset
  from public.users as u
  join public.authenticator_resets as r on r.attorney_user_id = u.id
  where u.auth_user_id = v_sub
  order by r.created_at desc, r.id desc
  limit 1;
  if v_reset is null then
    return true;
  end if;
  if public.session_predates_authenticator_reset() is not false then
    return false;
  end if;
  select g.approved_factor_id, g.consumed_at into v_approved, v_redeemed
  from public.authenticator_replacement_grants as g
  where g.reset_id = v_reset
    and g.consumed_at is not null;
  if v_approved is null
     or v_redeemed is null
     or jsonb_typeof(v_claims -> 'session_id') is distinct from 'string' then
    return false;
  end if;
  begin
    v_session := (v_claims ->> 'session_id')::uuid;
    execute 'select s.factor_id from auth.sessions as s where s.id = $1 and s.user_id = $2'
      into v_factor
      using v_session, v_sub;
    if v_factor is null then
      return false;
    end if;
    execute 'select exists (select 1 from auth.mfa_factors as f where f.id = $1 and f.user_id = $2 and f.status::text = ''verified'' and (f.id = $3 or f.created_at > $4))'
      into v_verified
      using v_factor, v_sub, v_approved, v_redeemed;
  exception
    when others then
      return false;
  end;
  return v_verified is true;
end;
$function$;

-- current_session_aal2 (latest: 20261217010000).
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
  -- DEV-001 release 6 pass 18g (decision #55): after a reset, only once its replacement link is redeemed, and only a
  -- session issued after the reset and verified with the approved factor or a factor created after the redemption.
  return public.session_meets_authenticator_recovery() is true;
end;
$function$;

-- account_session_reset_cutoff_met (latest: 20261217010000).
create or replace function public.account_session_reset_cutoff_met()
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
  -- DEV-001 release 6 pass 18g (decision #55): and the reset's recovery (session_meets_authenticator_recovery).
  return public.session_meets_authenticator_recovery() is true;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The phone check (decision #54).
-- ---------------------------------------------------------------------------

create function public.staff_record_authenticator_phone_check(
  p_attorney_id uuid,
  p_source_type text,
  p_bar_record_reference text,
  p_phone text,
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
  -- AUTHENTICATOR_RECOVERY_CHECK_FRESHNESS (engineering default).
  c_freshness constant interval := interval '24 hours';
  v_staff uuid;
  v_profile public.attorney_profiles;
  v_user public.users;
  v_contact text;
  v_source text;
  v_id uuid;
begin
  if p_attorney_id is null
     or p_source_type is null
     or p_source_type not in ('bar_record', 'account_verified_phone')
     or (p_source_type = 'bar_record'
         and (p_bar_record_reference is null
              or not public.professional_text_within(p_bar_record_reference, 500)
              or p_phone is null
              or p_phone !~ '^\+?[0-9][0-9 ().-]{5,30}[0-9]$'
              or char_length(regexp_replace(p_phone, '[^0-9]', '', 'g')) not between 7 and 15))
     or (p_source_type = 'account_verified_phone'
         and (p_bar_record_reference is not null or p_phone is not null))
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
  if p_source_type = 'account_verified_phone' then
    v_contact := public.account_recovery_contact(v_user.auth_user_id, 'phone');
    if v_contact is null then
      return query select 'account_phone_unavailable'::text, null::uuid;
      return;
    end if;
    v_source := 'Phone number verified on the Rosuno account (confirmed and unchanged for 30 days)';
  else
    v_contact := btrim(p_phone);
    v_source := p_bar_record_reference;
  end if;
  insert into public.authenticator_recovery_checks (
    attorney_id, attorney_user_id, staff_user_id, check_kind, contact_source, contact_used, performed_at, outcome,
    notes, source_type
  ) values (
    v_profile.id, v_user.id, v_staff, 'bar_record_phone_callback', v_source, v_contact, p_performed_at, p_outcome,
    p_notes, p_source_type
  )
  returning id into v_id;
  perform public.configuration_audit(
    v_staff, 'attorney.authenticator_recovery_check', 'attorney_profile', v_profile.id,
    null,
    jsonb_build_object(
      'check_id', v_id, 'check_kind', 'bar_record_phone_callback', 'source_type', p_source_type,
      'outcome', p_outcome, 'performed_at', p_performed_at
    ),
    null
  );
  return query select 'created'::text, v_id;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The email code (decision #54).
-- ---------------------------------------------------------------------------

create function public.staff_begin_authenticator_email_check(
  p_attorney_id uuid,
  p_destination_kind text,
  p_bar_email text,
  p_bar_record_reference text
)
returns table (outcome text, challenge_id uuid)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  -- AUTHENTICATOR_EMAIL_CHALLENGES_PER_HOUR (engineering default): no more codes are started for one attorney.
  c_per_hour constant integer := 5;
  v_staff uuid;
  v_profile public.attorney_profiles;
  v_user public.users;
  v_address text;
  v_id uuid;
begin
  if p_attorney_id is null
     or p_destination_kind is null
     or p_destination_kind not in ('account_email', 'bar_record_email')
     or (p_destination_kind = 'account_email'
         and (p_bar_email is not null or p_bar_record_reference is not null))
     or (p_destination_kind = 'bar_record_email'
         and (p_bar_email is null
              or char_length(p_bar_email) not between 3 and 320
              or p_bar_email !~ '^[A-Za-z0-9.!#$%&''*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$'
              or p_bar_record_reference is null
              or not public.professional_text_within(p_bar_record_reference, 500))) then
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
  -- The account's row is held until the end, so two challenges never interleave.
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
  if (
    select count(*) from public.authenticator_email_challenges as c
    where c.attorney_user_id = v_user.id
      and c.created_at > clock_timestamp() - interval '1 hour'
  ) >= c_per_hour then
    return query select 'rate_limited'::text, null::uuid;
    return;
  end if;
  if p_destination_kind = 'account_email' then
    v_address := public.account_recovery_contact(v_user.auth_user_id, 'email');
    if v_address is null then
      return query select 'account_email_unavailable'::text, null::uuid;
      return;
    end if;
  else
    v_address := btrim(p_bar_email);
  end if;
  -- One open challenge per attorney: every earlier unverified one is voided.
  update public.authenticator_email_challenges as c
  set voided_at = clock_timestamp()
  where c.attorney_user_id = v_user.id
    and c.verified_at is null
    and c.voided_at is null;
  insert into public.authenticator_email_challenges (
    attorney_id, attorney_user_id, staff_user_id, destination_kind, destination_address, source_reference
  ) values (
    v_profile.id, v_user.id, v_staff, p_destination_kind, v_address,
    case when p_destination_kind = 'bar_record_email' then p_bar_record_reference end
  )
  returning id into v_id;
  perform public.configuration_audit(
    v_staff, 'attorney.authenticator_email_code_started', 'attorney_profile', v_profile.id,
    null,
    jsonb_build_object('challenge_id', v_id, 'destination_kind', p_destination_kind),
    null
  );
  return query select 'created'::text, v_id;
end;
$function$;

create function public.authenticator_email_challenge_arm(p_challenge_id uuid, p_code_hash text)
returns table (outcome text, destination text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  -- AUTHENTICATOR_EMAIL_CODE_LIFETIME (engineering default).
  c_lifetime constant interval := interval '15 minutes';
  v_challenge public.authenticator_email_challenges;
  v_auth uuid;
  v_now text;
  v_expires timestamptz;
begin
  if p_challenge_id is null or p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    return query select 'invalid'::text, null::text;
    return;
  end if;
  select c.* into v_challenge
  from public.authenticator_email_challenges as c
  where c.id = p_challenge_id
  for update;
  if not found then
    return query select 'not_found'::text, null::text;
    return;
  end if;
  -- Armed once, only right after it was started.
  if v_challenge.armed_at is not null
     or v_challenge.voided_at is not null
     or v_challenge.verified_at is not null
     or v_challenge.created_at < clock_timestamp() - interval '10 minutes' then
    return query select 'not_armable'::text, null::text;
    return;
  end if;
  if v_challenge.destination_kind = 'account_email' then
    select u.auth_user_id into v_auth from public.users as u where u.id = v_challenge.attorney_user_id;
    v_now := public.account_recovery_contact(v_auth, 'email');
    if v_now is null or lower(v_now) <> lower(v_challenge.destination_address) then
      update public.authenticator_email_challenges as c
      set voided_at = clock_timestamp()
      where c.id = v_challenge.id;
      return query select 'contact_changed'::text, null::text;
      return;
    end if;
  end if;
  v_expires := clock_timestamp() + c_lifetime;
  update public.authenticator_email_challenges as c
  set code_hash = p_code_hash, armed_at = clock_timestamp(), expires_at = v_expires
  where c.id = v_challenge.id;
  perform public.configuration_audit(
    v_challenge.staff_user_id, 'attorney.authenticator_email_code_issued', 'attorney_profile', v_challenge.attorney_id,
    null,
    jsonb_build_object(
      'challenge_id', v_challenge.id, 'destination_kind', v_challenge.destination_kind, 'expires_at', v_expires
    ),
    null
  );
  return query select 'armed'::text, v_challenge.destination_address;
end;
$function$;

create function public.staff_verify_authenticator_email_code(p_challenge_id uuid, p_code text)
returns table (outcome text, check_id uuid)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  -- AUTHENTICATOR_EMAIL_CODE_ATTEMPTS (engineering default).
  c_attempts constant integer := 5;
  v_staff uuid;
  v_challenge public.authenticator_email_challenges;
  v_attorney_user uuid;
  v_user public.users;
  v_now text;
  v_source text;
  v_id uuid;
begin
  if p_challenge_id is null or p_code is null or p_code !~ '^[0-9]{8}$' then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  v_staff := public.lock_current_capability_staff('reset_attorney_authenticator', null);
  if v_staff is null then
    return query select 'denied'::text, null::uuid;
    return;
  end if;
  -- The account's row is locked before the challenge, the order staff_begin_authenticator_email_check and the reset
  -- take, so no two recovery commands wait on each other in opposite orders (a challenge's account never changes).
  select c.attorney_user_id into v_attorney_user
  from public.authenticator_email_challenges as c
  where c.id = p_challenge_id;
  if not found then
    return query select 'not_found'::text, null::uuid;
    return;
  end if;
  select u.* into v_user
  from public.users as u
  where u.id = v_attorney_user
  for update;
  select c.* into v_challenge
  from public.authenticator_email_challenges as c
  where c.id = p_challenge_id
    and c.attorney_user_id = v_attorney_user
  for update;
  if not found or v_user.id is null then
    return query select 'not_found'::text, null::uuid;
    return;
  end if;
  if v_user.id = v_staff then
    return query select 'self_not_permitted'::text, null::uuid;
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
  if v_challenge.verified_at is not null then
    return query select 'code_already_used'::text, null::uuid;
    return;
  end if;
  if v_challenge.voided_at is not null then
    return query select 'code_void'::text, null::uuid;
    return;
  end if;
  if v_challenge.armed_at is null then
    return query select 'code_not_sent'::text, null::uuid;
    return;
  end if;
  if v_challenge.expires_at <= clock_timestamp() then
    update public.authenticator_email_challenges as c
    set voided_at = clock_timestamp()
    where c.id = v_challenge.id;
    perform public.configuration_audit(
      v_staff, 'attorney.authenticator_email_code_expired', 'attorney_profile', v_challenge.attorney_id,
      null, jsonb_build_object('challenge_id', v_challenge.id), null
    );
    return query select 'code_expired'::text, null::uuid;
    return;
  end if;
  if v_challenge.code_hash
     <> encode(sha256(convert_to(v_challenge.id::text || ':' || p_code, 'UTF8')), 'hex') then
    if v_challenge.attempts + 1 >= c_attempts then
      update public.authenticator_email_challenges as c
      set attempts = v_challenge.attempts + 1, voided_at = clock_timestamp()
      where c.id = v_challenge.id;
      -- An exhausted code is a failed email check: a later failure puts the identity in doubt.
      insert into public.authenticator_recovery_checks (
        attorney_id, attorney_user_id, staff_user_id, check_kind, contact_source, contact_used, performed_at,
        outcome, notes, source_type, email_challenge_id
      ) values (
        v_challenge.attorney_id, v_challenge.attorney_user_id, v_staff, 'email_code',
        coalesce(v_challenge.source_reference, 'Rosuno account email address (confirmed and unchanged for 30 days)'),
        v_challenge.destination_address, clock_timestamp(), 'failed',
        'Automated single-use email code: too many wrong codes were entered.',
        v_challenge.destination_kind, v_challenge.id
      )
      returning id into v_id;
      perform public.configuration_audit(
        v_staff, 'attorney.authenticator_recovery_check', 'attorney_profile', v_challenge.attorney_id,
        null,
        jsonb_build_object(
          'check_id', v_id, 'check_kind', 'email_code', 'source_type', v_challenge.destination_kind,
          'outcome', 'failed', 'challenge_id', v_challenge.id, 'attempts', v_challenge.attempts + 1
        ),
        null
      );
      return query select 'too_many_attempts'::text, null::uuid;
      return;
    end if;
    update public.authenticator_email_challenges as c
    set attempts = v_challenge.attempts + 1
    where c.id = v_challenge.id;
    perform public.configuration_audit(
      v_staff, 'attorney.authenticator_email_code_rejected', 'attorney_profile', v_challenge.attorney_id,
      null, jsonb_build_object('challenge_id', v_challenge.id, 'attempts', v_challenge.attempts + 1), null
    );
    return query select 'wrong_code'::text, null::uuid;
    return;
  end if;
  if v_challenge.destination_kind = 'account_email' then
    v_now := public.account_recovery_contact(v_user.auth_user_id, 'email');
    if v_now is null or lower(v_now) <> lower(v_challenge.destination_address) then
      update public.authenticator_email_challenges as c
      set voided_at = clock_timestamp()
      where c.id = v_challenge.id;
      return query select 'contact_changed'::text, null::uuid;
      return;
    end if;
  end if;
  update public.authenticator_email_challenges as c
  set verified_at = clock_timestamp()
  where c.id = v_challenge.id;
  v_source := coalesce(
    v_challenge.source_reference, 'Rosuno account email address (confirmed and unchanged for 30 days)'
  );
  insert into public.authenticator_recovery_checks (
    attorney_id, attorney_user_id, staff_user_id, check_kind, contact_source, contact_used, performed_at,
    outcome, notes, source_type, email_challenge_id
  ) values (
    v_challenge.attorney_id, v_challenge.attorney_user_id, v_staff, 'email_code', v_source,
    v_challenge.destination_address, clock_timestamp(), 'succeeded',
    'Automated single-use email code sent by Rosuno and entered correctly.',
    v_challenge.destination_kind, v_challenge.id
  )
  returning id into v_id;
  perform public.configuration_audit(
    v_staff, 'attorney.authenticator_recovery_check', 'attorney_profile', v_challenge.attorney_id,
    null,
    jsonb_build_object(
      'check_id', v_id, 'check_kind', 'email_code', 'source_type', v_challenge.destination_kind,
      'outcome', 'succeeded', 'challenge_id', v_challenge.id, 'performed_at', clock_timestamp()
    ),
    null
  );
  return query select 'created'::text, v_id;
end;
$function$;

-- staff_record_authenticator_recovery_check (latest: 20261218010000): closed.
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
  v_staff uuid;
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
  -- DEV-001 release 6 pass 18g (decision #54): a phone call-back is recorded with its source type
  -- (staff_record_authenticator_phone_check) and the email check is the automated code; nothing is recorded here.
  return query select 'superseded'::text, null::uuid;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The reset (decisions #54 and #55).
-- ---------------------------------------------------------------------------

-- staff_reset_attorney_authenticator_checked (latest: 20261218010000).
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
  -- AUTHENTICATOR_RECOVERY_CHECK_FRESHNESS (engineering default).
  c_freshness constant interval := interval '24 hours';
  -- AUTHENTICATOR_REPLACEMENT_LIFETIME (engineering default; decision #55: 72 hours).
  c_replacement constant interval := interval '72 hours';
  v_last_reset timestamptz;
  v_previous uuid;
  v_unredeemed boolean := false;
  v_staff uuid;
  v_profile public.attorney_profiles;
  v_user public.users;
  v_phone public.authenticator_recovery_checks;
  v_email public.authenticator_recovery_checks;
  v_factors integer;
  v_sessions integer := 0;
  v_id uuid;
  v_expires timestamptz;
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
  -- DEV-001 release 6 pass 18g (decision #54): a phone call-back recorded with its source type, and the automated
  -- email code.
  select c.* into v_phone
  from public.authenticator_recovery_checks as c
  where c.id = p_phone_check_id
    and c.attorney_id = v_profile.id
    and c.attorney_user_id = v_user.id
    and c.check_kind = 'bar_record_phone_callback'
    and c.source_type is not null;
  select c.* into v_email
  from public.authenticator_recovery_checks as c
  where c.id = p_email_check_id
    and c.attorney_id = v_profile.id
    and c.attorney_user_id = v_user.id
    and c.check_kind = 'email_code';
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
  select r.id, r.created_at into v_previous, v_last_reset
  from public.authenticator_resets as r
  where r.attorney_user_id = v_user.id
  order by r.created_at desc, r.id desc
  limit 1;
  if v_phone.performed_at < clock_timestamp() - c_freshness
     or v_phone.created_at < clock_timestamp() - c_freshness
     or v_email.performed_at < clock_timestamp() - c_freshness
     or v_email.created_at < clock_timestamp() - c_freshness
     or (v_last_reset is not null
         and (v_phone.created_at <= v_last_reset or v_email.created_at <= v_last_reset)) then
    return query select 'check_stale'::text, null::uuid;
    return;
  end if;
  -- DEV-001 release 6 pass 18g (decision #55): the latest earlier reset whose replacement was never redeemed (expired,
  -- never sent or never used) may be re-issued, even with no factor left to remove. (Once it is redeemed, an account
  -- left with no factor needs no recovery: an authenticator it sets up afterwards counts as for any account, so the
  -- answer stays nothing_to_reset.)
  if v_previous is not null then
    v_unredeemed := not exists (
      select 1 from public.authenticator_replacement_grants as g
      where g.reset_id = v_previous
        and g.consumed_at is not null
    );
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
    if v_factors = 0 and not v_unredeemed then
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
    verification_notes, policy_reference, reason, factors_removed, sessions_ended, phone_check_id, email_check_id,
    reissues_reset_id
  ) values (
    v_user.id, v_profile.id, v_staff, null, 'Phone call-back and automated single-use email code',
    'Both identity checks succeeded: a call-back to an independently sourced phone number and a single-use code sent to a verified email address (recorded as recovery checks).',
    p_policy_reference, p_reason, v_factors, v_sessions, v_phone.id, v_email.id,
    case when v_unredeemed then v_previous end
  )
  returning id into v_id;
  -- Every earlier unused replacement and every open email challenge end with this reset.
  update public.authenticator_replacement_grants as g
  set superseded_at = clock_timestamp()
  where g.attorney_user_id = v_user.id
    and g.consumed_at is null
    and g.superseded_at is null;
  update public.authenticator_email_challenges as c
  set voided_at = clock_timestamp()
  where c.attorney_user_id = v_user.id
    and c.verified_at is null
    and c.voided_at is null;
  v_expires := clock_timestamp() + c_replacement;
  insert into public.authenticator_replacement_grants (reset_id, attorney_user_id, destination_address, expires_at)
  values (v_id, v_user.id, v_email.contact_used, v_expires);
  perform public.configuration_audit(
    v_staff, 'attorney.authenticator_reset', 'attorney_profile', v_profile.id,
    jsonb_build_object('factors', v_factors, 'enrolment_recorded', v_user.mfa_enrolled_at is not null),
    jsonb_build_object(
      'reset_id', v_id, 'factors', 0, 'sessions_ended', v_sessions,
      'verification_method', 'phone_callback:' || v_phone.source_type || '+email_code:' || v_email.source_type,
      'phone_check_id', v_phone.id, 'email_check_id', v_email.id,
      'policy_reference', p_policy_reference,
      'enrolment_recorded', v_user.mfa_enrolled_at is not null,
      'replacement_expires_at', v_expires,
      'reissues_reset_id', case when v_unredeemed then v_previous end
    ),
    null
  );
  return query select 'created'::text, v_id;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The replacement link (decision #55).
-- ---------------------------------------------------------------------------

create function public.authenticator_replacement_grant_arm(p_reset_id uuid, p_token_hash text)
returns table (outcome text, destination text, expires_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_grant public.authenticator_replacement_grants;
  v_reset public.authenticator_resets;
begin
  if p_reset_id is null or p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    return query select 'invalid'::text, null::text, null::timestamptz;
    return;
  end if;
  select g.* into v_grant
  from public.authenticator_replacement_grants as g
  where g.reset_id = p_reset_id
  for update;
  if not found then
    return query select 'not_found'::text, null::text, null::timestamptz;
    return;
  end if;
  select r.* into v_reset from public.authenticator_resets as r where r.id = v_grant.reset_id;
  -- Armed once, right after its reset; never re-sent (a new recovery is needed).
  if v_grant.armed_at is not null
     or v_grant.consumed_at is not null
     or v_grant.superseded_at is not null
     or v_grant.expires_at <= clock_timestamp()
     or v_reset.created_at < clock_timestamp() - interval '15 minutes' then
    return query select 'not_armable'::text, null::text, null::timestamptz;
    return;
  end if;
  update public.authenticator_replacement_grants as g
  set token_hash = p_token_hash, armed_at = clock_timestamp()
  where g.id = v_grant.id;
  perform public.configuration_audit(
    v_reset.staff_user_id, 'attorney.authenticator_replacement_link_issued', 'attorney_profile', v_reset.attorney_id,
    null,
    jsonb_build_object('reset_id', v_reset.id, 'grant_id', v_grant.id, 'expires_at', v_grant.expires_at),
    null
  );
  return query select 'armed'::text, v_grant.destination_address, v_grant.expires_at;
end;
$function$;

create function public.account_replacement_enrolment_status(p_token text)
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_user uuid;
  v_grant public.authenticator_replacement_grants;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' then
    return 'not_found';
  end if;
  select u.id into v_user
  from public.users as u
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active';
  if v_user is null then
    return 'not_found';
  end if;
  select g.* into v_grant
  from public.authenticator_replacement_grants as g
  where g.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
    and g.attorney_user_id = v_user;
  if not found then
    return 'not_found';
  end if;
  if v_grant.consumed_at is not null then
    return 'used';
  end if;
  if v_grant.superseded_at is not null then
    return 'superseded';
  end if;
  if v_grant.expires_at <= clock_timestamp() then
    return 'expired';
  end if;
  return 'ready';
end;
$function$;

create function public.account_replacement_enrolment_begin(p_token text)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_auth uuid := auth.uid();
  v_user uuid;
  v_grant public.authenticator_replacement_grants;
  v_removed integer := 0;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' or v_auth is null then
    return 'not_found';
  end if;
  select u.id into v_user
  from public.users as u
  where u.auth_user_id = v_auth
    and u.account_state = 'active'
  for update;
  if v_user is null then
    return 'not_found';
  end if;
  select g.* into v_grant
  from public.authenticator_replacement_grants as g
  where g.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
    and g.attorney_user_id = v_user
  for update;
  if not found then
    return 'not_found';
  end if;
  if v_grant.consumed_at is not null then
    return 'used';
  end if;
  if v_grant.superseded_at is not null then
    return 'superseded';
  end if;
  if v_grant.expires_at <= clock_timestamp() then
    return 'expired';
  end if;
  -- Every factor the account holds now was enrolled after the reset outside a redeemed link: none is kept.
  begin
    execute 'delete from auth.mfa_factors where user_id = $1' using v_auth;
    get diagnostics v_removed = row_count;
  exception
    when others then
      return 'provider_unavailable';
  end;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references, jurisdiction_id, occurred_at
  ) values (
    v_user, 'attorney', 'account.authenticator_replacement_started', 'user', v_user,
    null, jsonb_build_object('grant_id', v_grant.id, 'factors_removed', v_removed),
    null, null, null, clock_timestamp()
  );
  return 'ready';
end;
$function$;

create function public.account_redeem_replacement_enrolment(p_token text)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_auth uuid := auth.uid();
  v_raw text;
  v_claims jsonb;
  v_user uuid;
  v_grant public.authenticator_replacement_grants;
  v_session uuid;
  v_factor uuid;
  v_eligible boolean := false;
  v_removed integer := 0;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' or v_auth is null then
    return 'not_found';
  end if;
  select u.id into v_user
  from public.users as u
  where u.auth_user_id = v_auth
    and u.account_state = 'active'
  for update;
  if v_user is null then
    return 'not_found';
  end if;
  select g.* into v_grant
  from public.authenticator_replacement_grants as g
  where g.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
    and g.attorney_user_id = v_user
  for update;
  if not found then
    return 'not_found';
  end if;
  if v_grant.consumed_at is not null then
    return 'used';
  end if;
  if v_grant.superseded_at is not null then
    return 'superseded';
  end if;
  if v_grant.expires_at <= clock_timestamp() then
    return 'expired';
  end if;
  -- The request's own session must be verified (aal2), issued after the reset, with a new verified authenticator
  -- created after the reset: the factor that verified it is the one approved.
  begin
    v_claims := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  exception
    when others then
      v_claims := null;
  end;
  if v_claims is null
     or jsonb_typeof(v_claims) is distinct from 'object'
     or (v_claims ->> 'aal') is distinct from 'aal2'
     or jsonb_typeof(v_claims -> 'session_id') is distinct from 'string'
     or public.session_predates_authenticator_reset() is not false then
    return 'factor_required';
  end if;
  begin
    v_session := (v_claims ->> 'session_id')::uuid;
    execute 'select s.factor_id from auth.sessions as s where s.id = $1 and s.user_id = $2'
      into v_factor
      using v_session, v_auth;
    if v_factor is not null then
      execute 'select exists (select 1 from auth.mfa_factors as f where f.id = $1 and f.user_id = $2 and f.status::text = ''verified'' and f.factor_type::text = ''totp'' and f.created_at >= $3)'
        into v_eligible
        using v_factor, v_auth, v_grant.created_at;
    end if;
  exception
    when others then
      return 'factor_required';
  end;
  if v_factor is null or v_eligible is not true then
    return 'factor_required';
  end if;
  update public.authenticator_replacement_grants as g
  set approved_factor_id = v_factor, consumed_at = clock_timestamp()
  where g.id = v_grant.id;
  begin
    execute 'delete from auth.mfa_factors where user_id = $1 and id <> $2' using v_auth, v_factor;
    get diagnostics v_removed = row_count;
  exception
    when others then
      raise exception 'the other authenticators could not be removed' using errcode = '55000';
  end;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references, jurisdiction_id, occurred_at
  ) values (
    v_user, 'attorney', 'account.authenticator_replacement_completed', 'user', v_user,
    null,
    jsonb_build_object('grant_id', v_grant.id, 'reset_id', v_grant.reset_id, 'other_factors_removed', v_removed),
    null, null, null, clock_timestamp()
  );
  return 'redeemed';
end;
$function$;

create function public.account_authenticator_replacement()
returns table (reset_at timestamptz, link_state text, link_expires_at timestamptz)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select r.created_at,
         case
           when g.id is null or g.superseded_at is not null then 'missing'
           when g.armed_at is null then 'not_sent'
           when g.expires_at <= clock_timestamp() then 'expired'
           else 'sent'
         end,
         g.expires_at
  from public.users as u
  join lateral (
    select x.* from public.authenticator_resets as x
    where x.attorney_user_id = u.id
    order by x.created_at desc, x.id desc
    limit 1
  ) as r on true
  left join public.authenticator_replacement_grants as g on g.reset_id = r.id
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active'
    and (g.id is null or g.consumed_at is null);
$function$;

-- account_authenticator_reset_notice (latest: 20261216030000).
create or replace function public.account_authenticator_reset_notice()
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
    -- DEV-001 release 6 pass 18g (decision #55): while the latest reset's replacement is not redeemed.
    and not exists (
      select 1 from public.authenticator_replacement_grants as g
      where g.reset_id = r.id
        and g.consumed_at is not null
    )
    and r.created_at = (
      select max(x.created_at) from public.authenticator_resets as x where x.attorney_user_id = u.id
    )
  order by r.created_at desc, r.id
  limit 1;
$function$;

-- staff_attorney_authenticator (latest: 20261217010000).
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
    -- DEV-001 release 6 pass 18g (decision #54): each check's source type.
    'checks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'check_id', c.id, 'kind', c.check_kind, 'outcome', c.outcome, 'performed_at', c.performed_at,
        'recorded_at', c.created_at, 'source', c.contact_source, 'contact', c.contact_used,
        'source_type', c.source_type,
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
    'alternative_available', false,
    -- DEV-001 release 6 pass 18g (decisions #54 and #55): the settled recovery contacts on the account, the open email
    -- code and the latest replacement enrolment.
    'account_email', public.account_recovery_contact(v_user.auth_user_id, 'email'),
    'account_phone', public.account_recovery_contact(v_user.auth_user_id, 'phone'),
    'email_challenge', (
      select jsonb_build_object(
        'challenge_id', c.id, 'destination_kind', c.destination_kind, 'destination', c.destination_address,
        'sent', c.armed_at is not null, 'expires_at', c.expires_at, 'attempts', c.attempts,
        'by_you', c.staff_user_id = v_me
      )
      from public.authenticator_email_challenges as c
      where c.attorney_user_id = v_user.id
        and c.verified_at is null
        and c.voided_at is null
        and (c.expires_at is null or c.expires_at > clock_timestamp())
      order by c.created_at desc, c.id
      limit 1
    ),
    'replacement', (
      select jsonb_build_object(
        'reset_id', g.reset_id,
        'state', case
          when g.consumed_at is not null then 'completed'
          when g.superseded_at is not null then 'superseded'
          when g.armed_at is null then 'not_sent'
          when g.expires_at <= clock_timestamp() then 'expired'
          else 'sent'
        end,
        'expires_at', g.expires_at,
        'completed_at', g.consumed_at
      )
      from public.authenticator_replacement_grants as g
      where g.attorney_user_id = v_user.id
      order by g.created_at desc, g.id
      limit 1
    )
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.authenticator_email_challenges_guard() from public, anon, authenticated, service_role;
revoke all on function public.authenticator_replacement_grants_guard() from public, anon, authenticated, service_role;
revoke all on function public.account_recovery_contact(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.session_meets_authenticator_recovery()
  from public, anon, authenticated, service_role;
revoke all on function public.current_session_aal2() from public, anon, authenticated, service_role;
revoke all on function public.account_session_reset_cutoff_met() from public, anon, authenticated, service_role;
grant execute on function public.account_session_reset_cutoff_met() to authenticated;
revoke all on function public.staff_record_authenticator_phone_check(uuid, text, text, text, timestamptz, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_record_authenticator_phone_check(uuid, text, text, text, timestamptz, text, text)
  to authenticated;
revoke all on function public.staff_begin_authenticator_email_check(uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_begin_authenticator_email_check(uuid, text, text, text) to authenticated;
revoke all on function public.authenticator_email_challenge_arm(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.authenticator_email_challenge_arm(uuid, text) to service_role;
revoke all on function public.staff_verify_authenticator_email_code(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_verify_authenticator_email_code(uuid, text) to authenticated;
revoke all on function public.staff_record_authenticator_recovery_check(uuid, text, text, text, timestamptz, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_record_authenticator_recovery_check(uuid, text, text, text, timestamptz, text, text)
  to authenticated;
revoke all on function public.staff_reset_attorney_authenticator_checked(uuid, uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_reset_attorney_authenticator_checked(uuid, uuid, uuid, text, text) to authenticated;
revoke all on function public.authenticator_replacement_grant_arm(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.authenticator_replacement_grant_arm(uuid, text) to service_role;
revoke all on function public.account_replacement_enrolment_status(text) from public, anon, authenticated, service_role;
grant execute on function public.account_replacement_enrolment_status(text) to authenticated;
revoke all on function public.account_replacement_enrolment_begin(text) from public, anon, authenticated, service_role;
grant execute on function public.account_replacement_enrolment_begin(text) to authenticated;
revoke all on function public.account_redeem_replacement_enrolment(text) from public, anon, authenticated, service_role;
grant execute on function public.account_redeem_replacement_enrolment(text) to authenticated;
revoke all on function public.account_authenticator_replacement() from public, anon, authenticated, service_role;
grant execute on function public.account_authenticator_replacement() to authenticated;
revoke all on function public.account_authenticator_reset_notice() from public, anon, authenticated, service_role;
grant execute on function public.account_authenticator_reset_notice() to authenticated;
revoke all on function public.staff_attorney_authenticator(uuid) from public, anon, authenticated, service_role;
grant execute on function public.staff_attorney_authenticator(uuid) to authenticated;

comment on table public.authenticator_email_challenges is
  'DEV-001 release 6 pass 18g (owner decision #54): one automated single-use email code per row, opened by a holder of reset_attorney_authenticator to the attorney''s settled Rosuno account email or the official bar-listed email (with its bar record reference); only the SHA-256 of the code (bound to the row id) is stored, with a 15-minute expiry and at most 5 tries; never deleted; armed, tried, verified or voided once; written and read only through its functions.';
comment on table public.authenticator_replacement_grants is
  'DEV-001 release 6 pass 18g (owner decision #55): the single-use replacement-enrolment grant of one authenticator reset, bound to that reset and that attorney account, emailed as a link to the address the email check proved; only the SHA-256 of the link token is stored; expires 72 hours after the reset; redeemed once with the approved factor, or superseded by a later reset; never deleted; written and read only through its functions.';
comment on column public.authenticator_recovery_checks.source_type is
  'DEV-001 release 6 pass 18g (owner decision #54): where the contact came from: bar_record or account_verified_phone for a phone call-back; account_email or bar_record_email for an email code. Null only for the checks recorded before.';
comment on column public.authenticator_recovery_checks.email_challenge_id is
  'DEV-001 release 6 pass 18g: the email code challenge an email_code check rests on (one check per challenge).';
comment on column public.authenticator_resets.reissues_reset_id is
  'DEV-001 release 6 pass 18g (owner decision #55): the latest earlier reset whose replacement was never redeemed, when this reset re-issues it (then no factor may be left to remove).';
comment on function public.authenticator_email_challenges_guard() is
  'DEV-001 release 6 pass 18g (trigger, every role): an authenticator email challenge is never deleted or truncated, and is only armed, tried, verified or voided, each once.';
comment on function public.authenticator_replacement_grants_guard() is
  'DEV-001 release 6 pass 18g (trigger, every role): a replacement-enrolment grant is never deleted or truncated, and is only armed, redeemed or superseded, each once.';
comment on function public.account_recovery_contact(uuid, text) is
  'DEV-001 release 6 pass 18g (internal): the account''s identity-provider email or phone when verified and settled: confirmed more than 30 days ago with no change pending or requested in the last 30 days, and for the email exactly one email identity naming the same address, created and last updated more than 30 days ago; null otherwise or when unreadable. Executable by no API role.';
comment on function public.session_meets_authenticator_recovery() is
  'DEV-001 release 6 pass 18g (internal; owner decision #55): true with no reset; after a reset only for a token issued after it, never while the latest reset''s replacement link is unredeemed, and once it is redeemed only for a session (auth.sessions.factor_id of the JWT session_id) verified with a verified factor that is the approved one or was created after the redemption. Executable by no API role.';
comment on function public.current_session_aal2() is
  'Internal: true only when the request JWT claims are a JSON object with "aal" exactly "aal2" (Supabase Auth MFA). Missing or malformed claims are false. Executable by no API role. DEV-001 release 6 pass 18d: and false for a token issued before the account''s latest authenticator reset (session_predates_authenticator_reset). DEV-001 release 6 pass 18g: and, after a reset, false until its replacement link is redeemed, then unless the session was verified with the approved factor or a factor created after the redemption (session_meets_authenticator_recovery).';
comment on function public.account_session_reset_cutoff_met() is
  'DEV-001 release 6 pass 18d (authenticated): for the caller''s own active account, whether the request''s session was issued at or after the account''s latest authenticator reset (true with no reset); null with no subject or no active account. Persists nothing. DEV-001 release 6 pass 18g: and, after a reset, whether its replacement link was redeemed and the session was verified with the approved factor or a factor created after the redemption.';
comment on function public.staff_record_authenticator_phone_check(uuid, text, text, text, timestamptz, text, text) is
  'DEV-001 release 6 pass 18g (owner decision #54; reset_attorney_authenticator, global grant, aal2): records one telephone call-back with its source type: bar_record (the number and the bar record reference) or account_verified_phone (the account''s identity-provider phone, verified at least 30 days ago with no recent change; nothing typed); performed within the last 24 hours; audited. Outcomes: created, invalid, denied, check_too_old, not_found, self_not_permitted, staff_not_permitted, account_not_active, account_phone_unavailable.';
comment on function public.staff_begin_authenticator_email_check(uuid, text, text, text) is
  'DEV-001 release 6 pass 18g (owner decision #54; reset_attorney_authenticator, global grant, aal2): opens one email code challenge to the attorney''s settled Rosuno account email (account_email) or to the official bar-listed email with its bar record reference (bar_record_email), voiding any earlier open one; at most 5 per attorney per hour; audited. Outcomes: created, invalid, denied, not_found, self_not_permitted, staff_not_permitted, account_not_active, rate_limited, account_email_unavailable.';
comment on function public.authenticator_email_challenge_arm(uuid, text) is
  'DEV-001 release 6 pass 18g (service_role only: the server): stores the SHA-256 of the code the server generated for a challenge started within the last 10 minutes, with a 15-minute expiry, once, and answers the destination address for the server to send the code to at once; a changed account email voids the challenge; audited (never the code). Outcomes: armed, invalid, not_found, not_armable, contact_changed.';
comment on function public.staff_verify_authenticator_email_code(uuid, text) is
  'DEV-001 release 6 pass 18g (owner decision #54; reset_attorney_authenticator, global grant, aal2): checks the 8-digit code the attorney read back: a correct, unexpired, unused code (at most 5 tries) records a succeeded email_code check; the fifth wrong code voids the challenge and records a failed one; audited (never the code). Outcomes: created, invalid, denied, not_found, self_not_permitted, staff_not_permitted, account_not_active, code_already_used, code_void, code_not_sent, code_expired, wrong_code, too_many_attempts, contact_changed.';
comment on function public.staff_record_authenticator_recovery_check(uuid, text, text, text, timestamptz, text, text) is
  'DEV-001 release 6 pass 18d (owner decision #52). DEV-001 release 6 pass 18g (owner decision #54): closed; after validation and admission it answers superseded (the alternative kind alternative_policy_unavailable) and records nothing. Outcomes: invalid, denied, alternative_policy_unavailable, superseded.';
comment on function public.staff_reset_attorney_authenticator_checked(uuid, uuid, uuid, text, text) is
  'DEV-001 release 6 pass 18d (owner decisions #40 and #52; reset_attorney_authenticator, global grant, aal2): removes every factor and ends every session of an attorney account; never the caller''s own account or any staff account; keeps users.mfa_enrolled_at; audited. Pass 18e: both checks fresh (24 hours) and recorded after the latest reset (check_stale). Pass 18g (owner decisions #54 and #55): names a phone call-back recorded with its source type and an automated email_code check; creates the reset''s 72-hour single-use replacement-enrolment grant to the address the email check proved, supersedes earlier unused grants and voids open email codes; re-issues an unredeemed latest reset even with no factor left. Outcomes: created, invalid, denied, not_found, self_not_permitted, staff_not_permitted, account_not_active, checks_required, check_failed, check_already_used, check_stale, nothing_to_reset, provider_unavailable.';
comment on function public.authenticator_replacement_grant_arm(uuid, text) is
  'DEV-001 release 6 pass 18g (service_role only: the server; owner decision #55): stores the SHA-256 of the link token the server generated for the replacement grant of a reset made within the last 15 minutes, once, and answers the destination address and expiry for the server to send the link to at once; never re-armed; audited (never the token). Outcomes: armed, invalid, not_found, not_armable.';
comment on function public.account_replacement_enrolment_status(text) is
  'DEV-001 release 6 pass 18g (authenticated; owner decision #55): for the caller''s own active account, the state of the replacement link the token names: ready, expired, used, superseded or not_found (any other account''s token is not_found). Persists nothing.';
comment on function public.account_replacement_enrolment_begin(text) is
  'DEV-001 release 6 pass 18g (authenticated, any assurance; owner decision #55): with a ready replacement link of the caller''s own account, removes every factor the account holds (enrolled after the reset outside a redeemed link) so a new authenticator can be enrolled; audited. Outcomes: ready, expired, used, superseded, not_found, provider_unavailable.';
comment on function public.account_redeem_replacement_enrolment(text) is
  'DEV-001 release 6 pass 18g (authenticated, aal2 session; owner decision #55): with a ready replacement link of the caller''s own account, records the factor that verified the request''s own session (a verified TOTP factor created after the reset) as the approved replacement, consumes the link once and removes every other factor; audited. Outcomes: redeemed, expired, used, superseded, not_found, factor_required.';
comment on function public.account_authenticator_replacement() is
  'DEV-001 release 6 pass 18g (authenticated; owner decision #55): for the caller''s own active account, its latest authenticator reset while that reset''s replacement is not redeemed, with the link''s state (sent, expired, not_sent, missing) and expiry; nothing otherwise. Persists nothing.';
comment on function public.account_authenticator_reset_notice() is
  'DEV-001 release 6: for the caller''s own active account, the instant of its latest authenticator reset while it holds no verified factor; null otherwise. Persists nothing. DEV-001 release 6 pass 18g: while the latest reset''s replacement link is not redeemed.';
comment on function public.staff_attorney_authenticator(uuid) is
  'DEV-001 release 6 (reset_attorney_authenticator, global grant, aal2): an attorney account''s two-step sign-in facts for the reset page (verified factor, factor count, recorded enrolment, own or staff account, past resets without notes) as jsonb; null for anyone else. Persists nothing. DEV-001 release 6 pass 18d: and the latest recovery checks (never their notes) and the alternative path''s state (not available); no method list. Pass 18g: each check''s source type, the settled account email and phone, the open email code (never the code) and the latest replacement enrolment.';
