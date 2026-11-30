-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- application and withdrawal notifications (pass 7; the owner's requirement of 2026-11-29: an applicant hears of the
-- application's submission, a request for more information, approval and suspension; the attorney a consultation
-- request had reached hears of its withdrawal; hosted run observation O3).
--
-- No relation, column, trigger, policy, policy type, capability or seed is added. The S10 vocabulary gains exactly
-- four notification types, each with its one source event:
--   request_withdrawn                  consultation_request.withdrawn
--     the attorney the Request had reached (it was awaiting the attorney's decision: the S8 decision_request_offered
--     rule), when the client withdraws it;
--   application_submitted              attorney_profile.application_submitted
--     the applicant, when the application is submitted (applicant -> under_review);
--   application_information_requested  attorney_profile.information_requested
--     the applicant, when staff request more information (under_review -> applicant);
--   application_status_changed         attorney_profile.stage_changed
--     the attorney, when staff approve, suspend, reinstate or remove the profile.
-- The three application types are sourced from the audit event the change already writes (so every round is unique:
-- a second information request or a resubmission is a new event, and a refused or repeated call writes none). Each
-- creates one in-app and one email Notification through notification_emit (S10, unchanged): the same outbox,
-- delivery job, attempts, observations, center and exception-guarded creation, so a notification problem never fails
-- or changes the change itself. The email is the fixed minimal template of its type (the application adapter): no
-- outcome, no reason, no name; only a link to the recipient's notification center. The in-app link is the attorney's
-- own Request page (request_withdrawn), the application status page (submission, information request, and a stage
-- decision that leaves the profile other than approved) or the Overview (a decision that leaves it approved).
--
-- Replaced forward (signature, volatility, security mode, search_path, lock timeout, owner, privileges and comment
-- kept; each body copied byte-for-byte from its latest definition, with only the marked lines added: a variable, the
-- audit insert's returning clause where the audit event is the source, and the emission):
-- - attorney_submit_application (20261203020000);
-- - staff_change_profile_stage (20261127110000): approve, request_information and suspend;
-- - staff_change_attorney_lifecycle (20261127110000): reinstate and remove;
-- - request_withdraw (20261122030000): whether the Request had reached the attorney is read before it changes;
-- - the notification vocabulary (notifications_type_v3_check -> notifications_type_v4_check, notification_types,
--   notification_recipient_role, notification_link_path; 20261203020000): the four pairs and their recipients and
--   links; every earlier pair, recipient rule and link unchanged.
-- Every outcome of the four commands, every lock, refusal and audit event is unchanged.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies (and the v3
-- check once no Notification of the four types exists); no row written here is changed by any later step.

-- ---------------------------------------------------------------------------
-- The notification vocabulary (20261203020000), replaced forward with four types.
-- ---------------------------------------------------------------------------

alter table public.notifications
  drop constraint notifications_type_v3_check,
  add constraint notifications_type_v4_check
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
        or (notification_type = 'request_withdrawn' and source_event_type = 'consultation_request.withdrawn')
        or (notification_type = 'application_submitted' and source_event_type = 'attorney_profile.application_submitted')
        or (notification_type = 'application_information_requested' and source_event_type = 'attorney_profile.information_requested')
        or (notification_type = 'application_status_changed' and source_event_type = 'attorney_profile.stage_changed')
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
    'request_withdrawn', 'application_submitted', 'application_information_requested', 'application_status_changed',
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
  if p_notification.notification_type = 'request_withdrawn' then
    -- DEV-001 pass 7: the attorney the withdrawn Request had reached; only that attorney receives it.
    select 'attorney' into v_role
    from public.consultation_requests as r
    join public.attorney_profiles as ap on ap.id = r.selected_attorney_id
    where r.id = p_notification.source_event_id
      and ap.user_id = p_notification.recipient_user_id;
    return v_role;
  end if;
  if p_notification.notification_type in (
    'application_submitted', 'application_information_requested', 'application_status_changed'
  ) then
    -- DEV-001 pass 7: the attorney whose own profile the audited stage event concerns; only that attorney receives it.
    select 'attorney' into v_role
    from public.audit_events as a
    join public.attorney_profiles as ap on ap.id = a.resource_id
    where a.id = p_notification.source_event_id
      and a.resource_type = 'attorney_profile'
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
  v_stage text;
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
  if p_notification.notification_type = 'request_withdrawn' then
    -- DEV-001 pass 7: the attorney's own Request page.
    return '/attorney/requests/' || p_notification.source_event_id::text;
  end if;
  if p_notification.notification_type in ('application_submitted', 'application_information_requested') then
    -- DEV-001 pass 7: the attorney's own application status page.
    return '/attorney/application';
  end if;
  if p_notification.notification_type = 'application_status_changed' then
    -- DEV-001 pass 7: the Overview once the event made the profile approved, otherwise the application status page.
    select a.after_snapshot ->> 'profile_state' into v_stage
    from public.audit_events as a
    where a.id = p_notification.source_event_id;
    if v_stage = 'approved' then
      return '/attorney/dashboard';
    end if;
    return '/attorney/application';
  end if;
  v_consultation := public.notification_consultation_of(p_notification);
  if v_consultation is null then
    return null;
  end if;
  return '/' || v_role || '/consultations/' || v_consultation::text;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The application submission (20261203020000), replaced forward with its Notification.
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
  v_event uuid;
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

-- ---------------------------------------------------------------------------
-- The staff profile review (20261127110000), replaced forward with the applicant's Notification.
-- ---------------------------------------------------------------------------

create or replace function public.staff_change_profile_stage(
  p_attorney_id uuid,
  p_intent text,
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
  v_staff uuid;
  v_before public.attorney_profiles;
  v_after public.attorney_profiles;
  v_from text;
  v_to text;
  v_time timestamptz;
  v_event uuid;
begin
  if p_attorney_id is null
     or p_intent is null
     or p_intent not in ('approve', 'request_information', 'suspend')
     or (p_intent = 'request_information'
         and (p_message is null
              or not public.professional_text_within(p_message, 1000)
              or p_note is not null))
     or (p_intent <> 'request_information'
         and (p_message is not null
              or not public.professional_text_within(p_note, 500))) then
    return 'invalid';
  end if;
  v_from := case p_intent when 'suspend' then 'approved' else 'under_review' end;
  v_to := case p_intent
    when 'approve' then 'approved'
    when 'request_information' then 'applicant'
    else 'suspended'
  end;
  v_staff := public.lock_current_verification_staff(null);
  if v_staff is null then
    return 'denied';
  end if;
  select p.* into v_before
  from public.attorney_profiles as p
  where p.id = p_attorney_id
  for no key update;
  if not found or v_before.user_id = v_staff then
    return 'denied';
  end if;
  if v_before.profile_state is distinct from v_from then
    return 'locked';
  end if;
  -- MVP-001 S11 (MB section 19): approval waits for the human resolution of an open rejoin review.
  if p_intent = 'approve' then
    perform public.attorney_rejoin_detect(v_before.id);
    if public.attorney_rejoin_review_open(v_before.id) then
      return 'review_required';
    end if;
  end if;
  update public.attorney_profiles as p
  set profile_state = v_to
  where p.id = v_before.id
  returning p.* into v_after;
  v_time := clock_timestamp();
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_staff, 'staff',
    case when p_intent = 'request_information'
      then 'attorney_information_requested'
      else 'attorney_profile_state_changed' end,
    'attorney_profile', v_before.id,
    jsonb_build_object('profile_state', v_before.profile_state),
    case when p_intent = 'request_information'
      then jsonb_build_object(
        'profile_state', v_after.profile_state,
        'message_to_applicant', p_message
      )
      else jsonb_build_object(
        'profile_state', v_after.profile_state,
        'staff_note', p_note
      )
    end,
    'staff_review_' || p_intent, null, null, v_time
  )
  returning id into v_event;
  -- DEV-001 pass 7: the applicant's Notification (the information request or the stage decision), sourced from this
  -- change's audit event.
  perform public.notification_emit(
    v_before.user_id,
    case when p_intent = 'request_information'
      then 'application_information_requested'
      else 'application_status_changed' end,
    case when p_intent = 'request_information'
      then 'attorney_profile.information_requested'
      else 'attorney_profile.stage_changed' end,
    v_event
  );
  return 'applied';
end;
$function$;

-- ---------------------------------------------------------------------------
-- Reinstatement and removal (20261127110000), replaced forward with the attorney's Notification.
-- ---------------------------------------------------------------------------

create or replace function public.staff_change_attorney_lifecycle(
  p_attorney_id uuid,
  p_intent text,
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
  v_staff uuid;
  v_before public.attorney_profiles;
  v_to text;
  v_event uuid;
begin
  if p_attorney_id is null
     or p_intent is null
     or p_intent not in ('reinstate', 'remove')
     or p_note is null
     or not public.professional_text_within(p_note, 500) then
    return 'invalid';
  end if;
  v_to := case p_intent when 'reinstate' then 'approved' else 'removed' end;
  v_staff := public.lock_current_verification_staff(null);
  if v_staff is null then
    return 'denied';
  end if;
  select p.* into v_before
  from public.attorney_profiles as p
  where p.id = p_attorney_id
  for no key update;
  if not found or v_before.user_id = v_staff then
    return 'denied';
  end if;
  if not (
    (p_intent = 'reinstate' and v_before.profile_state = 'suspended')
    or (p_intent = 'remove' and v_before.profile_state in ('approved', 'suspended'))
  ) then
    return 'locked';
  end if;
  if p_intent = 'reinstate' and public.attorney_rejoin_review_open(v_before.id) then
    return 'review_required';
  end if;
  update public.attorney_profiles as p
  set profile_state = v_to
  where p.id = v_before.id;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_staff, 'staff', 'attorney_profile_state_changed', 'attorney_profile', v_before.id,
    jsonb_build_object('profile_state', v_before.profile_state),
    jsonb_build_object('profile_state', v_to, 'staff_note', p_note),
    'staff_review_' || p_intent, null, null, clock_timestamp()
  )
  returning id into v_event;
  -- DEV-001 pass 7: the attorney's Notification of the stage decision, sourced from this change's audit event.
  perform public.notification_emit(
    v_before.user_id, 'application_status_changed', 'attorney_profile.stage_changed', v_event
  );
  return 'applied';
end;
$function$;

-- ---------------------------------------------------------------------------
-- Request withdrawal (20261122030000), replaced forward with the attorney's Notification.
-- ---------------------------------------------------------------------------

create or replace function public.request_withdraw(p_request_id uuid)
returns table (outcome text)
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
  v_attorney uuid;
  v_state text;
  v_hold public.slot_holds;
  v_request public.consultation_requests;
  v_hold_answer text;
  v_jurisdiction uuid;
  v_reached boolean;
  v_recipient uuid;
begin
  if p_request_id is null then
    return query select 'invalid'::text;
    return;
  end if;
  select l.user_id, l.client_id into v_user, v_client from public.lock_current_client() as l;
  if v_client is null then
    return query select 'not_found'::text;
    return;
  end if;
  select r.selected_attorney_id into v_attorney
  from public.consultation_requests as r
  where r.id = p_request_id
    and r.client_id = v_client;
  if not found then
    return query select 'not_found'::text;
    return;
  end if;
  -- S4 lock order: the attorney's scheduling lock, then the Hold, then the Request.
  perform public.scheduling_lock_attorney(v_attorney);
  v_state := public.request_expire_if_due(p_request_id, false);
  if v_state = 'expired' then
    return query select 'expired'::text;
    return;
  end if;
  if v_state is null
     or v_state not in ('created', 'payment_authorized', 'slot_held', 'awaiting_attorney') then
    return query select 'not_withdrawable'::text;
    return;
  end if;
  select h.* into v_hold
  from public.slot_holds as h
  where h.consultation_request_id = p_request_id
  for update;
  select r.* into v_request
  from public.consultation_requests as r
  where r.id = p_request_id
  for update;
  -- DEV-001 pass 7: whether the Request had reached the attorney (the S8 rule), read before it changes.
  v_reached := coalesce(public.decision_request_offered(p_request_id), false);
  update public.consultation_requests as r
  set state = 'cancelled',
      cancelled_at = clock_timestamp()
  where r.id = p_request_id;
  if v_hold.id is not null and v_hold.released_at is null then
    v_hold_answer := public.scheduling_release_hold(v_hold.id);
  end if;
  select f.jurisdiction_id into v_jurisdiction from public.referrals as f where f.id = v_request.referral_id;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_user, 'client', 'consultation_request.withdrawn', 'consultation_request', p_request_id,
    jsonb_build_object('state', v_request.state),
    jsonb_build_object(
      'state', 'cancelled',
      'hold_id', v_hold.id,
      'hold_ended', v_hold_answer is not null
    ),
    'client_withdrawal', null, v_jurisdiction, clock_timestamp()
  );
  -- DEV-001 pass 7: the attorney a Request had reached is told it was withdrawn.
  if v_reached then
    select ap.user_id into v_recipient from public.attorney_profiles as ap where ap.id = v_attorney;
    perform public.notification_emit(
      v_recipient, 'request_withdrawn', 'consultation_request.withdrawn', p_request_id
    );
  end if;
  return query select 'withdrawn'::text;
end;
$function$;
