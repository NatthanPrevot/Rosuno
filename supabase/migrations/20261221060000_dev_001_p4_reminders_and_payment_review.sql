-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, phase P4 (the complete scheduling model), step 6: consultation reminders, the payment review notice
-- (H-6) and the two payment review safeguards (C4, C7). No timing value is introduced: reminders are sent only at the
-- offsets of the global notification policy's consultation_reminder_offsets_seconds (20261221010000; unset: none is
-- sent), and the capture verification check runs only where the scheduling policy sets capture_verification_seconds
-- (unset: nothing happens). No money moves: the safeguards open staff review items only.
--
-- Added to the S10 notification vocabulary (the pattern of 20261220080000):
-- - consultation_reminder, sourced from the confirmed Booking (source event type booking.reminder.<offset seconds>),
--   to the Booking's client and attorney; in-app link: their own consultation page;
-- - payment_review_opened, sourced from the reconciliation exception (reconciliation_exception.opened), to the client
--   of the payment's Request; in-app link: the client's own payment record (/client/payments/<payment>). Always sent.
--
-- Replaced forward (signature, volatility, security mode, search_path, owner, privileges and comment kept; each body
-- copied from its latest definition with only the marked lines added):
-- 1. notifications_type_v5_check -> notifications_type_v6_check (the two new pairs; every earlier pair unchanged);
-- 2. notification_types, notification_recipient_role and notification_link_path (20261220080000) and
--    notification_consultation_of (20261127070000): the two new types (a reminder resolves to its Booking's
--    Consultation, so its recipient role and link follow the consultation's);
-- 3. notification_emit (20261126020000): the email Notification is created only while notification_email_wanted
--    (20261221020000) answers true: false only for a consultation reminder email the recipient turned off (the client's
--    Reminders switch, the attorney's email switch); every other type, critical or transactional, is always sent, and
--    the in-app Notification is always created;
-- 4. payment_apply_observation (20261220140000): C4, an authorization confirmed for a payment already being released
--    without one (release_pending, authorized_at null) is recorded as today and also opens the review item
--    authorization_after_lapse (high); the release proceeds unchanged.
--
-- Added (internal: security invoker, volatile, the pinned search_path pg_catalog, pg_temp, executable by no API role;
-- run every minute by pg_cron as the owner where pg_cron is available):
-- 5. public.consultation_reminder_sweep() returns jsonb: with offsets configured, for each confirmed Booking starting
--    within the largest offset whose Consultation is created, scheduled or ready and not ended (at most 500 a run, by
--    start), the most specific due offset o (the smallest with now >= start - o) is sent to the client and the attorney
--    (notification_emit; one per recipient, channel, type, offset and Booking) only when the Booking was made at or
--    before start - o; a larger offset that was missed is never sent later. Each new emission writes one audit event
--    consultation_reminder.emitted (the Booking, the offset). Returns {"emitted": n}.
-- 6. public.capture_verification_sweep() returns jsonb: C7, for each payment in capture_pending (at most 500 a run)
--    whose jurisdiction sets capture_verification_seconds, with q its latest payment.capture_requested audit instant
--    and C the bound (scheduled: the Booking's start less the effective preparation; instant: the next Booking's or
--    Hold's protected start after q less the duration and the effective recovery; none: no bound), once
--    now >= least(q + capture_verification_seconds, C) it opens the review item capture_verification_overdue (high)
--    with the Request, the Consultation, q and the bound, once per payment. Returns {"opened": n}.
-- 7. Two pg_cron jobs, rosuno_consultation_reminder_sweep and rosuno_capture_verification_sweep ('* * * * *'),
--    registered by the guarded block of 20261125020000 (nothing is scheduled where pg_cron is unavailable).
--
-- Added (worker read: stable, security definer, the pinned search_path, service_role only):
-- 8. public.notification_reminder_email(p_job_id) returns table (lead_seconds, consultation_path): for a running
--    notification.deliver job of a consultation reminder email whose Booking is still confirmed and not started, the
--    reminder's offset and the recipient's consultation page; no row otherwise (never a stale reminder).
--
-- Added (trigger: security definer, the pinned search_path, executable by no API role):
-- 9. public.notification_review_opened(), AFTER INSERT ON reconciliation_exceptions FOR EACH ROW for the review types
--    cancellation_payment_review, outcome_payment_review, capture_failed and capture_verification_overdue: the payment
--    review notice to the client of the payment's Request (a reused open item inserts nothing, so it never re-notifies;
--    the attorney is not notified).
--
-- No relation, column, constraint other than the notification type check, index, policy, capability code, seed or
-- default is added; the one trigger above is added.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies, drop the
-- trigger, the two jobs and the four added functions, and restore the v5 check once no Notification of the two types
-- exists.


-- ---------------------------------------------------------------------------
-- The vocabulary.
-- ---------------------------------------------------------------------------

alter table public.notifications
  drop constraint notifications_type_v5_check,
  add constraint notifications_type_v6_check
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
    'consultation_reminder', 'payment_review_opened'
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
      'consultation_ready', 'consultation_cancelled', 'consultation_outcome_recorded', 'review_available'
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
-- The emission: the recipient's email choice.
-- ---------------------------------------------------------------------------

create or replace function public.notification_emit(
  p_recipient uuid,
  p_type text,
  p_source_event_type text,
  p_source_event_id uuid
)
returns void
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_types record;
  v_now timestamptz;
  v_email uuid;
  v_channel text := 'in_app';
begin
  begin
    if p_recipient is null or p_source_event_id is null then
      raise exception 'a Notification needs a recipient and a source event'
        using errcode = '22023';
    end if;
    v_now := clock_timestamp();
    select t.* into v_types from public.notification_configured_types(v_now) as t;
    insert into public.notifications (
      recipient_user_id, notification_type, source_event_type, source_event_id, channel, state, critical,
      ack_required, sent_at, delivered_at, failed_at, created_at
    ) values (
      p_recipient, p_type, p_source_event_type, p_source_event_id, 'in_app', 'delivered',
      p_type = any (v_types.critical_types), p_type = any (v_types.acknowledgement_types), v_now, v_now, null, v_now
    )
    on conflict (recipient_user_id, channel, notification_type, source_event_type, source_event_id) do nothing;
    v_channel := 'email';
    -- DEV-001 release 6 staging fixes (P4): no email the recipient turned off (a consultation reminder only).
    if not public.notification_email_wanted(p_recipient, p_type) then
      return;
    end if;
    insert into public.notifications (
      recipient_user_id, notification_type, source_event_type, source_event_id, channel, state, critical,
      ack_required, sent_at, delivered_at, failed_at, created_at
    ) values (
      p_recipient, p_type, p_source_event_type, p_source_event_id, 'email', 'pending',
      p_type = any (v_types.critical_types), false, null, null, null, v_now
    )
    on conflict (recipient_user_id, channel, notification_type, source_event_type, source_event_id) do nothing
    returning id into v_email;
    if v_email is not null then
      perform public.job_enqueue('notification.deliver', 'notification', v_email, v_now, 8);
    end if;
  exception
    when others then
      insert into public.audit_events (
        actor_user_id, actor_type, action_code, resource_type, resource_id,
        before_snapshot, after_snapshot, reason_code, policy_references,
        jurisdiction_id, occurred_at
      ) values (
        null, 'system', 'notification.not_created', 'notification', null,
        null,
        jsonb_build_object(
          'recipient_user_id', p_recipient,
          'notification_type', p_type,
          'channel', v_channel,
          'source_event_type', p_source_event_type,
          'source_event_id', p_source_event_id,
          'sqlstate', sqlstate
        ),
        'notification_not_created', null, null, clock_timestamp()
      );
  end;
end;
$function$;


-- ---------------------------------------------------------------------------
-- The payment observation (latest 20261220140000): C4.
-- ---------------------------------------------------------------------------

create or replace function public.payment_apply_observation(
  p_payment_id uuid,
  p_observation jsonb,
  p_source_type text,
  p_source_id uuid,
  p_actor_type text
)
returns text
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_request_id uuid;
  v_attorney uuid;
  v_payment public.payment_transactions;
  v_after public.payment_transactions;
  v_kind text := p_observation ->> 'kind';
  v_reference text := p_observation ->> 'payment_reference';
  v_checkout text := p_observation ->> 'checkout_reference';
  v_amount bigint := (p_observation ->> 'amount_minor')::bigint;
  v_currency text := p_observation ->> 'currency_code';
  v_status text := p_observation ->> 'provider_status';
  v_refund_request uuid := (p_observation ->> 'refund_request_id')::uuid;
  v_request record;
  v_evidence jsonb;
  v_target text;
begin
  select pt.consultation_request_id, r.selected_attorney_id into v_request_id, v_attorney
  from public.payment_transactions as pt
  join public.consultation_requests as r on r.id = pt.consultation_request_id
  where pt.id = p_payment_id;
  if not found then
    return 'unmatched';
  end if;
  perform public.scheduling_lock_attorney(v_attorney);
  perform public.request_expire_if_due(v_request_id, false);
  perform 1 from public.consultation_requests as r where r.id = v_request_id for update;
  select pt.* into v_payment from public.payment_transactions as pt where pt.id = p_payment_id for update;
  v_evidence := jsonb_build_object('observation', p_observation, 'canonical_state', v_payment.state);

  -- Provider references must agree with what Rosuno recorded: the payment reference once an authorization is
  -- recorded, the checkout reference before.
  if v_kind <> 'checkout_open'
     and (
       (v_payment.authorized_at is not null and v_reference is not null
        and v_reference is distinct from v_payment.provider_payment_reference)
       or (v_payment.authorized_at is null and v_payment.provider_payment_reference is not null
           and v_checkout is not null and v_checkout is distinct from v_payment.provider_payment_reference)
     ) then
    perform public.payment_open_exception(
      p_source_type, p_source_id, v_payment.id, 'provider_reference_mismatch', 'high', v_evidence
    );
    return 'contradiction';
  end if;

  -- A provider snapshot (reconciliation) becomes the observation it implies, or is compared with recorded state.
  if v_kind = 'provider_state' then
    if v_status = 'requires_capture' then
      if v_payment.state in ('pending_authorization', 'release_pending', 'failed', 'cancelled') then
        v_kind := 'authorization_confirmed';
        v_amount := (p_observation ->> 'amount_capturable_minor')::bigint;
      elsif v_payment.state in ('authorized', 'capture_pending')
            and (p_observation ->> 'amount_capturable_minor')::bigint is not distinct from v_payment.amount_authorized_minor then
        return 'no_effect';
      else
        perform public.payment_open_exception(
          p_source_type, p_source_id, v_payment.id, 'reconciliation_mismatch', 'high', v_evidence
        );
        return 'contradiction';
      end if;
    elsif v_status = 'succeeded' then
      if v_payment.state in ('capture_pending', 'authorized', 'pending_authorization', 'release_pending',
                             'authorization_released', 'cancelled', 'failed', 'capture_failed') then
        v_kind := 'capture_confirmed';
        v_amount := (p_observation ->> 'amount_received_minor')::bigint;
      elsif (p_observation ->> 'amount_received_minor')::bigint is not distinct from v_payment.amount_captured_minor
            and (
              (p_observation ->> 'amount_refunded_minor')::bigint is not distinct from v_payment.amount_refunded_minor
              or (v_payment.state = 'refund_pending'
                  and (p_observation ->> 'amount_refunded_minor')::bigint >= v_payment.amount_refunded_minor)
              or v_payment.state = 'charged_back'
            ) then
        return 'no_effect';
      else
        perform public.payment_open_exception(
          p_source_type, p_source_id, v_payment.id, 'reconciliation_mismatch', 'high', v_evidence
        );
        return 'contradiction';
      end if;
    elsif v_status = 'canceled' then
      v_kind := 'authorization_released';
      v_amount := null;
    elsif v_status = 'checkout_expired' then
      v_kind := 'checkout_expired';
    elsif v_status in ('checkout_open', 'checkout_complete', 'requires_payment', 'processing') then
      if v_payment.state in ('pending_authorization', 'release_pending', 'failed', 'cancelled') then
        return 'no_effect';
      end if;
      perform public.payment_open_exception(
        p_source_type, p_source_id, v_payment.id, 'reconciliation_mismatch', 'high', v_evidence
      );
      return 'contradiction';
    else
      perform public.payment_open_exception(
        p_source_type, p_source_id, v_payment.id, 'reconciliation_mismatch', 'medium', v_evidence
      );
      return 'contradiction';
    end if;
  end if;

  if v_kind = 'checkout_open' then
    if v_payment.provider_payment_reference is not distinct from v_checkout then
      return 'no_effect';
    end if;
    if v_payment.state in ('pending_authorization', 'release_pending') and v_payment.provider_payment_reference is null then
      update public.payment_transactions as pt
      set provider_payment_reference = v_checkout
      where pt.id = v_payment.id
      returning pt.* into v_after;
      perform public.payment_audit(null, p_actor_type, 'payment.checkout_opened', v_payment, v_after, 'checkout_opened');
      return 'applied';
    end if;
    perform public.payment_open_exception(
      p_source_type, p_source_id, v_payment.id, 'checkout_after_terminal', 'high', v_evidence
    );
    return 'contradiction';
  end if;

  if v_kind = 'checkout_completed' then
    if v_payment.state = 'pending_authorization' then
      perform public.payment_enqueue('payment.reconcile', 'payment_transaction', v_payment.id);
      return 'applied';
    end if;
    return 'no_effect';
  end if;

  if v_kind = 'checkout_expired' then
    if v_payment.state = 'pending_authorization'
       or (v_payment.state = 'release_pending' and v_payment.authorized_at is null) then
      update public.payment_transactions as pt
      set state = 'cancelled'
      where pt.id = v_payment.id
      returning pt.* into v_after;
      perform public.payment_audit(null, p_actor_type, 'payment.cancelled', v_payment, v_after, 'checkout_expired');
      return 'applied';
    end if;
    if v_payment.state in ('release_pending', 'failed', 'cancelled') then
      return 'no_effect';
    end if;
    return 'stale';
  end if;

  if v_kind = 'authorization_confirmed' then
    if v_reference is null or v_amount is null or v_currency is null then
      return 'no_effect';
    end if;
    if v_payment.state = 'pending_authorization' then
      return public.payment_confirm_authorization(
        v_payment, v_reference, v_amount, v_currency, p_source_type, p_source_id, p_actor_type
      );
    end if;
    if v_payment.state = 'release_pending' then
      if v_payment.authorized_at is not null then
        return 'no_effect';
      end if;
      update public.payment_transactions as pt
      set authorized_at = clock_timestamp(),
          amount_authorized_minor = v_amount,
          provider_payment_reference = v_reference
      where pt.id = v_payment.id
      returning pt.* into v_after;
      perform public.payment_audit(
        null, p_actor_type, 'payment.authorization_recorded', v_payment, v_after, 'authorization_during_release'
      );
      -- DEV-001 release 6 staging fixes (P4, C4): an authorization that arrived after the payment step had lapsed is
      -- reviewed by staff; the release proceeds unchanged.
      perform public.payment_open_exception(
        p_source_type, p_source_id, v_payment.id, 'authorization_after_lapse', 'high', v_evidence
      );
      return 'applied';
    end if;
    if v_payment.state in ('failed', 'cancelled') then
      perform public.payment_open_exception(
        p_source_type, p_source_id, v_payment.id, 'authorization_after_terminal',
        case when v_payment.state = 'failed' then 'high' else 'critical' end, v_evidence
      );
      if v_payment.state = 'failed' then
        perform public.payment_enqueue('payment.release', 'payment_transaction', v_payment.id);
      end if;
      return 'contradiction';
    end if;
    return 'stale';
  end if;

  if v_kind = 'authorization_failed' then
    if v_payment.state = 'pending_authorization' then
      update public.payment_transactions as pt
      set state = 'failed',
          failed_at = clock_timestamp()
      where pt.id = v_payment.id
      returning pt.* into v_after;
      perform public.payment_audit(null, p_actor_type, 'payment.failed', v_payment, v_after, 'authorization_failed');
      perform public.payment_enqueue('payment.release', 'payment_transaction', v_payment.id);
      return 'applied';
    end if;
    if v_payment.state in ('release_pending', 'failed', 'cancelled') then
      return 'no_effect';
    end if;
    return 'stale';
  end if;

  if v_kind = 'authorization_released' then
    if v_payment.state = 'release_pending' then
      if v_payment.authorized_at is null and v_amount is not null and v_reference is not null then
        update public.payment_transactions as pt
        set state = 'authorization_released',
            authorized_at = clock_timestamp(),
            amount_authorized_minor = v_amount,
            provider_payment_reference = v_reference
        where pt.id = v_payment.id
        returning pt.* into v_after;
      else
        update public.payment_transactions as pt
        set state = case when pt.authorized_at is null then 'cancelled' else 'authorization_released' end
        where pt.id = v_payment.id
        returning pt.* into v_after;
      end if;
      perform public.payment_audit(
        null, p_actor_type,
        case when v_after.state = 'cancelled' then 'payment.cancelled' else 'payment.authorization_released' end,
        v_payment, v_after, 'release_confirmed'
      );
      return 'applied';
    end if;
    if v_payment.state in ('failed', 'cancelled', 'authorization_released') then
      return 'no_effect';
    end if;
    if v_payment.state in ('captured', 'refund_pending', 'partially_refunded', 'fully_refunded', 'charged_back') then
      return 'stale';
    end if;
    -- pending_authorization, authorized, capture_pending, capture_failed: a release Rosuno did not ask for.
    perform public.payment_open_exception(
      p_source_type, p_source_id, v_payment.id, 'provider_state_contradiction', 'high', v_evidence
    );
    return 'contradiction';
  end if;

  if v_kind = 'capture_confirmed' then
    if v_payment.state = 'capture_pending' then
      if v_amount is null or v_amount > v_payment.amount_authorized_minor then
        perform public.payment_open_exception(
          p_source_type, p_source_id, v_payment.id, 'amount_mismatch', 'critical', v_evidence
        );
        return 'contradiction';
      end if;
      update public.payment_transactions as pt
      set state = 'captured',
          captured_at = clock_timestamp(),
          amount_captured_minor = v_amount
      where pt.id = v_payment.id
      returning pt.* into v_after;
      perform public.payment_audit(null, p_actor_type, 'payment.captured', v_payment, v_after, 'capture_confirmed');
      perform public.payment_post_capture(v_after, p_source_id, p_source_type);
      return 'applied';
    end if;
    if v_payment.state in ('captured', 'refund_pending', 'partially_refunded', 'fully_refunded', 'charged_back')
       and v_amount is not distinct from v_payment.amount_captured_minor then
      return 'no_effect';
    end if;
    perform public.payment_open_exception(
      p_source_type, p_source_id, v_payment.id,
      case when v_payment.state = 'authorized' then 'unexpected_provider_capture' else 'provider_state_contradiction' end,
      'critical', v_evidence
    );
    return 'contradiction';
  end if;

  if v_kind = 'capture_refused' then
    if v_payment.state = 'capture_pending' then
      update public.payment_transactions as pt
      set state = 'capture_failed',
          failed_at = clock_timestamp()
      where pt.id = v_payment.id
      returning pt.* into v_after;
      perform public.payment_audit(null, p_actor_type, 'payment.capture_failed', v_payment, v_after, 'capture_failed');
      perform public.payment_open_exception(
        p_source_type, p_source_id, v_payment.id, 'capture_failed', 'high', v_evidence
      );
      return 'applied';
    end if;
    return 'no_effect';
  end if;

  if v_kind in ('refund_confirmed', 'refund_refused', 'refund_observed') then
    if v_kind = 'refund_observed' and v_status = 'pending' then
      return 'no_effect';
    end if;
    if v_kind = 'refund_observed' and v_status in ('failed', 'canceled') then
      v_kind := 'refund_refused';
    elsif v_kind = 'refund_observed' and v_status = 'succeeded' then
      v_kind := 'refund_confirmed';
    elsif v_kind = 'refund_observed' then
      return 'no_effect';
    end if;
    if v_refund_request is not null
       and exists (
         select 1 from public.ledger_entries as l
         where l.payment_transaction_id = v_payment.id
           and l.source_reference = 'refund:' || v_refund_request::text
       ) then
      return 'no_effect';
    end if;
    select x.* into v_request from public.payment_latest_refund_request(v_payment.id) as x;
    if v_refund_request is null
       or v_request.refund_request_id is distinct from v_refund_request then
      if v_kind = 'refund_refused' then
        return 'no_effect';
      end if;
      -- DEV-001 release 6 staging fixes (D-A): the provider's own refund of an authorization Rosuno released (never
      -- captured: nothing was charged) is the expected release, consistent with the recorded state; no exception.
      -- Only when the provider itself reports the charge uncaptured (amount_received_minor 0); without that report a
      -- charge captured out of band cannot be told apart, so the exception opens (fail safe).
      if v_payment.state in ('release_pending', 'authorization_released', 'cancelled', 'failed')
         and v_payment.captured_at is null
         and v_payment.amount_refunded_minor = 0
         and (p_observation ->> 'amount_received_minor')::bigint is not distinct from 0
         and (v_amount is null
              or v_payment.amount_authorized_minor is null
              or v_amount <= v_payment.amount_authorized_minor) then
        return 'no_effect';
      end if;
      -- DEV-001 release 6 staging fixes (r6fix-2): one exception per provider refund; a later event or a replay of a
      -- refund already recorded by one opens nothing.
      if nullif(p_observation ->> 'refund_reference', '') is not null
         and exists (
           select 1
           from public.reconciliation_exceptions as e
           where e.canonical_type = 'payment_transaction'
             and e.canonical_id = v_payment.id
             and e.exception_type = 'unexpected_provider_refund'
             and e.evidence_reference -> 'observation' ->> 'refund_reference' = p_observation ->> 'refund_reference'
         ) then
        return 'no_effect';
      end if;
      perform public.payment_open_exception(
        p_source_type, p_source_id, v_payment.id, 'unexpected_provider_refund', 'critical', v_evidence
      );
      return 'contradiction';
    end if;
    if v_payment.state <> 'refund_pending' then
      return 'no_effect';
    end if;
    if v_kind = 'refund_refused' then
      update public.payment_transactions as pt
      set state = case when pt.amount_refunded_minor = 0 then 'captured' else 'partially_refunded' end
      where pt.id = v_payment.id
      returning pt.* into v_after;
      perform public.payment_audit(null, p_actor_type, 'payment.refund_failed', v_payment, v_after, 'refund_failed');
      perform public.payment_open_exception(
        p_source_type, p_source_id, v_payment.id, 'refund_failed', 'high', v_evidence
      );
      return 'applied';
    end if;
    if v_amount is distinct from v_request.amount_minor then
      perform public.payment_open_exception(
        p_source_type, p_source_id, v_payment.id, 'amount_mismatch', 'critical', v_evidence
      );
      return 'contradiction';
    end if;
    v_target := case
      when v_payment.amount_refunded_minor + v_amount = v_payment.amount_captured_minor then 'fully_refunded'
      else 'partially_refunded'
    end;
    update public.payment_transactions as pt
    set state = v_target,
        amount_refunded_minor = pt.amount_refunded_minor + v_amount
    where pt.id = v_payment.id
    returning pt.* into v_after;
    perform public.payment_audit(null, p_actor_type, 'payment.refunded', v_payment, v_after, 'refund_confirmed');
    perform public.payment_post_refund(
      v_after, v_refund_request, v_request.attorney_share_minor, v_request.platform_fee_minor,
      v_request.client_fee_minor, v_request.other_required_fee_minor, p_observation ->> 'refund_reference'
    );
    -- DEV-001 release 6 staging fixes (F18): the client hears of the confirmed refund (in-app and email), once per
    -- refund: the source event is the refund request, and a replayed observation never reaches this point (the ledger
    -- check above) while notification_emit keeps one Notification per recipient, channel, type and source event.
    perform public.notification_emit(
      (select cp.user_id
       from public.consultation_requests as r
       join public.client_profiles as cp on cp.id = r.client_id
       where r.id = v_after.consultation_request_id),
      'refund_confirmed',
      case when v_target = 'fully_refunded' then 'payment_refund.full' else 'payment_refund.partial' end,
      v_refund_request
    );
    return 'applied';
  end if;

  if v_kind = 'dispute_opened' then
    if v_payment.state in ('captured', 'refund_pending', 'partially_refunded', 'fully_refunded') then
      update public.payment_transactions as pt
      set state = 'charged_back'
      where pt.id = v_payment.id
      returning pt.* into v_after;
      perform public.payment_audit(null, p_actor_type, 'payment.charged_back', v_payment, v_after, 'dispute_opened');
      perform public.payment_open_exception(
        p_source_type, p_source_id, v_payment.id, 'dispute_opened', 'high', v_evidence
      );
      return 'applied';
    end if;
    perform public.payment_open_exception(
      p_source_type, p_source_id, v_payment.id,
      case when v_payment.state = 'charged_back' then 'dispute_opened' else 'provider_state_contradiction' end,
      'high', v_evidence
    );
    return case when v_payment.state = 'charged_back' then 'no_effect' else 'contradiction' end;
  end if;

  if v_kind in ('dispute_updated', 'dispute_closed') then
    perform public.payment_open_exception(
      p_source_type, p_source_id, v_payment.id, v_kind, 'medium', v_evidence
    );
    return 'no_effect';
  end if;

  return 'no_effect';
end;
$function$;


-- ---------------------------------------------------------------------------
-- Reminders.
-- ---------------------------------------------------------------------------

create function public.consultation_reminder_sweep()
returns jsonb
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_offsets integer[];
  v_max integer;
  v_due integer;
  v_source text;
  v_count integer := 0;
  b record;
begin
  v_offsets := public.notification_reminder_offsets(v_now);
  if v_offsets is null or cardinality(v_offsets) = 0 then
    return jsonb_build_object('emitted', 0);
  end if;
  select max(o) into v_max from unnest(v_offsets) as o;
  for b in
    select k.id, k.starts_at, k.created_at, k.consultation_id, cp.user_id as client_user, ap.user_id as attorney_user
    from public.bookings as k
    join public.consultations as c on c.id = k.consultation_id
    join public.client_profiles as cp on cp.id = c.client_id
    join public.attorney_profiles as ap on ap.id = c.attorney_id
    where k.status = 'confirmed'
      and k.starts_at > v_now
      and k.starts_at <= v_now + make_interval(secs => v_max)
      and c.state in ('created', 'scheduled', 'ready')
      and c.ended_at is null
    order by k.starts_at, k.id
    limit 500
  loop
    select min(o) into v_due from unnest(v_offsets) as o where v_now >= b.starts_at - make_interval(secs => o);
    if v_due is null or b.created_at > b.starts_at - make_interval(secs => v_due) then
      continue;
    end if;
    v_source := 'booking.reminder.' || v_due::text;
    if exists (
      select 1
      from public.notifications as n
      where n.notification_type = 'consultation_reminder'
        and n.source_event_type = v_source
        and n.source_event_id = b.id
        and n.channel = 'in_app'
    ) then
      continue;
    end if;
    perform public.notification_emit(b.client_user, 'consultation_reminder', v_source, b.id);
    perform public.notification_emit(b.attorney_user, 'consultation_reminder', v_source, b.id);
    insert into public.audit_events (
      actor_user_id, actor_type, action_code, resource_type, resource_id,
      before_snapshot, after_snapshot, reason_code, policy_references,
      jurisdiction_id, occurred_at
    ) values (
      null, 'system', 'consultation_reminder.emitted', 'booking', b.id,
      null,
      jsonb_build_object('offset_seconds', v_due, 'starts_at', b.starts_at, 'consultation_id', b.consultation_id),
      'reminder_due', null, null, clock_timestamp()
    );
    v_count := v_count + 1;
  end loop;
  return jsonb_build_object('emitted', v_count);
end;
$function$;

create function public.notification_reminder_email(p_job_id uuid)
returns table (lead_seconds integer, consultation_path text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    substring(n.source_event_type from '^booking\.reminder\.([0-9]{2,7})$')::integer,
    '/' || public.notification_recipient_role(n) || '/consultations/' || b.consultation_id::text
  from public.operational_jobs as j
  join public.notifications as n on n.id = j.subject_id
  join public.bookings as b on b.id = n.source_event_id
  where j.id = p_job_id
    and j.job_type = 'notification.deliver'
    and j.state = 'running'
    and j.subject_type = 'notification'
    and n.channel = 'email'
    and n.notification_type = 'consultation_reminder'
    and b.status = 'confirmed'
    and b.starts_at > clock_timestamp()
    and public.notification_recipient_role(n) is not null;
$function$;

-- ---------------------------------------------------------------------------
-- The payment review notice (H-6).
-- ---------------------------------------------------------------------------

create function public.notification_review_opened()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_client uuid;
begin
  if new.canonical_type is distinct from 'payment_transaction' then
    return null;
  end if;
  select cp.user_id into v_client
  from public.payment_transactions as pt
  join public.consultation_requests as r on r.id = pt.consultation_request_id
  join public.client_profiles as cp on cp.id = r.client_id
  where pt.id = new.canonical_id;
  if v_client is not null then
    perform public.notification_emit(v_client, 'payment_review_opened', 'reconciliation_exception.opened', new.id);
  end if;
  return null;
end;
$function$;

create trigger reconciliation_exceptions_review_notification
after insert on public.reconciliation_exceptions
for each row
when (new.exception_type in (
  'cancellation_payment_review', 'outcome_payment_review', 'capture_failed', 'capture_verification_overdue'
))
execute function public.notification_review_opened();

-- ---------------------------------------------------------------------------
-- The capture verification check (C7).
-- ---------------------------------------------------------------------------

create function public.capture_verification_sweep()
returns jsonb
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_count integer := 0;
  v_bound timestamptz;
  v_consultation uuid;
  v_buffers record;
  p record;
begin
  for p in
    select
      pt.id,
      pt.consultation_request_id,
      r.request_path,
      r.selected_attorney_id,
      r.requested_duration_minutes,
      f.jurisdiction_id,
      (
        select max(a.occurred_at)
        from public.audit_events as a
        where a.resource_type = 'payment_transaction'
          and a.resource_id = pt.id
          and a.action_code = 'payment.capture_requested'
      ) as q,
      (
        select m.verification_s
        from public.scheduling_model_policy(f.jurisdiction_id, v_now) as m
        where m.outcome = 'selected'
      ) as verification_s
    from public.payment_transactions as pt
    join public.consultation_requests as r on r.id = pt.consultation_request_id
    join public.referrals as f on f.id = r.referral_id
    where pt.state = 'capture_pending'
      and not exists (
        select 1
        from public.reconciliation_exceptions as e
        where e.exception_type = 'capture_verification_overdue'
          and e.source_type = 'payment_transaction'
          and e.source_id = pt.id
      )
    order by pt.id
    limit 500
  loop
    if p.q is null or p.verification_s is null then
      continue;
    end if;
    select x.* into v_buffers from public.scheduling_attorney_buffers(p.selected_attorney_id, p.jurisdiction_id, v_now) as x;
    select c.id into v_consultation from public.consultations as c where c.consultation_request_id = p.consultation_request_id;
    if p.request_path = 'scheduled' then
      select b.starts_at - make_interval(secs => coalesce(v_buffers.prep_s, 0)) into v_bound
      from public.bookings as b
      where b.consultation_id = v_consultation
        and b.status = 'confirmed'
      order by b.starts_at
      limit 1;
    else
      select min(i.protected_from)
        - make_interval(mins => coalesce(p.requested_duration_minutes, 0))
        - make_interval(secs => coalesce(v_buffers.rec_s, 0))
      into v_bound
      from public.scheduling_protected_intervals(p.selected_attorney_id, p.q, null, null) as i
      where i.kind in ('booking', 'hold')
        and i.protected_from >= p.q;
    end if;
    if v_now >= least(p.q + make_interval(secs => p.verification_s), coalesce(v_bound, 'infinity'::timestamptz)) then
      perform public.payment_open_exception(
        'payment_transaction', p.id, p.id, 'capture_verification_overdue', 'high',
        jsonb_build_object(
          'consultation_request_id', p.consultation_request_id,
          'consultation_id', v_consultation,
          'capture_requested_at', p.q,
          'bound', v_bound
        )
      );
      v_count := v_count + 1;
    end if;
  end loop;
  return jsonb_build_object('opened', v_count);
end;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.consultation_reminder_sweep() from public, anon, authenticated, service_role;
revoke all on function public.capture_verification_sweep() from public, anon, authenticated, service_role;
revoke all on function public.notification_review_opened() from public, anon, authenticated, service_role;
revoke all on function public.notification_reminder_email(uuid) from public, anon, authenticated, service_role;
grant execute on function public.notification_reminder_email(uuid) to service_role;

comment on function public.consultation_reminder_sweep() is
  'DEV-001 release 6 staging fixes (P4, internal; pg_cron every minute): the consultation reminders due now at the global notification policy''s offsets (unset: none), the most specific due offset per confirmed Booking made before it, to the client and the attorney, once; audited. Returns {"emitted": n}.';
comment on function public.capture_verification_sweep() is
  'DEV-001 release 6 staging fixes (P4, C7, internal; pg_cron every minute): a payment in capture_pending past its capture verification time (or the consultation''s bound) opens the review item capture_verification_overdue once; only where capture_verification_seconds is set. Returns {"opened": n}.';
comment on function public.notification_review_opened() is
  'DEV-001 release 6 staging fixes (P4, H-6, trigger): a new payment review item (cancellation_payment_review, outcome_payment_review, capture_failed, capture_verification_overdue) notifies the client of the payment''s Request; a reused item inserts nothing.';
comment on function public.notification_reminder_email(uuid) is
  'DEV-001 release 6 staging fixes (P4; worker, service_role only): for a running notification.deliver job of a consultation reminder email whose Booking is still confirmed and not started, the reminder''s offset in seconds and the recipient''s consultation page; no row otherwise.';

-- ---------------------------------------------------------------------------
-- The database-only schedule (the guarded pattern of 20261125020000; nothing is scheduled where pg_cron is
-- unavailable).
-- ---------------------------------------------------------------------------

do $scheduler$
begin
  if not exists (
    select 1 from pg_catalog.pg_available_extensions where name = 'pg_cron'
  ) then
    return;
  end if;
  execute 'create extension if not exists pg_cron with schema pg_catalog';
  execute $unschedule$
    select cron.unschedule(j.jobid)
    from cron.job as j
    where j.jobname in ('rosuno_consultation_reminder_sweep', 'rosuno_capture_verification_sweep')
  $unschedule$;
  execute $schedule$
    select cron.schedule(
      'rosuno_consultation_reminder_sweep',
      '* * * * *',
      'select public.consultation_reminder_sweep();'
    )
  $schedule$;
  execute $schedule$
    select cron.schedule(
      'rosuno_capture_verification_sweep',
      '* * * * *',
      'select public.capture_verification_sweep();'
    )
  $schedule$;
end;
$scheduler$;
