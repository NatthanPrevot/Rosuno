-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- payment of one of the attorney's own Consultations, read on the attorney's consultation page (release 6, pass 18d; the
-- owner's direction: payment lines on the client's and the attorney's consultation pages, with no new money path).
--
-- Why: the attorney's earnings (attorney_payment_earnings, 20261123020000) list the attorney_share ledger lines per
-- payment of the attorney's own Requests, keyed by the Request; no read the attorney may call relates a Consultation
-- to its Request, so the attorney's consultation page could not show what was recorded for its payment.
--
-- Added (a read only; security definer, stable, language sql, search_path pg_catalog, pg_temp; no actor argument;
-- EXECUTE for authenticated only; nothing is written or audited, as attorney_payment_earnings):
-- - attorney_consultation_payment(p_consultation_id): at most one row, for a caller who is the active user of an
--   approved attorney profile with a second-factor session (current_session_aal2, exactly as
--   attorney_payment_earnings) and is that Consultation's attorney: the newest payment attempt of the Consultation's
--   Request (its id, the Request's id, its recorded state, when it was collected and its currency) with the
--   attorney_share ledger credits, debits and net derived from the ledger exactly as attorney_payment_earnings (zero
--   while nothing is posted). Nothing for anyone else, another attorney's Consultation or an unknown one.
--
-- No relation, column, constraint, index, trigger, policy, type, capability code, seed or default is added or changed,
-- and no function is replaced, dropped or altered. No money moves and no balance, payout or entitlement is stated.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the read; nothing is recorded by
-- this migration.

create function public.attorney_consultation_payment(p_consultation_id uuid)
returns table (
  payment_transaction_id uuid,
  consultation_request_id uuid,
  payment_state text,
  captured_at timestamptz,
  currency_code text,
  attributed_minor bigint,
  reversed_minor bigint,
  net_minor bigint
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
  ),
  latest as (
    select pt.id, pt.consultation_request_id, pt.state, pt.captured_at, pt.currency_code
    from me
    join public.consultations as c on c.attorney_id = me.id and c.id = p_consultation_id
    join public.consultation_requests as r
      on r.id = c.consultation_request_id and r.selected_attorney_id = me.id
    join public.payment_transactions as pt on pt.consultation_request_id = r.id
    order by pt.created_at desc, pt.id desc
    limit 1
  )
  select
    pt.id,
    pt.consultation_request_id,
    pt.state,
    pt.captured_at,
    pt.currency_code::text,
    coalesce(sum(l.amount_minor) filter (where l.direction = 'credit'), 0)::bigint,
    coalesce(sum(l.amount_minor) filter (where l.direction = 'debit'), 0)::bigint,
    (coalesce(sum(l.amount_minor) filter (where l.direction = 'credit'), 0)
      - coalesce(sum(l.amount_minor) filter (where l.direction = 'debit'), 0))::bigint
  from latest as pt
  left join public.ledger_entries as l
    on l.payment_transaction_id = pt.id and l.entry_type = 'attorney_share'
  group by pt.id, pt.consultation_request_id, pt.state, pt.captured_at, pt.currency_code;
$function$;

revoke all on function public.attorney_consultation_payment(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.attorney_consultation_payment(uuid) to authenticated;

comment on function public.attorney_consultation_payment(uuid) is
  'DEV-001 release 6 pass 18d (approved attorney, aal2, own Consultation): the newest payment attempt of the Consultation''s Request with its state and the attorney_share ledger credits, debits and net. Derived from the ledger only; no balance or payout. Persists nothing.';
