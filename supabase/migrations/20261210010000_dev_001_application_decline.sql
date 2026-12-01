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
-- Also replaced forward, because a removed profile's open practice-area items can never be acted on
-- (staff_review_practice_area answers locked for a removed profile, whatever the request's origin) and would otherwise
-- stay in the staff queue for ever, after a decline or after the existing removal of an approved or suspended profile
-- alike (signature, volatility, security mode, search_path, owner, privileges and comment kept; each body copied
-- byte-for-byte with only the marked DEV-001 release 5 lines added):
-- - staff_practice_area_queue (20261203020000): its waiting and information_requested tabs leave out the memberships
--   and requests of a removed profile; the decided and memberships tabs keep them as history;
-- - staff_queue_counts (20261204020000): its practice_areas.waiting and practice_areas.information_requested counts
--   leave them out likewise, so each count still equals what its tab lists for the same caller.
-- No request, membership or event changes state: the decline writes exactly what it wrote before.
--
-- No relation, column, constraint, index, trigger, policy, type, policy type, capability code, seed or default is
-- added or changed, and no other function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the 20261205010000 body and the
-- earlier bodies of the two staff reads; a profile already declined stays removed.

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

-- ---------------------------------------------------------------------------
-- The staff practice-area queue (20261203020000) and the queue counts (20261204020000): a removed profile's open items
-- are no longer waiting for staff.
-- ---------------------------------------------------------------------------

create or replace function public.staff_practice_area_queue(p_tab text, p_offset integer)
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
      -- DEV-001 release 5: a removed profile's open items leave the waiting and information-requested tabs (a declined
      -- application or a removal is final, and staff_review_practice_area answers locked for them); the decided and
      -- memberships tabs keep them as history.
      and (p_tab not in ('waiting', 'information_requested') or p.profile_state <> 'removed')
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

create or replace function public.staff_queue_counts()
returns table (queue text, value bigint, marker_at timestamptz)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_now timestamptz := clock_timestamp();
  v_caller uuid;
  v_family text;
begin
  if public.current_session_aal2() is not true then
    return;
  end if;
  if public.has_staff_capability('view_referral_operations', null, true) is true then
    return query
      select 'requests.awaiting_attorney'::text, count(*)::bigint,
        min(r.response_deadline_at) filter (where r.response_deadline_at > v_now)
      from public.consultation_requests as r
      join public.referrals as f on f.id = r.referral_id
      where r.state = 'awaiting_attorney'
        and public.has_staff_capability('view_referral_operations', f.jurisdiction_id, false);
  end if;
  if public.has_staff_capability('manage_consultation_operations', null, true) is true then
    return query
      select 'consultations.live'::text, count(*)::bigint, min(c.started_at)
      from public.consultations as c
      join public.consultation_requests as r on r.id = c.consultation_request_id
      join public.referrals as f on f.id = r.referral_id
      where c.state = 'live'
        and public.has_staff_capability('manage_consultation_operations', f.jurisdiction_id, false);
    return query
      select 'consultations.outcome_due'::text, count(*)::bigint, min(w.closes_at)
      from public.consultations as c
      join public.consultation_requests as r on r.id = c.consultation_request_id
      join public.referrals as f on f.id = r.referral_id
      left join public.bookings as k on k.consultation_id = c.id and k.status = 'confirmed'
      cross join lateral public.consultation_outcome_window(c.id, clock_timestamp()) as w
      where c.state in ('created', 'scheduled', 'ready', 'live')
        and case c.request_path
          when 'scheduled' then k.ends_at
          else coalesce(c.started_at, c.created_at) + make_interval(mins => r.requested_duration_minutes)
        end <= clock_timestamp()
        and public.has_staff_capability('manage_consultation_operations', f.jurisdiction_id, false)
        and w.closes_at is not null
        and w.closes_at <= clock_timestamp();
  end if;
  if public.has_manage_attorney_verification_scope(null, true) is true then
    return query
      select 'verification.under_review'::text, count(*)::bigint, min(a.updated_at)
      from public.attorney_profiles as a
      where a.profile_state = 'under_review'
        and public.compliance_profile_visible(a.id);
    select u.id into v_caller from public.users as u where u.auth_user_id = auth.uid();
    return query
      with tabs as (
        select t.tab, t.n
        from unnest(array['waiting', 'information_requested']) with ordinality as t(tab, n)
      ),
      rows as (
        select t.tab, coalesce(r.submitted_at, z.requested_at) as submitted_at
        from tabs as t
        cross join public.practice_area_authorisations as z
        join public.attorney_profiles as p on p.id = z.attorney_id
        join public.jurisdictions as j on j.id = z.jurisdiction_id
        join public.practice_areas as a on a.id = z.practice_area_id
        left join public.practice_area_requests as r
          on r.authorisation_id = z.id
         and r.state in (
           case t.tab when 'waiting' then 'submitted' else 'information_requested' end,
           case t.tab when 'waiting' then 'under_review' else 'information_requested' end
         )
        where public.has_manage_attorney_verification_scope(z.jurisdiction_id, false)
          and p.user_id is distinct from v_caller
          -- DEV-001 release 5: as staff_practice_area_queue, a removed profile's open items are not counted.
          and p.profile_state <> 'removed'
          and case t.tab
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
            else r.id is not null
          end
      )
      select 'practice_areas.' || t.tab, count(w.tab)::bigint, min(w.submitted_at)
      from tabs as t
      left join rows as w on w.tab = t.tab
      group by t.tab, t.n
      order by t.n;
  end if;
  if public.has_staff_capability('manage_complaints', null, true) is true then
    return query
      select 'complaints.' || s.state, count(k.id)::bigint, min(k.opened_at)
      from unnest(array['opened', 'in_review', 'escalated']) with ordinality as s(state, n)
      left join public.complaint_cases as k
        on k.state = s.state
       and public.has_staff_capability('manage_complaints', k.jurisdiction_id, false)
      group by s.state, s.n
      order by s.n;
  end if;
  if public.has_staff_capability('moderate_reviews', null, true) is true then
    return query
      select 'reviews.submitted'::text, count(*)::bigint, min(v.submitted_at)
      from public.reviews as v
      join public.consultations as c on c.id = v.consultation_id
      join public.consultation_requests as q on q.id = c.consultation_request_id
      join public.referrals as f on f.id = q.referral_id
      where v.state = 'submitted'
        and public.has_staff_capability('moderate_reviews', f.jurisdiction_id, false);
  end if;
  if public.has_staff_capability('manage_data_requests', null, false) is true then
    return query
      select 'data_requests.' || s.state, count(d.id)::bigint, min(d.submitted_at)
      from unnest(array['submitted', 'in_review']) with ordinality as s(state, n)
      left join public.data_requests as d on d.state = s.state
      group by s.state, s.n
      order by s.n;
  end if;
  if public.has_staff_capability('manage_financial_operations', null, false) is true then
    return query
      select 'finance.exceptions_open'::text, count(*)::bigint, min(e.detected_at)
      from public.reconciliation_exceptions as e
      where public.exception_family(e.exception_type) = 'financial'
        and e.status = 'open';
    return query
      select 'finance.disputes_open'::text, count(*)::bigint, min(e.detected_at)
      from public.reconciliation_exceptions as e
      where public.exception_family(e.exception_type) = 'financial'
        and e.exception_type = 'dispute_opened'
        and e.status = 'open';
  end if;
  foreach v_family in array array['compliance', 'operations']
  loop
    if public.has_staff_capability(public.exception_family_capability(v_family), null, false) is true then
      return query
        select 'review_exceptions.' || v_family, count(*)::bigint, min(e.detected_at)
        from public.reconciliation_exceptions as e
        where public.exception_family(e.exception_type) = v_family
          and e.status = 'open';
    end if;
  end loop;
  if public.has_staff_capability('approve_break_glass', null, true) is true then
    return query
      select 'break_glass.requested'::text, count(*)::bigint, min(g.requested_at)
      from public.break_glass_grants as g
      where public.break_glass_state(g.approved_at, g.expires_at, g.revoked_at, statement_timestamp()) = 'requested'
        and public.has_staff_capability(
          'approve_break_glass',
          public.break_glass_resource_jurisdiction(g.resource_type, g.resource_id),
          false
        );
  end if;
  if public.has_staff_capability('view_operations', null, false) is true then
    return query
      select 'operations.jobs_escalated'::text, count(*)::bigint, min(coalesce(j.failed_at, j.created_at))
      from public.operational_jobs as j
      where j.state = 'escalated';
    return query
      select 'operations.notifications_failed'::text, count(*)::bigint, min(coalesce(x.failed_at, x.created_at))
      from public.notifications as x
      where x.channel = 'email'
        and x.state = 'permanently_failed';
  end if;
end;
$function$;
