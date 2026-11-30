-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- attorney's resolved Requests, for the "Resolved" group of the attorney's request list (pass 9; the owner's UI/UX
-- design, Attorney.dc.html Requests reqs.gD "Resolved"; PASS3 A-REQ-3).
--
-- The attorney's request list reads attorney_requests (20261124020000), which answers only the Requests awaiting the
-- attorney's decision; one decided or ended Request is answered by attorney_request(p_request_id), which needs its id.
-- No read lists the attorney's own Requests once they are resolved, so the design's Resolved group has no source.
--
-- Added: public.attorney_requests_resolved() (authenticated only; language sql, stable, security definer, the pinned
-- search_path pg_catalog, pg_temp; no argument). At most 26 rows (the 25 the list shows and the one that says older
-- ones exist), newest first (by creation instant, then id): the caller's Requests that attorney_request answers the
-- caller (selected for the caller's Attorney Profile and offered to it: decision_request_offered) and that are
-- resolved: accepted, declined, expired or cancelled. Columns, each exactly as attorney_request answers it for the same
-- Request: the Request id; the outcome (accepted, or decision_ended_reason: declined, expired, withdrawn or
-- could_not_proceed); the path, the modality and the duration; the held slot's start and end (null without a Hold);
-- the creation instant; and the decision instant (accepted or declined; null otherwise).
-- - Authorization: exactly that of attorney_requests and attorney_request (an active User whose Attorney Profile is
--   approved, at aal2). An unknown caller, a User that is not active, an Attorney Profile in any other stage, an aal1
--   session, a client, staff and anon or service_role (no EXECUTE) get nothing. No argument names a record, so a
--   guessed identifier can never name someone else's.
-- - Left out: nothing of the client (no identity, message, Intake or voice memo: Packet section 3 counsel gate), every
--   amount and currency, the deadlines, the Consultation and its Booking (attorney_request keeps them for the one
--   Request), and every Request still awaiting the attorney (attorney_requests keeps them).
--
-- No relation, column, constraint, index, trigger, policy, type, policy type, capability code, seed or default is
-- added or changed, and no existing function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the function; it writes nothing.

create function public.attorney_requests_resolved()
returns table (
  request_id uuid,
  outcome text,
  request_path text,
  requested_modality text,
  duration_minutes integer,
  slot_start_at timestamptz,
  slot_end_at timestamptz,
  created_at timestamptz,
  decided_at timestamptz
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
    r.id,
    case when r.state = 'accepted' then 'accepted' else public.decision_ended_reason(r.id) end,
    r.request_path,
    r.requested_modality,
    r.requested_duration_minutes,
    h.slot_start_at,
    h.slot_end_at,
    r.created_at,
    coalesce(r.accepted_at, r.declined_at)
  from me
  join public.consultation_requests as r
    on r.selected_attorney_id = me.id and r.state in ('accepted', 'declined', 'expired', 'cancelled')
  left join public.slot_holds as h on h.consultation_request_id = r.id
  where coalesce(public.decision_request_offered(r.id), false)
  order by r.created_at desc, r.id desc
  limit 26;
$function$;

revoke all on function public.attorney_requests_resolved() from public, anon, authenticated, service_role;
grant execute on function public.attorney_requests_resolved() to authenticated;

comment on function public.attorney_requests_resolved() is
  'DEV-001 attorney request list, Resolved group (pass 9): the caller''s newest 26 Requests that attorney_request answers the caller and that are accepted, declined, expired or cancelled: the Request id, the outcome (accepted or decision_ended_reason), the path, modality, duration, held slot, creation instant and decision instant; nothing of the client and no amount; the authorization of attorney_requests (an approved attorney at aal2); authenticated only.';
