-- DEV-001 (saved card at booking): the provider customer a booking's payment page offers the client's saved cards for.
--
-- Saved cards are kept by the payment provider on the provider customer Rosuno keeps for the client
-- (20261228030000_dev_001_saved_payment_methods.sql). When the hosted payment page for a booking's payment is
-- prepared, the payment worker asks for that customer so the provider's own page can offer the client's saved cards
-- and let the client choose one and confirm the payment, without entering the card again. Nothing changes the
-- payment's state, amount or provenance: the page is still one hosted Checkout Session for one payment, the
-- client still confirms on it, and card data never reaches Rosuno. Without an active saved card the answer is null
-- and the page is prepared exactly as before.
--
-- Internal to the payment worker: granted to service_role alone, like payment_job_context.

create function public.payment_checkout_customer(p_job_id uuid)
returns text
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select c.customer_ref
  from public.operational_jobs as j
  join public.payment_transactions as pt on pt.id = public.payment_of_job(j)
  join public.consultation_requests as r on r.id = pt.consultation_request_id
  join public.client_payment_customers as c on c.client_id = r.client_id and c.provider_code = 'stripe'
  where j.id = p_job_id
    and j.state = 'running'
    and j.job_type = 'payment.checkout'
    and exists (
      select 1 from public.client_saved_payment_methods as m
      where m.client_id = r.client_id and m.provider_code = 'stripe' and m.removed_at is null
    );
$function$;

revoke all on function public.payment_checkout_customer(uuid) from public, anon, authenticated, service_role;
grant execute on function public.payment_checkout_customer(uuid) to service_role;

comment on function public.payment_checkout_customer(uuid) is
  'DEV-001 (internal, payment worker): the provider customer reference of the client whose payment a running checkout job prepares, only while the client holds an active saved card; otherwise null.';
