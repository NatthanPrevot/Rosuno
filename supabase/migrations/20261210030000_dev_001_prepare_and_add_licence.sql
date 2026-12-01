-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): preparing
-- the profile before approval, and adding a licence after it (release 5; the owner's directive of 2026-11-30:
-- applicants prepare profile, photo, pricing and availability in a restricted workspace, visible only after approval
-- and activation; approved attorneys declare further licensed jurisdictions; owner decision register row 31 and the
-- directive findings' owner decision 2).
--
-- Replaced forward (signature, volatility, security mode, search_path, lock timeout, owner and privileges kept; each
-- body copied byte-for-byte from its latest definition with only the marked DEV-001 release 5 lines added; the
-- comments of the claim and offer functions are restated below because their stage rule changes):
-- - attorney_save_profile_details (20261106090000): an under-review profile may change its headline and biography;
--   its display name and years of experience must be submitted unchanged (otherwise invalid), and the audit event's
--   reason is presentation_only, as for an approved profile. The applicant and approved rules are unchanged.
-- - attorney_save_license_claim and attorney_save_insurance_claim (20261117020000): an approved profile may add a new
--   claim (a null record and a null version), and may revise one of its own claims that review staff have not checked
--   yet, under exactly the applicant stage's rule for an unreviewed claim (no linked verification evidence and, for a
--   licence, no source-observed status, otherwise locked; the version the caller saw, otherwise conflict; the same
--   field rules, the P1 unique key answering conflict, and the attorney_claim_revised audit event), so a typo in a
--   claim added after approval can be fixed before it is verified. A claim with staff evidence is never revised (a
--   flagged one is corrected only through the applicant-stage corrections of 20261210020000); an under-review,
--   suspended or removed profile is refused as before. A licence added after approval is a claim for review staff to
--   verify (the existing findings, which accept an approved profile's records): it changes no existing claim,
--   membership or listing, and the attorney is listed in its jurisdiction only once the directory's own rule holds
--   there (the jurisdiction open, the licence verified, the eligibility engine eligible; an approved practice area for
--   the practice-area filters). Insurance may be needed for eligibility there, so an approved profile may add an
--   insurance claim in the same way. A new claim, in any stage, answers rate_limited under fixed technical abuse
--   bounds (not policy values; as the offers' 200 current and 200 per 24 hours): at most 60 current claims of its kind
--   per profile (a withdrawn claim is not current) and at most 20 claims of its kind created for the profile in any 24
--   hours (a corrected claim that replaced a flagged one included). Like the practice-area requests' bound
--   (20261203020000), the count is read under the profile's share lock, so saves made at the same instant by the same
--   attorney may each pass it once; nothing else is counted or refused.
-- - attorney_set_consultation_offer, attorney_withdraw_consultation_offer and attorney_consultation_offers
--   (20261122040000) and attorney_consultation_offer_options (20261127140000, with its D7 whole-number reading): the
--   caller's own applicant, under-review or approved profile (before: approved only; the S4 schedule functions
--   already admit an applicant). Nothing becomes public:
--   public_attorney_offers, the directory and pricing for a Request read offers only for a listed attorney (an
--   approved profile the eligibility engine finds eligible), so an offer saved before approval is shown to nobody
--   until the profile is listed. A suspended or removed profile, an aal1 session, a client and anon or service_role
--   are refused as before. attorney_set_instant_intent (Talk Now) is unchanged: it still needs an approved profile.
-- Every other outcome, lock, bound and audit event is unchanged.
--
-- No relation, column, constraint, index, trigger, policy, type, policy type, capability code, seed or default is
-- added or changed, and no other function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies; claims,
-- offers and profile details saved meanwhile stay as recorded.

-- ---------------------------------------------------------------------------
-- The profile details (20261106090000): headline and biography while under review.
-- ---------------------------------------------------------------------------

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
  v_before := public.lock_current_attorney_profile(true);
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

-- ---------------------------------------------------------------------------
-- The claim writes (20261117020000): a new claim after approval.
-- ---------------------------------------------------------------------------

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
  v_profile := public.lock_current_attorney_profile(false);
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
  v_profile := public.lock_current_attorney_profile(false);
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

-- ---------------------------------------------------------------------------
-- The offers (20261122040000; the options read 20261127140000): before approval too; public only once listed.
-- ---------------------------------------------------------------------------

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
  v_profile := public.lock_current_attorney_profile(true);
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
  v_profile := public.lock_current_attorney_profile(true);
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
      and public.current_session_aal2() is true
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
  if public.current_session_aal2() is not true then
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

-- ---------------------------------------------------------------------------
-- Comments of the functions whose stage rule changed.
-- ---------------------------------------------------------------------------

comment on function public.attorney_save_license_claim(uuid, timestamptz, uuid, text, text, date, date) is
  'Caller''s own license claim insert or guarded revision with atomic audit; in the applicant or approved stage, a revision only of a claim review staff have not checked yet (DEV-001 release 5), a new claim within the fixed bounds of 60 current and 20 per 24 hours (rate_limited).';
comment on function public.attorney_save_insurance_claim(uuid, timestamptz, uuid, text, text, text, bigint, bigint, text, date, date) is
  'Caller''s own insurance claim insert or guarded revision with atomic audit; in the applicant or approved stage, a revision only of a claim review staff have not checked yet (DEV-001 release 5), a new claim within the fixed bounds of 60 current and 20 per 24 hours (rate_limited).';
comment on function public.attorney_set_consultation_offer(text, integer, bigint, text) is
  'MVP-001 S6 (PS-A3 section 4; DEV-001 release 5): the caller''s own applicant, under-review or approved Attorney Profile at aal2 sets the price of a permitted modality and duration in an allowed currency: creates the offer, or withdraws the current one for the same pair and currency and creates the new one atomically; audited once; shown to nobody until the profile is listed. Outcomes: created, replaced, unchanged, invalid, denied, options_unavailable, not_permitted, currency_not_allowed, rate_limited, conflict.';
comment on function public.attorney_withdraw_consultation_offer(uuid) is
  'MVP-001 S6 (PS-A3 section 4; DEV-001 release 5): the caller''s own applicant, under-review or approved Attorney Profile at aal2 withdraws one of its current offers; audited once. Outcomes: withdrawn, already_withdrawn, not_found, denied.';
comment on function public.attorney_consultation_offers() is
  'MVP-001 S6 (PS-A3 section 4; DEV-001 release 5): the caller''s own offers (applicant, under-review or approved profile, aal2), current first then the withdrawn history (at most 500), each with whether the platform-scope Fee Policy permits its modality and duration now.';
comment on function public.attorney_consultation_offer_options() is
  'MVP-001 S6 (PS-A3 section 4; DEV-001 release 5): for the caller''s own applicant, under-review or approved profile at aal2: whether the platform-scope Fee Policy is configured, its permitted durations and modalities, and the currencies the attorney may offer in.';
