-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- parties of payments for finance staff (pass 8; hosted E2E D12: neither the finance list nor the payment record names
-- the client or the attorney).
--
-- No finance read answers a name: staff_finance_payments, staff_finance_payment and staff_payment_consultation answer
-- ids only, and the reads that answer a client's name (staff_clients, staff_client) need another capability
-- (manage_client_accounts). This adds the narrowest read under exactly the finance reads' own authorization.
--
-- Added: public.staff_finance_payment_parties(p_payment_ids uuid[]) (authenticated only; language sql, stable, security
-- definer, the pinned search_path pg_catalog, pg_temp). For each of at most 26 given payments (a finance list page and
-- the one row that says another page follows), one row: the payment id, its Request id, the client's display name
-- and the attorney's display name, exactly as recorded (the client's User display name, the name staff_client
-- answers; the selected attorney's Attorney Profile display name), null when none is recorded. Nothing else of
-- either party (no id, email address, contact, licence, account or profile state) is answered.
-- - Authorization: exactly that of staff_finance_payment and staff_payment_consultation (a global
--   manage_financial_operations grant at aal2: has_staff_capability('manage_financial_operations', null, false)).
--   Anyone else, an unknown payment, a null or multi-dimensional array and more than 26 ids answer nothing.
--
-- No relation, column, constraint, index, trigger, policy, type, policy type, capability code, seed or default is
-- added or changed, and no existing function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the function; it writes nothing.

create function public.staff_finance_payment_parties(p_payment_ids uuid[])
returns table (
  payment_transaction_id uuid,
  consultation_request_id uuid,
  client_display_name text,
  attorney_display_name text
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    pt.id,
    r.id,
    u.display_name,
    p.display_name
  from public.payment_transactions as pt
  join public.consultation_requests as r on r.id = pt.consultation_request_id
  join public.client_profiles as cp on cp.id = r.client_id
  join public.users as u on u.id = cp.user_id
  left join public.attorney_profiles as p on p.id = r.selected_attorney_id
  where p_payment_ids is not null
    and coalesce(array_ndims(p_payment_ids), 1) = 1
    and cardinality(p_payment_ids) <= 26
    and pt.id = any (p_payment_ids)
    and public.has_staff_capability('manage_financial_operations', null, false)
  order by pt.id;
$function$;

revoke all on function public.staff_finance_payment_parties(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.staff_finance_payment_parties(uuid[]) to authenticated;

comment on function public.staff_finance_payment_parties(uuid[]) is
  'DEV-001 finance workspace (pass 8, hosted E2E D12): for at most 26 payments, each payment''s Request id and the client''s and the attorney''s recorded display names, nothing else of either party; under staff_finance_payment''s authorization (a global manage_financial_operations grant at aal2); authenticated only.';
