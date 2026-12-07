-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes. The client hears of a confirmed refund (the owner's decision F18 of 2026-12-07).
--
-- Added to the S10 notification vocabulary: refund_confirmed, sourced from the staff refund request (the
-- payment.refund_requested audit event on the payment, the refund_request_id Rosuno sends the provider) with the
-- source event type payment_refund.full (the refund left the payment fully refunded) or payment_refund.partial. It is
-- emitted only when the provider confirms the refund (payment_apply_observation's refund_confirmed branch, after the
-- payment and the ledger record it), never when the refund is requested, failed or refused; once per refund (a replayed
-- observation answers no_effect before the emission, and notification_emit keeps one Notification per recipient,
-- channel, type and source event). The recipient is the client of the payment's Request; the in-app link is the
-- client's own payment record (/client/payments/<payment>); the email (the application's template) says the amount,
-- currency and whether it was a full or partial refund, read at send time through notification_refund_email.
--
-- Replaced forward (signature, volatility, security mode, search_path, owner, privileges and comment kept; each body
-- copied from its latest definition with only the marked lines added):
-- - notifications_type_v4_check -> notifications_type_v5_check (the one new pair; every earlier pair unchanged);
-- - notification_types, notification_recipient_role and notification_link_path (20261205010000): the new type;
-- - payment_apply_observation (20261220070000_dev_001_released_authorization_refund): the emission.
-- Added: notification_refund_email(p_job_id) (stable, security definer, pinned search_path, service_role only): for a
-- running notification.deliver job of a refund_confirmed email Notification, the refund's amount, currency, scope
-- (full | partial) and the client's payment record path; no row otherwise. Nothing else is read or returned.
--
-- No relation, column, index, policy, capability, seed or default is added; every other outcome is unchanged.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies, drop
-- notification_refund_email and restore the v4 check once no refund_confirmed Notification exists.

alter table public.notifications
  drop constraint notifications_type_v4_check,
  add constraint notifications_type_v5_check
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
    'refund_confirmed'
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

create function public.notification_refund_email(p_job_id uuid)
returns table (amount_minor bigint, currency_code text, refund_scope text, payment_path text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select (a.after_snapshot ->> 'amount_minor')::bigint,
    pt.currency_code::text,
    case n.source_event_type when 'payment_refund.full' then 'full' else 'partial' end,
    '/client/payments/' || pt.id::text
  from public.operational_jobs as j
  join public.notifications as n on n.id = j.subject_id
  join public.audit_events as a on a.id = n.source_event_id
  join public.payment_transactions as pt on pt.id = a.resource_id
  where j.id = p_job_id
    and j.job_type = 'notification.deliver'
    and j.state = 'running'
    and j.subject_type = 'notification'
    and n.channel = 'email'
    and n.notification_type = 'refund_confirmed'
    and a.resource_type = 'payment_transaction'
    and a.action_code = 'payment.refund_requested';
$function$;

revoke all on function public.notification_refund_email(uuid) from public, anon, authenticated, service_role;
grant execute on function public.notification_refund_email(uuid) to service_role;

comment on function public.notification_refund_email(uuid) is
  'DEV-001 (worker, service_role only): for a running notification.deliver job of a refund_confirmed email Notification, the refund''s amount, currency, scope (full | partial) and the client''s payment record path; no row otherwise.';
