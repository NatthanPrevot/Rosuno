-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes. A booking needs a legal matter in one of the attorney's approved practice areas (the owner's decision
-- D-B of 2026-12-07: require a match).
--
-- Found in the local journey run of release 6: a client booked an attorney with a legal matter in a practice area the
-- attorney does not practise in the booking's jurisdiction; the only open matter was attached without a check, and
-- neither the Referral nor the Request refused it.
--
-- Added (language sql, stable, the pinned search_path pg_catalog, pg_temp, every relation and function named by schema):
-- - public.booking_matter_matches(p_intake, p_attorney, p_jurisdiction, p_at), internal (security invoker, executable
--   by no API role): true exactly when the latest saved version (the highest revision number) of the legal matter
--   names a practice area and the attorney holds a current approved membership for that practice area in the
--   jurisdiction at p_at (practice_area_membership_current: authorised, in its effective window, the area active);
--   false otherwise, a matter with no saved version or whose latest version names no practice area ("not sure")
--   included.
-- - public.client_booking_matter_matches(p_attorney_id, p_jurisdiction_id, p_intake_ids), security definer,
--   executable by authenticated only: of the given legal matters (1 to 50 ids), those that are the calling active
--   client's own, open (submitted or active) and match the attorney in the jurisdiction now (booking_matter_matches),
--   by id; nothing for any other caller or argument. It answers only which of the client's own matters can be booked
--   with that attorney; whether an attorney practises an area in a jurisdiction is already public (the directory's
--   practice-area filter).
--
-- Redefined (create or replace; the same signatures, outcomes, grants and owners):
-- 1. public.request_create (latest 20261220030000_dev_001_scheduled_response_deadline): after the path check and
--    before any row is written, a Referral whose legal matter does not match its attorney in its jurisdiction now is
--    refused with the existing outcome not_available and the problem practice_area_mismatch. Nothing else changes.
-- 2. public.referral_create_filtered (only definition 20261204010000_dev_001_discovery_refinements), and with it the
--    legacy referral_create, which calls it: a legal matter that does not match the attorney in the jurisdiction now
--    is refused with the existing outcome not_available before any row is written. Nothing else changes.
-- request_create and referral_create_filtered are the only functions that create a Request or a Referral.
--
-- No relation, column, constraint, index, trigger, policy, type, capability code, seed or default is added or changed,
-- and nothing is written. A Request or Referral recorded before this migration is unchanged.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies of
-- request_create (20261220030000) and referral_create_filtered (20261204010000) and drop the two added functions.

create function public.booking_matter_matches(
  p_intake uuid,
  p_attorney uuid,
  p_jurisdiction uuid,
  p_at timestamptz
)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select coalesce((
    select r.practice_area_id is not null
      and public.practice_area_membership_current(p_attorney, p_jurisdiction, r.practice_area_id, p_at)
    from public.intake_revisions as r
    where r.intake_id = p_intake
    order by r.revision_number desc
    limit 1
  ), false);
$function$;

create function public.client_booking_matter_matches(
  p_attorney_id uuid,
  p_jurisdiction_id uuid,
  p_intake_ids uuid[]
)
returns table (intake_id uuid)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select i.id
  from public.intakes as i
  join public.client_profiles as c on c.id = i.client_id
  join public.users as u on u.id = c.user_id
  where u.auth_user_id = (select auth.uid())
    and u.account_state = 'active'
    and p_attorney_id is not null
    and p_jurisdiction_id is not null
    and coalesce(cardinality(p_intake_ids), 0) between 1 and 50
    and i.id = any (p_intake_ids)
    and i.state in ('submitted', 'active')
    and public.booking_matter_matches(i.id, p_attorney_id, p_jurisdiction_id, clock_timestamp())
  order by i.id;
$function$;

revoke all on function public.booking_matter_matches(uuid, uuid, uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.client_booking_matter_matches(uuid, uuid, uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.client_booking_matter_matches(uuid, uuid, uuid[]) to authenticated;

-- ---------------------------------------------------------------------------
-- request_create (latest 20261220030000_dev_001_scheduled_response_deadline.sql).
-- ---------------------------------------------------------------------------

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
      -- DEV-001 release 6 (pass 18a, owner decision register row 38): nor for one who has not gone live or has paused their listing.
      and public.attorney_marketplace_live(p.id)
  ) then
    return query select 'not_available'::text, null::uuid, 'not_listed'::text;
    return;
  end if;
  v_path := public.request_referral_path(p_referral_id);
  if v_path is distinct from p_path then
    return query select 'invalid'::text, null::uuid, null::text;
    return;
  end if;
  -- DEV-001 release 6 staging fixes (D-B): no Request (scheduled or Talk Now) unless the practice area of the latest
  -- saved version of the Referral's legal matter is one the attorney is approved for in the Referral's jurisdiction
  -- now (booking_matter_matches).
  if not public.booking_matter_matches(v_intake, v_referral.attorney_id, v_referral.jurisdiction_id, clock_timestamp()) then
    return query select 'not_available'::text, null::uuid, 'practice_area_mismatch'::text;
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
      -- DEV-001 release 6 staging fixes (M1): the response deadline becomes the Hold's expiry, which ends the
      -- scheduled Request when it passes (never later than the stored deadline: the Hold never outlives it).
      update public.consultation_requests as r
      set state = 'slot_held',
          response_deadline_at = least(
            r.response_deadline_at,
            (select h.expires_at from public.slot_holds as h where h.id = v_hold)
          )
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
-- referral_create_filtered (only definition 20261204010000_dev_001_discovery_refinements.sql).
-- ---------------------------------------------------------------------------

create or replace function public.referral_create_filtered(
  p_intake_id uuid,
  p_attorney_id uuid,
  p_jurisdiction_id uuid,
  p_practice_area_id uuid,
  p_path text,
  p_availability_filter text,
  p_page integer,
  p_modality text,
  p_duration_minutes integer,
  p_max_listed_price_minor bigint
)
returns table (outcome text, referral_id uuid)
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
  v_state text;
  v_attempts integer;
  v_ordinal integer;
  v_now timestamptz;
  v_referral uuid;
  v_candidate uuid;
  v_evaluation uuid;
  v_result text;
  v_evaluated integer := 0;
  v_pool integer := 0;
  v_pool_evaluation uuid;
  v_set jsonb;
  v_counts jsonb;
  v_client_context jsonb;
  v_platform_context jsonb;
  v_actor text;
  v_presented integer;
  v_selected_evaluation uuid;
  v_bookability_result text;
  v_bookability uuid;
  v_policy_references jsonb;
  -- DEV-001 pass 6: the client's offer refinements and the policies they are read against.
  v_refined boolean := num_nonnulls(p_modality, p_duration_minutes, p_max_listed_price_minor) > 0;
  v_platform jsonb;
  v_currency text;
begin
  if p_intake_id is null
     or p_attorney_id is null
     or p_jurisdiction_id is null
     or p_path is null
     or p_path not in ('instant', 'scheduled')
     or p_availability_filter is null
     or p_availability_filter not in ('any', 'instant', 'scheduled')
     or p_page is null
     or p_page not between 1 and 25
     or (p_modality is not null and p_modality collate "C" !~ '^[a-z][a-z0-9_]{1,31}$')
     or (p_duration_minutes is not null and p_duration_minutes not between 1 and 1440)
     or (p_max_listed_price_minor is not null
         and p_max_listed_price_minor not between 1 and 1000000000000) then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  select l.user_id, l.client_id into v_user, v_client from public.lock_current_client() as l;
  if v_client is null then
    return query select 'not_found'::text, null::uuid;
    return;
  end if;
  perform 1
  from public.intakes as i
  where i.id = p_intake_id
    and i.client_id = v_client
  for update;
  if not found then
    return query select 'not_found'::text, null::uuid;
    return;
  end if;
  v_state := public.intake_expire_if_due(p_intake_id);
  if v_state is null or v_state not in ('submitted', 'active') then
    return query select 'intake_not_ready'::text, null::uuid;
    return;
  end if;
  select count(*)::integer, coalesce(max(r.attempt_ordinal), 0)
  into v_attempts, v_ordinal
  from public.referrals as r
  where r.intake_id = p_intake_id;
  if v_attempts >= 50 then
    return query select 'rate_limited'::text, null::uuid;
    return;
  end if;
  if not exists (select 1 from public.jurisdictions as j where j.id = p_jurisdiction_id)
     or (p_practice_area_id is not null
         and not exists (
           select 1 from public.practice_areas as a where a.id = p_practice_area_id and a.active
         ))
     or exists (
       select 1 from public.attorney_profiles as p
       where p.id = p_attorney_id and p.user_id = v_user
     ) then
    return query select 'not_available'::text, null::uuid;
    return;
  end if;
  -- DEV-001 release 6 staging fixes (D-B): no Referral unless the practice area of the latest saved version of the
  -- legal matter is one the attorney is approved for in the jurisdiction now (booking_matter_matches).
  if not public.booking_matter_matches(p_intake_id, p_attorney_id, p_jurisdiction_id, clock_timestamp()) then
    return query select 'not_available'::text, null::uuid;
    return;
  end if;
  -- DEV-001 pass 6: a refinement needs the selected platform and jurisdiction fee policies and a permitted modality
  -- and duration, as an inactive practice area does.
  if v_refined then
    select x.parameters into v_platform
    from public.pricing_platform_policy(clock_timestamp()) as x
    where x.outcome = 'selected';
    select f.parameters ->> 'currency_code' into v_currency
    from public.pricing_fee_policy(p_jurisdiction_id, clock_timestamp()) as f
    where f.outcome = 'selected';
    if v_platform is null
       or v_currency is null
       or (p_modality is not null and not ((v_platform -> 'permitted_modalities') ? p_modality))
       or (p_duration_minutes is not null
           and not ((v_platform -> 'permitted_durations_minutes') @> to_jsonb(p_duration_minutes))) then
      return query select 'not_available'::text, null::uuid;
      return;
    end if;
  end if;
  begin
    v_now := clock_timestamp();
    v_ordinal := v_ordinal + 1;
    insert into public.referrals (
      intake_id, attorney_id, jurisdiction_id, attempt_ordinal, allocation_method
    ) values (
      p_intake_id, p_attorney_id, p_jurisdiction_id, v_ordinal, 'client_selected'
    )
    returning id into v_referral;

    -- The eligible-pool snapshot, from fresh decision-point evaluations.
    for v_candidate in
      select p.id
      from public.attorney_profiles as p
      join public.users as u on u.id = p.user_id
      where p.profile_state = 'approved'
        and u.account_state = 'active'
        and exists (
          select 1 from public.licenses as l
          where l.attorney_id = p.id and l.jurisdiction_id = p_jurisdiction_id
        )
      order by p.id
      limit 500
    loop
      select d.evaluation_id, d.result
      into v_evaluation, v_result
      from public.eligibility_record_decision_point(v_candidate, p_jurisdiction_id, null, v_now) as d;
      v_evaluated := v_evaluated + 1;
      if v_result = 'eligible' then
        insert into public.referral_eligible_pool_entries (
          referral_id, attorney_id, eligibility_evaluation_id, eligible_as_of, pool_reason
        ) values (
          v_referral, v_candidate, v_evaluation, v_now,
          jsonb_build_object('basis', 'eligible_at_selection', 'context', 'jurisdiction')
        );
        v_pool := v_pool + 1;
        if v_candidate = p_attorney_id then
          v_pool_evaluation := v_evaluation;
        end if;
      end if;
    end loop;

    -- The presented set, re-derived at selection from the pool and the client's filters.
    select coalesce(
             jsonb_agg(to_jsonb(s) order by s.display_position nulls last, s.attorney_id),
             '[]'::jsonb)
    into v_set
    from public.discovery_presented_set_filtered(
      p_jurisdiction_id, p_practice_area_id, p_availability_filter, v_referral,
      p_modality, p_duration_minutes, p_max_listed_price_minor
    ) as s;
    select jsonb_build_object(
             'presentable', count(*) filter (where (e ->> 'presentable')::boolean),
             'practice_area', count(*) filter (
               where (e ->> 'presentable')::boolean and (e ->> 'passes_practice_area')::boolean),
             'availability', count(*) filter (
               where (e ->> 'presentable')::boolean
                 and (e ->> 'passes_practice_area')::boolean
                 and (e ->> 'passes_availability')::boolean),
             'listed', count(*) filter (where e ->> 'display_position' is not null))
    into v_counts
    from jsonb_array_elements(v_set) as e;
    v_client_context := jsonb_build_object(
      'jurisdiction_id', p_jurisdiction_id,
      'practice_area_id', p_practice_area_id,
      'availability', p_availability_filter,
      'remaining_after', jsonb_build_object(
        'practice_area', v_counts -> 'practice_area',
        'availability', v_counts -> 'availability'
      )
    );
    -- DEV-001 pass 6: with a refinement, the client's own refinements and what remained after them (the S5 shape
    -- is unchanged without one).
    if v_refined then
      select v_counts || jsonb_build_object(
               'offer', count(*) filter (
                 where (e ->> 'presentable')::boolean
                   and (e ->> 'passes_practice_area')::boolean
                   and (e ->> 'passes_availability')::boolean
                   and (e ->> 'passes_offer')::boolean))
      into v_counts
      from jsonb_array_elements(v_set) as e;
      v_client_context := v_client_context
        || jsonb_build_object(
             'refinements', jsonb_strip_nulls(jsonb_build_object(
               'modality', p_modality,
               'duration_minutes', p_duration_minutes,
               'max_listed_price_minor', p_max_listed_price_minor,
               'currency_code', case when p_max_listed_price_minor is not null then v_currency end
             )),
             'remaining_after', (v_client_context -> 'remaining_after')
               || jsonb_build_object('offer', v_counts -> 'offer')
           );
    end if;
    v_platform_context := jsonb_build_object(
      'derivation', 'rederived_at_selection',
      'eligibility', 'pool_eligible_at_selection',
      'profile_state', 'approved',
      'account_state', 'active',
      'display_name', 'presentable',
      'order', 'display_name_then_id',
      'page', p_page,
      'page_size', 20,
      'candidate_bound', 500,
      'evaluated', v_evaluated,
      'pool_size', v_pool,
      'presentable', v_counts -> 'presentable',
      'listed', v_counts -> 'listed'
    );
    v_actor := case
      when p_practice_area_id is not null or p_availability_filter <> 'any' or v_refined then 'client'
      else 'platform'
    end;
    insert into public.referral_presentations (
      referral_id, attorney_id, display_position, client_filter_context,
      platform_presentation_filter_context, narrowing_actor, shown_at
    )
    select
      v_referral,
      (e ->> 'attorney_id')::uuid,
      (e ->> 'display_position')::integer,
      v_client_context,
      v_platform_context,
      v_actor,
      v_now
    from jsonb_array_elements(v_set) as e
    where e ->> 'display_position' is not null
      and (e ->> 'display_position')::integer between (p_page - 1) * 20 + 1 and p_page * 20;
    get diagnostics v_presented = row_count;
    if v_pool_evaluation is null or not exists (
      select 1
      from public.referral_presentations as rp
      where rp.referral_id = v_referral
        and rp.attorney_id = p_attorney_id
    ) then
      raise exception 'referral not available' using errcode = 'RS501';
    end if;

    -- Fresh eligibility for the selected scope and fresh Bookability for the chosen path.
    if p_practice_area_id is null then
      v_selected_evaluation := v_pool_evaluation;
    else
      select d.evaluation_id, d.result
      into v_selected_evaluation, v_result
      from public.eligibility_record_decision_point(
        p_attorney_id, p_jurisdiction_id, p_practice_area_id, v_now
      ) as d;
      if v_result is distinct from 'eligible' then
        raise exception 'referral not available' using errcode = 'RS501';
      end if;
    end if;
    if p_path = 'instant' then
      select b.result, b.evaluation_id
      into v_bookability_result, v_bookability
      from public.scheduling_evaluate_bookability(
        p_attorney_id, v_selected_evaluation, 'referral', v_referral, 'unselected', null, null
      ) as b;
    else
      select b.result, b.evaluation_id
      into v_bookability_result, v_bookability
      from public.scheduling_evaluate_scheduled_availability(
        p_attorney_id, v_selected_evaluation, 'referral', v_referral, 'unselected'
      ) as b;
    end if;
    if v_bookability_result is distinct from 'bookable' then
      raise exception 'referral not available' using errcode = 'RS501';
    end if;

    select e.policy_references into v_policy_references
    from public.eligibility_evaluations as e
    where e.id = v_selected_evaluation;
    insert into public.audit_events (
      actor_user_id, actor_type, action_code, resource_type, resource_id,
      before_snapshot, after_snapshot, reason_code, policy_references,
      jurisdiction_id, occurred_at
    ) values (
      v_user, 'client', 'referral.created', 'referral', v_referral,
      null,
      jsonb_build_object(
        'intake_id', p_intake_id,
        'attempt_ordinal', v_ordinal,
        'allocation_method', 'client_selected',
        'attorney_id', p_attorney_id,
        'request_path', p_path,
        'pool_size', v_pool,
        'presented', v_presented,
        'eligibility_evaluation_id', v_selected_evaluation,
        'bookability_evaluation_id', v_bookability
      ),
      null, v_policy_references, p_jurisdiction_id, clock_timestamp()
    );
  exception
    when sqlstate 'RS501' or foreign_key_violation then
      return query select 'not_available'::text, null::uuid;
      return;
  end;
  return query select 'created'::text, v_referral;
end;
$function$;


-- ---------------------------------------------------------------------------
-- Comments (restated, one sentence appended).
-- ---------------------------------------------------------------------------

comment on function public.booking_matter_matches(uuid, uuid, uuid, timestamptz) is
  'DEV-001 (internal): whether the practice area of the latest saved version of the legal matter is one the attorney holds a current approved membership for in the jurisdiction at the given instant; false without a saved version or a practice area.';
comment on function public.client_booking_matter_matches(uuid, uuid, uuid[]) is
  'DEV-001: of the given legal matters (1 to 50), those that are the calling active client''s own, open, and in a practice area the attorney is approved for in the jurisdiction now; nothing otherwise.';
comment on function public.request_create(uuid,text,text,integer,timestamp with time zone,text) is
  'MVP-001 S6: the client''s Consultation Request from one of their own Referrals, with fresh eligibility and Bookability, the immutable Fee Calculation from the attorney''s current offer and the Fee Policies, the recorded duration and optional message (PS-A3), the Hold for a scheduled Request, and one audit event; any refusal leaves nothing. Outcomes: created, invalid, not_found, intake_not_ready, already_requested, not_available, price_unavailable, price_not_permitted, duration_not_permitted, modality_not_permitted, policy_unavailable, message_not_permitted, message_too_long, cap_reached, too_late. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): only an attorney whose account has recorded a verified second factor (users.mfa_enrolled_at, written once) is listed or may be requested. DEV-001 release 6 (pass 18a, owner decision register row 38): only an attorney who has gone live (attorney_marketplace_listings live: the attorney''s own Go live once every requirement is met, until they pause it) is listed or may be requested; the listing is account and profile state, never the attorney''s session. DEV-001 release 6 staging fixes (M1): a scheduled Request''s response deadline is its Hold''s expiry (the earliest of the response window, the time before the slot, the Hold window and the quote''s validity), the instant that ends it. DEV-001 release 6 staging fixes (D-B): a Request is refused (not_available, practice_area_mismatch) unless the practice area of the latest saved version of its legal matter is one the attorney is approved for in the Referral''s jurisdiction now.';
comment on function public.referral_create_filtered(uuid, uuid, uuid, uuid, text, text, integer, text, integer, bigint) is
  'DEV-001: referral_create with the client''s offer refinements (modality, duration, listed-price ceiling), recorded with per-filter attribution in the presentation context; without one, exactly referral_create. Audited. Outcomes: created, invalid, not_found, intake_not_ready, not_available, rate_limited. DEV-001 release 6 staging fixes (D-B): a Referral is refused (not_available) unless the practice area of the latest saved version of the legal matter is one the attorney is approved for in the jurisdiction now.';
