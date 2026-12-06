-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6,
-- pass 18b, the cohesive booking flow's reads (AUDIT-journey-finance section 1 "Talk Now presence accuracy" gap (a),
-- section 4 items 5, 6 and 8).
--
-- 1. public.discovery_available_now(uuid) is replaced forward (create or replace: the same signature, result,
--    language, volatility, security mode (invoker), search_path, owner and privileges (none for any API role); its
--    comment says what changed). Available Now was S4 Presence observed and no started, unended Consultation. It now
--    also requires that the attorney is not already holding a Talk Now:
--    - no instant Request of theirs awaiting their decision (state awaiting_attorney, the state in which the attorney
--      has been alerted) whose stored response deadline has not passed; a Request still in the payment step (created
--      or payment_authorized) has not reached the attorney and does not count;
--    - no accepted instant Consultation of theirs that has not started or ended (state created or ready, started_at
--      and ended_at null) created at or after the attorney's newest live Instant Availability Intent was enabled (so
--      an accepted Talk Now that was never started stops counting once the attorney signs out, which revokes the
--      intent, and turns Talk Now on again; no time value is invented for it).
--    It is a display derivation only: the public directory (its instant filter included) and the public profile read
--    it through public_attorney_directory, discovery_presented_set_filtered and public_attorney_profile. Request
--    creation and acceptance keep their own bookability evaluation (scheduling_evaluate_bookability reads
--    scheduling_presence directly), unchanged: whether one attorney may hold concurrent Talk Now Requests stays the
--    owner's decision. No presence value is changed or added (presence_window_seconds stays configuration).
--
-- 2. public.client_referral_response_window(p_referral_id uuid) (authenticated only; language sql, stable, security
--    definer, the pinned search_path pg_catalog, pg_temp). For one of the caller's own Referrals (request_client_referral,
--    exactly the authorization of client_referral_booking and client_request_review: an active User holding the
--    Client Profile of the Referral's Intake; aal1 suffices, as for every client read), its request path and the
--    response window that request creation would give a Request made from it now (request_response_window for the
--    Referral's jurisdiction and path: the scheduling policy's instant_ or scheduled_request_response_window_seconds),
--    or a null window when no complete policy is selected. Another client's, an unknown and a null id answer no row
--    alike. For the Review's "held while the attorney reviews your request" line, which showed a placeholder.
--
-- 3. public.client_payment_review_open(p_payment_id uuid) (authenticated only; language sql, stable, security definer,
--    the pinned search_path). For one of the caller's own payment attempts (client_payment_receipt's authorization: an
--    active User holding the Client Profile of the attempt's Request), whether a payment review of it is open: an open
--    Reconciliation Exception of type cancellation_payment_review or outcome_payment_review whose canonical record is
--    that attempt. Only the boolean: never the exception, its evidence, severity, notes, assignee or any staff data.
--    Another client's, an unknown and a null id answer no row alike. For the client's "Under review" status line,
--    worded so that no outcome or entitlement is implied.
--
-- Nothing is written by any of these functions. No relation, column, constraint, index, trigger, policy, type, policy
-- type, capability code, seed or default is added or changed, and no other function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the 20261121020000 body and
-- comment of discovery_available_now and drop the two client reads; nothing they answer is stored.

create or replace function public.discovery_available_now(p_attorney uuid)
returns boolean
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_observed boolean;
  v_now timestamptz := clock_timestamp();
  v_intent_enabled timestamptz;
begin
  if p_attorney is null then
    return false;
  end if;
  select pr.observed into v_observed from public.scheduling_presence(p_attorney) as pr;
  if not coalesce(v_observed, false) then
    return false;
  end if;
  if exists (
    select 1
    from public.consultations as c
    where c.attorney_id = p_attorney
      and c.started_at is not null
      and c.ended_at is null
  ) then
    return false;
  end if;
  -- DEV-001 release 6 (pass 18b): a Talk Now awaiting the attorney's decision.
  if exists (
    select 1
    from public.consultation_requests as r
    where r.selected_attorney_id = p_attorney
      and r.request_path = 'instant'
      and r.state = 'awaiting_attorney'
      and (r.response_deadline_at is null or r.response_deadline_at > v_now)
  ) then
    return false;
  end if;
  -- DEV-001 release 6 (pass 18b): an accepted Talk Now not yet started, accepted while the current intent was on.
  select max(i.enabled_at)
  into v_intent_enabled
  from public.instant_availability_intents as i
  join public.application_sessions as s on s.id = i.application_session_id
  where i.attorney_id = p_attorney
    and i.revoked_at is null
    and i.enabled_at <= v_now
    and i.expires_at > v_now
    and s.ended_at is null
    and s.revoked_at is null
    and s.expires_at > v_now;
  return not exists (
    select 1
    from public.consultations as c
    where c.attorney_id = p_attorney
      and c.request_path = 'instant'
      and c.state in ('created', 'ready')
      and c.started_at is null
      and c.ended_at is null
      and c.created_at >= coalesce(v_intent_enabled, '-infinity'::timestamptz)
  );
end;
$function$;

create function public.client_referral_response_window(p_referral_id uuid)
returns table (
  referral_id uuid,
  request_path text,
  response_window_seconds integer
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    f.referral_id,
    f.request_path,
    (
      select w.window_seconds
      from public.request_response_window(f.jurisdiction_id, f.request_path, clock_timestamp()) as w
      where w.outcome = 'selected'
    )
  from public.request_client_referral(p_referral_id) as f;
$function$;

create function public.client_payment_review_open(p_payment_id uuid)
returns table (
  payment_transaction_id uuid,
  review_open boolean
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    pt.id,
    exists (
      select 1
      from public.reconciliation_exceptions as e
      where e.canonical_type = 'payment_transaction'
        and e.canonical_id = pt.id
        and e.status = 'open'
        and e.exception_type in ('cancellation_payment_review', 'outcome_payment_review')
    )
  from public.users as u
  join public.client_profiles as cp on cp.user_id = u.id
  join public.consultation_requests as r on r.client_id = cp.id
  join public.payment_transactions as pt on pt.consultation_request_id = r.id and pt.id = p_payment_id
  where p_payment_id is not null
    and u.auth_user_id = auth.uid()
    and u.account_state = 'active';
$function$;

revoke all on function public.client_referral_response_window(uuid) from public, anon, authenticated, service_role;
grant execute on function public.client_referral_response_window(uuid) to authenticated;
revoke all on function public.client_payment_review_open(uuid) from public, anon, authenticated, service_role;
grant execute on function public.client_payment_review_open(uuid) to authenticated;

comment on function public.discovery_available_now(uuid) is
  'MVP-001 S5 (internal): derived Available Now: S4 Presence observed and not in a started, unended Consultation. DEV-001 release 6: and not holding a Talk Now: no instant Request awaiting the attorney''s decision before its response deadline, and no accepted instant Consultation not yet started or ended that was created at or after the newest live Instant Availability Intent was enabled. Display only; request creation keeps its own bookability evaluation.';
comment on function public.client_referral_response_window(uuid) is
  'DEV-001 release 6: for one of the caller''s own Referrals (request_client_referral), its request path and the response window a Request made from it now would get (request_response_window for its jurisdiction and path), null without a complete policy; another client''s, an unknown and a null id answer no row alike. Persists nothing.';
comment on function public.client_payment_review_open(uuid) is
  'DEV-001 release 6: for one of the caller''s own payment attempts, whether an open cancellation_payment_review or outcome_payment_review Reconciliation Exception names it (the boolean only); another client''s, an unknown and a null id answer no row alike. Persists nothing.';
