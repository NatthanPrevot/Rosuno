-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes. The provider's refund of a released authorization is the expected release, not a contradiction.
--
-- Found during the release 6 local journey run: every declined, expired, cancelled or withdrawn Request whose
-- authorization Rosuno released opened a critical unexpected_provider_refund Reconciliation Exception ("Refund Rosuno
-- didn't ask for"). Cancelling an uncaptured PaymentIntent makes the provider record a succeeded Refund, with no Rosuno
-- metadata, on a charge that was never captured; its refund.created (and refund.updated, charge.refund.updated)
-- observation reached the unrequested-refund branch of payment_apply_observation.
--
-- Redefined (create or replace; the same signature, owner, grants (none to any API role) and comment):
-- public.payment_apply_observation(uuid, jsonb, text, uuid, text) (latest and only definition
-- 20261123020000_mvp_001_s7_payment_engine), exactly as before except one condition in the refund branch: a succeeded
-- refund observation that names no Rosuno refund request (or not the latest one) answers no_effect, with no exception,
-- when the payment is in a released or ended uncaptured state (release_pending, authorization_released, cancelled or
-- failed), was never captured (captured_at null), has nothing refunded, the provider reports the refunded charge as
-- never captured (the observation's amount_received_minor is 0: the PaymentIntent's amount received, which the webhook
-- route reads from the provider for an unrequested refund; absent, the refund is not taken as the release), and the
-- refund's amount, when reported, is at most the authorized amount. Every other unrequested refund (in particular any refund of a captured charge: captured,
-- refund_pending, partially_refunded, fully_refunded or charged_back, or an authorized payment Rosuno never released)
-- still opens the critical unexpected_provider_refund exception and answers contradiction. A refused refund that names
-- no request still answers no_effect, as before. charge.refunded is not an observation Rosuno maps (ignored, as before).
--
-- No relation, column, constraint, index, trigger, policy, type, capability code, seed, default or grant is added or
-- changed. Exceptions already opened are not changed (a staff member resolves them as before).
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the 20261123020000 body.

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
