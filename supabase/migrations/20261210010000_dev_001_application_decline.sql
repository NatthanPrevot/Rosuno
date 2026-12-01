-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): "Decline
-- application" (release 5; the owner's directive of 2026-11-30, "Approve application. Request changes. Decline
-- application."; owner decision register row 30).
--
-- Until now the review had approve and request_information for an application under review, and removal
-- (staff_change_attorney_lifecycle) only for an approved or suspended profile, so an application that will not be
-- approved could only be returned to the applicant. The data model's profile stages are unchanged: a declined
-- application is a removed profile, which is final (no command moves a removed profile anywhere).
--
-- Replaced forward: public.staff_change_profile_stage (20261205010000; signature, volatility, security mode,
-- search_path, lock timeout, owner, privileges and comment kept; the body copied byte-for-byte with only the marked
-- DEV-001 release 5 lines added). One intent is added:
-- - decline: under_review -> removed, under exactly the rule of the other intents (the caller's User, Staff Profile
--   and a global manage_attorney_verification grant locked FOR SHARE at aal2 through
--   lock_current_verification_staff(null); never on the caller's own Attorney Profile; the profile locked FOR NO KEY
--   UPDATE; any other stage answers locked). It needs a message to the applicant (1 to 1000 characters, the bound of
--   a request for more information) and takes an optional staff note (at most 500 characters). Its audit event is
--   attorney_profile_state_changed with the reason staff_review_decline, the stage before and after, the message to
--   the applicant and the staff note; its Notification is the applicant's application_status_changed (pass 7),
--   linked to the application status page because the profile is not approved. Removal changes only the profile's
--   stage: every licence, insurance record, evidence item, practice-area membership and request, and every audit event
--   stays exactly as it was. Reapplying is not a command here (through Rosuno support only).
-- Every other intent, outcome, lock, refusal, audit event and Notification is unchanged.
--
-- No relation, column, constraint, index, trigger, policy, type, policy type, capability code, seed or default is
-- added or changed, and no other function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the 20261205010000 body; a
-- profile already declined stays removed.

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
     or p_intent not in ('approve', 'request_information', 'suspend', 'decline')
     or (p_intent = 'request_information'
         and (p_message is null
              or not public.professional_text_within(p_message, 1000)
              or p_note is not null))
     -- DEV-001 release 5: a decline carries a required message to the applicant and an optional staff note.
     or (p_intent = 'decline'
         and (p_message is null
              or not public.professional_text_within(p_message, 1000)
              or not public.professional_text_within(p_note, 500)))
     or (p_intent not in ('request_information', 'decline')
         and (p_message is not null
              or not public.professional_text_within(p_note, 500))) then
    return 'invalid';
  end if;
  v_from := case p_intent when 'suspend' then 'approved' else 'under_review' end;
  v_to := case p_intent
    when 'approve' then 'approved'
    when 'request_information' then 'applicant'
    -- DEV-001 release 5: a declined application is removed (final).
    when 'decline' then 'removed'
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
      -- DEV-001 release 5: the decline's message to the applicant and staff note.
      when p_intent = 'decline'
      then jsonb_build_object(
        'profile_state', v_after.profile_state,
        'message_to_applicant', p_message,
        'staff_note', p_note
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
