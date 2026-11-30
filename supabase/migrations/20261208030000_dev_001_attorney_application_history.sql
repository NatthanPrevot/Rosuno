-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- attorney's own application history, for the attorney's professional setup page (pass 11; the owner's UI/UX design,
-- Apply.dc.html "Application history"; PASS3 A-APP-5).
--
-- The application's stage changes are recorded as audit events on the attorney's own Attorney Profile: the
-- submission (attorney_application_submitted, attorney_submit_application), a request for more information
-- (attorney_information_requested, staff_change_profile_stage) and a stage decision (attorney_profile_state_changed,
-- staff_change_profile_stage and staff_change_attorney_lifecycle). The attorney's professional setup shows the
-- current stage and the information requests' messages, but no read answers the attorney when each step happened.
--
-- Added: public.attorney_application_history() (authenticated only; language sql, stable, security definer, the
-- pinned search_path pg_catalog, pg_temp; no argument). At most 51 rows (the 50 the page shows and the one that says
-- older ones exist), newest first (by occurrence, then id): for the caller's own Attorney Profile, each of those three
-- audit events with its occurrence instant, its kind (submitted, information_requested or stage_changed) and the
-- profile stage before and after it, as the event recorded them.
-- - Authorization: that of the attorney's own application read (the professional setup: an active User and that
--   User's own Attorney Profile in the applicant, under_review or approved stage, at aal2, the stepped-up session the
--   professional setup page requires). An unknown caller, a User that is not active, a suspended or removed profile,
--   an aal1 session, a client, staff and anon or service_role (no EXECUTE) get nothing. No argument names a record,
--   so a guessed identifier can never name someone else's.
-- - Left out: the actor (never a staff member's identity), the staff note, the message to the applicant (the
--   professional setup shows the information requests' messages under its own read), the reason code, any other
--   audit event and every other profile.
--
-- No relation, column, constraint, index, trigger, policy, type, policy type, capability code, seed or default is
-- added or changed, and no existing function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the function; it writes nothing.

create function public.attorney_application_history()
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
      and public.current_session_aal2() is true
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

revoke all on function public.attorney_application_history() from public, anon, authenticated, service_role;
grant execute on function public.attorney_application_history() to authenticated;

comment on function public.attorney_application_history() is
  'DEV-001 attorney application history (pass 11): the caller''s own newest 51 application audit events (submitted, information_requested, stage_changed) with the occurrence instant and the profile stage before and after; never the actor, a staff note or a message; the authorization of the attorney''s own application read (an active User''s own applicant, under_review or approved Attorney Profile at aal2); authenticated only.';
