-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, phase P3 (rescheduling as a time change), step 3: the time-change notifications (S10 outbox). GMP v1.1
-- section 7.1, capability E, grant DEV-001; the owner's answers of 2026-12-07 (PHASES-ADDENDUM: the notification types
-- sequenced across the phases, the type check bumped once per migration that adds types, in phase order; time changes
-- are transactional and always sent; a withdrawal tells the attorney through one new type). No value is introduced;
-- whether a type is critical stays configuration (critical_notification_types, unchanged).
--
-- Anti-duplication: no relation is added; the four notices use the existing outbox (notification_emit, one row per
-- recipient, channel, type and source event; replay adds nothing) and the existing vocabulary functions. Email
-- preferences (notification_email_wanted) govern only the reminder: a time-change notice is always sent.
--
-- Added (each pair's source is the time change, consultation_time_changes.id):
-- - time_change_requested <- consultation_time_change.requested -> the attorney (link: /attorney/requests#time-change-<id>);
-- - time_change_accepted <- consultation_time_change.accepted -> the client (link: the client's Consultation);
-- - time_change_not_accepted <- consultation_time_change.declined | consultation_time_change.lapsed -> the client (link:
--   the client's Consultation);
-- - time_change_withdrawn <- consultation_time_change.withdrawn -> the attorney (link: the attorney's Consultation).
-- A change closed because its Consultation left scheduled notifies no one (consultation_cancelled already does).
--
-- 1. notifications_type_v7_check -> notifications_type_v8_check: the four pairs; every v7 pair unchanged.
-- Replaced forward (create or replace; the same signatures, results, languages, volatilities, security modes,
-- search_paths, owners and privileges; each body copied from its latest definition with only the marked changes):
-- 2. public.notification_types (latest 20261222050000): the four types.
-- 3. public.notification_consultation_of (latest 20261222050000): the time change's Consultation.
-- 4. public.notification_recipient_role (latest 20261221060000): the time change's attorney or client only.
-- 5. public.notification_link_path (latest 20261221060000): the attorney's pending item for a requested change.
-- Added:
-- 6. public.time_change_notification_events() (trigger consultation_time_changes_notification_events, AFTER INSERT OR
--    UPDATE OF state on consultation_time_changes; security definer, as the other notification triggers, executable by
--    no API role): emits the notice of the row's new state through notification_emit (exception-guarded there).
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies and drop the
-- trigger, and restore the v7 check once no Notification of the four types exists.

-- ---------------------------------------------------------------------------
-- 1. The vocabulary (v7 -> v8).
-- ---------------------------------------------------------------------------

alter table public.notifications
  drop constraint notifications_type_v7_check,
  add constraint notifications_type_v8_check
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
        or (notification_type = 'refund_confirmed' and source_event_type in ('payment_refund.full', 'payment_refund.partial'))
        -- DEV-001 release 6 staging fixes (P4): the two new pairs.
        or (notification_type = 'consultation_reminder' and source_event_type ~ '^booking\.reminder\.[0-9]{2,7}$')
        or (notification_type = 'payment_review_opened' and source_event_type = 'reconciliation_exception.opened')
        -- DEV-001 release 6 staging fixes (P2): the three consultation timing pairs.
        or (notification_type = 'consultation_joinable' and source_event_type = 'consultation.joinable')
        or (notification_type = 'consultation_flagged' and source_event_type = 'consultation.review_flagged')
        or (notification_type = 'consultation_started' and source_event_type = 'consultation.started')
        -- DEV-001 release 6 staging fixes (P3): the four time-change pairs (each source is the time change).
        or (notification_type = 'time_change_requested' and source_event_type = 'consultation_time_change.requested')
        or (notification_type = 'time_change_accepted' and source_event_type = 'consultation_time_change.accepted')
        or (notification_type = 'time_change_not_accepted'
            and source_event_type in ('consultation_time_change.declined', 'consultation_time_change.lapsed'))
        or (notification_type = 'time_change_withdrawn' and source_event_type = 'consultation_time_change.withdrawn')
      )
    );

-- ---------------------------------------------------------------------------
-- 2. to 5. The vocabulary functions.
-- ---------------------------------------------------------------------------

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
    'practice_area_information_requested', 'practice_area_request_decided', 'practice_area_status_changed',
    'refund_confirmed',
    -- DEV-001 release 6 staging fixes (P4): the reminder and the payment review notice.
    'consultation_reminder', 'payment_review_opened',
    -- DEV-001 release 6 staging fixes (P2): the consultation timing notices.
    'consultation_joinable', 'consultation_flagged', 'consultation_started',
    -- DEV-001 release 6 staging fixes (P3): the time-change notices.
    'time_change_requested', 'time_change_accepted', 'time_change_not_accepted', 'time_change_withdrawn'
  ]::text[];
$function$;

create or replace function public.notification_consultation_of(p_notification public.notifications)
returns uuid
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select case
    when p_notification.notification_type in (
      'consultation_ready', 'consultation_cancelled', 'consultation_outcome_recorded', 'review_available',
      -- DEV-001 release 6 staging fixes (P2): the consultation timing notices' source is the Consultation.
      'consultation_joinable', 'consultation_flagged', 'consultation_started'
    ) then p_notification.source_event_id
    when p_notification.notification_type = 'message_received' then
      (select m.consultation_id from public.messages as m where m.id = p_notification.source_event_id)
    when p_notification.notification_type = 'document_shared' then
      (select g.context_id from public.resource_sharing_grants as g
       where g.id = p_notification.source_event_id and g.context_type = 'consultation')
    -- DEV-001 release 6 staging fixes (P4): a reminder's Booking's Consultation.
    when p_notification.notification_type = 'consultation_reminder' then
      (select b.consultation_id from public.bookings as b where b.id = p_notification.source_event_id)
    -- DEV-001 release 6 staging fixes (P3): a time-change notice's time change's Consultation.
    when p_notification.notification_type in (
      'time_change_requested', 'time_change_accepted', 'time_change_not_accepted', 'time_change_withdrawn'
    ) then
      (select t.consultation_id from public.consultation_time_changes as t where t.id = p_notification.source_event_id)
  end;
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
  if p_notification.notification_type = 'refund_confirmed' then
    -- DEV-001 release 6 staging fixes (F18): the client of the refunded payment's Request; only that client receives
    -- it (the source event is the staff refund request, an audit event on the payment).
    select 'client' into v_role
    from public.audit_events as a
    join public.payment_transactions as pt on pt.id = a.resource_id
    join public.consultation_requests as r on r.id = pt.consultation_request_id
    join public.client_profiles as cp on cp.id = r.client_id
    where a.id = p_notification.source_event_id
      and a.resource_type = 'payment_transaction'
      and a.action_code = 'payment.refund_requested'
      and cp.user_id = p_notification.recipient_user_id;
    return v_role;
  end if;
  if p_notification.notification_type = 'payment_review_opened' then
    -- DEV-001 release 6 staging fixes (P4, H-6): the client of the reviewed payment's Request; only that client
    -- receives it.
    select 'client' into v_role
    from public.reconciliation_exceptions as e
    join public.payment_transactions as pt on pt.id = e.canonical_id
    join public.consultation_requests as r on r.id = pt.consultation_request_id
    join public.client_profiles as cp on cp.id = r.client_id
    where e.id = p_notification.source_event_id
      and e.canonical_type = 'payment_transaction'
      and cp.user_id = p_notification.recipient_user_id;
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
  if p_notification.notification_type in (
    'time_change_requested', 'time_change_accepted', 'time_change_not_accepted', 'time_change_withdrawn'
  ) then
    -- DEV-001 release 6 staging fixes (P3): the attorney of the time change (requested, withdrawn) or its
    -- client (accepted, not accepted); only that participant receives it.
    select case
      when p_notification.notification_type in ('time_change_requested', 'time_change_withdrawn') then 'attorney'
      else 'client'
    end into v_role
    from public.consultation_time_changes as t
    join public.client_profiles as cp on cp.id = t.client_id
    join public.attorney_profiles as ap on ap.id = t.attorney_id
    where t.id = p_notification.source_event_id
      and p_notification.recipient_user_id = case
        when p_notification.notification_type in ('time_change_requested', 'time_change_withdrawn') then ap.user_id
        else cp.user_id
      end;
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
  -- DEV-001 release 6 staging fixes (P3): the attorney's pending item on the Requests page; every other
  -- time-change notice links to the recipient's Consultation (below).
  if p_notification.notification_type = 'time_change_requested' then
    return '/attorney/requests#time-change-' || p_notification.source_event_id::text;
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
  if p_notification.notification_type = 'refund_confirmed' then
    -- DEV-001 release 6 staging fixes (F18): the client's own payment record.
    select a.resource_id into v_request
    from public.audit_events as a
    where a.id = p_notification.source_event_id
      and a.resource_type = 'payment_transaction';
    if v_request is null then
      return null;
    end if;
    return '/client/payments/' || v_request::text;
  end if;
  if p_notification.notification_type = 'payment_review_opened' then
    -- DEV-001 release 6 staging fixes (P4, H-6): the client's own payment record.
    select e.canonical_id into v_request
    from public.reconciliation_exceptions as e
    where e.id = p_notification.source_event_id
      and e.canonical_type = 'payment_transaction';
    if v_request is null then
      return null;
    end if;
    return '/client/payments/' || v_request::text;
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
-- 6. The emission.
-- ---------------------------------------------------------------------------

create function public.time_change_notification_events()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_client uuid;
  v_attorney uuid;
begin
  if tg_op = 'UPDATE' and new.state is not distinct from old.state then
    return null;
  end if;
  select cp.user_id into v_client from public.client_profiles as cp where cp.id = new.client_id;
  select ap.user_id into v_attorney from public.attorney_profiles as ap where ap.id = new.attorney_id;
  if tg_op = 'INSERT' and new.state = 'awaiting_attorney' then
    perform public.notification_emit(
      v_attorney, 'time_change_requested', 'consultation_time_change.requested', new.id
    );
  elsif new.state = 'accepted' then
    perform public.notification_emit(v_client, 'time_change_accepted', 'consultation_time_change.accepted', new.id);
  elsif new.state = 'declined' then
    perform public.notification_emit(
      v_client, 'time_change_not_accepted', 'consultation_time_change.declined', new.id
    );
  elsif new.state = 'lapsed' then
    perform public.notification_emit(v_client, 'time_change_not_accepted', 'consultation_time_change.lapsed', new.id);
  elsif new.state = 'closed' and new.closed_reason = 'client_withdrawal' then
    perform public.notification_emit(
      v_attorney, 'time_change_withdrawn', 'consultation_time_change.withdrawn', new.id
    );
  end if;
  return null;
end;
$function$;

create trigger consultation_time_changes_notification_events
after insert or update of state on public.consultation_time_changes
for each row execute function public.time_change_notification_events();

-- ---------------------------------------------------------------------------
-- Privileges and comments (a replaced function keeps its privileges).
-- ---------------------------------------------------------------------------

revoke all on function public.time_change_notification_events() from public, anon, authenticated, service_role;

comment on function public.notification_types() is
  'MVP-001 S10 (internal; MVP-001 S11: eleven types; replaced forward by DEV-001): the notification type vocabulary; DEV-001 release 6 staging fixes P2 adds consultation_joinable, consultation_flagged and consultation_started; P3 adds time_change_requested, time_change_accepted, time_change_not_accepted and time_change_withdrawn.';
comment on function public.notification_consultation_of(public.notifications) is
  'MVP-001 S10 (internal; MVP-001 S11: the Consultation outcome events; DEV-001 P4: the reminder''s Booking''s Consultation; P2: the consultation timing notices'' source; P3: a time-change notice''s time change''s Consultation): the Consultation a Notification concerns, or null.';
comment on function public.notification_recipient_role(public.notifications) is
  'MVP-001 S10 (internal; MVP-001 S11: complaint_received is the complainant''s role in the case): the recipient''s role in the event (client or attorney), or null when it no longer adds up. DEV-001 release 6 staging fixes (P3): a time-change notice goes only to the time change''s attorney (requested, withdrawn) or client (accepted, not accepted).';
comment on function public.notification_link_path(public.notifications) is
  'MVP-001 S10 (internal; MVP-001 S11: complaint_received links to the recipient''s complaints page): the recipient''s own Request, Consultation or complaints page, or null. DEV-001 release 6 staging fixes (P3): a requested time change links to the attorney''s pending item (/attorney/requests#time-change-<id>).';
comment on function public.time_change_notification_events() is
  'DEV-001 release 6 staging fixes (P3, trigger): a time change''s notice through the outbox: requested -> the attorney; accepted -> the client; declined or lapsed -> the client (time_change_not_accepted); withdrawn by the client -> the attorney; closed with its Consultation -> no one.';
