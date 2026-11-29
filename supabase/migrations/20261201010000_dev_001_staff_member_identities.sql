-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): one staff
-- read that identifies staff members on the capability administration pages.
--
-- The owner-reported defect: /staff/capabilities and the staff member page show "Name not provided" for an account
-- recorded without a display name, with no email or other identification, because the email address lives only in
-- auth.users and no existing read answers it. This read answers the email address beside the display name, for staff
-- members only, to exactly the callers the capability administration pages already serve.
--
-- Functions only. No relation, column, policy type, policy, capability code, lifecycle state, constraint, index, seed,
-- default or grant on a relation is added or changed, and no existing function is replaced, dropped or altered.
--
-- public.staff_member_identities(p_user_ids)
--   For the given Users (1 to 100 identifiers; duplicates answer once), the User id, the email address of the
--   User's Auth user and the recorded display name, ordered by User id.
--   - Authorization: exactly that of the capability administration row policies (staff_profiles_capability_admin_read,
--     capability_grants_staff_read, users_capability_admin_read): a global manage_staff_capabilities grant, held by an
--     active User with an active Staff Profile in an aal2 session (has_staff_capability). Any other caller, a
--     jurisdiction-scoped, expired, revoked or resource-scoped grant and an aal1 session answer the empty result.
--   - Subjects: only Users that hold a Staff Profile (in any staff state, as the staff member pages list them). A
--     client's or an attorney's User, or any other User, answers nothing, whatever identifier is passed.
--   - Answered: the email address and the display name only. Nothing else of the Auth user (no phone, metadata,
--     confirmation, sign-in or factor) and nothing of any Client or Attorney Profile.
--   - A null array, an empty array or more than 100 identifiers answer nothing instead of an error.
--   - language plpgsql (so the reference to auth.users.email, owned by the identity provider, is resolved when the
--     read runs, as notification_job_context does), stable, security definer with the pinned search_path
--     pg_catalog, pg_temp; every relation named by schema; executable by authenticated only (anon, service_role and
--     public hold nothing).

create function public.staff_member_identities(p_user_ids uuid[])
returns table (
  user_id uuid,
  email text,
  display_name text
)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
begin
  return query
  select u.id, a.email::text, u.display_name
  from public.users as u
  join auth.users as a on a.id = u.auth_user_id
  where public.has_staff_capability('manage_staff_capabilities', null, false)
    and p_user_ids is not null
    and cardinality(p_user_ids) between 1 and 100
    and u.id = any (p_user_ids)
    and exists (select 1 from public.staff_profiles as s where s.user_id = u.id)
  order by u.id
  limit 100;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Function privileges.
-- ---------------------------------------------------------------------------

revoke all on function public.staff_member_identities(uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.staff_member_identities(uuid[]) to authenticated;

comment on function public.staff_member_identities(uuid[]) is
  'DEV-001 staff capability administration: for 1 to 100 given Users that hold a Staff Profile, the User id, the Auth user''s email address and the recorded display name, ordered by User id; nothing of any other User and nothing else of the Auth user; a global manage_staff_capabilities grant at aal2 only.';
