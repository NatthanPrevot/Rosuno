-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, two defects of the local retest r6fix-2. No timing value is introduced.
--
-- Replaced forward (create or replace; the same signatures, results, languages, volatilities, security modes,
-- search_paths, owners and privileges; each body copied from its latest definition with only the marked changes):
-- 1. public.staff_attorney_authenticator (latest 20261219010000_dev_001_recovery_channels), defect D5: the document
--    also answers account_current_email, the attorney account's current email address at the identity provider (null
--    when it cannot be read: fails closed), for the reset page's title and Attorney row when the profile has no name.
--    It is answered only where the document is (a holder of reset_attorney_authenticator, the global grant at aal2;
--    null for anyone else). account_email stays the settled recovery contact (account_recovery_contact: the email
--    only after 30 days unchanged), which alone may receive an email code; the two are never merged.
-- 2. public.payment_apply_observation (latest 20261220080000_dev_001_refund_notification), duplicate refund
--    exceptions: one refund the provider reports that Rosuno did not request opens one critical
--    unexpected_provider_refund Reconciliation Exception, whatever number of the provider's events report it
--    (refund.created, refund.updated, charge.refund.updated each carry their own receipt, so the exception's
--    source-keyed uniqueness did not apply). When an unexpected_provider_refund exception of the payment already
--    records the same provider refund reference (its evidence's observation.refund_reference), a later event or a
--    replay of that refund answers no_effect and opens nothing. An observation without a refund reference is
--    unchanged (fail safe: it opens its exception). Every other branch is unchanged.
--
-- No relation, column, constraint, index, trigger, policy, type, capability code, seed or default is added or changed.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies; nothing is
-- stored.

-- ---------------------------------------------------------------------------
-- The reset page (latest 20261219010000): the account's current email.
-- ---------------------------------------------------------------------------

create or replace function public.staff_attorney_authenticator(p_attorney_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_me uuid;
  v_profile public.attorney_profiles;
  v_user public.users;
  v_factors integer;
  v_current_email text;
begin
  if p_attorney_id is null
     or public.has_staff_capability('reset_attorney_authenticator', null, false) is not true then
    return null;
  end if;
  select u.id into v_me from public.users as u where u.auth_user_id = auth.uid();
  select p.* into v_profile from public.attorney_profiles as p where p.id = p_attorney_id;
  if not found then
    return null;
  end if;
  select u.* into v_user from public.users as u where u.id = v_profile.user_id;
  begin
    execute 'select count(*)::integer from auth.mfa_factors where user_id = $1' into v_factors
      using v_user.auth_user_id;
  exception
    when others then
      v_factors := null;
  end;
  -- DEV-001 release 6 staging fixes (D5): the account's current email at the identity provider, for display only
  -- (null when it cannot be read).
  begin
    execute 'select u.email from auth.users as u where u.id = $1' into v_current_email
      using v_user.auth_user_id;
  exception
    when others then
      v_current_email := null;
  end;
  return jsonb_build_object(
    'attorney_id', v_profile.id,
    'display_name', v_profile.display_name,
    'profile_state', v_profile.profile_state,
    'account_state', v_user.account_state,
    'has_verified_factor', public.account_has_verified_factor(v_user.auth_user_id),
    'factor_count', v_factors,
    'enrolment_recorded', v_user.mfa_enrolled_at is not null,
    'is_self', v_user.id = v_me,
    'is_staff', exists (select 1 from public.staff_profiles as s where s.user_id = v_user.id),
    'resets', coalesce((
      select jsonb_agg(jsonb_build_object(
        'reset_id', r.id, 'at', r.created_at, 'method', r.verification_method_label,
        'by_you', r.staff_user_id = v_me, 'factors_removed', r.factors_removed
      ) order by r.created_at desc, r.id)
      from (
        select x.* from public.authenticator_resets as x
        where x.attorney_user_id = v_user.id
        order by x.created_at desc, x.id
        limit 20
      ) as r
    ), '[]'::jsonb),
    -- DEV-001 release 6 pass 18d (decision #52): the recorded identity checks and the alternative path's state.
    -- DEV-001 release 6 pass 18g (decision #54): each check's source type.
    'checks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'check_id', c.id, 'kind', c.check_kind, 'outcome', c.outcome, 'performed_at', c.performed_at,
        'recorded_at', c.created_at, 'source', c.contact_source, 'contact', c.contact_used,
        'source_type', c.source_type,
        'by_you', c.staff_user_id = v_me,
        'used', exists (
          select 1 from public.authenticator_resets as r
          where r.phone_check_id = c.id or r.email_check_id = c.id
        )
      ) order by c.created_at desc, c.id)
      from (
        select x.* from public.authenticator_recovery_checks as x
        where x.attorney_user_id = v_user.id
        order by x.created_at desc, x.id
        limit 20
      ) as c
    ), '[]'::jsonb),
    'alternative_available', false,
    -- DEV-001 release 6 pass 18g (decisions #54 and #55): the settled recovery contacts on the account, the open email
    -- code and the latest replacement enrolment.
    'account_email', public.account_recovery_contact(v_user.auth_user_id, 'email'),
    'account_phone', public.account_recovery_contact(v_user.auth_user_id, 'phone'),
    -- DEV-001 release 6 staging fixes (D5): the current email, never a recovery contact.
    'account_current_email', nullif(btrim(v_current_email), ''),
    'email_challenge', (
      select jsonb_build_object(
        'challenge_id', c.id, 'destination_kind', c.destination_kind, 'destination', c.destination_address,
        'sent', c.armed_at is not null, 'expires_at', c.expires_at, 'attempts', c.attempts,
        'by_you', c.staff_user_id = v_me
      )
      from public.authenticator_email_challenges as c
      where c.attorney_user_id = v_user.id
        and c.verified_at is null
        and c.voided_at is null
        and (c.expires_at is null or c.expires_at > clock_timestamp())
      order by c.created_at desc, c.id
      limit 1
    ),
    'replacement', (
      select jsonb_build_object(
        'reset_id', g.reset_id,
        'state', case
          when g.consumed_at is not null then 'completed'
          when g.superseded_at is not null then 'superseded'
          when g.armed_at is null then 'not_sent'
          when g.expires_at <= clock_timestamp() then 'expired'
          else 'sent'
        end,
        'expires_at', g.expires_at,
        'completed_at', g.consumed_at
      )
      from public.authenticator_replacement_grants as g
      where g.attorney_user_id = v_user.id
      order by g.created_at desc, g.id
      limit 1
    )
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- Provider observations (latest 20261220080000): one unexpected refund exception per refund.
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
-- Comments.
-- ---------------------------------------------------------------------------

comment on function public.staff_attorney_authenticator(uuid) is
  'DEV-001 release 6 (reset_attorney_authenticator, global grant, aal2): an attorney account''s two-step sign-in facts for the reset page (verified factor, factor count, recorded enrolment, own or staff account, past resets without notes) as jsonb; null for anyone else. Persists nothing. DEV-001 release 6 pass 18d: and the latest recovery checks (never their notes) and the alternative path''s state (not available); no method list. Pass 18g: each check''s source type, the settled account email and phone, the open email code (never the code) and the latest replacement enrolment. Staging fixes (D5): and the account''s current email (display only; never a recovery contact).';
