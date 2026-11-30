-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- client's accepted Talk Now consultation, for the client Talk Now bar's accepted variant (pass 8; the owner's UI/UX
-- design, Main.dc.html tnBar C-2 "{first} accepted"; PASS3 N-C9).
--
-- The client layout's bar reads the client's own open Requests (client_requests 'open', 20261129010000), which end at
-- the attorney's decision: once a Talk Now Request is accepted the bar has nothing to say. The design then shows
-- "{first} accepted" with the way into the consultation, which needs the Consultation and whether it has ended; no
-- client read answers that for the newest Talk Now Request without paging every Request.
--
-- Added: public.client_talk_now_consultation() (authenticated only; language sql, stable, security definer, the
-- pinned search_path pg_catalog, pg_temp; no argument). At most one row: the caller's newest (by creation instant,
-- then id, as client_requests orders) accepted Talk Now Request (request_path instant, state accepted) whose
-- Consultation exists, belongs to the caller's Client Profile and has not ended (state created, scheduled, ready or
-- live: not completed, cancelled, no_show or technical_failure). Columns: the Request id, the Consultation id and the
-- attorney display name through discovery_presentable_text (a refused name answers null), exactly as client_requests
-- answers them.
-- - Authorization: exactly that of client_requests (an active User holding the Client Profile the Request belongs to;
--   aal1 suffices, as for every client read). An unknown caller, a User that is not active, a caller without a Client
--   Profile and anon or service_role (no EXECUTE) get nothing; no argument names a record, so a guessed identifier can
--   never name someone else's.
-- - Left out: every amount, the modality, the duration, the times, the state and anything else of the Consultation or
--   the attorney.
--
-- No relation, column, constraint, index, trigger, policy, type, policy type, capability code, seed or default is
-- added or changed, and no existing function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the function; it writes nothing.

create function public.client_talk_now_consultation()
returns table (
  request_id uuid,
  consultation_id uuid,
  attorney_display_name text
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    r.id,
    k.id,
    public.discovery_presentable_text(p.display_name)
  from public.users as u
  join public.client_profiles as cp on cp.user_id = u.id
  join public.consultation_requests as r on r.client_id = cp.id
  join public.consultations as k on k.consultation_request_id = r.id and k.client_id = cp.id
  left join public.attorney_profiles as p on p.id = r.selected_attorney_id
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active'
    and r.request_path = 'instant'
    and r.state = 'accepted'
    and k.state in ('created', 'scheduled', 'ready', 'live')
  order by r.created_at desc, r.id desc
  limit 1;
$function$;

revoke all on function public.client_talk_now_consultation() from public, anon, authenticated, service_role;
grant execute on function public.client_talk_now_consultation() to authenticated;

comment on function public.client_talk_now_consultation() is
  'DEV-001 client Talk Now bar (pass 8): the caller''s newest accepted Talk Now Request whose Consultation exists and has not ended (created, scheduled, ready or live), at most one row: the Request id, the Consultation id and the presentable attorney display name; the authorization of client_requests (an active User holding the Client Profile, aal1 suffices); authenticated only.';
