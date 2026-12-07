-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, phase P2 (consultation timing, joining and ending), step 5: the reads and the notifications.
-- GMP v1.1 section 7.1, capability E, grant DEV-001. No policy value is introduced.
--
-- Anti-duplication: the participants' and staff's timing reads are the only readers of the P2 relations
-- (consultation_timings, consultation_presence_spans, consultation_end_records, consultation_end_proposals; owner-only,
-- 20261222010000); the S9 reads (consultation_timing, consultation_media_access, staff_consultation) stay authoritative
-- for the legacy model and are not duplicated. The notification vocabulary is replaced once (v6 -> v7), keeping every
-- earlier pair.
--
-- Added reads:
-- 1. public.consultation_timing_view(p_consultation_id) (stable, security definer; the own client, or the own attorney
--    at aal2; authenticated): one row of the reference timing facts (spec 3.5), never case content nor an End reason's
--    description; the reason code and before_first_join only for the attorney who ended it; attorney_ineligible is
--    answered as attorney_unavailable; a legacy Consultation answers model legacy (the S9 reads stay authoritative).
--    No row for another person's Consultation or an unknown id.
-- 2. public.consultation_timing_views(p_consultation_ids uuid[]) (the same, for at most 200 ids; more answer none).
-- 3. public.staff_consultation_timing(p_consultation_id) (manage_consultation_operations for its jurisdiction, aal2;
--    the S11 staff_consultation scope: no row without the capability or for an unknown id): the timing row, the
--    presence spans, the End record without its description (reason_note_present), the proposals (without
--    descriptions), the review case and rule and the recovery choice, as one jsonb document.
-- 4. public.staff_consultation_end_reason_note(p_consultation_id) (the same grant; volatile, audited
--    consultation.end_reason_viewed even when nothing is shown): the End reason's description, shown on an explicit
--    "Show description" only (CR-05).
--
-- Replaced forward (create or replace; the same signatures, results, languages, volatilities, security modes,
-- search_paths, owners and privileges; each body copied from its latest definition with only the marked changes):
-- 5. notifications_type_v6_check -> notifications_type_v7_check: adds consultation_joinable/consultation.joinable,
--    consultation_flagged/consultation.review_flagged, consultation_started/consultation.started (each pair's source
--    is the Consultation); every v6 pair unchanged.
-- 6. public.notification_types (latest 20261221060000): the three types.
-- 7. public.notification_consultation_of (latest 20261221060000): the three types' Consultation is their source.
--    notification_recipient_role and notification_link_path need no change: a Consultation's participants, its page.
-- 8. public.notification_consultation_events (latest 20261126020000): an instant reference-model Consultation is not
--    announced ready at creation (its joinable notice follows at J0).
-- 9. public.notification_consultation_outcome_events (latest 20261127070000): the client's End and an agreed end
--    also tell the attorney the recorded outcome.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies and drop the
-- reads, and restore the v6 check once no Notification of the three types exists.

-- ---------------------------------------------------------------------------
-- The participants' read.
-- ---------------------------------------------------------------------------

create function public.consultation_timing_view(p_consultation_id uuid)
returns table (
  consultation_id uuid,
  model text,
  request_path text,
  server_now timestamptz,
  state text,
  duration_minutes integer,
  scheduled_start_at timestamptz,
  opens_at timestamptz,
  latest_full_start_at timestamptz,
  auto_start_until_at timestamptz,
  report_from_at timestamptz,
  review_at timestamptz,
  joinable_at timestamptz,
  grace_end_at timestamptz,
  arrival_deadline_at timestamptz,
  ready_by_at timestamptz,
  verification_deadline_at timestamptz,
  readiness_at timestamptz,
  wait_kind text,
  wait_until_at timestamptz,
  second_opportunity_end_at timestamptz,
  paid_start_at timestamptz,
  start_kind text,
  fixed_end_at timestamptz,
  room_closes_at timestamptz,
  first_join_cutoff_at timestamptz,
  client_absence_recorded_at timestamptz,
  client_first_joined_at timestamptz,
  attorney_presence text,
  client_presence text,
  attorney_ever_present boolean,
  attorney_arrived_at timestamptz,
  absence_reported_at timestamptz,
  absence_report_superseded boolean,
  opportunity_ended_at timestamptz,
  opportunity_end_reason text,
  recovery_choice text,
  refund_review_requested boolean,
  flagged_for_review boolean,
  session_ended_at timestamptz,
  ended_at timestamptz,
  ended_by text,
  end_mode text,
  used_seconds integer,
  remaining_seconds integer,
  before_first_join boolean,
  reason_code text,
  proposal_id uuid,
  proposed_by text,
  proposed_at timestamptz,
  proposed_by_me boolean,
  viewer_role text
)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_user uuid;
  v_context record;
  v_role text;
  v_now timestamptz := clock_timestamp();
  v_t public.consultation_timings;
  v_e public.consultation_end_records;
  v_p public.consultation_end_proposals;
  v_state text;
  v_arrived timestamptz;
begin
  if p_consultation_id is null then
    return;
  end if;
  select u.id into v_user
  from public.users as u
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active';
  select x.* into v_context from public.consultation_context(p_consultation_id) as x;
  if v_user is null or v_context.consultation_id is null then
    return;
  end if;
  if v_user = v_context.client_user_id then
    v_role := 'client';
  elsif v_user = v_context.attorney_user_id and public.current_session_aal2() is true then
    v_role := 'attorney';
  else
    return;
  end if;
  select c.state into v_state from public.consultations as c where c.id = p_consultation_id;
  select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id;
  if v_t.consultation_id is null then
    return query select
      p_consultation_id, 'legacy'::text, v_context.request_path, v_now, v_state, v_context.duration_minutes,
      null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz,
      null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz,
      null::text, null::timestamptz, null::timestamptz,
      null::timestamptz, null::text, null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz,
      null::timestamptz,
      null::text, null::text, null::boolean, null::timestamptz,
      null::timestamptz, null::boolean,
      null::timestamptz, null::text,
      null::text, null::boolean, null::boolean, null::timestamptz,
      null::timestamptz, null::text, null::text, null::integer, null::integer, null::boolean, null::text,
      null::uuid, null::text, null::timestamptz, null::boolean, v_role;
    return;
  end if;
  select e.* into v_e from public.consultation_end_records as e where e.consultation_id = p_consultation_id;
  select p.* into v_p
  from public.consultation_end_proposals as p
  where p.consultation_id = p_consultation_id and p.status = 'open';
  select min(s.first_seen_at) into v_arrived
  from public.consultation_presence_spans as s
  where s.consultation_id = p_consultation_id and s.party = 'attorney'
    and s.last_seen_at >= coalesce(v_t.scheduled_start_at, v_t.joinable_at, v_t.accepted_at, s.last_seen_at);
  return query select
    p_consultation_id,
    v_t.model,
    v_t.request_path,
    v_now,
    v_state,
    (v_t.duration_seconds / 60)::integer,
    v_t.scheduled_start_at,
    case when v_t.request_path = 'scheduled'
      then v_t.scheduled_start_at - make_interval(secs => v_t.join_window_seconds)
      else v_t.joinable_at end,
    v_t.latest_full_start_at,
    case when v_t.request_path = 'scheduled' then least(
      v_t.scheduled_start_at + make_interval(secs => v_t.auto_start_seconds), v_t.latest_full_start_at) end,
    case when v_t.request_path = 'scheduled' then
      v_t.scheduled_start_at + make_interval(secs => v_t.absence_report_seconds) end,
    case when v_t.request_path = 'scheduled' then greatest(
      v_t.scheduled_start_at + make_interval(secs => v_t.auto_start_seconds), v_t.latest_full_start_at) end,
    v_t.joinable_at,
    v_t.grace_end_at,
    v_t.arrival_deadline_at,
    v_t.ready_by_at,
    v_t.verification_deadline_at,
    v_t.readiness_at,
    v_t.wait_kind,
    v_t.wait_until_at,
    v_t.second_opportunity_end_at,
    v_t.paid_start_at,
    v_t.start_kind,
    v_t.fixed_end_at,
    v_t.fixed_end_at + make_interval(secs => v_t.room_closing_grace_seconds),
    v_t.first_join_cutoff_at,
    v_t.client_absence_recorded_at,
    v_t.client_first_joined_at,
    public.consultation_party_presence(p_consultation_id, 'attorney', v_now),
    public.consultation_party_presence(p_consultation_id, 'client', v_now),
    exists (
      select 1 from public.consultation_presence_spans as s
      where s.consultation_id = p_consultation_id and s.party = 'attorney'
    ),
    v_arrived,
    v_t.absence_reported_at,
    v_t.absence_report_superseded,
    v_t.opportunity_ended_at,
    case when v_t.opportunity_end_reason = 'attorney_ineligible' then 'attorney_unavailable'
      else v_t.opportunity_end_reason end,
    v_t.recovery_choice,
    v_t.refund_review_requested_at is not null,
    v_t.review_flagged_at is not null,
    v_t.session_ended_at,
    v_e.ended_at,
    v_e.ended_by,
    v_e.mode,
    v_e.used_seconds,
    v_e.remaining_seconds,
    case when v_role = 'attorney' and v_e.ended_by = 'attorney' then v_e.before_first_join end,
    case when v_role = 'attorney' and v_e.ended_by = 'attorney' then v_e.reason_code end,
    v_p.id,
    v_p.proposed_by,
    v_p.proposed_at,
    case when v_p.id is not null then v_p.proposed_by = v_role end,
    v_role;
end;
$function$;

create function public.consultation_timing_views(p_consultation_ids uuid[])
returns table (
  consultation_id uuid,
  model text,
  request_path text,
  server_now timestamptz,
  state text,
  duration_minutes integer,
  scheduled_start_at timestamptz,
  opens_at timestamptz,
  latest_full_start_at timestamptz,
  auto_start_until_at timestamptz,
  report_from_at timestamptz,
  review_at timestamptz,
  joinable_at timestamptz,
  grace_end_at timestamptz,
  arrival_deadline_at timestamptz,
  ready_by_at timestamptz,
  verification_deadline_at timestamptz,
  readiness_at timestamptz,
  wait_kind text,
  wait_until_at timestamptz,
  second_opportunity_end_at timestamptz,
  paid_start_at timestamptz,
  start_kind text,
  fixed_end_at timestamptz,
  room_closes_at timestamptz,
  first_join_cutoff_at timestamptz,
  client_absence_recorded_at timestamptz,
  client_first_joined_at timestamptz,
  attorney_presence text,
  client_presence text,
  attorney_ever_present boolean,
  attorney_arrived_at timestamptz,
  absence_reported_at timestamptz,
  absence_report_superseded boolean,
  opportunity_ended_at timestamptz,
  opportunity_end_reason text,
  recovery_choice text,
  refund_review_requested boolean,
  flagged_for_review boolean,
  session_ended_at timestamptz,
  ended_at timestamptz,
  ended_by text,
  end_mode text,
  used_seconds integer,
  remaining_seconds integer,
  before_first_join boolean,
  reason_code text,
  proposal_id uuid,
  proposed_by text,
  proposed_at timestamptz,
  proposed_by_me boolean,
  viewer_role text
)language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select v.*
  from (select distinct i.id from unnest(p_consultation_ids) as i (id) where i.id is not null) as d
  cross join lateral public.consultation_timing_view(d.id) as v
  where coalesce(cardinality(p_consultation_ids), 0) between 1 and 200;
$function$;

-- ---------------------------------------------------------------------------
-- The staff reads.
-- ---------------------------------------------------------------------------

create function public.staff_consultation_timing(p_consultation_id uuid)
returns table (consultation_id uuid, jurisdiction_id uuid, model text, timing jsonb)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    x.consultation_id,
    x.jurisdiction_id,
    coalesce(t.model, 'legacy'),
    case when t.consultation_id is null then null else jsonb_build_object(
      'row', to_jsonb(t),
      'room_closes_at', t.fixed_end_at + make_interval(secs => t.room_closing_grace_seconds),
      'attorney_presence', public.consultation_party_presence(x.consultation_id, 'attorney', clock_timestamp()),
      'client_presence', public.consultation_party_presence(x.consultation_id, 'client', clock_timestamp()),
      'spans', coalesce((
        select jsonb_agg(jsonb_build_object(
          'party', s.party, 'first_seen_at', s.first_seen_at, 'last_seen_at', s.last_seen_at
        ) order by s.first_seen_at, s.id)
        from public.consultation_presence_spans as s
        where s.consultation_id = x.consultation_id
      ), '[]'::jsonb),
      'end_record', (
        select jsonb_build_object(
          'ended_by', e.ended_by, 'mode', e.mode, 'reason_code', e.reason_code,
          'reason_note_present', e.reason_note is not null, 'before_first_join', e.before_first_join,
          'paid_start_at', e.paid_start_at, 'ended_at', e.ended_at, 'used_seconds', e.used_seconds,
          'remaining_seconds', e.remaining_seconds
        )
        from public.consultation_end_records as e
        where e.consultation_id = x.consultation_id
      ),
      'proposals', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', p.id, 'proposed_by', p.proposed_by, 'reason_code', p.reason_code,
          'reason_note_present', p.reason_note is not null, 'proposed_at', p.proposed_at, 'status', p.status,
          'decided_at', p.decided_at
        ) order by p.proposed_at, p.id)
        from public.consultation_end_proposals as p
        where p.consultation_id = x.consultation_id
      ), '[]'::jsonb),
      'review_exception_id', t.review_exception_id,
      'review_rule', t.review_rule,
      'recovery_choice', t.recovery_choice,
      'refund_review_exception_id', t.refund_review_exception_id
    ) end
  from public.consultation_context(p_consultation_id) as x
  left join public.consultation_timings as t on t.consultation_id = x.consultation_id
  where p_consultation_id is not null
    and public.has_staff_capability('manage_consultation_operations', x.jurisdiction_id, false);
$function$;

create function public.staff_consultation_end_reason_note(p_consultation_id uuid)
returns table (consultation_id uuid, reason_code text, reason_note text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_user uuid;
  v_context record;
  v_e public.consultation_end_records;
begin
  if p_consultation_id is null then
    return;
  end if;
  select x.* into v_context from public.consultation_context(p_consultation_id) as x;
  if v_context.consultation_id is null
     or not public.has_staff_capability('manage_consultation_operations', v_context.jurisdiction_id, false) then
    return;
  end if;
  select u.id into v_user
  from public.users as u
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active';
  if v_user is null then
    return;
  end if;
  select e.* into v_e from public.consultation_end_records as e where e.consultation_id = p_consultation_id;
  perform public.decision_audit(
    v_user, 'staff', 'consultation.end_reason_viewed', 'consultation', p_consultation_id,
    null, jsonb_build_object('reason_note_present', v_e.reason_note is not null),
    'end_reason_viewed', null, v_context.jurisdiction_id
  );
  if v_e.consultation_id is null then
    return;
  end if;
  return query select p_consultation_id, v_e.reason_code, v_e.reason_note;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The vocabulary (v6 -> v7).
-- ---------------------------------------------------------------------------

alter table public.notifications
  drop constraint notifications_type_v6_check,
  add constraint notifications_type_v7_check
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
    'practice_area_information_requested', 'practice_area_request_decided', 'practice_area_status_changed',
    'refund_confirmed',
    -- DEV-001 release 6 staging fixes (P4): the reminder and the payment review notice.
    'consultation_reminder', 'payment_review_opened',
    -- DEV-001 release 6 staging fixes (P2): the consultation timing notices.
    'consultation_joinable', 'consultation_flagged', 'consultation_started'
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
  end;
$function$;

-- ---------------------------------------------------------------------------
-- The readiness and outcome notices.
-- ---------------------------------------------------------------------------

create or replace function public.notification_consultation_events()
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
  -- DEV-001 release 6 staging fixes (P2): an instant reference-model Consultation is announced joinable at J0, not
  -- ready at creation.
  if new.request_path = 'instant'
     and exists (select 1 from public.consultation_timings as t where t.consultation_id = new.id) then
    return null;
  end if;
  select cp.user_id into v_client from public.client_profiles as cp where cp.id = new.client_id;
  select ap.user_id into v_attorney from public.attorney_profiles as ap where ap.id = new.attorney_id;
  perform public.notification_emit(v_client, 'consultation_ready', 'consultation.ready', new.id);
  perform public.notification_emit(v_attorney, 'consultation_ready', 'consultation.ready', new.id);
  return null;
end;
$function$;

create or replace function public.notification_consultation_outcome_events()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_client uuid;
  v_attorney uuid;
begin
  if new.state is not distinct from old.state or new.outcome_code is null then
    return null;
  end if;
  select cp.user_id into v_client from public.client_profiles as cp where cp.id = new.client_id;
  select ap.user_id into v_attorney from public.attorney_profiles as ap where ap.id = new.attorney_id;
  if new.state = 'cancelled' then
    -- The other participant.
    if new.outcome_code = 'client_cancelled' then
      perform public.notification_emit(v_attorney, 'consultation_cancelled', 'consultation.cancelled', new.id);
    elsif new.outcome_code = 'attorney_cancelled' then
      perform public.notification_emit(v_client, 'consultation_cancelled', 'consultation.cancelled', new.id);
    end if;
  elsif new.state in ('no_show', 'technical_failure')
        or (new.state = 'completed' and new.outcome_code = 'manual_resolution') then
    -- An outcome staff recorded: both participants.
    perform public.notification_emit(
      v_client, 'consultation_outcome_recorded', 'consultation.outcome_recorded', new.id
    );
    perform public.notification_emit(
      v_attorney, 'consultation_outcome_recorded', 'consultation.outcome_recorded', new.id
    );
  elsif new.state = 'completed' and new.outcome_code = 'early_by_agreement' then
    -- The attorney's declaration: the client is told the recorded outcome.
    perform public.notification_emit(
      v_client, 'consultation_outcome_recorded', 'consultation.outcome_recorded', new.id
    );
    -- DEV-001 release 6 staging fixes (P2): the client's End and an agreed end also tell the attorney.
    if exists (
      select 1 from public.consultation_end_records as e
      where e.consultation_id = new.id and e.ended_by in ('client', 'both')
    ) then
      perform public.notification_emit(
        v_attorney, 'consultation_outcome_recorded', 'consultation.outcome_recorded', new.id
      );
    end if;
  end if;
  if new.state = 'completed' then
    perform public.notification_emit(v_client, 'review_available', 'consultation.completed', new.id);
  end if;
  return null;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.consultation_timing_view(uuid) from public, anon, authenticated, service_role;
revoke all on function public.consultation_timing_views(uuid[]) from public, anon, authenticated, service_role;
revoke all on function public.staff_consultation_timing(uuid) from public, anon, authenticated, service_role;
revoke all on function public.staff_consultation_end_reason_note(uuid) from public, anon, authenticated, service_role;
grant execute on function public.consultation_timing_view(uuid) to authenticated;
grant execute on function public.consultation_timing_views(uuid[]) to authenticated;
grant execute on function public.staff_consultation_timing(uuid) to authenticated;
grant execute on function public.staff_consultation_end_reason_note(uuid) to authenticated;

comment on function public.consultation_timing_view(uuid) is
  'DEV-001 release 6 staging fixes (P2): the reference timing facts of the caller''s own Consultation (the client, or the attorney at aal2): its deadlines, start, fixed end, presence, opportunity, recovery choice, review flag (boolean), End (the reason code and before_first_join only for the attorney who ended it; never the description) and open end proposal; model legacy without a reference row. No row otherwise.';
comment on function public.consultation_timing_views(uuid[]) is
  'DEV-001 release 6 staging fixes (P2): consultation_timing_view for 1..200 distinct ids (more answer none).';
comment on function public.staff_consultation_timing(uuid) is
  'DEV-001 release 6 staging fixes (P2): for operations staff (manage_consultation_operations for its jurisdiction, aal2), one Consultation''s reference timing facts: the row, the presence spans, the End record and proposals without descriptions (reason_note_present), the review case and rule and the recovery choice. No row without the capability or for an unknown id.';
comment on function public.staff_consultation_end_reason_note(uuid) is
  'DEV-001 release 6 staging fixes (P2, CR-05): for operations staff (manage_consultation_operations, aal2), the End reason''s description of one Consultation, on an explicit request; audited consultation.end_reason_viewed.';
comment on function public.notification_types() is
  'MVP-001 S10 (internal; MVP-001 S11: eleven types; replaced forward by DEV-001): the notification type vocabulary; DEV-001 release 6 staging fixes P2 adds consultation_joinable, consultation_flagged and consultation_started.';
comment on function public.notification_consultation_of(public.notifications) is
  'MVP-001 S10 (internal; MVP-001 S11: the Consultation outcome events; DEV-001 P4: the reminder''s Booking''s Consultation; P2: the consultation timing notices'' source): the Consultation a Notification concerns, or null.';
comment on function public.notification_consultation_outcome_events() is
  'MVP-001 S11 (trigger): a Consultation reaching a terminal state emits consultation_cancelled to the other participant, consultation_outcome_recorded to both (staff-recorded outcomes) or to the client (early completion; DEV-001 P2: and to the attorney when the client ended it or both agreed), and review_available to the client when completed; through the exception-guarded S10 outbox.';
