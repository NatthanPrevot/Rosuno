-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- payment of one Consultation's Request for finance staff, for the staff consultation record's link to the payment
-- record (pass 10).
--
-- The payment record already links its Consultation through staff_payment_consultation(p_payment_id)
-- (20261202020000); the staff consultation record shows only the latest payment's state (staff_consultation), and no
-- finance read answers a payment by its Consultation.
--
-- Added: public.staff_consultation_payment(p_consultation_id uuid) (authenticated only; language sql, stable, security
-- definer, the pinned search_path pg_catalog, pg_temp). The mirror of staff_payment_consultation: for one
-- Consultation, its id and the id of its Request's latest payment transaction, the one whose state staff_consultation
-- reports (by creation instant, then id, newest first); no row when the Consultation is unknown or its Request has no
-- payment.
-- - Authorization: exactly that of staff_payment_consultation and staff_finance_payment
--   (has_staff_capability('manage_financial_operations', null, false): a global grant at aal2). Staff without it, the
--   participants, an unknown caller and a request without a subject get nothing; anon and service_role have no
--   EXECUTE.
-- - Left out: every amount, state, provider reference and party; the payment record answers those under its own read.
--
-- No relation, column, constraint, index, trigger, policy, type, policy type, capability code, seed or default is
-- added or changed, and no existing function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the function; it writes nothing.

create function public.staff_consultation_payment(p_consultation_id uuid)
returns table (
  consultation_id uuid,
  payment_transaction_id uuid
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    x.consultation_id,
    x.payment_transaction_id
  from (
    select
      c.id as consultation_id,
      (
        select pt.id
        from public.payment_transactions as pt
        where pt.consultation_request_id = c.consultation_request_id
        order by pt.created_at desc, pt.id desc
        limit 1
      ) as payment_transaction_id
    from public.consultations as c
    where c.id = p_consultation_id
      and public.has_staff_capability('manage_financial_operations', null, false)
  ) as x
  where x.payment_transaction_id is not null;
$function$;

revoke all on function public.staff_consultation_payment(uuid) from public, anon, authenticated, service_role;
grant execute on function public.staff_consultation_payment(uuid) to authenticated;

comment on function public.staff_consultation_payment(uuid) is
  'DEV-001 staff consultation record (pass 10): one Consultation''s id and its Request''s latest payment transaction id (the payment whose state staff_consultation reports), for finance staff, under staff_payment_consultation''s authorization (a global manage_financial_operations grant at aal2); no amount, state or party; authenticated only.';
