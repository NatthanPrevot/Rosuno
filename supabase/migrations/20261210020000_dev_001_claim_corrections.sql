-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): corrections
-- after "Request changes" (release 5; the owner's directive of 2026-11-30: staff identify the specific issue and request
-- a correction; the directive findings' owner decision 2).
--
-- Until now a licence or insurance claim was frozen once review staff recorded evidence on it
-- (attorney_save_license_claim and attorney_save_insurance_claim answer locked), so an applicant whose claim staff found
-- not to match could neither withdraw nor correct it. History must stay whole: staff evidence and the claim it was
-- recorded on are never deleted or rewritten. A correction therefore never changes the flagged claim: it records that
-- the applicant withdrew it, optionally together with the corrected claim that replaces it.
--
-- Added:
-- - public.attorney_claim_withdrawals: one immutable row per withdrawn claim (exactly one of license_id and
--   insurance_record_id; the replacement claim of the same kind when one was given; the withdrawal instant). Rows are
--   created only by the two commands below, never updated, deleted or truncated (a guard trigger, for every role). Row
--   security: the claim's own attorney, and staff holding manage_attorney_verification for the claim's jurisdiction
--   (exactly the licences' and insurance records' own read rules); SELECT for authenticated only, nothing for anon or
--   service_role, and no write privilege for any API role.
-- - public.attorney_withdraw_flagged_claim(p_kind, p_record_id, p_expected_updated_at) and
--   public.attorney_replace_flagged_license(...) / public.attorney_replace_flagged_insurance(...) (authenticated only;
--   volatile security definer, the pinned search_path pg_catalog, pg_temp, lock timeout 3s; no actor argument: the
--   caller's own Attorney Profile through lock_current_attorney_profile, which requires an active User at aal2). In
--   order: invalid (malformed arguments; a replacement's fields under exactly the rules of the existing claim writes);
--   denied (no profile, a suspended or removed one, or a record that is not the caller's own); locked (the profile is
--   not in the applicant stage, the claim is already withdrawn, or the claim is not flagged); conflict (the claim's
--   version is not the one the caller saw, or the replacement would duplicate a licence number on record in that
--   jurisdiction, the P1 unique key); applied. A claim is flagged when the latest evidence on it, in the order the
--   eligibility engine reads evidence (retrieval, then creation, then id), records a discrepancy: the claim review
--   staff found not to match. Such a claim can never pass the engine (a discrepancy leaves a licence or insurance
--   record undetermined or failing, and one passing record is what the engine needs), and no evidence can be added to
--   it once withdrawn (below), so a withdrawn claim never makes anyone eligible. A claim without evidence is still
--   corrected through the existing claim writes. The replacement is a new claim row (its own audit event
--   attorney_claim_recorded, the existing triggers on licences included), then the withdrawal row and its audit event
--   attorney_claim_withdrawn (identifiers and the instant only), in one transaction. The application then goes back
--   to review through the existing submission.
--
-- Replaced forward: public.staff_record_verification_finding (20261117020000; signature, volatility, security mode,
-- search_path, lock timeout, owner, privileges and comment kept; the body copied byte-for-byte with only the marked
-- lines added): a licence or insurance claim that was withdrawn answers locked, once the record is locked. Every
-- other outcome, lock and audit event is unchanged.
--
-- Withdrawn claims no longer count outside the eligibility engine either. Replaced forward (signature, language,
-- volatility, security mode, search_path, owner and privileges kept; each body copied byte-for-byte from its latest
-- definition with only the marked DEV-001 release 5 lines added; the comments of the last two restated below):
-- - practice_area_request_submit_check (20261203020000; attorney_submit_practice_area_request and
--   attorney_submit_application): a licence in the jurisdiction means one that was not withdrawn;
-- - attorney_offer_allowed_currencies (20261122040000; the offer commands and the offer options): the jurisdictions of
--   the attorney's licences that were not withdrawn;
-- - attorney_rejoin_detect (20261127110000): neither the applying profile's licence nor the removed profile's licence
--   of a match may be a withdrawn claim, so a declined applicant's withdrawn wrong number never raises a rejoin review
--   against anyone (a review already opened stays as it is).
--
-- No existing relation, column, constraint, index, trigger, policy, type, policy type, capability code, seed or
-- default is changed, and no other function is replaced, dropped or altered; the eligibility engine is unchanged.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the three commands, restore the
-- earlier bodies of the finding and the three functions above and keep the relation as history; no claim, evidence
-- item or audit event is ever removed.

-- ---------------------------------------------------------------------------
-- The relation.
-- ---------------------------------------------------------------------------

create table public.attorney_claim_withdrawals (
  id uuid primary key default gen_random_uuid(),
  attorney_id uuid not null,
  license_id uuid,
  insurance_record_id uuid,
  replacement_license_id uuid,
  replacement_insurance_record_id uuid,
  withdrawn_at timestamptz not null,
  created_at timestamptz not null default statement_timestamp(),
  constraint attorney_claim_withdrawals_attorney_id_fkey
    foreign key (attorney_id)
    references public.attorney_profiles (id)
    on update restrict
    on delete restrict,
  constraint attorney_claim_withdrawals_license_id_fkey
    foreign key (license_id)
    references public.licenses (id)
    on update restrict
    on delete restrict,
  constraint attorney_claim_withdrawals_insurance_record_id_fkey
    foreign key (insurance_record_id)
    references public.insurance_records (id)
    on update restrict
    on delete restrict,
  constraint attorney_claim_withdrawals_replacement_license_id_fkey
    foreign key (replacement_license_id)
    references public.licenses (id)
    on update restrict
    on delete restrict,
  constraint attorney_claim_withdrawals_replacement_insurance_record_id_fkey
    foreign key (replacement_insurance_record_id)
    references public.insurance_records (id)
    on update restrict
    on delete restrict,
  constraint attorney_claim_withdrawals_license_id_key unique (license_id),
  constraint attorney_claim_withdrawals_insurance_record_id_key unique (insurance_record_id),
  constraint attorney_claim_withdrawals_replacement_license_id_key unique (replacement_license_id),
  constraint attorney_claim_withdrawals_replacement_insurance_record_id_key unique (replacement_insurance_record_id),
  constraint attorney_claim_withdrawals_subject_check
    check (num_nonnulls(license_id, insurance_record_id) = 1),
  constraint attorney_claim_withdrawals_replacement_check
    check (
      (replacement_license_id is null or (license_id is not null and replacement_license_id <> license_id))
      and (replacement_insurance_record_id is null
           or (insurance_record_id is not null and replacement_insurance_record_id <> insurance_record_id))
    )
);

create index attorney_claim_withdrawals_attorney_idx
  on public.attorney_claim_withdrawals (attorney_id, withdrawn_at, id);

-- Created once; never updated, deleted or truncated. For every role.
create function public.attorney_claim_withdrawal_integrity()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  if tg_op = 'INSERT' then
    return new;
  end if;
  raise exception 'public.attorney_claim_withdrawals rows are never changed or deleted'
    using errcode = '55000';
end;
$function$;

create trigger attorney_claim_withdrawals_change_guard
before update or delete on public.attorney_claim_withdrawals
for each row
execute function public.attorney_claim_withdrawal_integrity();

create trigger attorney_claim_withdrawals_no_truncate
before truncate on public.attorney_claim_withdrawals
for each statement
execute function public.attorney_claim_withdrawal_integrity();

alter table public.attorney_claim_withdrawals enable row level security;

revoke all on table public.attorney_claim_withdrawals
  from public, anon, authenticated, service_role;
grant select on table public.attorney_claim_withdrawals to authenticated;

-- The claim's own attorney, and verification staff for the claim's jurisdiction (the licences' and insurance
-- records' own read rules, through their own row security).
create policy attorney_claim_withdrawals_select on public.attorney_claim_withdrawals for select to authenticated
using (
  exists (
    select 1 from public.attorney_profiles as a
    join public.users as u on u.id = a.user_id
    where a.id = attorney_claim_withdrawals.attorney_id and u.auth_user_id = (select auth.uid())
  )
  or exists (
    select 1 from public.licenses as l
    where l.id = attorney_claim_withdrawals.license_id
      and public.has_manage_attorney_verification_scope(l.jurisdiction_id, false)
  )
  or exists (
    select 1 from public.insurance_records as i
    where i.id = attorney_claim_withdrawals.insurance_record_id
      and public.has_manage_attorney_verification_scope(i.jurisdiction_id, false)
  )
);

-- ---------------------------------------------------------------------------
-- Internal helpers (no API role).
-- ---------------------------------------------------------------------------

-- Locks one of the attorney's own licence or insurance claims FOR NO KEY UPDATE and answers whether it may be
-- withdrawn now: ok, denied (not the attorney's own, or unknown), locked (already withdrawn, or not flagged: the
-- latest evidence on it, in the engine's evidence order, does not record a discrepancy) or conflict (another
-- version than the one the caller saw). Only a row of the attorney's own is ever locked: the ownership is part of the
-- locking read, as in the claim writes, so another attorney's record id locks nothing and answers denied.
create function public.attorney_flagged_claim_lock(
  p_attorney uuid,
  p_kind text,
  p_record_id uuid,
  p_expected_updated_at timestamptz
)
returns text
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_owner uuid;
  v_jurisdiction uuid;
  v_updated timestamptz;
  v_flagged boolean;
begin
  if p_kind = 'license' then
    select l.attorney_id, l.jurisdiction_id, l.updated_at into v_owner, v_jurisdiction, v_updated
    from public.licenses as l
    where l.id = p_record_id and l.attorney_id = p_attorney
    for no key update;
  elsif p_kind = 'insurance' then
    select i.attorney_id, i.jurisdiction_id, i.updated_at into v_owner, v_jurisdiction, v_updated
    from public.insurance_records as i
    where i.id = p_record_id and i.attorney_id = p_attorney
    for no key update;
  end if;
  if v_owner is null or v_owner is distinct from p_attorney then
    return 'denied';
  end if;
  if exists (
    select 1 from public.attorney_claim_withdrawals as w
    where (p_kind = 'license' and w.license_id = p_record_id)
       or (p_kind = 'insurance' and w.insurance_record_id = p_record_id)
  ) then
    return 'locked';
  end if;
  select e.discrepancy_flag into v_flagged
  from public.verification_evidence_subjects as s
  join public.verification_evidence as e on e.id = s.verification_evidence_id
  where ((p_kind = 'license' and s.license_id = p_record_id)
         or (p_kind = 'insurance' and s.insurance_record_id = p_record_id))
    and e.jurisdiction_id is not distinct from v_jurisdiction
  order by public.eligibility_epoch_ms(e.retrieved_at) desc,
           public.eligibility_epoch_ms(e.created_at) desc,
           e.id::text collate "C" desc
  limit 1;
  if v_flagged is not true then
    return 'locked';
  end if;
  if v_updated is distinct from p_expected_updated_at then
    return 'conflict';
  end if;
  return 'ok';
end;
$function$;

-- Records the withdrawal of a claim locked by attorney_flagged_claim_lock, with its replacement when one was
-- given, and its audit event (identifiers and the instant only).
create function public.attorney_flagged_claim_withdraw(
  p_profile public.attorney_profiles,
  p_kind text,
  p_record_id uuid,
  p_replacement_id uuid
)
returns void
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_time timestamptz := clock_timestamp();
  v_jurisdiction uuid;
  v_id uuid;
begin
  if p_kind = 'license' then
    select l.jurisdiction_id into v_jurisdiction from public.licenses as l where l.id = p_record_id;
  else
    select i.jurisdiction_id into v_jurisdiction from public.insurance_records as i where i.id = p_record_id;
  end if;
  insert into public.attorney_claim_withdrawals (
    attorney_id, license_id, insurance_record_id, replacement_license_id, replacement_insurance_record_id,
    withdrawn_at
  ) values (
    p_profile.id,
    case when p_kind = 'license' then p_record_id end,
    case when p_kind = 'insurance' then p_record_id end,
    case when p_kind = 'license' then p_replacement_id end,
    case when p_kind = 'insurance' then p_replacement_id end,
    v_time
  )
  returning id into v_id;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    p_profile.user_id, 'attorney', 'attorney_claim_withdrawn',
    case when p_kind = 'license' then 'license' else 'insurance_record' end, p_record_id,
    jsonb_build_object('withdrawn', false),
    jsonb_build_object(
      'withdrawn', true,
      'withdrawal_id', v_id,
      'withdrawn_at', v_time,
      'replacement_id', p_replacement_id
    ),
    case when p_replacement_id is null then 'applicant_withdrawal' else 'applicant_correction' end,
    null, v_jurisdiction, v_time
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- The applicant's commands (EXECUTE for authenticated only).
-- ---------------------------------------------------------------------------

create function public.attorney_withdraw_flagged_claim(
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
  v_profile := public.lock_current_attorney_profile(false);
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

create function public.attorney_replace_flagged_license(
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
  v_profile := public.lock_current_attorney_profile(false);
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

create function public.attorney_replace_flagged_insurance(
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
  v_profile := public.lock_current_attorney_profile(false);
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

-- ---------------------------------------------------------------------------
-- The staff finding (20261117020000), replaced forward: a withdrawn claim takes no further evidence.
-- ---------------------------------------------------------------------------

create or replace function public.staff_record_verification_finding(
  p_evidence_id uuid,
  p_subject_kind text,
  p_subject_id uuid,
  p_expected_updated_at timestamptz,
  p_source_type text,
  p_source_uri text,
  p_source_reference text,
  p_retrieved_at timestamptz,
  p_verification_method text,
  p_evidence_summary text,
  p_evidence_digest text,
  p_discrepancy_flag boolean,
  p_observed_status text,
  p_discipline_status text,
  p_resolved_at date
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_attorney uuid;
  v_jurisdiction uuid;
  v_locked_attorney uuid;
  v_locked_jurisdiction uuid;
  v_locked_updated timestamptz;
  v_staff uuid;
  v_target public.attorney_profiles;
  v_time timestamptz;
begin
  if p_evidence_id is not null
     or p_subject_id is null
     or p_expected_updated_at is null
     or p_subject_kind is null
     or p_subject_kind not in (
       'license', 'insurance', 'discipline', 'practice_area_authorisation'
     )
     or not public.verification_evidence_input_valid(
       p_source_type, p_source_uri, p_source_reference, p_retrieved_at,
       p_verification_method, p_evidence_summary, p_evidence_digest,
       p_discrepancy_flag
     )
     or (p_observed_status is not null
         and (p_subject_kind <> 'license'
              or not public.professional_text_within(p_observed_status, 40)))
     or (p_discipline_status is not null
         and (p_subject_kind <> 'discipline'
              or not public.professional_text_within(p_discipline_status, 40)))
     or (p_resolved_at is not null and p_discipline_status is null) then
    return 'invalid';
  end if;
  p_evidence_id := gen_random_uuid();
  select r.record_attorney, r.record_jurisdiction
  into v_attorney, v_jurisdiction
  from public.professional_record_of(p_subject_kind, p_subject_id, 'none') as r;
  if v_attorney is null then
    return 'denied';
  end if;
  v_staff := public.lock_current_verification_staff(v_jurisdiction);
  if v_staff is null then
    return 'denied';
  end if;
  select p.* into v_target
  from public.attorney_profiles as p
  where p.id = v_attorney
  for share;
  if not found or v_target.user_id = v_staff then
    return 'denied';
  end if;
  if v_target.profile_state not in ('under_review', 'approved', 'suspended') then
    return 'locked';
  end if;
  select r.record_attorney, r.record_jurisdiction, r.record_updated_at
  into v_locked_attorney, v_locked_jurisdiction, v_locked_updated
  from public.professional_record_of(
    p_subject_kind, p_subject_id,
    case when p_observed_status is not null or p_discipline_status is not null
      then 'update' else 'share' end
  ) as r;
  if v_locked_attorney is distinct from v_attorney
     or v_locked_jurisdiction is distinct from v_jurisdiction
     or v_locked_updated is distinct from p_expected_updated_at then
    return 'conflict';
  end if;
  -- DEV-001 release 5: a licence or insurance claim the applicant withdrew takes no further evidence.
  if exists (
    select 1 from public.attorney_claim_withdrawals as w
    where (p_subject_kind = 'license' and w.license_id = p_subject_id)
       or (p_subject_kind = 'insurance' and w.insurance_record_id = p_subject_id)
  ) then
    return 'locked';
  end if;
  v_time := clock_timestamp();
  begin
    insert into public.verification_evidence (
      id, jurisdiction_id, source_type, source_uri, source_reference,
      retrieved_at, retrieved_by_user_id, evidence_summary, evidence_digest,
      verification_method, discrepancy_flag
    ) values (
      p_evidence_id, v_jurisdiction, p_source_type, p_source_uri,
      p_source_reference, p_retrieved_at, v_staff, p_evidence_summary,
      p_evidence_digest, p_verification_method, p_discrepancy_flag
    );
    insert into public.verification_evidence_subjects (
      verification_evidence_id, license_id, insurance_record_id,
      discipline_record_id, practice_area_authorisation_id
    ) values (
      p_evidence_id,
      case when p_subject_kind = 'license' then p_subject_id end,
      case when p_subject_kind = 'insurance' then p_subject_id end,
      case when p_subject_kind = 'discipline' then p_subject_id end,
      case when p_subject_kind = 'practice_area_authorisation' then p_subject_id end
    );
    if p_observed_status is not null then
      update public.licenses as l
      set reported_status = p_observed_status
      where l.id = p_subject_id;
    end if;
    if p_discipline_status is not null then
      update public.discipline_records as d
      set status = p_discipline_status,
          resolved_at = coalesce(p_resolved_at, d.resolved_at)
      where d.id = p_subject_id;
    end if;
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
    v_staff, 'staff', 'verification_evidence_recorded',
    'verification_evidence', p_evidence_id,
    null,
    jsonb_build_object(
      'subject_kind', p_subject_kind,
      'subject_id', p_subject_id,
      'discrepancy', p_discrepancy_flag,
      'observed_status', p_observed_status,
      'discipline_status', p_discipline_status
    ),
    null, null, v_jurisdiction, v_time
  );
  return 'applied';
end;
$function$;

-- ---------------------------------------------------------------------------
-- Withdrawn claims outside the engine (20261203020000, 20261122040000, 20261127110000), replaced forward.
-- ---------------------------------------------------------------------------

create or replace function public.practice_area_request_submit_check(p_request public.practice_area_requests)
returns text
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_membership public.practice_area_authorisations;
  v_selected record;
  v_reqs jsonb;
  v_item jsonb;
  v_documents integer;
begin
  if not exists (
    select 1 from public.licenses as l
    where l.attorney_id = p_request.attorney_id and l.jurisdiction_id = p_request.jurisdiction_id
      -- DEV-001 release 5: a licence claim the attorney withdrew is no longer on file.
      and not exists (select 1 from public.attorney_claim_withdrawals as w where w.license_id = l.id)
  ) then
    return 'invalid';
  end if;
  if exists (
    select 1 from public.jurisdictions as j
    where j.id = p_request.jurisdiction_id and j.lifecycle_state = 'waitlist'
  ) then
    return 'locked';
  end if;
  if not exists (
    select 1 from public.practice_areas as a where a.id = p_request.practice_area_id and a.active
  ) then
    return 'invalid';
  end if;
  select z.* into v_membership
  from public.practice_area_authorisations as z
  where z.attorney_id = p_request.attorney_id
    and z.jurisdiction_id = p_request.jurisdiction_id
    and z.practice_area_id = p_request.practice_area_id;
  if p_request.request_kind = 'area' then
    if v_membership.status in ('authorised', 'suspended') then
      return 'conflict';
    end if;
  elsif v_membership.status is distinct from 'authorised' then
    return 'locked';
  end if;
  if exists (
    select 1 from unnest(p_request.subcategory_ids) as x(id)
    where not exists (
      select 1 from public.practice_area_subcategories as c
      where c.id = x.id
        and c.practice_area_id = p_request.practice_area_id
        and c.active
        and (p_request.request_kind = 'area' or c.approval_required)
    )
  ) then
    return 'invalid';
  end if;
  if p_request.request_kind = 'subcategories' and exists (
    select 1 from public.attorney_practice_subcategories as s
    where s.authorisation_id = v_membership.id
      and s.subcategory_id = any (p_request.subcategory_ids)
      and s.state = 'approved'
  ) then
    return 'invalid';
  end if;
  select r.* into v_selected
  from public.practice_area_request_requirements(
    p_request.jurisdiction_id, p_request.practice_area_id, p_request.request_kind
  ) as r;
  if v_selected.outcome is distinct from 'selected' and v_selected.outcome is distinct from 'none' then
    return 'configuration_unavailable';
  end if;
  if v_selected.policy_version_id is distinct from p_request.requirements_policy_version_id
     or v_selected.requirements is distinct from p_request.requirements then
    return 'requirements_changed';
  end if;
  v_reqs := v_selected.requirements;
  select count(*) into v_documents
  from public.practice_area_request_documents as d
  join public.resources as r on r.id = d.resource_id
  where d.request_id = p_request.id
    and r.visibility_state = 'available';
  if v_reqs is null then
    return case when v_documents = 0 then 'ok' else 'incomplete' end;
  end if;
  if (v_reqs ->> 'statement_required')::boolean and p_request.statement is null then
    return 'incomplete';
  end if;
  for v_item in select q.value from jsonb_array_elements(v_reqs -> 'questions') as q loop
    if (v_item ->> 'required')::boolean
       and coalesce(btrim(p_request.answers ->> (v_item ->> 'key')), '') = '' then
      return 'incomplete';
    end if;
  end loop;
  if exists (
    select 1 from jsonb_array_elements(v_reqs -> 'acknowledgments') as a
    where not ((a.value ->> 'key') = any (p_request.acknowledged_keys))
  ) then
    return 'incomplete';
  end if;
  if ((v_reqs #>> '{documents,required}')::boolean and v_documents < 1)
     or v_documents > (v_reqs #>> '{documents,max_count}')::integer then
    return 'incomplete';
  end if;
  return 'ok';
end;
$function$;

create or replace function public.attorney_offer_allowed_currencies(p_attorney uuid, p_as_of timestamptz)
returns text[]
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select coalesce(
    array_agg(distinct f.parameters ->> 'currency_code' order by f.parameters ->> 'currency_code'),
    array[]::text[])
  from (
    select distinct l.jurisdiction_id
    from public.licenses as l
    where l.attorney_id = p_attorney
      -- DEV-001 release 5: a licence claim the attorney withdrew is not counted.
      and not exists (select 1 from public.attorney_claim_withdrawals as w where w.license_id = l.id)
    order by l.jurisdiction_id
    limit 100
  ) as j
  cross join lateral public.pricing_fee_policy(j.jurisdiction_id, p_as_of) as f
  where p_attorney is not null
    and p_as_of is not null
    and f.outcome = 'selected';
$function$;

create or replace function public.attorney_rejoin_detect(p_attorney uuid)
returns uuid
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_state text;
  v_match record;
begin
  select p.profile_state into v_state
  from public.attorney_profiles as p
  where p.id = p_attorney
  for share;
  if not found or v_state = 'removed' then
    return null;
  end if;
  select l.id as license_id, l.jurisdiction_id, r.id as removed_license_id, r.attorney_id as removed_attorney_id
  into v_match
  from public.licenses as l
  join public.licenses as r
    on r.jurisdiction_id = l.jurisdiction_id
   and r.attorney_id <> l.attorney_id
   and public.license_number_normalized(r.license_number) = public.license_number_normalized(l.license_number)
  join public.attorney_profiles as q on q.id = r.attorney_id and q.profile_state = 'removed'
  where l.attorney_id = p_attorney
    and public.license_number_normalized(l.license_number) is not null
    -- DEV-001 release 5: a licence claim withdrawn after review staff flagged it (the applicant's own, or the removed
    -- profile's) matches nothing: it is no longer on file.
    and not exists (select 1 from public.attorney_claim_withdrawals as w where w.license_id = l.id)
    and not exists (select 1 from public.attorney_claim_withdrawals as w where w.license_id = r.id)
    and not exists (
      select 1 from public.reconciliation_exceptions as e
      where e.exception_type = 'rejoin_review'
        and e.source_type = 'attorney_profile'
        and e.source_id = p_attorney
        and e.evidence_reference ->> 'removed_license_id' = r.id::text
    )
  order by l.created_at, l.id, r.created_at, r.id
  limit 1;
  if v_match.license_id is null then
    return null;
  end if;
  return public.decision_open_review(
    'rejoin_review', 'attorney_profile', p_attorney, 'high', v_match.jurisdiction_id,
    jsonb_build_object(
      'attorney_profile_id', p_attorney,
      'license_id', v_match.license_id,
      'removed_attorney_profile_id', v_match.removed_attorney_id,
      'removed_license_id', v_match.removed_license_id
    )
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- Function privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.attorney_claim_withdrawal_integrity()
  from public, anon, authenticated, service_role;
revoke all on function public.attorney_flagged_claim_lock(uuid, text, uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.attorney_flagged_claim_withdraw(public.attorney_profiles, text, uuid, uuid)
  from public, anon, authenticated, service_role;

revoke all on function public.attorney_withdraw_flagged_claim(text, uuid, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.attorney_withdraw_flagged_claim(text, uuid, timestamptz) to authenticated;
revoke all on function public.attorney_replace_flagged_license(uuid, timestamptz, uuid, text, text, date, date)
  from public, anon, authenticated, service_role;
grant execute on function public.attorney_replace_flagged_license(uuid, timestamptz, uuid, text, text, date, date)
  to authenticated;
revoke all on function public.attorney_replace_flagged_insurance(
  uuid, timestamptz, uuid, text, text, text, bigint, bigint, text, date, date
) from public, anon, authenticated, service_role;
grant execute on function public.attorney_replace_flagged_insurance(
  uuid, timestamptz, uuid, text, text, text, bigint, bigint, text, date, date
) to authenticated;

comment on table public.attorney_claim_withdrawals is
  'DEV-001 release 5: one immutable row per licence or insurance claim the applicant withdrew after review staff flagged it, with the corrected claim that replaced it when one was given; the claim and its evidence are kept unchanged.';
comment on function public.attorney_claim_withdrawal_integrity() is
  'DEV-001 release 5 (trigger): attorney_claim_withdrawals rows are created once and never updated, deleted or truncated, for every role. Executable by no API role.';
comment on function public.attorney_flagged_claim_lock(uuid, text, uuid, timestamptz) is
  'DEV-001 release 5 (internal): locks one of the attorney''s own licence or insurance claims FOR NO KEY UPDATE and answers ok, denied, locked (withdrawn, or the latest evidence in the engine''s order records no discrepancy) or conflict (another version). Executable by no API role.';
comment on function public.attorney_flagged_claim_withdraw(public.attorney_profiles, text, uuid, uuid) is
  'DEV-001 release 5 (internal): records a locked claim''s withdrawal with its optional replacement and its attorney_claim_withdrawn audit event. Executable by no API role.';
comment on function public.attorney_withdraw_flagged_claim(text, uuid, timestamptz) is
  'DEV-001 release 5: the caller''s own applicant-stage Attorney Profile at aal2 withdraws one of its own licence or insurance claims that review staff flagged (the latest evidence records a discrepancy), at the version it saw; the claim and its evidence stay unchanged. Outcomes: applied, invalid, denied, locked, conflict.';
comment on function public.attorney_replace_flagged_license(uuid, timestamptz, uuid, text, text, date, date) is
  'DEV-001 release 5: the caller''s own applicant-stage Attorney Profile at aal2 replaces one of its own flagged licence claims with a corrected claim (a new licence row under the claim write''s rules, then the withdrawal of the flagged one), atomically and audited; the flagged claim and its evidence stay unchanged. Outcomes: applied, invalid, denied, locked, conflict.';
comment on function public.attorney_replace_flagged_insurance(
  uuid, timestamptz, uuid, text, text, text, bigint, bigint, text, date, date
) is
  'DEV-001 release 5: the caller''s own applicant-stage Attorney Profile at aal2 replaces one of its own flagged insurance claims with a corrected claim (a new insurance record under the claim write''s rules, then the withdrawal of the flagged one), atomically and audited; the flagged claim and its evidence stay unchanged. Outcomes: applied, invalid, denied, locked, conflict.';
comment on function public.attorney_offer_allowed_currencies(uuid, timestamptz) is
  'MVP-001 S6 (PS-A3 section 4; internal): the currencies of the selected, complete jurisdiction-scope Fee Policies of the jurisdictions where the attorney holds a licence row (DEV-001 release 5: a licence claim the attorney withdrew is not counted).';
comment on function public.attorney_rejoin_detect(uuid) is
  'MVP-001 S11 (internal; MB section 19): opens at most one high rejoin_review compliance item for a profile that is not removed when one of its licences matches (jurisdiction and normalized number) a licence of another, removed profile and that match has no item yet (DEV-001 release 5: neither licence a withdrawn claim); evidence holds the two profile and two licence identifiers only. Locks the profile FOR SHARE first. Executable by no API role.';
