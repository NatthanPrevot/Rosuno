-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- jurisdiction's lifecycle state in listing, booking and Talk Now (release 5; the owner's directive of 2026-11-30:
-- discovery, visibility, Talk Now and booking respect the jurisdictions where Rosuno is authorized and active; owner
-- decision register row 29, as narrowed by the directive: exclude suspended and restricted now, and do not require
-- live yet).
--
-- Until now only a jurisdiction on the waitlist listed nobody and allowed no Referral (MVP-001 S11, MB section 22);
-- a restricted or suspended jurisdiction with an eligibility policy still listed attorneys. From now on a jurisdiction
-- whose lifecycle_state is waitlist, restricted or suspended is closed to the marketplace: nobody is listed or
-- presented there, no public profile names it, no Referral can be created there, and no Request (scheduled or Talk
-- Now) is created from a Referral there. Every other state (unsupported, staged, ready, live) keeps exactly its
-- behaviour: live is not required (the owner decides that separately; Staging's synthetic jurisdiction is
-- unsupported). Eligibility is never decided by a client's location: the jurisdiction is the one the client names
-- for the matter, as before.
--
-- Added (internal: security invoker, stable, the pinned search_path pg_catalog, pg_temp; no API-role privilege):
-- public.jurisdiction_marketplace_closed(p_jurisdiction): whether the jurisdiction's lifecycle_state is waitlist,
-- restricted or suspended (an unknown jurisdiction answers false, as the waitlist condition did).
--
-- Replaced forward (signature, language, volatility, security mode, search_path, lock timeout, owner, privileges and
-- comment kept, except the comment of discovery_attorney_listed and the result and comment of
-- attorney_listing_readiness, restated below; each body copied byte-for-byte from its latest definition with only the
-- marked DEV-001 release 5 lines changed or added):
-- - discovery_attorney_listed and discovery_presented_set_filtered (20261204010000): the waitlist condition becomes
--   the closed condition (the directory, the filters, the card details, the attorney's listing readiness and the
--   presented set referral_create and referral_create_filtered check, so no Referral is created there);
-- - discovery_jurisdiction_listed and public_attorney_profile (20261127110000): likewise (the jurisdiction filter,
--   the public profile, its practice areas and its offers);
-- - request_create (20261123020000): a Referral whose jurisdiction is closed (a Referral created before the
--   jurisdiction closed) answers not_available with the problem jurisdiction_closed. The check runs after the client,
--   the Intake (and intake_expire_if_due) and the Referral are locked, as before, and after the jurisdiction row is
--   read FOR SHARE, and before the attorney's scheduling lock and before any Request, Hold or fee row is written. The
--   share lock closes the race with staff_change_jurisdiction_lifecycle, which takes the jurisdiction FOR NO KEY
--   UPDATE: a Request committed first is routed to review by the S8 jurisdiction_change_review trigger when the
--   lifecycle change commits (it then sees the committed Request), and a lifecycle change committed first is seen by
--   the check. Lock order: no function that locks a jurisdiction row (the lifecycle change, the launch gate and
--   authorization commands, the development Regulatory Mode activation) then waits for a client, Intake, Referral or
--   scheduling lock, and the S8 triggers lock nothing, so the order client, Intake, Referral, jurisdiction, attorney
--   adds no cycle.
-- - request_options and request_quote_preview (20261122020000) and request_slot_starts (20261127220000): the
--   client's option, price and slot reads for a Referral answer nothing (request_quote_preview: not_available, an
--   existing outcome) when its jurisdiction is closed, as request_create refuses it there;
-- - attorney_practice_area_standing (20261203020000): a membership is listed only where the jurisdiction is not
--   closed (it read the waitlist only), and license_on_file leaves out a licence claim the attorney withdrew
--   (20261210020000); the jurisdiction_waitlist column stays the waitlist fact it names;
-- - attorney_listing_readiness (20261209010000; dropped and created again because its result gains a column, with its
--   privileges restated exactly: authenticated only): a paused column after waitlist (the jurisdiction is closed but
--   not on the waitlist, that is restricted or suspended), so the attorney's listing gap says Rosuno is paused there;
--   and its licensed jurisdictions leave out a licence claim the attorney withdrew. Its comment is restated below.
-- Left unchanged on purpose: the staff reads that count or list the waitlist itself (staff_operations_summary,
-- staff_compliance_summary and staff_compliance_records: the MB section 22 waitlist membership), the lifecycle command
-- and its launch rules, and practice_area_request_submit_check's waitlist refusal (a write rule for practice-area
-- requests, not marketplace visibility).
-- Open Requests and Consultations in a jurisdiction whose state changes are routed to review by the existing S8
-- jurisdiction_change_review trigger, unchanged: what happens to them is counsel-gated (Payment Matrix rows 42-44), so
-- acceptance and consultation start are not changed here.
--
-- No relation, column, constraint, index, trigger, policy, type, policy type, capability code, seed or default is
-- added or changed, and no other function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies (and the
-- readiness read's earlier result) and drop the helper; it writes nothing.

-- ---------------------------------------------------------------------------
-- The closed states (internal).
-- ---------------------------------------------------------------------------

create function public.jurisdiction_marketplace_closed(p_jurisdiction uuid)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select exists (
    select 1 from public.jurisdictions as j
    where j.id = p_jurisdiction
      and j.lifecycle_state in ('waitlist', 'restricted', 'suspended')
  );
$function$;

-- ---------------------------------------------------------------------------
-- Listing and the presented set (20261204010000).
-- ---------------------------------------------------------------------------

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
  if v_refined then
    select x.parameters into v_platform
    from public.pricing_platform_policy(v_now) as x
    where x.outcome = 'selected';
    select f.parameters ->> 'currency_code' into v_currency
    from public.pricing_fee_policy(p_jurisdiction, v_now) as f
    where f.outcome = 'selected';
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
      exists (select 1 from public.scheduling_offered_windows(e.id, p_jurisdiction, 1)) as has_scheduled,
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

-- ---------------------------------------------------------------------------
-- The jurisdiction filter and the public profile (20261127110000).
-- ---------------------------------------------------------------------------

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
    and u.account_state = 'active';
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

-- ---------------------------------------------------------------------------
-- Request creation (20261123020000).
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
-- The client's option, price and slot reads (20261122020000, 20261127220000).
-- ---------------------------------------------------------------------------

create or replace function public.request_options(p_referral_id uuid)
returns table (modality text, duration_minutes integer)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select distinct o.modality, o.duration_minutes
  from public.request_client_referral(p_referral_id) as f
  cross join lateral (
    select x.modality, x.duration_minutes
    from public.pricing_attorney_offers(f.attorney_id) as x
    limit 200
  ) as o
  where f.requestable
    -- DEV-001 release 5: nothing in a jurisdiction on the waitlist, restricted or suspended (request_create refuses it).
    and not public.jurisdiction_marketplace_closed(f.jurisdiction_id)
    and o.modality ~ '^[a-z][a-z0-9_]{1,31}$'
    and o.duration_minutes between 1 and 1440
    and (
      select q.outcome
      from public.pricing_quote(f.attorney_id, f.jurisdiction_id, o.modality, o.duration_minutes, clock_timestamp())
        as q
    ) = 'priced'
  order by o.modality, o.duration_minutes
  limit 50;
$function$;

create or replace function public.request_slot_starts(
  p_referral_id uuid,
  p_modality text,
  p_duration_minutes integer
)
returns table (slot_start timestamptz, slot_end timestamptz)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
set jit = off
as $function$
#variable_conflict use_column
declare
  v_referral record;
  v_length interval;
  v_now timestamptz;
  v_to timestamptz;
begin
  if p_referral_id is null
     or p_modality is null
     or p_modality !~ '^[a-z][a-z0-9_]{1,31}$'
     or p_duration_minutes is null
     or p_duration_minutes not between 1 and 1440 then
    return;
  end if;
  select f.* into v_referral from public.request_client_referral(p_referral_id) as f;
  if not found or not v_referral.requestable or v_referral.request_path is distinct from 'scheduled'
     -- DEV-001 release 5: nor in a jurisdiction on the waitlist, restricted or suspended (request_create refuses it).
     or public.jurisdiction_marketplace_closed(v_referral.jurisdiction_id) then
    return;
  end if;
  if (
    select q.outcome
    from public.pricing_quote(
      v_referral.attorney_id, v_referral.jurisdiction_id, p_modality, p_duration_minutes, clock_timestamp()
    ) as q
  ) is distinct from 'priced' then
    return;
  end if;
  v_length := make_interval(mins => p_duration_minutes);
  v_now := clock_timestamp();
  v_to := v_now + interval '14 days';
  return query
  with rule_windows as materialized (
    select w.window_start, w.window_end
    from public.scheduling_expand_availability(
      v_referral.attorney_id,
      (v_now at time zone 'UTC')::date - 1,
      (v_to at time zone 'UTC')::date + 1
    ) as w
  )
  select s.start_at, s.start_at + v_length
  from (
    select g as start_at
    from public.scheduling_offered_windows(v_referral.attorney_id, v_referral.jurisdiction_id, 20) as w
    cross join lateral generate_series(
      to_timestamp((ceil(extract(epoch from w.window_start) / 1800) * 1800)::double precision),
      w.window_end - v_length,
      interval '30 minutes'
    ) as g
  ) as s
  where exists (
    select 1
    from rule_windows as r
    where r.window_start <= s.start_at
      and r.window_end >= s.start_at + v_length
  )
  order by s.start_at
  limit 20;
end;
$function$;

create or replace function public.request_quote_preview(
  p_referral_id uuid,
  p_path text,
  p_modality text,
  p_duration_minutes integer,
  p_slot_start timestamptz
)
returns table (
  outcome text,
  attorney_listed_price_minor bigint,
  client_fee_minor bigint,
  tax_or_other_required_fee_minor bigint,
  total_client_amount_minor bigint,
  currency_code text,
  quote_validity_seconds integer
)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_referral record;
  v_quote record;
begin
  if p_referral_id is null
     or p_path is null
     or p_path not in ('instant', 'scheduled')
     or p_modality is null
     or p_modality !~ '^[a-z][a-z0-9_]{1,31}$'
     or p_duration_minutes is null
     or p_duration_minutes not between 1 and 1440
     or (p_path = 'scheduled' and p_slot_start is null)
     or (p_path = 'instant' and p_slot_start is not null) then
    return query select 'invalid'::text, null::bigint, null::bigint, null::bigint, null::bigint, null::text,
      null::integer;
    return;
  end if;
  select f.* into v_referral from public.request_client_referral(p_referral_id) as f;
  if not found then
    return query select 'not_found'::text, null::bigint, null::bigint, null::bigint, null::bigint, null::text,
      null::integer;
    return;
  end if;
  if v_referral.request_id is not null then
    return query select 'already_requested'::text, null::bigint, null::bigint, null::bigint, null::bigint,
      null::text, null::integer;
    return;
  end if;
  if v_referral.request_path is distinct from p_path then
    return query select 'invalid'::text, null::bigint, null::bigint, null::bigint, null::bigint, null::text,
      null::integer;
    return;
  end if;
  if not v_referral.requestable
     -- DEV-001 release 5: nor in a jurisdiction on the waitlist, restricted or suspended (request_create refuses it).
     or public.jurisdiction_marketplace_closed(v_referral.jurisdiction_id) then
    return query select 'not_available'::text, null::bigint, null::bigint, null::bigint, null::bigint,
      null::text, null::integer;
    return;
  end if;
  select q.* into v_quote
  from public.pricing_quote(
    v_referral.attorney_id, v_referral.jurisdiction_id, p_modality, p_duration_minutes, clock_timestamp()
  ) as q;
  if v_quote.outcome is distinct from 'priced' then
    return query select v_quote.outcome, null::bigint, null::bigint, null::bigint, null::bigint, null::text,
      null::integer;
    return;
  end if;
  return query select
    'priced'::text,
    v_quote.attorney_listed_price_minor,
    v_quote.client_fee_minor,
    v_quote.tax_or_other_required_fee_minor,
    v_quote.total_client_amount_minor,
    v_quote.currency_code,
    v_quote.quote_validity_seconds;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The attorney's own practice-area standing (20261203020000) and listing readiness (20261209010000).
-- ---------------------------------------------------------------------------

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

drop function public.attorney_listing_readiness();

create function public.attorney_listing_readiness()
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
      and public.current_session_aal2() is true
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

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.jurisdiction_marketplace_closed(uuid)
  from public, anon, authenticated, service_role;

comment on function public.jurisdiction_marketplace_closed(uuid) is
  'DEV-001 release 5 (internal): whether the jurisdiction''s lifecycle_state is waitlist, restricted or suspended (closed to the marketplace: nobody listed or presented, no Referral, no Request); an unknown jurisdiction answers false. Executable by no API role.';
comment on function public.discovery_attorney_listed(uuid, uuid) is
  'DEV-001 (internal): whether the attorney is listed in the jurisdiction now (the jurisdiction not on the waitlist, restricted or suspended (release 5); among the first 500 candidates by profile id; presentable display name; eligible now).';
revoke all on function public.attorney_listing_readiness() from public, anon, authenticated, service_role;
grant execute on function public.attorney_listing_readiness() to authenticated;
comment on function public.attorney_listing_readiness() is
  'DEV-001 attorney listing readiness (release 4; release 5: the paused state, and withdrawn licence claims left out): for the caller''s own Attorney Profile, per licensed jurisdiction (at most 20), whether it is listed now (discovery_attorney_listed), the waitlist state, whether Rosuno is paused there (restricted or suspended), whether the display name is presentable, the live eligibility result with each factor''s and record''s outcome and reason code (never a policy value, version or evidence id), each membership''s status and whether the practice-area filter shows it, the number of visible current offers and whether a window is offered; an active User''s own applicant, under_review or approved Attorney Profile at aal2; authenticated only.';
