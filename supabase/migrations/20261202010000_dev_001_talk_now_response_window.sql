-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the Talk
-- Now (instant) response window runs from the moment the Request reaches the attorney.
--
-- Before this migration, public.request_create (MVP-001 S6/S7) set response_deadline_at to its creation instant plus
-- the jurisdiction scheduling policy's instant_request_response_window_seconds, and nothing moved it afterwards. Under
-- a payment flow that authorizes before the attorney decision, an instant Request reaches the attorney only once the
-- payment authorization is confirmed (public.payment_advance_request: created -> payment_authorized ->
-- awaiting_attorney, which also notifies the attorney), so the time the client spent on the payment provider's hosted
-- page was taken out of the attorney's response window. The design and the locked figure measure the window from the
-- moment the Request reaches the attorney.
--
-- This migration replaces two function bodies (create or replace; the same signatures, results, languages,
-- volatilities, security modes, search_paths, owners and privileges; their comments are updated to say what changed):
--
-- 1. public.payment_advance_request(public.payment_transactions)
--    On the instant path only, in the update that moves the Request from payment_authorized to awaiting_attorney, the
--    response deadline is restarted at the confirmation instant: the later of the stored deadline and the earlier of
--    (the confirmation instant plus the policy's instant window, read by request_response_window for the Request's
--    Referral jurisdiction at that instant) and the current Fee Calculation's quote validity. When no complete policy
--    window can be read, the stored deadline is kept. The audit event of the move records the deadline before and
--    after. The scheduled path, the payment flows that authorize at the attorney's acceptance, and every other
--    outcome are unchanged.
--
-- 2. public.consultation_request_integrity()
--    A response deadline stays fixed once set, with exactly one exception: in the update of an instant Request from
--    payment_authorized to awaiting_attorney, while the Request has an authorized payment, the deadline may move later,
--    to at most the current instant plus the policy's instant window read the same way. It can therefore never be
--    moved earlier, never be moved twice (the Request never returns to payment_authorized), never be moved on the
--    scheduled path or in any other transition, and never end beyond the policy's window from the authorization.
--    Every other rule of the guard is unchanged.
--
-- Unchanged consequences: the Request still expires when its deadline, its quote validity or (scheduled) its Hold
-- passes, through request_expired_due, request_expire_if_due and the request expiry sweep, all of which read the stored
-- deadline; the attorney's decide-by instant is still the earliest of the three (decision_deadline). A Request whose
-- deadline passed before the authorization was confirmed is expired first by payment_apply_observation (its lock order
-- runs request_expire_if_due before the payment is touched), exactly as before, so a payment completed too late is
-- never confirmed onto a live Request.
--
-- No relation, column, constraint, index, trigger, policy, type, capability code, grant or other function is added or
-- changed.

create or replace function public.payment_advance_request(p_payment public.payment_transactions)
returns boolean
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_request public.consultation_requests;
  v_parameters jsonb;
  v_before text;
  v_now timestamptz;
  v_jurisdiction uuid;
  v_window integer;
  v_deadline timestamptz;
begin
  select r.* into v_request from public.consultation_requests as r where r.id = p_payment.consultation_request_id;
  select v.parameters into v_parameters from public.policy_versions as v where v.id = p_payment.payment_flow_policy_version_id;
  if not public.payment_flow_parameters_valid(v_parameters)
     or (v_parameters -> v_request.request_path ->> 'authorization') is distinct from 'before_attorney_decision' then
    return false;
  end if;
  v_before := v_request.state;
  v_deadline := v_request.response_deadline_at;
  if v_request.request_path = 'instant' and v_request.state = 'created' then
    -- DEV-001: the instant response window restarts now, when the Request reaches the attorney.
    v_now := clock_timestamp();
    select f.jurisdiction_id into v_jurisdiction from public.referrals as f where f.id = v_request.referral_id;
    select w.window_seconds into v_window
    from public.request_response_window(v_jurisdiction, 'instant', v_now) as w
    where w.outcome = 'selected';
    if v_window is not null then
      v_deadline := greatest(
        v_request.response_deadline_at,
        least(
          v_now + make_interval(secs => v_window),
          coalesce((public.payment_current_fee_calculation(v_request.id)).quote_valid_until, 'infinity'::timestamptz)
        )
      );
    end if;
    update public.consultation_requests as r set state = 'payment_authorized' where r.id = v_request.id;
    update public.consultation_requests as r
    set state = 'awaiting_attorney',
        response_deadline_at = v_deadline
    where r.id = v_request.id;
  elsif v_request.request_path = 'scheduled' and v_request.state = 'slot_held' then
    update public.consultation_requests as r set state = 'awaiting_attorney' where r.id = v_request.id;
  else
    return false;
  end if;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    null, 'system', 'consultation_request.payment_authorized', 'consultation_request', v_request.id,
    jsonb_build_object('state', v_before, 'response_deadline_at', v_request.response_deadline_at),
    jsonb_build_object(
      'state', 'awaiting_attorney',
      'payment_transaction_id', p_payment.id,
      'response_deadline_at', v_deadline
    ),
    'payment_authorized',
    jsonb_build_array(
      jsonb_build_object('policy_type_code', 'payment_flow', 'policy_version_id', p_payment.payment_flow_policy_version_id)
    ),
    p_payment.jurisdiction_id, clock_timestamp()
  );
  return true;
end;
$function$;

create or replace function public.consultation_request_integrity()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_restart boolean;
  v_jurisdiction uuid;
  v_window integer;
begin
  if tg_op = 'TRUNCATE' or tg_op = 'DELETE' then
    raise exception 'public.consultation_requests rows are never deleted'
      using errcode = '55000';
  end if;
  if tg_op = 'INSERT' then
    if new.state is distinct from 'created' then
      raise exception 'a consultation request is created in state created'
        using errcode = '23514';
    end if;
    return new;
  end if;
  if new.id is distinct from old.id
     or new.intake_id is distinct from old.intake_id
     or new.client_id is distinct from old.client_id
     or new.selected_attorney_id is distinct from old.selected_attorney_id
     or new.referral_id is distinct from old.referral_id
     or new.request_path is distinct from old.request_path
     or new.referral_policy_version_id is distinct from old.referral_policy_version_id
     or new.requested_modality is distinct from old.requested_modality
     or new.requested_duration_minutes is distinct from old.requested_duration_minutes
     or new.client_message is distinct from old.client_message
     or new.created_at is distinct from old.created_at then
    raise exception 'a consultation request keeps its identity and creation facts'
      using errcode = '55000';
  end if;
  if old.state in ('accepted', 'declined', 'expired', 'cancelled')
     and to_jsonb(new) is distinct from to_jsonb(old) then
    raise exception 'a consultation request in a terminal state is immutable'
      using errcode = '55000';
  end if;
  if old.response_deadline_at is not null
     and new.response_deadline_at is distinct from old.response_deadline_at then
    -- DEV-001: the one restart of an instant Request's window when it reaches the attorney (an authorized payment,
    -- payment_authorized -> awaiting_attorney), only later and never beyond the policy's window from now.
    v_restart := false;
    if old.request_path = 'instant'
       and old.state = 'payment_authorized'
       and new.state = 'awaiting_attorney'
       and new.response_deadline_at is not null
       and new.response_deadline_at > old.response_deadline_at then
      if exists (
        select 1
        from public.payment_transactions as pt
        where pt.consultation_request_id = old.id
          and pt.state = 'authorized'
      ) then
        select f.jurisdiction_id into v_jurisdiction from public.referrals as f where f.id = old.referral_id;
        select w.window_seconds into v_window
        from public.request_response_window(v_jurisdiction, 'instant', clock_timestamp()) as w
        where w.outcome = 'selected';
        v_restart := v_window is not null
          and new.response_deadline_at <= clock_timestamp() + make_interval(secs => v_window);
      end if;
    end if;
    if not v_restart then
      raise exception 'a consultation request response deadline is fixed once set'
        using errcode = '55000';
    end if;
  end if;
  if old.engagement_policy_version_id is not null
     and new.engagement_policy_version_id is distinct from old.engagement_policy_version_id then
    raise exception 'a consultation request engagement policy version is set once'
      using errcode = '55000';
  end if;
  if new.state is distinct from old.state and not (
       (old.request_path = 'instant' and old.state = 'created' and new.state = 'payment_authorized')
       or (old.request_path = 'instant' and old.state = 'payment_authorized' and new.state = 'awaiting_attorney')
       or (old.request_path = 'scheduled' and old.state = 'created' and new.state = 'slot_held')
       or (old.request_path = 'scheduled' and old.state = 'slot_held' and new.state = 'awaiting_attorney')
       or (old.state = 'awaiting_attorney' and new.state in ('accepted', 'declined'))
       or (old.state in ('created', 'payment_authorized', 'slot_held', 'awaiting_attorney')
           and new.state in ('cancelled', 'expired'))
     ) then
    raise exception 'consultation request transition % -> % is not permitted', old.state, new.state
      using errcode = '55000';
  end if;
  return new;
end;
$function$;

comment on function public.payment_advance_request(public.payment_transactions) is
  'MVP-001 S7 (internal): moves the Request of a payment whose authorization was confirmed to awaiting_attorney when its payment flow authorizes before the attorney decision (instant created -> payment_authorized -> awaiting_attorney; scheduled slot_held -> awaiting_attorney), with one system audit event; DEV-001: on the instant path the response deadline restarts at the confirmation instant (the later of the stored deadline and the earlier of that instant plus the policy''s instant window and the quote validity; kept when no complete window can be read).';
comment on function public.consultation_request_integrity() is
  'MVP-001 S6: a Consultation Request is never deleted or truncated; it is created in state created; its identity and creation facts (PS-A3: its requested duration and client message included) never change, its response deadline is fixed once set (DEV-001: except one restart when an instant Request with an authorized payment moves payment_authorized -> awaiting_attorney, only later and to at most now plus the policy''s instant window) and its engagement policy version set once; its state moves only along the DM section 9 paths (instant created -> payment_authorized -> awaiting_attorney; scheduled created -> slot_held -> awaiting_attorney; awaiting_attorney -> accepted | declined; any undecided state -> cancelled | expired) and never leaves a terminal state.';
