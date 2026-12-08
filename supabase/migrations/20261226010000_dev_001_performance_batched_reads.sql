-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- performance pass. GMP v1.1 section 7.1, capability E, grant DEV-001.
--
-- Measured on Staging (2026-12-08): every staff page asked has_staff_capability once per capability (21 calls in
-- parallel per page, against a data-API pool of about 11 connections), and the attorney's dashboard and Requests page
-- re-rendered in full on a timer to notice changes. Two reads are added; nothing else changes.
--
-- Anti-duplication: no relation, value, constraint, index, trigger or policy is added or changed, and no existing
-- function is replaced. has_staff_capability stays the one capability predicate: the batch only asks it once per
-- question, with the caller's own rights.
--
-- Added:
-- 1. public.staff_capability_answers(p_capabilities text[], p_jurisdictions uuid[], p_any_jurisdiction boolean[])
--    returns boolean[] (stable, security invoker, search_path pg_catalog, pg_temp, executable by authenticated only):
--    the answers of public.has_staff_capability(p_capabilities[i], p_jurisdictions[i], p_any_jurisdiction[i]) in the
--    order asked. Each answer is exactly that predicate's for the calling session (aal2, active User and Staff
--    Profile, a granted, unrevoked, unexpired, non-resource-scoped grant covering the scope); being security invoker
--    it grants nothing the caller cannot already ask one question at a time. Arrays of different lengths, a null
--    array or more than 64 questions answer null (the application then treats every answer as unreadable).
-- 2. public.attorney_workspace_stamp() returns text (stable, security definer, search_path pg_catalog, pg_temp,
--    executable by authenticated only): for an aal2 session of an active User with an Attorney Profile, an opaque
--    digest of the state of the attorney's own Requests (last 90 days) and of their Consultations, Bookings, payment
--    attempts, time changes and media rooms; null otherwise. It discloses no row, identifier or value: it only
--    changes when one of those states changes, so the attorney's listing pages refresh within one presence poll of
--    a payment, an accepted booking, a consultation lifecycle step or a time change, instead of re-rendering in full
--    on a timer.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop both functions (the application
-- then asks each capability on its own and refreshes the listing pages on its timer).

-- ---------------------------------------------------------------------------
-- 1. Many capability questions in one call.
-- ---------------------------------------------------------------------------

create function public.staff_capability_answers(
  p_capabilities text[],
  p_jurisdictions uuid[],
  p_any_jurisdiction boolean[]
)
returns boolean[]
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select case
    when p_capabilities is null
      or p_jurisdictions is null
      or p_any_jurisdiction is null
      or cardinality(p_capabilities) <> cardinality(p_jurisdictions)
      or cardinality(p_capabilities) <> cardinality(p_any_jurisdiction)
      or cardinality(p_capabilities) > 64
    then null
    else coalesce(
      (
        select array_agg(
                 public.has_staff_capability(q.capability, q.jurisdiction_id, q.any_jurisdiction)
                 order by q.ordinal
               )
        from unnest(p_capabilities, p_jurisdictions, p_any_jurisdiction)
          with ordinality as q(capability, jurisdiction_id, any_jurisdiction, ordinal)
      ),
      array[]::boolean[]
    )
  end;
$function$;

-- ---------------------------------------------------------------------------
-- 2. The attorney's workspace stamp.
-- ---------------------------------------------------------------------------

create function public.attorney_workspace_stamp()
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_attorney uuid;
  v_since timestamptz := statement_timestamp() - interval '90 days';
  v_requests text;
  v_consultations text;
begin
  if public.current_session_aal2() is not true then
    return null;
  end if;
  select p.id into v_attorney
  from public.attorney_profiles as p
  join public.users as u on u.id = p.user_id
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active';
  if v_attorney is null then
    return null;
  end if;
  select string_agg(
           r.id::text || ':' || r.state || ':' || coalesce(
             (
               select string_agg(t.id::text || ':' || t.state || ':' || t.updated_at::text, ',' order by t.id)
               from public.payment_transactions as t
               where t.consultation_request_id = r.id
             ),
             ''
           ),
           ';' order by r.id
         )
  into v_requests
  from public.consultation_requests as r
  where r.selected_attorney_id = v_attorney
    and r.created_at > v_since;
  select string_agg(
           c.id::text || ':' || c.state || ':' || c.updated_at::text || ':' || coalesce(
             (
               select string_agg(b.id::text || ':' || b.status, ',' order by b.id)
               from public.bookings as b
               where b.consultation_id = c.id
             ),
             ''
           ) || ':' || coalesce(
             (
               select string_agg(x.id::text || ':' || x.state, ',' order by x.id)
               from public.consultation_time_changes as x
               where x.consultation_id = c.id
             ),
             ''
           ) || ':' || coalesce(
             (
               select m.state
               from public.media_rooms as m
               where m.consultation_id = c.id
             ),
             ''
           ),
           ';' order by c.id
         )
  into v_consultations
  from public.consultations as c
  where c.attorney_id = v_attorney
    and c.created_at > v_since;
  return md5(coalesce(v_requests, '') || '|' || coalesce(v_consultations, ''));
end;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.staff_capability_answers(text[], uuid[], boolean[])
  from public, anon, authenticated, service_role;
grant execute on function public.staff_capability_answers(text[], uuid[], boolean[]) to authenticated;

revoke all on function public.attorney_workspace_stamp()
  from public, anon, authenticated, service_role;
grant execute on function public.attorney_workspace_stamp() to authenticated;

comment on function public.staff_capability_answers(text[], uuid[], boolean[]) is
  'Read-only, security invoker: the answers of has_staff_capability for each (capability, jurisdiction, any-jurisdiction) question of the calling session, in the order asked; null for arrays of different lengths, a null array or more than 64 questions. DEV-001 performance pass.';

comment on function public.attorney_workspace_stamp() is
  'Read-only opaque digest of the calling attorney''s own Requests (last 90 days) and their Consultations, Bookings, payment attempts, time changes and media rooms (aal2, active User with an Attorney Profile; null otherwise). Discloses no row or value; changes only when one of those states changes. DEV-001 performance pass.';
