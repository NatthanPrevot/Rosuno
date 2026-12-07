-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- refund lifecycle for finance staff (release 6, pass 18d; the owner's direction: financial administration and refunds
-- fully usable in Stripe test mode, with authoritative state, idempotency, audit and reconciliation; refund
-- entitlements, fee splits and cancellation policy stay undecided and are not touched here).
--
-- Why: a refund request is recorded only as its audit event (payment.refund_requested, written by staff_request_refund,
-- 20261123020000), its confirmation as the ledger reversal posted with the source reference 'refund:<request>' and
-- its refusal as the audit event payment.refund_failed while the payment was refund_pending. Finance staff could see
-- only the payment's current state and its ledger, so a request's own progress (requested, pending, confirmed or
-- refused) and a list of every refund were not shown anywhere.
--
-- Added (reads only; security definer, stable, language sql, search_path pg_catalog, pg_temp; no actor argument;
-- EXECUTE for authenticated only; each answers rows only for a holder of the global manage_financial_operations grant
-- at aal2, through has_staff_capability exactly as staff_finance_payments, and nothing for anyone else; nothing is
-- written or audited, as the other finance reads):
-- - staff_finance_refund_requests(p_payment_id): every refund request of one payment, newest first (at most 200): its
--   id (the audit event), the instant it was requested, the amount and its four components as requested, the payment's
--   currency, the reason the staff member gave, and its outcome from the recorded state: confirmed (a ledger reversal
--   with its source reference exists; decided_at is its earliest effective instant), refused (a payment.refund_failed
--   event recorded after the request and before the payment's next refund request; decided_at is that instant),
--   pending (the payment's latest request while the payment is refund_pending; decided_at null), or unresolved (none
--   of these: nothing recorded an outcome; decided_at null).
-- - staff_finance_refunds(p_offset): one page (26 rows, offset 0 to 100000) of every refund request of every payment,
--   newest first, with the payment, the instant, the currency, the amount, the outcome and decided_at as above.
--
-- No relation, column, constraint, index, trigger, policy, type, capability code, seed or default is added or changed,
-- and no function is replaced, dropped or altered. No money moves: refunds are still requested only by
-- staff_request_refund and settled only by the payment engine's provider observations.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the two reads; nothing is recorded
-- by this migration.

-- ---------------------------------------------------------------------------
-- The reads.
-- ---------------------------------------------------------------------------

create function public.staff_finance_refund_requests(p_payment_id uuid)
returns table (
  refund_request_id uuid,
  requested_at timestamptz,
  amount_minor bigint,
  attorney_share_minor bigint,
  platform_fee_minor bigint,
  client_fee_minor bigint,
  other_required_fee_minor bigint,
  currency_code text,
  reason text,
  outcome text,
  decided_at timestamptz
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  with requests as (
    select
      a.id,
      a.occurred_at,
      a.after_snapshot,
      lead(a.occurred_at) over (order by a.occurred_at, a.id) as next_at
    from public.audit_events as a
    where a.resource_type = 'payment_transaction'
      and a.resource_id = p_payment_id
      and a.action_code = 'payment.refund_requested'
      and a.actor_type = 'staff'
  ),
  decided as (
    select
      r.*,
      (
        select min(l.effective_at) from public.ledger_entries as l
        where l.payment_transaction_id = p_payment_id
          and l.source_reference = 'refund:' || r.id::text
      ) as confirmed_at,
      (
        select min(f.occurred_at) from public.audit_events as f
        where f.resource_type = 'payment_transaction'
          and f.resource_id = p_payment_id
          and f.action_code = 'payment.refund_failed'
          and f.occurred_at >= r.occurred_at
          and (r.next_at is null or f.occurred_at < r.next_at)
      ) as refused_at
    from requests as r
  )
  select
    d.id,
    d.occurred_at,
    (d.after_snapshot ->> 'amount_minor')::bigint,
    (d.after_snapshot ->> 'attorney_share_minor')::bigint,
    (d.after_snapshot ->> 'platform_fee_minor')::bigint,
    (d.after_snapshot ->> 'client_fee_minor')::bigint,
    (d.after_snapshot ->> 'other_required_fee_minor')::bigint,
    pt.currency_code::text,
    d.after_snapshot ->> 'reason',
    case
      when d.confirmed_at is not null then 'confirmed'
      when d.refused_at is not null then 'refused'
      when d.next_at is null and pt.state = 'refund_pending' then 'pending'
      else 'unresolved'
    end,
    coalesce(d.confirmed_at, d.refused_at)
  from decided as d
  join public.payment_transactions as pt on pt.id = p_payment_id
  where public.has_staff_capability('manage_financial_operations', null, false)
  order by d.occurred_at desc, d.id
  limit 200;
$function$;

create function public.staff_finance_refunds(p_offset integer)
returns table (
  refund_request_id uuid,
  payment_transaction_id uuid,
  requested_at timestamptz,
  currency_code text,
  amount_minor bigint,
  outcome text,
  decided_at timestamptz
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  with page as (
    select a.id, a.resource_id, a.occurred_at, a.after_snapshot
    from public.audit_events as a
    where public.has_staff_capability('manage_financial_operations', null, false)
      and p_offset between 0 and 100000
      and a.resource_type = 'payment_transaction'
      and a.action_code = 'payment.refund_requested'
      and a.actor_type = 'staff'
    order by a.occurred_at desc, a.id
    offset greatest(coalesce(p_offset, 0), 0)
    limit 26
  ),
  decided as (
    select
      p.*,
      (
        select min(n.occurred_at) from public.audit_events as n
        where n.resource_type = 'payment_transaction'
          and n.resource_id = p.resource_id
          and n.action_code = 'payment.refund_requested'
          and n.actor_type = 'staff'
          and (n.occurred_at > p.occurred_at or (n.occurred_at = p.occurred_at and n.id > p.id))
      ) as next_at,
      (
        select min(l.effective_at) from public.ledger_entries as l
        where l.payment_transaction_id = p.resource_id
          and l.source_reference = 'refund:' || p.id::text
      ) as confirmed_at
    from page as p
  ),
  outcomes as (
    select
      d.*,
      (
        select min(f.occurred_at) from public.audit_events as f
        where f.resource_type = 'payment_transaction'
          and f.resource_id = d.resource_id
          and f.action_code = 'payment.refund_failed'
          and f.occurred_at >= d.occurred_at
          and (d.next_at is null or f.occurred_at < d.next_at)
      ) as refused_at
    from decided as d
  )
  select
    o.id,
    o.resource_id,
    o.occurred_at,
    pt.currency_code::text,
    (o.after_snapshot ->> 'amount_minor')::bigint,
    case
      when o.confirmed_at is not null then 'confirmed'
      when o.refused_at is not null then 'refused'
      when o.next_at is null and pt.state = 'refund_pending' then 'pending'
      else 'unresolved'
    end,
    coalesce(o.confirmed_at, o.refused_at)
  from outcomes as o
  join public.payment_transactions as pt on pt.id = o.resource_id
  order by o.occurred_at desc, o.id;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.staff_finance_refund_requests(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_finance_refund_requests(uuid) to authenticated;
revoke all on function public.staff_finance_refunds(integer)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_finance_refunds(integer) to authenticated;

comment on function public.staff_finance_refund_requests(uuid) is
  'DEV-001 release 6 pass 18d (manage_financial_operations, global grant, aal2): every refund request of one payment, newest first (at most 200), with its components, reason and recorded outcome (confirmed, refused, pending, unresolved) and when it was decided. Persists nothing.';
comment on function public.staff_finance_refunds(integer) is
  'DEV-001 release 6 pass 18d (manage_financial_operations, global grant, aal2): one page (26 rows) of every refund request, newest first, with its payment, amount and recorded outcome. Persists nothing.';
