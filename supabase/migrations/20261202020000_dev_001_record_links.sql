-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): two record
-- link reads for the product integration (pass 3: C-REQ-3, the client's legal matter on the request review; REC-4,
-- the finance payment record's link to its Consultation).
--
-- Functions only. No relation, column, policy type, policy, capability code, lifecycle state, constraint, index, seed,
-- default or grant on a relation is added or changed, and no existing function is replaced, dropped or altered.
--
-- Protections common to the two reads:
-- - Each answers only what the closest existing read already lets the same caller reach, under exactly that read's
--   authorization, and nothing of anyone else; nothing here decides a business rule anew.
-- - Each is language sql, stable, security definer with the pinned search_path pg_catalog, pg_temp, names every
--   relation by schema, and is executable by authenticated only (anon, service_role and public hold nothing).
-- - An unknown caller, a User that is not active, a caller without the profile or capability the read serves, a staff
--   session at aal1 and an unknown or someone else's argument all answer the same empty result.
--
-- 1. public.client_referral_matter(p_referral_id)
--    For one of the caller's own Referrals: the Referral id, its Intake id and the name of the practice area of the
--    caller's latest revision of that Intake (null when the revision names none).
--    - Authorization: exactly that of client_request_review for the same Referral (request_client_referral: an active
--      User holding the Client Profile whose Intake the Referral belongs to; aal1 suffices, as for every client read).
--    - The practice area is the client's own answer, by the rule of client_consultation_parties (the latest revision by
--      revision number of the caller's own Intake); nothing else of the Intake, the Referral or the attorney.
--
-- 2. public.staff_payment_consultation(p_payment_id)
--    For one payment: the payment id and the id of the Consultation of its Request, when one exists.
--    - Authorization: exactly that of staff_finance_payment (has_staff_capability('manage_financial_operations', null,
--      false): a global grant at aal2), which already answers the payment and its Request to the same caller.
--    - Only the identifier is answered; the Consultation's own record stays behind staff_consultation's authorization.

create function public.client_referral_matter(p_referral_id uuid)
returns table (
  referral_id uuid,
  intake_id uuid,
  practice_area_name text
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    f.referral_id,
    f.intake_id,
    pa.name
  from public.request_client_referral(p_referral_id) as f
  left join lateral (
    select x.practice_area_id
    from public.intake_revisions as x
    join public.intakes as i on i.id = x.intake_id
    where x.intake_id = f.intake_id
      and i.client_id = f.client_id
    order by x.revision_number desc
    limit 1
  ) as l on true
  left join public.practice_areas as pa on pa.id = l.practice_area_id;
$function$;

create function public.staff_payment_consultation(p_payment_id uuid)
returns table (
  payment_transaction_id uuid,
  consultation_id uuid
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    pt.id,
    c.id
  from public.payment_transactions as pt
  join public.consultations as c on c.consultation_request_id = pt.consultation_request_id
  where pt.id = p_payment_id
    and public.has_staff_capability('manage_financial_operations', null, false);
$function$;

revoke all on function public.client_referral_matter(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.client_referral_matter(uuid) to authenticated;
revoke all on function public.staff_payment_consultation(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_payment_consultation(uuid) to authenticated;

comment on function public.client_referral_matter(uuid) is
  'DEV-001: one of the caller''s own Referrals with its Intake and the practice area name of the caller''s latest revision of that Intake, under client_request_review''s authorization (request_client_referral).';
comment on function public.staff_payment_consultation(uuid) is
  'DEV-001: the Consultation id of one payment''s Request for finance staff, under staff_finance_payment''s authorization (a global manage_financial_operations grant at aal2).';
