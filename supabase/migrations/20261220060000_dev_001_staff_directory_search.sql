-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes. Staff search covers the whole authorized list (the owner's decision of 2026-12-07).
--
-- Found on hosted Staging (release 6): the staff client and attorney searches (pass 18d) filtered only the 25 rows of
-- the page shown, so a client or attorney on another page was never found.
--
-- Added (both language sql, stable, security definer with the pinned search_path pg_catalog, pg_temp, every relation and
-- function named by schema, executable by authenticated only; anon, service_role and public hold nothing):
-- - staff_clients_search(p_account_state, p_search, p_offset): exactly the rows staff_clients answers (the same
--   client_account_rows: Users holding a Client Profile and neither a Staff Profile nor an Attorney Profile, account
--   metadata and counts only; the same gate, the global manage_client_accounts grant at aal2; the same account states,
--   offsets 0 to 100000 and page of 25 rows plus one, newest first), restricted to accounts whose display name contains
--   the search text, case-insensitively.
-- - staff_profile_stage_search(p_section, p_search, p_offset): exactly the rows staff_compliance_records answers for a
--   profile stage (under_review, approved, suspended or removed; the same gates: manage_attorney_verification in some
--   scope, and each profile only when the caller's grant covers it through compliance_profile_visible, at aal2; the
--   same columns, order and page of 25 rows plus one), restricted to profiles whose display name contains the search
--   text, case-insensitively.
-- The search text is trimmed and must hold 1 to 80 characters; anything else (null, empty, longer) answers nothing.
-- It is matched literally: the LIKE wildcards % and _ and the escape character \ in it are escaped (staff_like_pattern,
-- internal, executable by no API role), so the text never acts as a pattern.
--
-- Neither function reveals anything the caller cannot already page through with staff_clients or
-- staff_compliance_records. No relation, column, constraint, index, trigger, policy, type, capability code, seed or
-- default is added or changed, and no existing function is replaced, dropped or altered. Nothing is written.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the three functions; nothing else
-- depends on them.

create function public.staff_like_pattern(p_search text)
returns text
language sql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select case
    when p_search is null or char_length(btrim(p_search)) not between 1 and 80 then null
    else '%' || replace(replace(replace(btrim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%'
  end;
$function$;

create function public.staff_clients_search(p_account_state text, p_search text, p_offset integer)
returns table (
  user_id uuid,
  display_name text,
  account_state text,
  created_at timestamptz,
  intakes bigint,
  requests bigint,
  consultations bigint,
  open_requests bigint,
  open_consultations bigint,
  open_complaints bigint
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select r.*
  from public.users as u
  cross join lateral public.client_account_rows(u.id, p_account_state, 0, 1) as r
  where public.has_staff_capability('manage_client_accounts', null, false)
    and p_offset between 0 and 100000
    and (p_account_state is null
         or p_account_state in ('pending_verification', 'active', 'suspended', 'closed'))
    and public.staff_like_pattern(p_search) is not null
    and u.display_name ilike public.staff_like_pattern(p_search) escape '\'
  order by r.created_at desc, r.user_id
  offset greatest(coalesce(p_offset, 0), 0)
  limit 26;
$function$;

create function public.staff_profile_stage_search(p_section text, p_search text, p_offset integer)
returns table (
  record_type text,
  record_id uuid,
  attorney_id uuid,
  display_name text,
  profile_state text,
  jurisdiction_id uuid,
  status_code text,
  recorded_at timestamptz,
  lapses_on date
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select 'attorney_profile'::text, a.id, a.id, a.display_name, a.profile_state, null::uuid, null::text,
    a.updated_at, null::date
  from public.attorney_profiles as a
  where p_section in ('under_review', 'approved', 'suspended', 'removed')
    and p_offset between 0 and 100000
    and public.has_manage_attorney_verification_scope(null, true) is true
    and public.staff_like_pattern(p_search) is not null
    and a.profile_state = p_section
    and a.display_name ilike public.staff_like_pattern(p_search) escape '\'
    and public.compliance_profile_visible(a.id)
  order by a.updated_at desc, a.id
  offset greatest(coalesce(p_offset, 0), 0)
  limit 26;
$function$;

revoke all on function public.staff_like_pattern(text) from public, anon, authenticated, service_role;
revoke all on function public.staff_clients_search(text, text, integer) from public, anon, authenticated, service_role;
grant execute on function public.staff_clients_search(text, text, integer) to authenticated;
revoke all on function public.staff_profile_stage_search(text, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_profile_stage_search(text, text, integer) to authenticated;

comment on function public.staff_like_pattern(text) is
  'DEV-001 (internal): the ILIKE pattern (escape \) matching a staff search text literally anywhere: trimmed, 1 to 80 characters, with %, _ and \ escaped; null for anything else. Executable by no API role.';
comment on function public.staff_clients_search(text, text, integer) is
  'DEV-001 client administration search: staff_clients (the same rows, gate, states, order and page of 25 rows plus one) restricted to client accounts whose display name contains the search text (1 to 80 characters, matched literally, case-insensitively), for staff holding the global manage_client_accounts grant (aal2).';
comment on function public.staff_profile_stage_search(text, text, integer) is
  'DEV-001 attorney directory search: the profile-stage rows of staff_compliance_records (the same gates, columns, order and page of 25 rows plus one) restricted to profiles whose display name contains the search text (1 to 80 characters, matched literally, case-insensitively), for manage_attorney_verification covering each profile (aal2).';
