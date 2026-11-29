-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): practice-area
-- approval and expansion, 2 of 3 (pass 5): requests, the staff review, the engine, notifications and reads.
--
-- Rosuno's approval of a practice area in a jurisdiction is the practice_area_authorisations row (the membership);
-- only staff holding manage_attorney_verification in that jurisdiction make it authorised, through
-- staff_review_practice_area or the existing staff_decide_practice_area. No attorney function can produce an
-- authorised, suspended or revoked membership, no API role writes any of these relations directly, and every change
-- writes its event, its audit events and, where the attorney must be told, a Notification in the same transaction.
--
-- Added:
-- - attorney_save_practice_area_request, attorney_submit_practice_area_request, attorney_withdraw_practice_area_request,
--   attorney_set_practice_subcategory, resource_begin_practice_area_document and
--   attorney_detach_practice_area_document (aal2, the caller's own profile; authenticated only);
-- - staff_review_practice_area (manage_attorney_verification in the membership's jurisdiction, aal2; never on the
--   caller's own attorney profile; authenticated only): start review, request information, approve, deny, suspend,
--   reinstate, revoke;
-- - attorney_practice_area_standing, staff_practice_area_queue and staff_practice_area_review (reads; authenticated
--   only);
-- - internal helpers (no API role): practice_area_event, practice_area_audit, practice_area_notify,
--   practice_area_request_submit_check, practice_area_request_apply_submission, practice_area_apply_subcategories,
--   practice_area_deny_subcategories.
--
-- Replaced forward (signature, volatility, security mode, search_path, lock timeout, owner, privileges and comment
-- kept; only the marked lines added):
-- - eligibility_assessment (20261117020000): a suspended membership fails (authorisation_suspended) and a revoked one
--   fails (authorisation_revoked); every other branch unchanged;
-- - attorney_submit_application (20261106090000): the caller's application drafts are checked first (any refusal:
--   invalid, nothing changed) and submitted after the profile changes; with no draft it is exactly as before;
-- - staff_decide_practice_area and attorney_change_practice_area_request (20261106090000): a linked open request is
--   kept in step after the existing audit event; with none linked they are exactly as before;
-- - resource_finalize_upload, resource_abandon_upload, resource_authorize_access and has_resource_metadata_access
--   (20261126040000): the practice_area_document kind (its owner at aal2; verification staff in the request's
--   jurisdiction once it is no longer a draft, never on their own profile); every other rule, the legal-hold refusal
--   and the access audit unchanged;
-- - the notification vocabulary (notifications_type_v2_check -> notifications_type_v3_check, notification_types,
--   notification_recipient_role, notification_link_path; 20261127070000): three attorney notifications,
--     practice_area_information_requested  practice_area_request.information_requested
--     practice_area_request_decided        practice_area_request.decided
--     practice_area_status_changed         practice_area_authorisation.status_changed
--   each sourced from its practice_area_request_events row (so every round is unique) and linked to the attorney's
--   request page or practice areas page.
--
-- The subcategories a membership holds, the requests, events and documents are read by the attorney and by staff in
-- scope through the row policies of 1 of 3. No business value, criterion, question, acknowledgment text or document
-- rule is written here: they are the practice_area_request policy configuration.

-- ---------------------------------------------------------------------------
-- The engine (20261117020000), replaced forward: suspended and revoked memberships fail.
-- ---------------------------------------------------------------------------

create or replace function public.eligibility_assessment(
  p_attorney_id uuid,
  p_jurisdiction_id uuid,
  p_practice_area_id uuid,
  p_as_of timestamptz
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog
as $function$
declare
  v_as_of bigint := public.eligibility_epoch_ms(p_as_of);
  v_today date := (p_as_of at time zone 'UTC')::date;
  v_day constant bigint := 86400000;
  v_user uuid;
  v_profile_state text;
  v_account text;
  v_policy jsonb;
  v_factors jsonb;
  v_records jsonb;
  v_relied text[] := array[]::text[];
  v_outcome text;
  v_reason text;
  v_standing text;
  v_evidence record;
  v_row record;
  v_none jsonb := '[]'::jsonb;
  v_unreadable jsonb;
  v_qualifying text[];
  v_disqualifying text[];
  v_cleared text[];
  v_license_age numeric;
  v_insurance_age numeric;
  v_per numeric;
  v_aggregate numeric;
  v_currency text;
  v_result text;
begin
  v_unreadable := jsonb_build_object(
    'verifiable', true,
    'result', 'undetermined',
    'factor_results', jsonb_build_array(jsonb_build_object(
      'factor', 'account', 'outcome', 'undetermined',
      'reason', 'facts_unreadable', 'records', v_none)),
    'policy_references', v_none,
    'evidence_references', jsonb_build_object(
      'evidence_ids', v_none, 'license_ids', v_none,
      'insurance_record_ids', v_none, 'discipline_record_ids', v_none,
      'practice_area_authorisation_ids', v_none)
  );

  -- The application's bounded reads: 500 rows per record list, per subject
  -- kind and for the evidence set.
  if (select count(*) from public.licenses as l
      where l.attorney_id = p_attorney_id and l.jurisdiction_id = p_jurisdiction_id) > 500
     or (select count(*) from public.insurance_records as i
         where i.attorney_id = p_attorney_id and i.jurisdiction_id = p_jurisdiction_id) > 500
     or (select count(*) from public.discipline_records as d
         where d.attorney_id = p_attorney_id and d.jurisdiction_id = p_jurisdiction_id) > 500
     or (select count(*) from public.practice_area_authorisations as a
         where a.attorney_id = p_attorney_id and a.jurisdiction_id = p_jurisdiction_id) > 500
     or (select count(*) from public.verification_evidence_subjects as s
         join public.licenses as l on l.id = s.license_id
         where l.attorney_id = p_attorney_id and l.jurisdiction_id = p_jurisdiction_id) > 500
     or (select count(*) from public.verification_evidence_subjects as s
         join public.insurance_records as i on i.id = s.insurance_record_id
         where i.attorney_id = p_attorney_id and i.jurisdiction_id = p_jurisdiction_id) > 500
     or (select count(*) from public.verification_evidence_subjects as s
         join public.discipline_records as d on d.id = s.discipline_record_id
         where d.attorney_id = p_attorney_id and d.jurisdiction_id = p_jurisdiction_id) > 500
     or (select count(*) from public.verification_evidence_subjects as s
         join public.practice_area_authorisations as a on a.id = s.practice_area_authorisation_id
         where a.attorney_id = p_attorney_id and a.jurisdiction_id = p_jurisdiction_id) > 500 then
    return jsonb_build_object('verifiable', false);
  end if;
  -- More than 500 linked evidence ids is a refused read in the application,
  -- so its facts are unreadable.
  if (select count(distinct s.verification_evidence_id)
      from public.verification_evidence_subjects as s
      left join public.licenses as l on l.id = s.license_id
      left join public.insurance_records as i on i.id = s.insurance_record_id
      left join public.discipline_records as d on d.id = s.discipline_record_id
      left join public.practice_area_authorisations as a on a.id = s.practice_area_authorisation_id
      where coalesce(l.attorney_id, i.attorney_id, d.attorney_id, a.attorney_id) = p_attorney_id
        and coalesce(l.jurisdiction_id, i.jurisdiction_id, d.jurisdiction_id, a.jurisdiction_id)
            = p_jurisdiction_id) > 500 then
    return v_unreadable;
  end if;

  -- The profile and its User, as the trusted reads return them.
  select p.user_id, p.profile_state into v_user, v_profile_state
  from public.attorney_profiles as p
  where p.id = p_attorney_id;
  if not found then
    return jsonb_build_object('verifiable', false);
  end if;
  select u.account_state into v_account
  from public.users as u
  where u.id = v_user;

  -- The strict readers: one row the application cannot read makes the facts
  -- unreadable.
  if exists (
       select 1 from public.licenses as l
       where l.attorney_id = p_attorney_id and l.jurisdiction_id = p_jurisdiction_id
         and (coalesce(public.eligibility_js_blank(l.license_number), true)
              or (l.reported_status is not null
                  and public.eligibility_js_blank(l.reported_status))))
     or exists (
       select 1 from public.insurance_records as i
       where i.attorney_id = p_attorney_id and i.jurisdiction_id = p_jurisdiction_id
         and ((i.currency_code is not null
               and not (i.currency_code collate "C" ~ '^[A-Z]{3}$'))
              or (i.per_occurrence_limit_minor is not null
                  and (i.per_occurrence_limit_minor < 0
                       or i.per_occurrence_limit_minor > 9007199254740991))
              or (i.aggregate_limit_minor is not null
                  and (i.aggregate_limit_minor < 0
                       or i.aggregate_limit_minor > 9007199254740991))))
     or exists (
       select 1 from public.practice_area_authorisations as a
       where a.attorney_id = p_attorney_id and a.jurisdiction_id = p_jurisdiction_id
         and public.eligibility_js_blank(a.status)) then
    return v_unreadable;
  end if;

  v_policy := public.eligibility_selected_policy(p_jurisdiction_id, p_as_of);
  if v_policy ->> 'status' = 'unverifiable' then
    return jsonb_build_object('verifiable', false);
  end if;

  v_factors := jsonb_build_array(
    case
      when v_account = 'active' then
        jsonb_build_object('factor', 'account', 'outcome', 'pass',
                           'reason', 'account_active', 'records', v_none)
      when v_account in ('pending_verification', 'suspended', 'closed') then
        jsonb_build_object('factor', 'account', 'outcome', 'fail',
                           'reason', 'account_not_active', 'records', v_none)
      else
        jsonb_build_object('factor', 'account', 'outcome', 'undetermined',
                           'reason', 'account_state_unreadable', 'records', v_none)
    end,
    case v_profile_state
      when 'approved' then
        jsonb_build_object('factor', 'profile', 'outcome', 'pass',
                           'reason', 'profile_approved', 'records', v_none)
      when 'suspended' then
        jsonb_build_object('factor', 'profile', 'outcome', 'fail',
                           'reason', 'profile_suspended_or_removed', 'records', v_none)
      when 'removed' then
        jsonb_build_object('factor', 'profile', 'outcome', 'fail',
                           'reason', 'profile_suspended_or_removed', 'records', v_none)
      else
        jsonb_build_object('factor', 'profile', 'outcome', 'fail',
                           'reason', 'profile_not_approved', 'records', v_none)
    end
  );

  if v_policy ->> 'status' <> 'selected' then
    v_factors := v_factors || jsonb_build_array(
      jsonb_build_object('factor', 'policy', 'outcome', 'undetermined',
                         'reason', v_policy ->> 'reason', 'records', v_none),
      jsonb_build_object('factor', 'license', 'outcome', 'undetermined',
                         'reason', 'policy_undetermined', 'records', v_none),
      jsonb_build_object('factor', 'insurance', 'outcome', 'undetermined',
                         'reason', 'policy_undetermined', 'records', v_none),
      jsonb_build_object('factor', 'discipline', 'outcome', 'undetermined',
                         'reason', 'policy_undetermined', 'records', v_none),
      case when p_practice_area_id is null then
        jsonb_build_object('factor', 'practice_area', 'outcome', 'not_applicable',
                           'reason', 'jurisdiction_context', 'records', v_none)
      else
        jsonb_build_object('factor', 'practice_area', 'outcome', 'undetermined',
                           'reason', 'policy_undetermined', 'records', v_none)
      end
    );
  else
    v_qualifying := array(select jsonb_array_elements_text(v_policy -> 'qualifying'));
    v_disqualifying := array(select jsonb_array_elements_text(v_policy -> 'disqualifying'));
    v_cleared := array(select jsonb_array_elements_text(v_policy -> 'cleared'));
    v_license_age := (v_policy ->> 'license_age')::numeric;
    v_insurance_age := (v_policy ->> 'insurance_age')::numeric;
    v_per := (v_policy ->> 'minimum_per_occurrence')::numeric;
    v_aggregate := (v_policy ->> 'minimum_aggregate')::numeric;
    v_currency := v_policy ->> 'currency';
    v_factors := v_factors || jsonb_build_array(jsonb_build_object(
      'factor', 'policy', 'outcome', 'pass', 'reason', 'policy_selected',
      'records', v_none));

    -- License: one passing record suffices.
    v_records := v_none;
    for v_row in
      select l.* from public.licenses as l
      where l.attorney_id = p_attorney_id and l.jurisdiction_id = p_jurisdiction_id
      order by l.id
    loop
      if v_row.effective_until is not null and v_row.effective_until < v_today then
        v_outcome := 'fail'; v_reason := 'license_expired';
      elsif v_row.effective_from is not null and v_row.effective_from > v_today then
        v_outcome := 'fail'; v_reason := 'license_not_yet_effective';
      else
        select e.id, e.retrieved_at, e.discrepancy_flag into v_evidence
        from public.verification_evidence_subjects as s
        join public.verification_evidence as e on e.id = s.verification_evidence_id
        where s.license_id = v_row.id and e.jurisdiction_id = p_jurisdiction_id
        order by public.eligibility_epoch_ms(e.retrieved_at) desc,
                 public.eligibility_epoch_ms(e.created_at) desc,
                 e.id::text collate "C" desc
        limit 1;
        if not found then
          v_standing := 'no_evidence';
        else
          v_relied := v_relied || v_evidence.id::text;
          if public.eligibility_epoch_ms(v_evidence.retrieved_at) > v_as_of then
            v_standing := 'evidence_after_assessment';
          elsif v_as_of - public.eligibility_epoch_ms(v_evidence.retrieved_at)
                > v_license_age * v_day then
            v_standing := 'evidence_stale';
          elsif v_evidence.discrepancy_flag then
            v_standing := 'evidence_discrepancy_unresolved';
          else
            v_standing := null;
          end if;
        end if;
        if v_standing is not null and v_standing <> 'evidence_discrepancy_unresolved' then
          v_outcome := 'undetermined'; v_reason := v_standing;
        elsif v_row.reported_status is null then
          v_outcome := 'undetermined'; v_reason := 'no_source_observation';
        elsif not (v_row.reported_status collate "C" = any (v_qualifying)) then
          v_outcome := 'fail'; v_reason := 'reported_status_not_qualifying';
        elsif v_standing is not null then
          v_outcome := 'undetermined'; v_reason := v_standing;
        else
          v_outcome := 'pass'; v_reason := 'license_verified';
        end if;
      end if;
      v_records := v_records || jsonb_build_array(jsonb_build_object(
        'id', v_row.id, 'outcome', v_outcome, 'reason', v_reason));
    end loop;
    v_factors := v_factors || jsonb_build_array(
      case
        when jsonb_array_length(v_records) = 0 then
          jsonb_build_object('factor', 'license', 'outcome', 'fail',
                             'reason', 'no_license_in_jurisdiction', 'records', v_none)
        when jsonb_path_exists(v_records, '$[*] ? (@.outcome == "pass")') then
          jsonb_build_object('factor', 'license', 'outcome', 'pass',
                             'reason', 'license_verified', 'records', v_records)
        when jsonb_path_exists(v_records, '$[*] ? (@.outcome == "undetermined")') then
          jsonb_build_object('factor', 'license', 'outcome', 'undetermined',
                             'reason', 'no_record_determined', 'records', v_records)
        else
          jsonb_build_object('factor', 'license', 'outcome', 'fail',
                             'reason', 'no_record_qualifies', 'records', v_records)
      end);

    -- Insurance: only when the selected policy requires it.
    if not (v_policy ->> 'insurance_required')::boolean then
      v_factors := v_factors || jsonb_build_array(jsonb_build_object(
        'factor', 'insurance', 'outcome', 'not_required',
        'reason', 'insurance_not_required', 'records', v_none));
    else
      v_records := v_none;
      for v_row in
        select i.* from public.insurance_records as i
        where i.attorney_id = p_attorney_id and i.jurisdiction_id = p_jurisdiction_id
        order by i.id
      loop
        v_standing := null;
        if v_row.coverage_from is null or v_row.coverage_until is null then
          v_outcome := 'undetermined'; v_reason := 'coverage_period_missing';
        elsif v_row.coverage_from > v_today or v_row.coverage_until < v_today then
          v_outcome := 'fail'; v_reason := 'coverage_not_current';
        elsif (v_per is not null or v_aggregate is not null)
              and v_row.currency_code is distinct from v_currency then
          v_outcome := 'undetermined'; v_reason := 'currency_mismatch';
        elsif v_per is not null and v_row.per_occurrence_limit_minor is null then
          v_outcome := 'undetermined'; v_reason := 'limit_missing';
        elsif v_per is not null and v_row.per_occurrence_limit_minor < v_per then
          v_outcome := 'fail'; v_reason := 'limit_below_minimum';
        elsif v_aggregate is not null and v_row.aggregate_limit_minor is null then
          v_outcome := 'undetermined'; v_reason := 'limit_missing';
        elsif v_aggregate is not null and v_row.aggregate_limit_minor < v_aggregate then
          v_outcome := 'fail'; v_reason := 'limit_below_minimum';
        else
          select e.id, e.retrieved_at, e.discrepancy_flag into v_evidence
          from public.verification_evidence_subjects as s
          join public.verification_evidence as e on e.id = s.verification_evidence_id
          where s.insurance_record_id = v_row.id and e.jurisdiction_id = p_jurisdiction_id
          order by public.eligibility_epoch_ms(e.retrieved_at) desc,
                   public.eligibility_epoch_ms(e.created_at) desc,
                   e.id::text collate "C" desc
          limit 1;
          if not found then
            v_standing := 'no_evidence';
          else
            v_relied := v_relied || v_evidence.id::text;
            if public.eligibility_epoch_ms(v_evidence.retrieved_at) > v_as_of then
              v_standing := 'evidence_after_assessment';
            elsif v_insurance_age is not null
                  and v_as_of - public.eligibility_epoch_ms(v_evidence.retrieved_at)
                      > v_insurance_age * v_day then
              v_standing := 'evidence_stale';
            elsif v_evidence.discrepancy_flag then
              v_standing := 'evidence_discrepancy_unresolved';
            end if;
          end if;
          if v_standing is not null then
            v_outcome := 'undetermined'; v_reason := v_standing;
          else
            v_outcome := 'pass'; v_reason := 'insurance_verified';
          end if;
        end if;
        v_records := v_records || jsonb_build_array(jsonb_build_object(
          'id', v_row.id, 'outcome', v_outcome, 'reason', v_reason));
      end loop;
      v_factors := v_factors || jsonb_build_array(
        case
          when jsonb_array_length(v_records) = 0 then
            jsonb_build_object('factor', 'insurance', 'outcome', 'fail',
                               'reason', 'no_insurance_in_jurisdiction', 'records', v_none)
          when jsonb_path_exists(v_records, '$[*] ? (@.outcome == "pass")') then
            jsonb_build_object('factor', 'insurance', 'outcome', 'pass',
                               'reason', 'insurance_verified', 'records', v_records)
          when jsonb_path_exists(v_records, '$[*] ? (@.outcome == "undetermined")') then
            jsonb_build_object('factor', 'insurance', 'outcome', 'undetermined',
                               'reason', 'no_record_determined', 'records', v_records)
          else
            jsonb_build_object('factor', 'insurance', 'outcome', 'fail',
                               'reason', 'no_record_qualifies', 'records', v_records)
        end);
    end if;

    -- Discipline: every linked evidence item is relied upon.
    v_records := v_none;
    for v_row in
      select d.* from public.discipline_records as d
      where d.attorney_id = p_attorney_id and d.jurisdiction_id = p_jurisdiction_id
      order by d.id
    loop
      v_relied := v_relied || array(
        select e.id::text
        from public.verification_evidence_subjects as s
        join public.verification_evidence as e on e.id = s.verification_evidence_id
        where s.discipline_record_id = v_row.id and e.jurisdiction_id = p_jurisdiction_id);
      if v_row.status is not null and v_row.status collate "C" = any (v_disqualifying) then
        v_outcome := 'fail'; v_reason := 'disqualifying_record';
      elsif v_row.status is not null and v_row.status collate "C" = any (v_cleared) then
        v_outcome := 'pass'; v_reason := 'record_cleared';
      else
        v_outcome := 'undetermined'; v_reason := 'status_not_classified';
      end if;
      v_records := v_records || jsonb_build_array(jsonb_build_object(
        'id', v_row.id, 'outcome', v_outcome, 'reason', v_reason));
    end loop;
    v_factors := v_factors || jsonb_build_array(
      case
        when jsonb_path_exists(v_records, '$[*] ? (@.outcome == "fail")') then
          jsonb_build_object('factor', 'discipline', 'outcome', 'fail',
                             'reason', 'disqualifying_record', 'records', v_records)
        when jsonb_path_exists(v_records, '$[*] ? (@.outcome == "undetermined")') then
          jsonb_build_object('factor', 'discipline', 'outcome', 'undetermined',
                             'reason', 'status_not_classified', 'records', v_records)
        else
          jsonb_build_object('factor', 'discipline', 'outcome', 'pass',
                             'reason', 'no_disqualifying_record_on_file', 'records', v_records)
      end);

    -- Practice area: only for a practice-area context and only when the
    -- selected policy requires an authorisation.
    if p_practice_area_id is null then
      v_factors := v_factors || jsonb_build_array(jsonb_build_object(
        'factor', 'practice_area', 'outcome', 'not_applicable',
        'reason', 'jurisdiction_context', 'records', v_none));
    elsif not (v_policy ->> 'authorisation_required')::boolean then
      v_factors := v_factors || jsonb_build_array(jsonb_build_object(
        'factor', 'practice_area', 'outcome', 'not_required',
        'reason', 'authorisation_not_required', 'records', v_none));
    else
      select a.* into v_row
      from public.practice_area_authorisations as a
      where a.attorney_id = p_attorney_id and a.jurisdiction_id = p_jurisdiction_id
        and a.practice_area_id = p_practice_area_id;
      if not found then
        v_factors := v_factors || jsonb_build_array(jsonb_build_object(
          'factor', 'practice_area', 'outcome', 'fail',
          'reason', 'no_authorisation', 'records', v_none));
      else
        if v_row.status = 'authorised' then
          if v_row.effective_from is null
             or public.eligibility_epoch_ms(v_row.effective_from) > v_as_of
             or (v_row.effective_until is not null
                 and public.eligibility_epoch_ms(v_row.effective_until) <= v_as_of) then
            v_outcome := 'fail'; v_reason := 'authorisation_not_current';
          else
            v_outcome := 'pass'; v_reason := 'authorisation_current';
          end if;
        elsif v_row.status = 'requested' then
          v_outcome := 'undetermined'; v_reason := 'authorisation_pending';
        elsif v_row.status = 'refused' then
          v_outcome := 'fail'; v_reason := 'authorisation_refused';
        elsif v_row.status = 'withdrawn' then
          v_outcome := 'fail'; v_reason := 'authorisation_withdrawn';
        elsif v_row.status = 'suspended' then
          v_outcome := 'fail'; v_reason := 'authorisation_suspended';
        elsif v_row.status = 'revoked' then
          v_outcome := 'fail'; v_reason := 'authorisation_revoked';
        else
          v_outcome := 'undetermined'; v_reason := 'status_not_classified';
        end if;
        v_factors := v_factors || jsonb_build_array(jsonb_build_object(
          'factor', 'practice_area', 'outcome', v_outcome, 'reason', v_reason,
          'records', jsonb_build_array(jsonb_build_object(
            'id', v_row.id, 'outcome', v_outcome, 'reason', v_reason))));
      end if;
    end if;
  end if;

  -- combine: any definite failure, then anything undetermined, else eligible.
  if jsonb_path_exists(v_factors, '$[*] ? (@.outcome == "fail")') then
    v_result := 'not_eligible';
  elsif jsonb_path_exists(v_factors, '$[*] ? (@.outcome == "undetermined")') then
    v_result := 'undetermined';
  else
    v_result := 'eligible';
  end if;

  return jsonb_build_object(
    'verifiable', true,
    'result', v_result,
    'factor_results', v_factors,
    'policy_references',
      case when v_policy ->> 'status' = 'selected' then
        jsonb_build_array(jsonb_build_object(
          'policy_version_id', v_policy ->> 'policy_version_id',
          'version_label', v_policy ->> 'version_label',
          'policy_type_code', 'eligibility'))
      else v_none end,
    'evidence_references', jsonb_build_object(
      'evidence_ids', coalesce(
        (select jsonb_agg(x.id order by x.id collate "C")
         from (select distinct r.id from unnest(v_relied) as r(id)) as x), v_none),
      'license_ids', coalesce(
        (select jsonb_agg(l.id::text order by l.id::text collate "C")
         from public.licenses as l
         where l.attorney_id = p_attorney_id and l.jurisdiction_id = p_jurisdiction_id), v_none),
      'insurance_record_ids', coalesce(
        (select jsonb_agg(i.id::text order by i.id::text collate "C")
         from public.insurance_records as i
         where i.attorney_id = p_attorney_id and i.jurisdiction_id = p_jurisdiction_id), v_none),
      'discipline_record_ids', coalesce(
        (select jsonb_agg(d.id::text order by d.id::text collate "C")
         from public.discipline_records as d
         where d.attorney_id = p_attorney_id and d.jurisdiction_id = p_jurisdiction_id), v_none),
      'practice_area_authorisation_ids', coalesce(
        (select jsonb_agg(a.id::text order by a.id::text collate "C")
         from public.practice_area_authorisations as a
         where a.attorney_id = p_attorney_id and a.jurisdiction_id = p_jurisdiction_id), v_none)
    )
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- Internal helpers (no API role).
-- ---------------------------------------------------------------------------

-- One attorney-visible event; answers its id.
create function public.practice_area_event(
  p_request uuid,
  p_authorisation uuid,
  p_event text,
  p_actor text,
  p_message text
)
returns uuid
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_id uuid;
begin
  insert into public.practice_area_request_events (
    request_id, authorisation_id, event_type, actor_kind, message_to_attorney
  ) values (
    p_request, p_authorisation, p_event, p_actor, p_message
  )
  returning id into v_id;
  return v_id;
end;
$function$;

-- One audit event of a practice-area change.
create function public.practice_area_audit(
  p_actor uuid,
  p_actor_type text,
  p_action text,
  p_resource_type text,
  p_resource uuid,
  p_before jsonb,
  p_after jsonb,
  p_jurisdiction uuid
)
returns void
language sql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    p_actor, p_actor_type, p_action, p_resource_type, p_resource,
    p_before, p_after, null, null, p_jurisdiction, clock_timestamp()
  );
$function$;

-- The in-app and email Notifications of one practice-area event to its attorney, through the S10 outbox
-- (notification_emit: exception-guarded, so a notification problem never fails or changes the change itself). The
-- email is the fixed minimal template of its type: no outcome, no reason, a link to the notification center.
create function public.practice_area_notify(p_attorney uuid, p_type text, p_event uuid)
returns void
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_user uuid;
begin
  select p.user_id into v_user from public.attorney_profiles as p where p.id = p_attorney;
  perform public.notification_emit(
    v_user,
    p_type,
    case p_type
      when 'practice_area_information_requested' then 'practice_area_request.information_requested'
      when 'practice_area_request_decided' then 'practice_area_request.decided'
      when 'practice_area_status_changed' then 'practice_area_authorisation.status_changed'
    end,
    p_event
  );
end;
$function$;

-- The submission rules of one request (attorney_submit_practice_area_request and attorney_submit_application): ok,
-- or invalid (no licence in the jurisdiction, an inactive practice area or subcategory), locked (a waitlisted
-- jurisdiction; a subcategory request without an approved membership), conflict (the practice area is already
-- approved or suspended), configuration_unavailable, requirements_changed (the requirements in force are not those
-- the request was last saved with), or incomplete (a required statement, answer, acknowledgment or document is
-- missing, or more documents than allowed are linked).
create function public.practice_area_request_submit_check(p_request public.practice_area_requests)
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

-- Applies one checked submission and answers its event id: for a practice-area request the membership is created
-- (requested), requested again (after withdrawn, refused or revoked: the decision and window cleared) or, when bare
-- and requested, attached; the request becomes submitted with its event (submitted, or resubmitted after an
-- information request) and its audit event.
create function public.practice_area_request_apply_submission(
  p_request public.practice_area_requests,
  p_user uuid
)
returns uuid
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_membership public.practice_area_authorisations;
  v_time timestamptz := clock_timestamp();
  v_event uuid;
begin
  select z.* into v_membership
  from public.practice_area_authorisations as z
  where z.attorney_id = p_request.attorney_id
    and z.jurisdiction_id = p_request.jurisdiction_id
    and z.practice_area_id = p_request.practice_area_id
  for no key update;
  if p_request.request_kind = 'area' then
    if not found then
      insert into public.practice_area_authorisations (
        attorney_id, jurisdiction_id, practice_area_id, status, requested_at
      ) values (
        p_request.attorney_id, p_request.jurisdiction_id, p_request.practice_area_id, 'requested', v_time
      )
      returning * into v_membership;
    elsif v_membership.status in ('withdrawn', 'refused', 'revoked') then
      update public.practice_area_authorisations as z
      set status = 'requested',
          requested_at = v_time,
          decided_at = null,
          effective_from = null,
          effective_until = null,
          criteria_policy_version_id = null
      where z.id = v_membership.id
      returning z.* into v_membership;
    end if;
  end if;
  update public.practice_area_requests as r
  set authorisation_id = v_membership.id,
      state = 'submitted',
      submitted_at = v_time
  where r.id = p_request.id;
  v_event := public.practice_area_event(
    p_request.id, v_membership.id,
    case when p_request.state = 'information_requested' then 'resubmitted' else 'submitted' end,
    'attorney', null
  );
  perform public.practice_area_audit(
    p_user, 'attorney', 'practice_area_request.submitted', 'practice_area_request', p_request.id,
    jsonb_build_object('state', p_request.state),
    jsonb_build_object(
      'state', 'submitted',
      'request_kind', p_request.request_kind,
      'origin', p_request.origin,
      'authorisation_id', v_membership.id,
      'membership_status', v_membership.status,
      'requirements_policy_version_id', p_request.requirements_policy_version_id
    ),
    p_request.jurisdiction_id
  );
  return v_event;
end;
$function$;

-- The dossier subcategories of a decided request applied to its membership: an ordinary one becomes selected; one
-- needing approval becomes approved when listed in p_approved, otherwise denied.
create function public.practice_area_apply_subcategories(
  p_authorisation uuid,
  p_ids uuid[],
  p_approved uuid[]
)
returns void
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_sub public.practice_area_subcategories;
  v_state text;
begin
  for v_sub in
    select c.* from public.practice_area_subcategories as c
    where c.id = any (p_ids)
    order by c.id
  loop
    v_state := case
      when not v_sub.approval_required then 'selected'
      when v_sub.id = any (coalesce(p_approved, array[]::uuid[])) then 'approved'
      else 'denied'
    end;
    insert into public.attorney_practice_subcategories (authorisation_id, subcategory_id, state)
    values (p_authorisation, v_sub.id, v_state)
    on conflict (authorisation_id, subcategory_id) do update
      set state = excluded.state
      where attorney_practice_subcategories.state is distinct from excluded.state;
  end loop;
end;
$function$;

-- The subcategories of a denied subcategory request (or of one closed by a revocation) recorded denied on the
-- membership.
create function public.practice_area_deny_subcategories(p_authorisation uuid, p_ids uuid[])
returns void
language sql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  insert into public.attorney_practice_subcategories (authorisation_id, subcategory_id, state)
  select p_authorisation, c.id, 'denied'
  from public.practice_area_subcategories as c
  where c.id = any (p_ids)
  order by c.id
  on conflict (authorisation_id, subcategory_id) do update
    set state = excluded.state
    where attorney_practice_subcategories.state is distinct from excluded.state;
$function$;

-- ---------------------------------------------------------------------------
-- Attorney functions (aal2, an active User and the caller's own profile; authenticated only).
-- ---------------------------------------------------------------------------

-- Creates (no id and no version) or revises (draft or information_requested, at the version the caller saw) one of
-- the caller's own requests. A new request is an application request while the profile is an applicant and a
-- supplemental request once it is approved; while it is under review nothing new is created (locked). The
-- requirements in force are snapshotted with every save; answers may name only their questions (within each
-- question's maximum) and acknowledgments only their keys. At most 20 new requests per attorney in 24 hours (a fixed
-- technical abuse limit). created | applied | invalid | denied | locked | conflict | configuration_unavailable |
-- rate_limited.
create function public.attorney_save_practice_area_request(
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
  v_profile := public.lock_current_attorney_profile(false);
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

-- Submits one of the caller's own supplemental drafts or information-requested requests at the version the caller
-- saw, under practice_area_request_submit_check (an application draft goes with attorney_submit_application: locked).
-- applied | invalid | denied | locked | conflict | configuration_unavailable | requirements_changed | incomplete.
create function public.attorney_submit_practice_area_request(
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
  v_profile := public.lock_current_attorney_profile(false);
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

-- Withdraws one of the caller's own open requests (draft, submitted, under review or information requested) at the
-- version the caller saw; a practice-area request's requested membership is withdrawn with it. applied | invalid |
-- denied | locked | conflict.
create function public.attorney_withdraw_practice_area_request(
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
  v_profile := public.lock_current_attorney_profile(false);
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

-- Selects or removes one ordinary subcategory on one of the caller's own approved memberships, or removes an
-- approved one (a subcategory needing approval is selected only through a staff decision). applied | unchanged |
-- invalid | denied | locked.
create function public.attorney_set_practice_subcategory(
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
  v_profile := public.lock_current_attorney_profile(false);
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

-- Begins the upload of one supporting document for one of the caller's own editable requests (draft or information
-- requested) whose requirements allow documents, below their maximum: a pending protected resource of kind
-- practice_area_document owned by the caller (the standard private path), linked to the request. created | invalid |
-- denied | locked.
create function public.resource_begin_practice_area_document(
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
  v_profile := public.lock_current_attorney_profile(false);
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

-- Detaches one supporting document from one of the caller's own editable requests (the link only; the resource and
-- its history stay). applied | invalid | denied | locked | not_found.
create function public.attorney_detach_practice_area_document(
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
  v_profile := public.lock_current_attorney_profile(false);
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

-- ---------------------------------------------------------------------------
-- The staff review (manage_attorney_verification in the membership's jurisdiction, aal2; authenticated only).
-- ---------------------------------------------------------------------------

-- One staff action on one membership and, when given, one of its requests, at the version the caller saw (the
-- request's when a request is named, otherwise the membership's):
--   start_review         a submitted request -> under_review;
--   request_information  a submitted or under-review request -> information_requested (message required); with no
--                        request, a bare requested membership gets an information-requested request to complete;
--   approve              a practice-area request: the membership becomes authorised (effective from required; until
--                        optional and later), its dossier subcategories selected, or approved when listed in
--                        p_approved_subcategory_ids and otherwise denied; a subcategory request: its listed
--                        subcategories approved and the others denied (at least one listed); with no request, a bare
--                        requested membership becomes authorised;
--   deny                 a practice-area request or a bare requested membership: the membership refused; a
--                        subcategory request: its subcategories denied (message required);
--   suspend, reinstate, revoke
--                        an authorised membership suspended, a suspended one authorised again (its window
--                        unchanged), an authorised or suspended one revoked (open subcategory requests on it denied with
--                        the same message); no request is named (message required for suspend and revoke).
-- p_note (internal, audit only) is required for approve, deny, suspend, reinstate and revoke. Application requests
-- need a profile under review or approved, supplemental requests an approved profile, membership actions an approved
-- or suspended profile (otherwise locked). Never on the caller's own attorney profile. Each action writes its event,
-- its audit events and, for an information request, a decision or a status change, the attorney's Notification.
-- applied | invalid | denied | locked | conflict.
create function public.staff_review_practice_area(
  p_authorisation_id uuid,
  p_request_id uuid,
  p_expected_updated_at timestamptz,
  p_action text,
  p_effective_from timestamptz,
  p_effective_until timestamptz,
  p_approved_subcategory_ids uuid[],
  p_message text,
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
  v_attorney uuid;
  v_jurisdiction uuid;
  v_staff uuid;
  v_target public.attorney_profiles;
  v_membership public.practice_area_authorisations;
  v_after public.practice_area_authorisations;
  v_request public.practice_area_requests;
  v_open public.practice_area_requests;
  v_approved uuid[] := coalesce(p_approved_subcategory_ids, array[]::uuid[]);
  v_allowed uuid[];
  v_time timestamptz;
  v_event uuid;
  v_status text;
  v_request_state text;
  v_event_type text;
  v_decision text;
begin
  if p_authorisation_id is null
     or p_expected_updated_at is null
     or p_action is null
     or p_action not in (
       'start_review', 'request_information', 'approve', 'deny', 'suspend', 'reinstate', 'revoke'
     )
     or (p_note is not null and not public.professional_text_within(p_note, 500))
     or (p_message is not null and not public.professional_text_within(p_message, 1000))
     or (p_action in ('approve', 'deny', 'suspend', 'reinstate', 'revoke') and p_note is null)
     or (p_action in ('request_information', 'deny', 'suspend', 'revoke') and p_message is null)
     or (p_action = 'approve' and p_effective_from is null)
     or (p_action <> 'approve' and (p_effective_from is not null or p_effective_until is not null))
     or (p_effective_until is not null and p_effective_until <= p_effective_from)
     or (p_action <> 'approve' and cardinality(v_approved) > 0)
     or not public.practice_area_ids_distinct(v_approved)
     or (p_action in ('suspend', 'reinstate', 'revoke') and p_request_id is not null)
     or (p_action = 'start_review' and p_request_id is null) then
    return 'invalid';
  end if;
  select z.attorney_id, z.jurisdiction_id into v_attorney, v_jurisdiction
  from public.practice_area_authorisations as z
  where z.id = p_authorisation_id;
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
  select z.* into v_membership
  from public.practice_area_authorisations as z
  where z.id = p_authorisation_id
  for no key update;
  if v_membership.attorney_id is distinct from v_attorney
     or v_membership.jurisdiction_id is distinct from v_jurisdiction then
    return 'conflict';
  end if;
  if p_request_id is not null then
    select r.* into v_request
    from public.practice_area_requests as r
    where r.id = p_request_id
    for no key update;
    if not found or v_request.authorisation_id is distinct from v_membership.id then
      return 'invalid';
    end if;
    if v_request.updated_at is distinct from p_expected_updated_at then
      return 'conflict';
    end if;
    if (v_request.origin = 'application' and v_target.profile_state not in ('under_review', 'approved'))
       or (v_request.origin = 'supplemental' and v_target.profile_state <> 'approved') then
      return 'locked';
    end if;
  else
    if v_membership.updated_at is distinct from p_expected_updated_at then
      return 'conflict';
    end if;
    if p_action in ('suspend', 'reinstate', 'revoke') then
      if v_target.profile_state not in ('approved', 'suspended') then
        return 'locked';
      end if;
    else
      if v_target.profile_state not in ('under_review', 'approved') then
        return 'locked';
      end if;
      -- A membership with an open practice-area request is decided through that request.
      if exists (
        select 1 from public.practice_area_requests as r
        where r.authorisation_id = v_membership.id
          and r.request_kind = 'area'
          and r.state in ('submitted', 'under_review', 'information_requested')
      ) then
        return 'conflict';
      end if;
    end if;
  end if;
  v_time := clock_timestamp();

  -- Membership actions.
  if p_action in ('suspend', 'reinstate', 'revoke') then
    if (p_action = 'suspend' and v_membership.status <> 'authorised')
       or (p_action = 'reinstate' and v_membership.status <> 'suspended')
       or (p_action = 'revoke' and v_membership.status not in ('authorised', 'suspended')) then
      return 'locked';
    end if;
    v_status := case p_action when 'suspend' then 'suspended' when 'reinstate' then 'authorised' else 'revoked' end;
    v_event_type := case p_action when 'suspend' then 'suspended' when 'reinstate' then 'reinstated' else 'revoked' end;
    update public.practice_area_authorisations as z
    set status = v_status
    where z.id = v_membership.id
    returning z.* into v_after;
    if p_action = 'revoke' then
      for v_open in
        select r.* from public.practice_area_requests as r
        where r.authorisation_id = v_membership.id
          and r.request_kind = 'subcategories'
          and r.state in ('submitted', 'under_review', 'information_requested')
        order by r.created_at, r.id
        for no key update
      loop
        update public.practice_area_requests as r
        set state = 'denied', decided_at = v_time
        where r.id = v_open.id;
        perform public.practice_area_deny_subcategories(v_membership.id, v_open.subcategory_ids);
        perform public.practice_area_event(v_open.id, v_membership.id, 'denied', 'staff', p_message);
        perform public.practice_area_audit(
          v_staff, 'staff', 'practice_area_request.decided', 'practice_area_request', v_open.id,
          jsonb_build_object('state', v_open.state),
          jsonb_build_object(
            'state', 'denied', 'decision', 'denied', 'message_to_attorney', p_message, 'staff_note', p_note,
            'reason', 'membership_revoked'
          ),
          v_membership.jurisdiction_id
        );
      end loop;
    end if;
    v_event := public.practice_area_event(null, v_membership.id, v_event_type, 'staff', p_message);
    perform public.practice_area_audit(
      v_staff, 'staff', 'practice_area_authorisation.status_changed', 'practice_area_authorisation', v_membership.id,
      jsonb_build_object('status', v_membership.status),
      jsonb_build_object(
        'status', v_after.status, 'action', p_action, 'message_to_attorney', p_message, 'staff_note', p_note
      ),
      v_membership.jurisdiction_id
    );
    perform public.practice_area_notify(v_attorney, 'practice_area_status_changed', v_event);
    return 'applied';
  end if;

  -- Request actions on a bare requested membership (legacy, or created before a dossier existed).
  if p_request_id is null then
    if v_membership.status <> 'requested' or v_membership.decided_at is not null then
      return 'locked';
    end if;
    if p_action = 'start_review' then
      return 'invalid';
    end if;
    if p_action = 'request_information' then
      insert into public.practice_area_requests (
        attorney_id, jurisdiction_id, practice_area_id, authorisation_id, origin, request_kind, state,
        submitted_at
      ) values (
        v_attorney, v_jurisdiction, v_membership.practice_area_id, v_membership.id,
        case when v_target.profile_state = 'under_review' then 'application' else 'supplemental' end,
        'area', 'information_requested', v_membership.requested_at
      )
      returning * into v_request;
      v_event := public.practice_area_event(v_request.id, v_membership.id, 'information_requested', 'staff', p_message);
      perform public.practice_area_audit(
        v_staff, 'staff', 'practice_area_request.information_requested', 'practice_area_request', v_request.id,
        null,
        jsonb_build_object(
          'state', 'information_requested', 'authorisation_id', v_membership.id,
          'message_to_attorney', p_message, 'staff_note', p_note
        ),
        v_jurisdiction
      );
      perform public.practice_area_notify(v_attorney, 'practice_area_information_requested', v_event);
      return 'applied';
    end if;
    v_decision := case p_action when 'approve' then 'authorised' else 'refused' end;
    update public.practice_area_authorisations as z
    set status = v_decision,
        decided_at = v_time,
        effective_from = p_effective_from,
        effective_until = p_effective_until
    where z.id = v_membership.id
    returning z.* into v_after;
    perform public.practice_area_audit(
      v_staff, 'staff', 'practice_area_authorisation_decided', 'practice_area_authorisation', v_membership.id,
      jsonb_build_object('status', v_membership.status),
      jsonb_build_object(
        'status', v_after.status, 'decided_at', v_after.decided_at, 'effective_from', v_after.effective_from,
        'effective_until', v_after.effective_until, 'note', p_note
      ),
      v_jurisdiction
    );
    v_event := public.practice_area_event(
      null, v_membership.id, case p_action when 'approve' then 'approved' else 'denied' end, 'staff', p_message
    );
    perform public.practice_area_notify(v_attorney, 'practice_area_request_decided', v_event);
    return 'applied';
  end if;

  -- Request actions on a named request.
  if p_action = 'start_review' then
    if v_request.state <> 'submitted' then
      return 'locked';
    end if;
    update public.practice_area_requests as r set state = 'under_review' where r.id = v_request.id;
    perform public.practice_area_event(v_request.id, v_membership.id, 'review_started', 'staff', null);
    perform public.practice_area_audit(
      v_staff, 'staff', 'practice_area_request.review_started', 'practice_area_request', v_request.id,
      jsonb_build_object('state', v_request.state),
      jsonb_build_object('state', 'under_review', 'staff_note', p_note),
      v_jurisdiction
    );
    return 'applied';
  end if;
  if p_action = 'request_information' then
    if v_request.state not in ('submitted', 'under_review') then
      return 'locked';
    end if;
    update public.practice_area_requests as r set state = 'information_requested' where r.id = v_request.id;
    v_event := public.practice_area_event(v_request.id, v_membership.id, 'information_requested', 'staff', p_message);
    perform public.practice_area_audit(
      v_staff, 'staff', 'practice_area_request.information_requested', 'practice_area_request', v_request.id,
      jsonb_build_object('state', v_request.state),
      jsonb_build_object('state', 'information_requested', 'message_to_attorney', p_message, 'staff_note', p_note),
      v_jurisdiction
    );
    perform public.practice_area_notify(v_attorney, 'practice_area_information_requested', v_event);
    return 'applied';
  end if;
  -- approve or deny
  if v_request.state not in ('submitted', 'under_review', 'information_requested') then
    return 'locked';
  end if;
  select coalesce(array_agg(c.id), array[]::uuid[]) into v_allowed
  from public.practice_area_subcategories as c
  where c.id = any (v_request.subcategory_ids) and c.approval_required;
  if not (v_approved <@ v_allowed)
     or (p_action = 'approve' and v_request.request_kind = 'subcategories' and cardinality(v_approved) = 0) then
    return 'invalid';
  end if;
  v_request_state := case p_action when 'approve' then 'approved' else 'denied' end;
  if v_request.request_kind = 'area' then
    if v_membership.status <> 'requested' or v_membership.decided_at is not null then
      return 'locked';
    end if;
    v_decision := case p_action when 'approve' then 'authorised' else 'refused' end;
    update public.practice_area_authorisations as z
    set status = v_decision,
        decided_at = v_time,
        effective_from = p_effective_from,
        effective_until = p_effective_until,
        criteria_policy_version_id = case
          when p_action = 'approve' then v_request.requirements_policy_version_id
          else z.criteria_policy_version_id
        end
    where z.id = v_membership.id
    returning z.* into v_after;
    if p_action = 'approve' then
      perform public.practice_area_apply_subcategories(v_membership.id, v_request.subcategory_ids, v_approved);
    end if;
    perform public.practice_area_audit(
      v_staff, 'staff', 'practice_area_authorisation_decided', 'practice_area_authorisation', v_membership.id,
      jsonb_build_object('status', v_membership.status),
      jsonb_build_object(
        'status', v_after.status, 'decided_at', v_after.decided_at, 'effective_from', v_after.effective_from,
        'effective_until', v_after.effective_until, 'note', p_note
      ),
      v_jurisdiction
    );
  else
    if v_membership.status <> 'authorised' then
      return 'locked';
    end if;
    if p_action = 'approve' then
      perform public.practice_area_apply_subcategories(v_membership.id, v_request.subcategory_ids, v_approved);
    else
      perform public.practice_area_deny_subcategories(v_membership.id, v_request.subcategory_ids);
    end if;
  end if;
  update public.practice_area_requests as r
  set state = v_request_state, decided_at = v_time
  where r.id = v_request.id;
  v_event := public.practice_area_event(
    v_request.id, v_membership.id, v_request_state, 'staff', p_message
  );
  perform public.practice_area_audit(
    v_staff, 'staff', 'practice_area_request.decided', 'practice_area_request', v_request.id,
    jsonb_build_object('state', v_request.state),
    jsonb_build_object(
      'state', v_request_state, 'decision', v_request_state, 'request_kind', v_request.request_kind,
      'effective_from', p_effective_from, 'effective_until', p_effective_until,
      'approved_subcategory_ids', to_jsonb(v_approved), 'message_to_attorney', p_message, 'staff_note', p_note
    ),
    v_jurisdiction
  );
  perform public.practice_area_notify(v_attorney, 'practice_area_request_decided', v_event);
  return 'applied';
end;
$function$;

-- ---------------------------------------------------------------------------
-- The application submission (20261106090000), replaced forward with its application drafts submitted.
-- ---------------------------------------------------------------------------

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
begin
  v_before := public.lock_current_attorney_profile(true);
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
  );
  -- DEV-001 pass 5: then each application draft is submitted with its membership, event and audit event.
  for v_request in
    select r.* from public.practice_area_requests as r
    where r.attorney_id = v_before.id and r.state = 'draft' and r.origin = 'application'
    order by r.created_at, r.id
  loop
    perform public.practice_area_request_apply_submission(v_request, v_before.user_id);
  end loop;
  return 'applied';
end;
$function$;

-- ---------------------------------------------------------------------------
-- The legacy practice-area functions (20261106090000), replaced forward with a linked request kept in step.
-- ---------------------------------------------------------------------------

create or replace function public.staff_decide_practice_area(
  p_authorisation_id uuid,
  p_expected_updated_at timestamptz,
  p_decision text,
  p_effective_from timestamptz,
  p_effective_until timestamptz,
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
  v_attorney uuid;
  v_jurisdiction uuid;
  v_staff uuid;
  v_target public.attorney_profiles;
  v_before public.practice_area_authorisations;
  v_after public.practice_area_authorisations;
  v_time timestamptz;
  v_request public.practice_area_requests;
  v_event uuid;
begin
  if p_authorisation_id is null
     or p_expected_updated_at is null
     or p_decision is null
     or p_decision not in ('authorised', 'refused')
     or p_note is null
     or not public.professional_text_within(p_note, 500)
     or (p_decision = 'authorised' and p_effective_from is null)
     or (p_decision = 'refused'
         and (p_effective_from is not null or p_effective_until is not null))
     or (p_effective_from is not null and p_effective_until is not null
         and p_effective_until < p_effective_from) then
    return 'invalid';
  end if;
  select r.record_attorney, r.record_jurisdiction
  into v_attorney, v_jurisdiction
  from public.professional_record_of(
    'practice_area_authorisation', p_authorisation_id, 'none'
  ) as r;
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
  if v_target.profile_state not in ('under_review', 'approved') then
    return 'locked';
  end if;
  select a.* into v_before
  from public.practice_area_authorisations as a
  where a.id = p_authorisation_id
  for no key update;
  if v_before.attorney_id is distinct from v_attorney
     or v_before.jurisdiction_id is distinct from v_jurisdiction then
    return 'conflict';
  end if;
  if v_before.status is distinct from 'requested'
     or v_before.decided_at is not null then
    return 'locked';
  end if;
  if v_before.updated_at is distinct from p_expected_updated_at then
    return 'conflict';
  end if;
  v_time := clock_timestamp();
  begin
    update public.practice_area_authorisations as a
    set status = p_decision,
        decided_at = v_time,
        effective_from = p_effective_from,
        effective_until = p_effective_until
    where a.id = v_before.id
    returning a.* into v_after;
  exception
    when check_violation then
      return 'invalid';
  end;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_staff, 'staff', 'practice_area_authorisation_decided',
    'practice_area_authorisation', v_after.id,
    jsonb_build_object('status', v_before.status),
    jsonb_build_object(
      'status', v_after.status,
      'decided_at', v_after.decided_at,
      'effective_from', v_after.effective_from,
      'effective_until', v_after.effective_until,
      'note', p_note
    ),
    null, null, v_after.jurisdiction_id, v_time
  );
  -- DEV-001 pass 5: an open practice-area request linked to the membership is decided with it (its dossier's ordinary
  -- subcategories selected and those needing approval denied, as this path carries no list), with its event, audit
  -- event and Notification; nothing more happens when none is linked.
  select r.* into v_request
  from public.practice_area_requests as r
  where r.authorisation_id = v_after.id
    and r.request_kind = 'area'
    and r.state in ('submitted', 'under_review', 'information_requested')
  for no key update;
  if found then
    update public.practice_area_requests as r
    set state = case p_decision when 'authorised' then 'approved' else 'denied' end,
        decided_at = v_time
    where r.id = v_request.id;
    if p_decision = 'authorised' then
      perform public.practice_area_apply_subcategories(v_after.id, v_request.subcategory_ids, array[]::uuid[]);
    end if;
    v_event := public.practice_area_event(
      v_request.id, v_after.id, case p_decision when 'authorised' then 'approved' else 'denied' end, 'staff', null
    );
    perform public.practice_area_audit(
      v_staff, 'staff', 'practice_area_request.decided', 'practice_area_request', v_request.id,
      jsonb_build_object('state', v_request.state),
      jsonb_build_object(
        'state', case p_decision when 'authorised' then 'approved' else 'denied' end,
        'decision', case p_decision when 'authorised' then 'approved' else 'denied' end,
        'request_kind', v_request.request_kind,
        'effective_from', p_effective_from, 'effective_until', p_effective_until,
        'approved_subcategory_ids', '[]'::jsonb, 'message_to_attorney', null, 'staff_note', p_note
      ),
      v_after.jurisdiction_id
    );
    perform public.practice_area_notify(v_attorney, 'practice_area_request_decided', v_event);
  end if;
  return 'applied';
end;
$function$;

create or replace function public.attorney_change_practice_area_request(
  p_authorisation_id uuid,
  p_intent text,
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
  v_before public.practice_area_authorisations;
  v_after public.practice_area_authorisations;
  v_expected text;
  v_time timestamptz;
  v_request public.practice_area_requests;
begin
  if p_authorisation_id is null
     or p_expected_updated_at is null
     or p_intent is null
     or p_intent not in ('withdraw', 'renew') then
    return 'invalid';
  end if;
  v_expected := case p_intent when 'withdraw' then 'requested' else 'withdrawn' end;
  v_profile := public.lock_current_attorney_profile(false);
  if v_profile.id is null
     or v_profile.profile_state in ('suspended', 'removed') then
    return 'denied';
  end if;
  if v_profile.profile_state <> 'applicant' then
    return 'locked';
  end if;
  select a.* into v_before
  from public.practice_area_authorisations as a
  where a.id = p_authorisation_id and a.attorney_id = v_profile.id
  for no key update;
  if not found then
    return 'denied';
  end if;
  if v_before.status is distinct from v_expected
     or v_before.decided_at is not null then
    return 'locked';
  end if;
  if v_before.updated_at is distinct from p_expected_updated_at then
    return 'conflict';
  end if;
  v_time := clock_timestamp();
  update public.practice_area_authorisations as a
  set status = case p_intent when 'withdraw' then 'withdrawn' else 'requested' end,
      requested_at = case p_intent when 'renew' then v_time else a.requested_at end
  where a.id = v_before.id
  returning a.* into v_after;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_profile.user_id, 'attorney', 'practice_area_request_changed',
    'practice_area_authorisation', v_after.id,
    jsonb_build_object('status', v_before.status),
    jsonb_build_object('status', v_after.status),
    null, null, v_after.jurisdiction_id, v_time
  );
  -- DEV-001 pass 5: withdrawing the membership withdraws an open practice-area request linked to it, with its event
  -- and audit event; nothing more happens when none is linked.
  if p_intent = 'withdraw' then
    select r.* into v_request
    from public.practice_area_requests as r
    where r.authorisation_id = v_after.id
      and r.request_kind = 'area'
      and r.state in ('submitted', 'under_review', 'information_requested')
    for no key update;
    if found then
      update public.practice_area_requests as r
      set state = 'withdrawn'
      where r.id = v_request.id;
      perform public.practice_area_event(v_request.id, v_after.id, 'withdrawn', 'attorney', null);
      perform public.practice_area_audit(
        v_profile.user_id, 'attorney', 'practice_area_request.withdrawn', 'practice_area_request', v_request.id,
        jsonb_build_object('state', v_request.state),
        jsonb_build_object('state', 'withdrawn', 'authorisation_id', v_after.id),
        v_after.jurisdiction_id
      );
    end if;
  end if;
  return 'applied';
end;
$function$;

-- ---------------------------------------------------------------------------
-- Protected resources (20261126040000), replaced forward with the practice-area document kind.
-- ---------------------------------------------------------------------------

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
    if public.current_session_aal2() is not true then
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
    if v_resource.owner_user_id = v_user and public.current_session_aal2() is true then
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
-- The notification vocabulary (20261127070000), replaced forward with three practice-area types.
-- ---------------------------------------------------------------------------

alter table public.notifications
  drop constraint notifications_type_v2_check,
  add constraint notifications_type_v3_check
    check (
      source_event_id is not null
      and (
        (notification_type = 'request_awaiting_decision' and source_event_type = 'consultation_request.awaiting_attorney')
        or (notification_type = 'request_accepted' and source_event_type = 'consultation_request.accepted')
        or (notification_type = 'request_declined' and source_event_type = 'consultation_request.declined')
        or (notification_type = 'request_expired' and source_event_type = 'consultation_request.expired')
        or (notification_type = 'consultation_ready' and source_event_type = 'consultation.ready')
        or (notification_type = 'message_received' and source_event_type = 'message.sent')
        or (notification_type = 'document_shared' and source_event_type = 'resource_sharing_grant.created')
        or (notification_type = 'consultation_cancelled' and source_event_type = 'consultation.cancelled')
        or (notification_type = 'consultation_outcome_recorded' and source_event_type = 'consultation.outcome_recorded')
        or (notification_type = 'review_available' and source_event_type = 'consultation.completed')
        or (notification_type = 'complaint_received' and source_event_type = 'complaint_case.opened')
        or (notification_type = 'practice_area_information_requested' and source_event_type = 'practice_area_request.information_requested')
        or (notification_type = 'practice_area_request_decided' and source_event_type = 'practice_area_request.decided')
        or (notification_type = 'practice_area_status_changed' and source_event_type = 'practice_area_authorisation.status_changed')
      )
    );

create or replace function public.notification_types()
returns text[]
language sql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select array[
    'request_awaiting_decision', 'request_accepted', 'request_declined', 'request_expired',
    'consultation_ready', 'message_received', 'document_shared',
    'consultation_cancelled', 'consultation_outcome_recorded', 'review_available', 'complaint_received',
    'practice_area_information_requested', 'practice_area_request_decided', 'practice_area_status_changed'
  ]::text[];
$function$;

create or replace function public.notification_recipient_role(p_notification public.notifications)
returns text
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_consultation uuid;
  v_client uuid;
  v_attorney uuid;
  v_role text;
begin
  if p_notification.notification_type = 'request_awaiting_decision' then
    return 'attorney';
  end if;
  if p_notification.notification_type in ('request_accepted', 'request_declined', 'request_expired') then
    return 'client';
  end if;
  if p_notification.notification_type in (
    'practice_area_information_requested', 'practice_area_request_decided', 'practice_area_status_changed'
  ) then
    -- DEV-001 pass 5: the attorney of the membership the event concerns; only that attorney receives it.
    select 'attorney' into v_role
    from public.practice_area_request_events as e
    join public.practice_area_authorisations as z on z.id = e.authorisation_id
    join public.attorney_profiles as ap on ap.id = z.attorney_id
    where e.id = p_notification.source_event_id
      and ap.user_id = p_notification.recipient_user_id;
    return v_role;
  end if;
  if p_notification.notification_type = 'complaint_received' then
    -- The complainant's role in the case; only the complainant receives it.
    select public.complaint_complainant_role(k.complainant_user_id, k.consultation_id, k.referral_id) into v_role
    from public.complaint_cases as k
    where k.id = p_notification.source_event_id
      and k.complainant_user_id = p_notification.recipient_user_id;
    return v_role;
  end if;
  v_consultation := public.notification_consultation_of(p_notification);
  select cp.user_id, ap.user_id into v_client, v_attorney
  from public.consultations as c
  join public.client_profiles as cp on cp.id = c.client_id
  join public.attorney_profiles as ap on ap.id = c.attorney_id
  where c.id = v_consultation;
  if p_notification.recipient_user_id = v_client then
    return 'client';
  elsif p_notification.recipient_user_id = v_attorney then
    return 'attorney';
  end if;
  return null;
end;
$function$;

create or replace function public.notification_link_path(p_notification public.notifications)
returns text
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_role text;
  v_consultation uuid;
  v_request uuid;
begin
  v_role := public.notification_recipient_role(p_notification);
  if v_role is null then
    return null;
  end if;
  if p_notification.notification_type in (
    'request_awaiting_decision', 'request_accepted', 'request_declined', 'request_expired'
  ) then
    return '/' || v_role || '/requests/' || p_notification.source_event_id::text;
  end if;
  if p_notification.notification_type = 'complaint_received' then
    return '/' || v_role || '/complaints';
  end if;
  if p_notification.notification_type in (
    'practice_area_information_requested', 'practice_area_request_decided', 'practice_area_status_changed'
  ) then
    -- DEV-001 pass 5: the attorney's own request page, or the practice areas page for a membership event.
    select e.request_id into v_request
    from public.practice_area_request_events as e
    where e.id = p_notification.source_event_id;
    if v_request is null then
      return '/attorney/practice-areas';
    end if;
    return '/attorney/practice-areas/requests/' || v_request::text;
  end if;
  v_consultation := public.notification_consultation_of(p_notification);
  if v_consultation is null then
    return null;
  end if;
  return '/' || v_role || '/consultations/' || v_consultation::text;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Reads.
-- ---------------------------------------------------------------------------

-- The caller's own memberships (aal2, an active User, the caller's own profile): one row per membership with its
-- jurisdiction (and whether it is on the waitlist and a licence is on file), practice area, status and window, the
-- subcategories held, the open request linked to it, the engine's result in the practice-area context now with the
-- reasons of every factor that is not met, and whether it is listed (an approved profile, a current approved
-- membership, an eligible result, a jurisdiction not on the waitlist and a presentable display name).
create function public.attorney_practice_area_standing()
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
  if public.current_session_aal2() is not true then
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
      and j.lifecycle_state <> 'waitlist'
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

-- The staff practice-area queue (25 rows and one more to tell whether another page follows; offset 0 to 100000):
--   waiting                requested memberships with no open request, and open requests submitted or under review,
--                          oldest submitted first;
--   information_requested  requests waiting for the attorney's information, oldest first;
--   decided                approved and denied requests, newest decision first;
--   memberships            authorised, suspended and revoked memberships, newest change first.
-- Each row is one the caller may review (manage_attorney_verification in its jurisdiction, aal2) and never the
-- caller's own attorney profile.
create function public.staff_practice_area_queue(p_tab text, p_offset integer)
returns table (
  authorisation_id uuid,
  request_id uuid,
  attorney_id uuid,
  display_name text,
  profile_state text,
  jurisdiction_id uuid,
  jurisdiction_name text,
  practice_area_name text,
  membership_status text,
  request_state text,
  request_kind text,
  origin text,
  submitted_at timestamptz,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_caller uuid;
begin
  if p_tab is null
     or p_tab not in ('waiting', 'information_requested', 'decided', 'memberships')
     or p_offset is null
     or p_offset not between 0 and 100000
     or public.has_manage_attorney_verification_scope(null, true) is not true then
    return;
  end if;
  select u.id into v_caller from public.users as u where u.auth_user_id = auth.uid();
  return query
  with rows as (
    select
      z.id as authorisation_id,
      r.id as request_id,
      z.attorney_id,
      p.display_name,
      p.profile_state,
      z.jurisdiction_id,
      j.name as jurisdiction_name,
      a.name as practice_area_name,
      z.status as membership_status,
      r.state as request_state,
      r.request_kind,
      r.origin,
      coalesce(r.submitted_at, z.requested_at) as submitted_at,
      coalesce(r.updated_at, z.updated_at) as updated_at,
      coalesce(r.decided_at, z.decided_at) as decided_at
    from public.practice_area_authorisations as z
    join public.attorney_profiles as p on p.id = z.attorney_id
    join public.jurisdictions as j on j.id = z.jurisdiction_id
    join public.practice_areas as a on a.id = z.practice_area_id
    left join public.practice_area_requests as r
      on r.authorisation_id = z.id
     and p_tab <> 'memberships'
     and r.state in (
       case p_tab when 'waiting' then 'submitted' when 'information_requested' then 'information_requested' else 'approved' end,
       case p_tab when 'waiting' then 'under_review' when 'information_requested' then 'information_requested' else 'denied' end
     )
    where public.has_manage_attorney_verification_scope(z.jurisdiction_id, false)
      and p.user_id is distinct from v_caller
      and case p_tab
        when 'waiting' then
          r.id is not null
          or (
            z.status = 'requested'
            and z.decided_at is null
            and not exists (
              select 1 from public.practice_area_requests as x
              where x.authorisation_id = z.id
                and x.request_kind = 'area'
                and x.state in ('submitted', 'under_review', 'information_requested')
            )
          )
        when 'memberships' then z.status in ('authorised', 'suspended', 'revoked')
        else r.id is not null
      end
  )
  select
    w.authorisation_id, w.request_id, w.attorney_id, w.display_name, w.profile_state, w.jurisdiction_id,
    w.jurisdiction_name, w.practice_area_name, w.membership_status, w.request_state, w.request_kind, w.origin,
    w.submitted_at, w.updated_at
  from rows as w
  order by
    case when p_tab in ('waiting', 'information_requested') then w.submitted_at end asc nulls last,
    case when p_tab = 'decided' then w.decided_at end desc nulls last,
    case when p_tab = 'memberships' then w.updated_at end desc nulls last,
    w.authorisation_id, w.request_id
  offset p_offset
  limit 26;
end;
$function$;

-- One membership for its reviewer (manage_attorney_verification in its jurisdiction, aal2; never the caller's own
-- attorney profile): the membership with its attorney's display name and profile stage, its jurisdiction and practice
-- area, and the names of the attorney's other current approved practice areas (in any jurisdiction the caller may
-- review). Nothing for anyone else.
create function public.staff_practice_area_review(p_authorisation_id uuid)
returns table (
  authorisation_id uuid,
  attorney_id uuid,
  display_name text,
  profile_state text,
  jurisdiction_id uuid,
  jurisdiction_name text,
  practice_area_id uuid,
  practice_area_name text,
  status text,
  requested_at timestamptz,
  decided_at timestamptz,
  effective_from timestamptz,
  effective_until timestamptz,
  updated_at timestamptz,
  approved_areas text[]
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    z.id, z.attorney_id, p.display_name, p.profile_state, z.jurisdiction_id, j.name, z.practice_area_id, a.name,
    z.status, z.requested_at, z.decided_at, z.effective_from, z.effective_until, z.updated_at,
    coalesce(
      array(
        select o_a.name || ' (' || o_j.name || ')'
        from public.practice_area_authorisations as o
        join public.practice_areas as o_a on o_a.id = o.practice_area_id
        join public.jurisdictions as o_j on o_j.id = o.jurisdiction_id
        where o.attorney_id = z.attorney_id
          and o.id <> z.id
          and public.practice_area_membership_current(o.attorney_id, o.jurisdiction_id, o.practice_area_id, clock_timestamp())
          and public.has_manage_attorney_verification_scope(o.jurisdiction_id, false)
        order by o_a.name collate "C", o_j.name collate "C"
      ),
      array[]::text[]
    )
  from public.practice_area_authorisations as z
  join public.attorney_profiles as p on p.id = z.attorney_id
  join public.jurisdictions as j on j.id = z.jurisdiction_id
  join public.practice_areas as a on a.id = z.practice_area_id
  where z.id = p_authorisation_id
    and public.has_manage_attorney_verification_scope(z.jurisdiction_id, false)
    and p.user_id is distinct from (select u.id from public.users as u where u.auth_user_id = auth.uid());
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments of the new functions.
-- ---------------------------------------------------------------------------

do $privileges$
declare
  v_signature text;
begin
  foreach v_signature in array array[
    'public.practice_area_event(uuid, uuid, text, text, text)',
    'public.practice_area_audit(uuid, text, text, text, uuid, jsonb, jsonb, uuid)',
    'public.practice_area_notify(uuid, text, uuid)',
    'public.practice_area_request_submit_check(public.practice_area_requests)',
    'public.practice_area_request_apply_submission(public.practice_area_requests, uuid)',
    'public.practice_area_apply_subcategories(uuid, uuid[], uuid[])',
    'public.practice_area_deny_subcategories(uuid, uuid[])'
  ]
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_signature);
  end loop;
  foreach v_signature in array array[
    'public.attorney_save_practice_area_request(uuid, timestamptz, uuid, uuid, text, text, jsonb, text[], uuid[])',
    'public.attorney_submit_practice_area_request(uuid, timestamptz)',
    'public.attorney_withdraw_practice_area_request(uuid, timestamptz)',
    'public.attorney_set_practice_subcategory(uuid, uuid, boolean)',
    'public.resource_begin_practice_area_document(uuid, text, bigint, text)',
    'public.attorney_detach_practice_area_document(uuid, uuid)',
    'public.staff_review_practice_area(uuid, uuid, timestamptz, text, timestamptz, timestamptz, uuid[], text, text)',
    'public.attorney_practice_area_standing()',
    'public.staff_practice_area_queue(text, integer)',
    'public.staff_practice_area_review(uuid)'
  ]
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_signature);
    execute format('grant execute on function %s to authenticated', v_signature);
  end loop;
end;
$privileges$;

comment on function public.attorney_save_practice_area_request(uuid, timestamptz, uuid, uuid, text, text, jsonb, text[], uuid[]) is
  'DEV-001: creates or revises one of the caller''s own practice-area requests (aal2), snapshotting the requirements in force: created | applied | invalid | denied | locked | conflict | configuration_unavailable | rate_limited.';
comment on function public.attorney_submit_practice_area_request(uuid, timestamptz) is
  'DEV-001: submits one of the caller''s own supplemental drafts or information-requested requests (aal2): applied | invalid | denied | locked | conflict | configuration_unavailable | requirements_changed | incomplete. Never approves anything.';
comment on function public.attorney_withdraw_practice_area_request(uuid, timestamptz) is
  'DEV-001: withdraws one of the caller''s own open practice-area requests (aal2), with its requested membership: applied | invalid | denied | locked | conflict.';
comment on function public.attorney_set_practice_subcategory(uuid, uuid, boolean) is
  'DEV-001: selects or removes an ordinary subcategory, or removes an approved one, on one of the caller''s own approved memberships (aal2): applied | unchanged | invalid | denied | locked.';
comment on function public.resource_begin_practice_area_document(uuid, text, bigint, text) is
  'DEV-001: begins one supporting document upload for one of the caller''s own editable practice-area requests whose requirements allow documents (aal2): created | invalid | denied | locked.';
comment on function public.attorney_detach_practice_area_document(uuid, uuid) is
  'DEV-001: detaches one supporting document from one of the caller''s own editable practice-area requests (aal2): applied | invalid | denied | locked | not_found.';
comment on function public.staff_review_practice_area(uuid, uuid, timestamptz, text, timestamptz, timestamptz, uuid[], text, text) is
  'DEV-001: one staff action on a practice-area membership and its request (manage_attorney_verification in its jurisdiction, aal2; never the caller''s own profile): start_review | request_information | approve | deny | suspend | reinstate | revoke. applied | invalid | denied | locked | conflict.';
comment on function public.attorney_practice_area_standing() is
  'DEV-001: the caller''s own practice-area memberships (aal2) with jurisdiction restrictions, held subcategories, the open request, the engine result and reasons, and whether each is listed.';
comment on function public.staff_practice_area_queue(text, integer) is
  'DEV-001: the staff practice-area queue (waiting | information_requested | decided | memberships; 25 rows and one more) of rows in the caller''s verification scope, never the caller''s own profile.';
comment on function public.staff_practice_area_review(uuid) is
  'DEV-001: one practice-area membership for its reviewer (manage_attorney_verification in its jurisdiction, aal2; never the caller''s own profile) with the attorney''s display name and stage and their other current approved practice areas.';
