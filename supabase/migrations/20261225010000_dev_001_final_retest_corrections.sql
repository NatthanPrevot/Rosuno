-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, the final integrated retest's database corrections. GMP v1.1 section 7.1, capability E, grant DEV-001.
-- Defects found by the final local retest of this corrective pass; nothing else changes.
--
-- Anti-duplication: no relation, value, constraint or trigger is added. The two replaced functions keep their
-- arguments, result, language, volatility, security mode, search_path, owner and privileges; each body is copied from
-- its latest definition with only the marked change. The one added read (3) follows notification_refund_email
-- (20261220080000) and notification_reminder_email: the email worker's send-time details of one Notification, answered
-- from the existing rows (decision_request_offered, 20261124020000, decides whether a Request reached the attorney, as
-- the client's decision read does; the payment's own authorized_at whether it was authorized).
--
-- Replaced forward (create or replace):
-- 1. public.consultation_time_change_states(uuid[]) (latest 20261224020000): with no time change on the Consultation,
--    v_pending was null (null = 'awaiting_attorney'), so withdraw_open (client) and decision_open (attorney) answered
--    null instead of false; the application reads them as booleans and showed the time-change view as unavailable, so
--    the client was never offered a new time. v_pending is now false in that case. No other change.
-- 2. public.public_attorney_booking_starts(...) (latest 20261219020000): the starts were capped at the first 1000
--    (booking_slot_starts' bound), so a wide availability over a long range lost its last days. The read now pages
--    booking_slot_starts by its own order (the next page starts just after the last start of a full page) until a page
--    is not full. The range bound (at most 32 days), the listing and pricing checks and the rate limit (counted once,
--    first) are unchanged; the comment drops "at most 1000".
-- 4. public.attorney_requests_resolved() (latest 20261207010000): the slot columns came from the Request's Hold, so an
--    accepted Request whose Consultation was later moved (a time change superseded its Booking) still showed the
--    original time on the attorney's Resolved list (final retest L13). The slot is now the Consultation's latest
--    Booking (bookings by created_at, then id; the confirmed one after a move, the last one once the Consultation has
--    ended), falling back to the Hold when the Request has no Booking. The caller, the rows, their order and limit and
--    every other column are unchanged; the comment says so.
--
-- Added (security definer, stable, search_path pg_catalog, pg_temp, executable by service_role only, as
-- notification_refund_email):
-- 3. public.notification_request_expired_email(p_job_id uuid) returns (offered boolean, authorized boolean): for the
--    running delivery job of an email request_expired Notification, whether its Request ever reached the attorney and
--    whether its payment was ever authorized, so the email says "wasn't sent" for a Request that never reached the
--    attorney and "expired" only for one that waited for the attorney (owner direction, final retest L5). Any other
--    job answers no row. Nothing of the matter, the parties or the amount.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies and drop
-- notification_request_expired_email.

-- ---------------------------------------------------------------------------
-- 1. The time-change states (latest 20261224020000).
-- ---------------------------------------------------------------------------

create or replace function public.consultation_time_change_states(p_consultation_ids uuid[])
returns table (
  consultation_id uuid,
  viewer_role text,
  server_now timestamptz,
  time_change_id uuid,
  state text,
  closed_reason text,
  initiated_by text,
  from_start timestamptz,
  from_end timestamptz,
  to_start timestamptz,
  to_end timestamptz,
  requested_at timestamptz,
  respond_by timestamptz,
  respond_by_basis text,
  decided_at timestamptz,
  moved_from_start timestamptz,
  moved_from_end timestamptz,
  moved_at timestamptz,
  request_open boolean,
  request_unavailable text,
  request_closes_at timestamptz,
  withdraw_open boolean,
  decision_open boolean
)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_user uuid;
  v_client uuid;
  v_attorney uuid;
  v_now timestamptz;
  v_id uuid;
  v_context record;
  v_role text;
  v_change public.consultation_time_changes;
  v_from public.bookings;
  v_latest public.bookings;
  v_previous public.bookings;
  v_confirmed public.bookings;
  v_state text;
  v_decided timestamptz;
  v_reason text;
  v_closes timestamptz;
  v_policy record;
  v_buffers record;
  v_payment_state text;
  v_pending boolean;
begin
  if p_consultation_ids is null or cardinality(p_consultation_ids) not between 1 and 50 then
    return;
  end if;
  select u.id into v_user
  from public.users as u
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active';
  if v_user is null then
    return;
  end if;
  select cp.id into v_client from public.client_profiles as cp where cp.user_id = v_user;
  if public.current_session_aal2() is true then
    select ap.id into v_attorney from public.attorney_profiles as ap where ap.user_id = v_user;
  end if;
  v_now := clock_timestamp();
  for v_id in
    select distinct x.id from unnest(p_consultation_ids) as x(id) where x.id is not null
  loop
    select c.* into v_context from public.consultation_context(v_id) as c;
    if v_context.consultation_id is null then
      continue;
    end if;
    v_role := case
      when v_client is not null and exists (
        select 1 from public.consultations as c where c.id = v_id and c.client_id = v_client
      ) then 'client'
      when v_attorney is not null and v_context.attorney_id = v_attorney then 'attorney'
    end;
    if v_role is null then
      continue;
    end if;
    v_change := null;
    v_from := null;
    v_latest := null;
    v_previous := null;
    v_confirmed := null;
    select t.* into v_change
    from public.consultation_time_changes as t
    where t.consultation_id = v_id
    order by t.requested_at desc, t.id desc
    limit 1;
    if v_change.id is not null then
      select b.* into v_from from public.bookings as b where b.id = v_change.current_booking_id;
    end if;
    select b.* into v_latest
    from public.bookings as b
    where b.consultation_id = v_id
    order by b.created_at desc, b.id desc
    limit 1;
    if v_latest.supersedes_booking_id is not null then
      select b.* into v_previous from public.bookings as b where b.id = v_latest.supersedes_booking_id;
    end if;
    select b.* into v_confirmed from public.bookings as b where b.consultation_id = v_id and b.status = 'confirmed';
    v_state := case
      when v_change.state = 'awaiting_attorney' and v_change.respond_by <= v_now then 'lapsed'
      else v_change.state
    end;
    v_decided := case
      when v_change.state = 'awaiting_attorney' and v_change.respond_by <= v_now then v_change.respond_by
      else v_change.decided_at
    end;
    -- DEV-001 release 6 staging fixes (final retest): false, not null, when the Consultation has no time change.
    v_pending := coalesce(v_state = 'awaiting_attorney', false);
    -- Whether the client may request a change now (the commands' state, policy and payment rules and the floor).
    v_reason := null;
    v_closes := null;
    if v_context.request_path is distinct from 'scheduled' then
      v_reason := 'not_reschedulable';
    elsif v_context.state in ('completed', 'cancelled', 'no_show', 'technical_failure') then
      v_reason := 'ended';
    elsif v_context.state in ('ready', 'live') then
      v_reason := 'too_late';
    elsif v_context.state is distinct from 'scheduled' or v_confirmed.id is null then
      v_reason := 'not_reschedulable';
    else
      select p.* into v_policy from public.time_change_policy(v_context.jurisdiction_id, v_now) as p;
      select b.* into v_buffers
      from public.scheduling_attorney_buffers(v_context.attorney_id, v_context.jurisdiction_id, v_now) as b;
      if v_policy.outcome = 'selected' and v_buffers.outcome = 'selected' then
        v_closes := v_confirmed.starts_at
          - make_interval(secs => greatest(v_policy.pre_slot_seconds, v_policy.join_window_seconds, v_buffers.prep_s))
          - make_interval(secs => v_policy.minimum_seconds);
      end if;
      select pt.state into v_payment_state
      from public.payment_transactions as pt
      where pt.consultation_request_id = v_context.consultation_request_id
        and pt.state not in ('failed', 'cancelled', 'authorization_released')
      order by pt.created_at desc, pt.id desc
      limit 1;
      if v_pending then
        v_reason := 'change_pending';
      elsif v_policy.outcome is distinct from 'selected' or v_buffers.outcome is distinct from 'selected' then
        v_reason := 'policy_unavailable';
      elsif v_payment_state is null or v_payment_state not in ('captured', 'authorized') then
        v_reason := 'payment_unsettled';
      elsif v_closes <= v_now then
        v_reason := 'too_late';
      end if;
    end if;
    return query select
      v_id,
      v_role,
      v_now,
      v_change.id,
      v_state,
      v_change.closed_reason,
      v_change.initiated_by,
      v_from.starts_at,
      v_from.ends_at,
      v_change.slot_start_at,
      v_change.slot_end_at,
      v_change.requested_at,
      v_change.respond_by,
      v_change.respond_by_basis,
      v_decided,
      v_previous.starts_at,
      v_previous.ends_at,
      case when v_previous.id is not null then v_latest.created_at end,
      v_role = 'client' and v_reason is null,
      case when v_role = 'client' then v_reason end,
      case when v_role = 'client' then v_closes end,
      v_role = 'client' and v_pending and v_context.state = 'scheduled',
      v_role = 'attorney' and v_pending and v_context.state = 'scheduled';
  end loop;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 2. The public booking starts (latest 20261219020000).
-- ---------------------------------------------------------------------------

create or replace function public.public_attorney_booking_starts(p_attorney_id uuid, p_jurisdiction_id uuid, p_modality text, p_duration_minutes integer, p_from timestamp with time zone, p_to timestamp with time zone)
returns table(slot_start timestamp with time zone, slot_end timestamp with time zone)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set jit = off
as $function$
#variable_conflict use_column
declare
  -- DEV-001 release 6 staging fixes (final retest): paged by booking_slot_starts' own order.
  v_cursor timestamptz;
  v_last timestamptz;
  v_count integer;
  v_row record;
begin
  perform public.public_read_admit('public_attorney_booking_starts'); -- DEV-001 release 6 pass 18g
  if p_attorney_id is null
     or p_jurisdiction_id is null
     or p_modality is null
     or p_modality collate "C" !~ '^[a-z][a-z0-9_]{1,31}$'
     or p_duration_minutes is null
     or p_duration_minutes not between 1 and 1440
     or p_from is null
     or p_to is null
     or not isfinite(p_from)
     or not isfinite(p_to)
     or p_from >= p_to
     or p_to - p_from > interval '32 days' then
    return;
  end if;
  -- Listed in the jurisdiction now (closed jurisdictions, ineligible and unlisted attorneys list nobody).
  if not public.discovery_attorney_listed(p_attorney_id, p_jurisdiction_id) then
    return;
  end if;
  -- The offer is priced there now, as request_slot_starts and request_options require.
  if (
    select q.outcome
    from public.pricing_quote(
      p_attorney_id, p_jurisdiction_id, p_modality, p_duration_minutes, clock_timestamp()
    ) as q
  ) is distinct from 'priced' then
    return;
  end if;
  -- DEV-001 release 6 staging fixes (final retest): every start in the range, a page of 1000 at a time.
  v_cursor := p_from;
  loop
    v_count := 0;
    v_last := null;
    for v_row in
      select s.slot_start, s.slot_end
      from public.booking_slot_starts(p_attorney_id, p_jurisdiction_id, p_duration_minutes, v_cursor, p_to, 1000) as s
      order by s.slot_start
    loop
      v_count := v_count + 1;
      v_last := v_row.slot_start;
      slot_start := v_row.slot_start;
      slot_end := v_row.slot_end;
      return next;
    end loop;
    exit when v_count < 1000 or v_last is null or v_last >= p_to;
    v_cursor := v_last + interval '1 microsecond';
  end loop;
end;
$function$;

comment on function public.public_attorney_booking_starts(p_attorney_id uuid, p_jurisdiction_id uuid, p_modality text, p_duration_minutes integer, p_from timestamp with time zone, p_to timestamp with time zone) is
  'DEV-001 release 6 (public): the bookable start and end times of one offer (modality and duration, priced there now) of an attorney listed in the jurisdiction now, with the start in [p_from, p_to) (at most 32 days), every one in start order, computed by booking_slot_starts in pages of 1000 (request_slot_starts'' rules without its bound of 20, with every refusal of request creation that does not depend on the client); anything else answers no row. Instants only. Holds and persists nothing. DEV-001 release 6 pass 18g (owner decision #57): volatile, and counted first by the public read rate limit (public_read_admit; over the limit SQLSTATE PT429, HTTP 429). DEV-001 release 6 staging fixes (final retest): no longer capped at the first 1000.';

-- ---------------------------------------------------------------------------
-- 3. The expired request's email details (added).
-- ---------------------------------------------------------------------------

create function public.notification_request_expired_email(p_job_id uuid)
returns table (offered boolean, authorized boolean)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select coalesce(public.decision_request_offered(r.id), false),
    exists (
      select 1
      from public.payment_transactions as pt
      where pt.consultation_request_id = r.id
        and pt.authorized_at is not null
    )
  from public.operational_jobs as j
  join public.notifications as n on n.id = j.subject_id
  -- A request_expired Notification's source event is its Consultation Request (source_event_type
  -- consultation_request.expired, source_event_id the Request's id).
  join public.consultation_requests as r on r.id = n.source_event_id
  where j.id = p_job_id
    and j.job_type = 'notification.deliver'
    and j.state = 'running'
    and j.subject_type = 'notification'
    and n.channel = 'email'
    and n.notification_type = 'request_expired'
    and n.source_event_type = 'consultation_request.expired'
    and r.state = 'expired';
$function$;

revoke all on function public.notification_request_expired_email(uuid) from public, anon, authenticated, service_role;
grant execute on function public.notification_request_expired_email(uuid) to service_role;

comment on function public.notification_request_expired_email(uuid) is
  'DEV-001 release 6 staging fixes (final retest, L5): for the running notification.deliver job of an email request_expired Notification, whether its Consultation Request ever reached the attorney (decision_request_offered) and whether its payment was ever authorized (a payment_transactions row with authorized_at); the worker words the email from them ("wasn''t sent" or "expired"). Any other job answers no row. Executable by service_role only; nothing of the matter, the parties or the amount.';

-- ---------------------------------------------------------------------------
-- 4. The attorney's resolved Requests (latest 20261207010000).
-- ---------------------------------------------------------------------------

create or replace function public.attorney_requests_resolved()
returns table (
  request_id uuid,
  outcome text,
  request_path text,
  requested_modality text,
  duration_minutes integer,
  slot_start_at timestamptz,
  slot_end_at timestamptz,
  created_at timestamptz,
  decided_at timestamptz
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
      and p.profile_state = 'approved'
      and public.current_session_aal2() is true
  )
  select
    r.id,
    case when r.state = 'accepted' then 'accepted' else public.decision_ended_reason(r.id) end,
    r.request_path,
    r.requested_modality,
    r.requested_duration_minutes,
    -- DEV-001 release 6 staging fixes (final retest L13): the Consultation's latest Booking (a moved Consultation's
    -- current time), else the Hold. Both subqueries take the same row (the same total order, created_at then id).
    coalesce(
      (
        select lb.starts_at
        from public.consultations as k
        join public.bookings as lb on lb.consultation_id = k.id
        where k.consultation_request_id = r.id
        order by lb.created_at desc, lb.id desc
        limit 1
      ),
      h.slot_start_at
    ),
    coalesce(
      (
        select lb.ends_at
        from public.consultations as k
        join public.bookings as lb on lb.consultation_id = k.id
        where k.consultation_request_id = r.id
        order by lb.created_at desc, lb.id desc
        limit 1
      ),
      h.slot_end_at
    ),
    r.created_at,
    coalesce(r.accepted_at, r.declined_at)
  from me
  join public.consultation_requests as r
    on r.selected_attorney_id = me.id and r.state in ('accepted', 'declined', 'expired', 'cancelled')
  left join public.slot_holds as h on h.consultation_request_id = r.id
  where coalesce(public.decision_request_offered(r.id), false)
  order by r.created_at desc, r.id desc
  limit 26;
$function$;

comment on function public.attorney_requests_resolved() is
  'DEV-001 attorney request list, Resolved group (pass 9): the caller''s newest 26 Requests that attorney_request answers the caller and that are accepted, declined, expired or cancelled: the Request id, the outcome (accepted or decision_ended_reason), the path, modality, duration, the slot (the Consultation''s latest Booking, so a moved Consultation shows its current time, else the held slot: release 6 staging fixes, final retest L13), creation instant and decision instant; nothing of the client and no amount; the authorization of attorney_requests (an approved attorney at aal2); authenticated only.';
