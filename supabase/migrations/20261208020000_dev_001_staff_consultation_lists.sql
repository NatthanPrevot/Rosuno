-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the staff
-- consultation lists by state and the Requests awaiting the attorney's response, for the staff Bookings &
-- consultations page (pass 11; the owner's UI/UX design, Staff.dc.html Bookings & consultations; PASS3 S-CONS-1 and
-- S-CONS-2).
--
-- Operations staff read the Consultations nobody decided (staff_stale_consultations, 20261127020000) and one
-- Consultation (staff_consultation); referral staff read the Referrals with their Request's state (staff_referrals,
-- 20261127130000). No read lists the closed Consultations, or the Requests waiting for the attorney's response.
--
-- Added (each authenticated only; language sql, stable, security definer, the pinned search_path pg_catalog, pg_temp;
-- no actor argument):
-- - public.staff_consultations(p_state text, p_offset integer): one page (25 rows, plus one to tell whether another
--   follows) of the Consultations in one state group: upcoming (created, scheduled or ready; by booked start, else
--   creation, oldest first), live (by start, oldest first) or closed (completed, cancelled, no_show or
--   technical_failure; by end, else last change, newest first). Columns: the Consultation id, its jurisdiction, state
--   and outcome code, the path and the booked length, the latest Booking's start and end, the start and end instants,
--   the three attendance facts (consultation_participation) and the latest payment state, exactly as
--   staff_stale_consultations and staff_consultation answer them. Authorization: exactly theirs
--   (has_staff_capability('manage_consultation_operations', <the Referral's jurisdiction>, false): a grant for the
--   jurisdiction, or a global one, at aal2). Any other state value, an offset outside 0 to 100000, and a caller without
--   the capability get nothing.
-- - public.staff_open_requests(p_offset integer): one page (25 plus one) of the Requests awaiting the attorney's
--   decision (state awaiting_attorney), soonest decision deadline first: the Request id, its Referral and
--   jurisdiction, the path, the modality and the duration, the held slot (null without a Hold), the creation instant,
--   the response deadline, the decision deadline (decision_deadline) and whether the database already counts it as
--   expired (request_expired_due), exactly as attorney_requests answers them. Authorization: exactly that of
--   staff_referrals (has_staff_capability('view_referral_operations', <the Referral's jurisdiction>, false)).
-- - Left out of both: every participant's identity (no client, attorney or User id, name or contact), messages,
--   documents, Intake content, amounts and provider references; the record pages keep what they show.
--
-- No relation, column, constraint, index, trigger, policy, type, policy type, capability code, seed or default is
-- added or changed, and no existing function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the two functions; they write
-- nothing.

create function public.staff_consultations(p_state text, p_offset integer)
returns table (
  consultation_id uuid,
  jurisdiction_id uuid,
  state text,
  outcome_code text,
  request_path text,
  duration_minutes integer,
  booking_starts_at timestamptz,
  booking_ends_at timestamptz,
  started_at timestamptz,
  ended_at timestamptz,
  attorney_joined boolean,
  client_joined boolean,
  both_present boolean,
  payment_state text
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  with page as (
    select
      c.id,
      f.jurisdiction_id,
      c.state,
      c.outcome_code,
      c.request_path,
      r.requested_duration_minutes,
      c.consultation_request_id,
      k.starts_at,
      k.ends_at,
      c.started_at,
      c.ended_at,
      case p_state
        when 'upcoming' then coalesce(k.starts_at, c.created_at)
        when 'live' then coalesce(c.started_at, c.created_at)
      end as ascending_at,
      case p_state
        when 'closed' then coalesce(c.ended_at, c.updated_at)
      end as descending_at
    from public.consultations as c
    join public.consultation_requests as r on r.id = c.consultation_request_id
    join public.referrals as f on f.id = r.referral_id
    left join lateral (
      select b.starts_at, b.ends_at
      from public.bookings as b
      where b.consultation_id = c.id
      order by b.created_at desc, b.id desc
      limit 1
    ) as k on true
    where p_offset between 0 and 100000
      and p_state in ('upcoming', 'live', 'closed')
      and case p_state
        when 'upcoming' then c.state in ('created', 'scheduled', 'ready')
        when 'live' then c.state = 'live'
        else c.state in ('completed', 'cancelled', 'no_show', 'technical_failure')
      end
      and public.has_staff_capability('manage_consultation_operations', f.jurisdiction_id, false)
    order by ascending_at asc nulls last, descending_at desc nulls last, c.id
    offset greatest(coalesce(p_offset, 0), 0)
    limit 26
  )
  select
    x.id,
    x.jurisdiction_id,
    x.state,
    x.outcome_code,
    x.request_path,
    x.requested_duration_minutes,
    x.starts_at,
    x.ends_at,
    x.started_at,
    x.ended_at,
    p.attorney_joined_at is not null,
    p.client_joined_at is not null,
    coalesce(p.both_present, false),
    (
      select pt.state
      from public.payment_transactions as pt
      where pt.consultation_request_id = x.consultation_request_id
      order by pt.created_at desc, pt.id desc
      limit 1
    )
  from page as x
  cross join lateral public.consultation_participation(x.id) as p
  order by x.ascending_at asc nulls last, x.descending_at desc nulls last, x.id;
$function$;

create function public.staff_open_requests(p_offset integer)
returns table (
  request_id uuid,
  referral_id uuid,
  jurisdiction_id uuid,
  request_path text,
  requested_modality text,
  duration_minutes integer,
  slot_start_at timestamptz,
  slot_end_at timestamptz,
  created_at timestamptz,
  response_deadline_at timestamptz,
  decide_by timestamptz,
  expired_due boolean
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    r.id,
    f.id,
    f.jurisdiction_id,
    r.request_path,
    r.requested_modality,
    r.requested_duration_minutes,
    h.slot_start_at,
    h.slot_end_at,
    r.created_at,
    r.response_deadline_at,
    public.decision_deadline(r.id),
    coalesce(public.request_expired_due(r.id), false)
  from public.consultation_requests as r
  join public.referrals as f on f.id = r.referral_id
  left join public.slot_holds as h on h.consultation_request_id = r.id
  where p_offset between 0 and 100000
    and r.state = 'awaiting_attorney'
    and public.has_staff_capability('view_referral_operations', f.jurisdiction_id, false)
  order by public.decision_deadline(r.id) nulls last, r.created_at, r.id
  offset greatest(coalesce(p_offset, 0), 0)
  limit 26;
$function$;

revoke all on function public.staff_consultations(text, integer) from public, anon, authenticated, service_role;
grant execute on function public.staff_consultations(text, integer) to authenticated;

revoke all on function public.staff_open_requests(integer) from public, anon, authenticated, service_role;
grant execute on function public.staff_open_requests(integer) to authenticated;

comment on function public.staff_consultations(text, integer) is
  'DEV-001 staff consultation lists (pass 11): one page (25 plus one) of the Consultations in one state group (upcoming, live or closed) with the jurisdiction, state, outcome, path, length, latest Booking times, start and end, the three attendance facts and the latest payment state; never a participant''s identity; the authorization of staff_stale_consultations and staff_consultation (manage_consultation_operations for the Referral''s jurisdiction at aal2); authenticated only.';

comment on function public.staff_open_requests(integer) is
  'DEV-001 staff consultation lists (pass 11): one page (25 plus one) of the Requests awaiting the attorney''s decision, soonest decision deadline first, with the Referral, jurisdiction, path, modality, duration, held slot, creation instant, response and decision deadlines and the expiry flag; never a participant''s identity or an amount; the authorization of staff_referrals (view_referral_operations for the Referral''s jurisdiction at aal2); authenticated only.';
