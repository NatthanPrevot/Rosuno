-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, phase P3 (rescheduling as a time change, and cancellation), step 5: the attorney's reads for the
-- reference displays. GMP v1.1 section 7.1, capability E, grant DEV-001; the owner's direction of 2026-12-07 (the
-- reference rescheduling design in full). The earnings ledger row of a cancelled Consultation (ATT:1511, 1827), the
-- client's corresponding time beside a proposed or new time on the attorney's screens (P4 4.6's dual-zone line; the
-- addendum's one effective-zone helper) and the calendar's cancelled, moved and completed times over the displayed
-- range (ATT:350, 1930). Nothing is written, audited or decided here; no money moves.
--
-- Anti-duplication: no relation, value, constraint or trigger is added. The consultation state is the Consultation's
-- own column; the client's zone is client_effective_zone (20261221020000, the client_time_zones relation); the times are
-- the Bookings' own (their status, starts_at and ends_at). attorney_counterpart_time_zone (20261221020000) answers by
-- Request and is kept unchanged; the attorney's Consultation, time-change and calendar reads carry no Request id, so the
-- same zone rule is answered here by the attorney's own Consultation.
--
-- Replaced forward (drop and create: the result gains one column; the same arguments, language, volatility, security
-- mode, search_path, owner, privileges and comment otherwise; the body copied from its latest definition with only the
-- marked change):
-- 1. public.attorney_payment_earnings() (latest 20261123020000): each line adds consultation_state, the state of the
--    Request's Consultation when it is the caller's own (null when the Request has none). No other change.
--
-- Added reads (security definer, stable, search_path pg_catalog, pg_temp, executable by authenticated only; an active
-- account at aal2; nothing of a client but the zone name):
-- 2. public.attorney_consultation_client_zones(p_consultation_ids uuid[]) returns (consultation_id, timezone_name): for
--    each of 1 to 100 of the caller's own Consultations (an approved profile, as attorney_counterpart_time_zone), its
--    client's effective zone (null when none is stored); another attorney's or an unknown id gives no row.
-- 3. public.attorney_released_times(p_from, p_to) returns (entry_kind, entry_id, starts_at, ends_at): the caller's own
--    Bookings that are no longer held and meet [p_from, p_to) (at most 33 days): cancelled (status cancelled), moved
--    (status superseded: the time a Consultation was moved from) and completed (status completed); ordered by start, at
--    most 2000. A null, reversed or longer range gives no row. Display only: never a busy interval.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier earnings result and
-- drop the two reads.

-- ---------------------------------------------------------------------------
-- 1. The attorney's earnings (latest 20261123020000).
-- ---------------------------------------------------------------------------

drop function public.attorney_payment_earnings();

create function public.attorney_payment_earnings()
returns table (
  payment_transaction_id uuid,
  consultation_request_id uuid,
  captured_at timestamptz,
  currency_code text,
  attributed_minor bigint,
  reversed_minor bigint,
  net_minor bigint,
  -- DEV-001 release 6 staging fixes (P3): the state of the Request's Consultation (the caller's own; null when none).
  consultation_state text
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
  )
  select
    pt.id,
    pt.consultation_request_id,
    pt.captured_at,
    pt.currency_code::text,
    coalesce(sum(l.amount_minor) filter (where l.direction = 'credit'), 0)::bigint,
    coalesce(sum(l.amount_minor) filter (where l.direction = 'debit'), 0)::bigint,
    (coalesce(sum(l.amount_minor) filter (where l.direction = 'credit'), 0)
      - coalesce(sum(l.amount_minor) filter (where l.direction = 'debit'), 0))::bigint,
    c.state
  from me
  join public.consultation_requests as r on r.selected_attorney_id = me.id
  join public.payment_transactions as pt on pt.consultation_request_id = r.id
  join public.ledger_entries as l on l.payment_transaction_id = pt.id and l.entry_type = 'attorney_share'
  -- DEV-001 release 6 staging fixes (P3): the Request's Consultation, when it is the caller's own.
  left join public.consultations as c on c.consultation_request_id = r.id and c.attorney_id = me.id
  group by pt.id, pt.consultation_request_id, pt.captured_at, pt.currency_code, c.state
  order by pt.captured_at desc nulls last, pt.id
  limit 500;
$function$;

-- ---------------------------------------------------------------------------
-- 2. The clients' zones of the caller's own Consultations.
-- ---------------------------------------------------------------------------

create function public.attorney_consultation_client_zones(p_consultation_ids uuid[])
returns table (consultation_id uuid, timezone_name text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select c.id, public.client_effective_zone(c.client_id)
  from public.attorney_profiles as p
  join public.users as u on u.id = p.user_id
  join public.consultations as c on c.attorney_id = p.id
  where p_consultation_ids is not null
    and cardinality(p_consultation_ids) between 1 and 100
    and c.id = any (p_consultation_ids)
    and u.auth_user_id = auth.uid()
    and u.account_state = 'active'
    and p.profile_state = 'approved'
    and public.current_session_aal2() is true
  order by c.id;
$function$;

-- ---------------------------------------------------------------------------
-- 3. The caller's released Booking times over a range.
-- ---------------------------------------------------------------------------

create function public.attorney_released_times(p_from timestamptz, p_to timestamptz)
returns table (entry_kind text, entry_id uuid, starts_at timestamptz, ends_at timestamptz)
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
      and public.current_session_aal2() is true
      and p_from is not null
      and p_to is not null
      and p_from < p_to
      and p_to - p_from <= interval '33 days'
  )
  select
    case b.status when 'cancelled' then 'cancelled' when 'superseded' then 'moved' else 'completed' end,
    b.id,
    b.starts_at,
    b.ends_at
  from me
  join public.bookings as b on b.attorney_id = me.id
  where b.status in ('cancelled', 'superseded', 'completed')
    and b.starts_at < p_to
    and b.ends_at > p_from
  order by b.starts_at, b.id
  limit 2000;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.attorney_payment_earnings() from public, anon, authenticated, service_role;
grant execute on function public.attorney_payment_earnings() to authenticated;
revoke all on function public.attorney_consultation_client_zones(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.attorney_consultation_client_zones(uuid[]) to authenticated;
revoke all on function public.attorney_released_times(timestamptz, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.attorney_released_times(timestamptz, timestamptz) to authenticated;

comment on function public.attorney_payment_earnings() is
  'MVP-001 S7: per payment of the attorney''s own Requests, the attorney_share ledger credits, debits and net (aal2, approved profile). Derived from the ledger only; no balance or payout. DEV-001 release 6 staging fixes (P3): with the state of the Request''s Consultation (the caller''s own; null when none).';
comment on function public.attorney_consultation_client_zones(uuid[]) is
  'DEV-001 release 6 staging fixes (P3): for 1 to 100 of the caller''s own Consultations (aal2, approved profile), each client''s effective zone (null when none); no row otherwise.';
comment on function public.attorney_released_times(timestamptz, timestamptz) is
  'DEV-001 release 6 staging fixes (P3): the caller''s own cancelled, moved (superseded) and completed Bookings meeting a range of at most 33 days (aal2); display only, never busy.';
