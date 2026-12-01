-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): first and
-- last names kept apart, and the applicant's account identity for application review staff (release 5; the owner's
-- directive of 2026-11-30; the directive findings' owner decision 12 and journey break "Staff see no account name or
-- email").
--
-- Registration asks for a first and a last name but records only the joined display name, and staff reviewing an
-- application see only the public display name the applicant typed, never the account it belongs to (the email
-- address lives only in auth.users, which no staff read answers for an attorney).
--
-- Added to public.users (nullable; no default; no backfill: an existing joined name is never split):
-- - first_name and last_name: each null, or 1 to 60 characters with no leading or trailing white space and no
--   control, line separator or paragraph separator character (the sign-up form's own rule); either both or neither
--   (users_name_parts_check). display_name stays the joined name for compatibility. The registration's server-side
--   provisioning (service_role, which already holds INSERT and UPDATE on users) writes them with the pending User;
--   the User's own row policy (users_select_own) lets the account read its own. No grant, policy or trigger changes.
--
-- Added (authenticated only; language plpgsql, so the reference to auth.users.email, owned by the identity provider,
-- is resolved when the read runs, as staff_member_identities does; stable, security definer with the pinned
-- search_path pg_catalog, pg_temp; every relation named by schema):
-- public.staff_attorney_account_identity(p_attorney_id): for one Attorney Profile, the profile id, its User id, the
-- recorded display name, first name and last name, and the Auth user's email address.
-- - Authorization: exactly that of the application review's profile read and decisions (staff_attorney_profile,
--   staff_change_profile_stage): a global manage_attorney_verification grant held by an active User with an active
--   Staff Profile at aal2 (has_manage_attorney_verification_scope(null, false)). A jurisdiction-scoped, expired,
--   revoked or resource-scoped grant, an aal1 session, a client, an attorney and anon or service_role (no EXECUTE) get
--   nothing; a staff member's own Attorney Profile answers nothing (the review never opens it); an unknown id answers
--   nothing.
-- - Answered: those five facts only. Nothing else of the Auth user (no phone, metadata, confirmation, sign-in or
--   factor), nothing of a Client Profile and nothing of any other User. Like staff_member_identities and staff_client,
--   the read writes nothing (no audit event).
--
-- No relation, constraint other than the three named, index, trigger, policy, type, policy type, capability code, seed
-- or default is added or changed, and no existing function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the read; the two columns stay as
-- recorded (dropping them would discard what accounts registered with).

alter table public.users
  add column first_name text,
  add column last_name text,
  add constraint users_first_name_check
    check (
      first_name is null
      or (
        char_length(first_name) between 1 and 60
        and first_name !~ '^[[:space:]]'
        and first_name !~ '[[:space:]]$'
        and first_name !~ '[\u0001-\u001f\u007f-\u009f  ]'
      )
    ),
  add constraint users_last_name_check
    check (
      last_name is null
      or (
        char_length(last_name) between 1 and 60
        and last_name !~ '^[[:space:]]'
        and last_name !~ '[[:space:]]$'
        and last_name !~ '[\u0001-\u001f\u007f-\u009f  ]'
      )
    ),
  add constraint users_name_parts_check
    check (num_nulls(first_name, last_name) in (0, 2));

comment on column public.users.first_name is
  'DEV-001 release 5: the first name given at registration (null for accounts registered before; never split from display_name).';
comment on column public.users.last_name is
  'DEV-001 release 5: the last name given at registration (null for accounts registered before; never split from display_name).';

create function public.staff_attorney_account_identity(p_attorney_id uuid)
returns table (
  attorney_id uuid,
  user_id uuid,
  display_name text,
  first_name text,
  last_name text,
  email text
)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
begin
  return query
  select p.id, u.id, u.display_name, u.first_name, u.last_name, a.email::text
  from public.attorney_profiles as p
  join public.users as u on u.id = p.user_id
  join auth.users as a on a.id = u.auth_user_id
  where p_attorney_id is not null
    and p.id = p_attorney_id
    and u.auth_user_id is distinct from auth.uid()
    and public.has_manage_attorney_verification_scope(null, false)
  limit 1;
end;
$function$;

revoke all on function public.staff_attorney_account_identity(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_attorney_account_identity(uuid) to authenticated;

comment on function public.staff_attorney_account_identity(uuid) is
  'DEV-001 release 5 application review: for one Attorney Profile (never the caller''s own), the profile id, its User id, the recorded display name, first and last name, and the Auth user''s email address; nothing else of the Auth user; a global manage_attorney_verification grant at aal2 only; writes nothing.';
