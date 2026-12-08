-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes. Talk Now is one attorney-level state (the owner's decision of 2026-12-07).
--
-- Found on hosted Staging (release 6): an attorney signed in twice turned Talk Now on in one session; the public
-- directory showed the attorney available (scheduling_presence already answers for the attorney: any live Instant
-- intent on any live session), but the other session's dashboard and switch read Off, because attorney_instant_status
-- answered only the current session's intent, and that session's own observations never kept the intent alive.
--
-- Redefined (create or replace; the same signatures, grants and owners):
-- 1. public.scheduling_renew_instant_lease(p_session_id, p_session_expires_at) (latest
--    20261120020000_mvp_001_s4_availability_instant): a server observation of any live session of an attorney now
--    renews every live, unrevoked, unexpired Instant intent of that attorney, each to the earlier of its own session's
--    expiry and now plus the bookability presence window, moving forward only (the integrity trigger and the session
--    binding still hold: an intent never outlives its own session). Before, only the observed session's own intent
--    was renewed. Nothing is renewed without a complete bookability policy, an intent whose own session has ended,
--    been revoked or expired is never renewed, and an expired or revoked intent stays off: the expiry is unchanged, so
--    when no signed-in workspace of the attorney is observed within the presence window, Talk Now turns off.
-- 2. public.attorney_instant_status() (latest 20261120020000): instant_on and intent_expires_at answer for the
--    attorney, not the session: on when the attorney has a live Instant intent on a live session (scheduling_presence's
--    own predicate) and the bookability policy is complete, with the latest such expiry. session_active,
--    session_expires_at, presence_configured and other_sessions_on are as before.
--
-- Unchanged: enabling binds an intent to the caller's own session (attorney_set_instant_intent), turning Talk Now off
-- from any session revokes every intent of the attorney, sign-out revokes the session's own intent, and
-- scheduling_presence (what the directory and booking read) is not changed. No relation, column, constraint, index,
-- trigger, policy, type, capability code, seed, default or grant is added or changed.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the 20261120020000 bodies of both
-- functions; no row written here depends on them.

create or replace function public.scheduling_renew_instant_lease(p_session_id uuid, p_session_expires_at timestamptz)
returns void
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_outcome text;
  v_parameters jsonb;
  v_now timestamptz := clock_timestamp();
  v_window interval;
  v_attorney uuid;
begin
  select p.outcome, p.parameters
  into v_outcome, v_parameters
  from public.scheduling_policy('bookability', null, v_now) as p;
  if v_outcome is distinct from 'selected' then
    return;
  end if;
  v_window := make_interval(secs => (v_parameters ->> 'presence_window_seconds')::bigint);
  select a.id into v_attorney
  from public.application_sessions as s
  join public.attorney_profiles as a on a.user_id = s.user_id
  where s.id = p_session_id
    and s.ended_at is null
    and s.revoked_at is null
    and s.expires_at > v_now;
  if v_attorney is null then
    return;
  end if;
  update public.instant_availability_intents as i
  set expires_at = least(s.expires_at, v_now + v_window)
  from public.application_sessions as s
  where s.id = i.application_session_id
    and i.attorney_id = v_attorney
    and i.revoked_at is null
    and i.expires_at > v_now
    and s.ended_at is null
    and s.revoked_at is null
    and s.expires_at > v_now
    and i.expires_at < least(s.expires_at, v_now + v_window);
end;
$function$;

create or replace function public.attorney_instant_status()
returns table (
  instant_on boolean,
  intent_expires_at timestamptz,
  session_active boolean,
  session_expires_at timestamptz,
  presence_configured boolean,
  other_sessions_on integer
)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_attorney uuid;
  v_user uuid;
  v_reference text;
  v_now timestamptz := clock_timestamp();
  v_session public.application_sessions;
  v_live boolean := false;
  v_on boolean := false;
  v_expires timestamptz;
  v_configured boolean;
  v_others integer;
begin
  if public.current_session_aal2() is not true then
    return;
  end if;
  select p.id, u.id into v_attorney, v_user
  from public.attorney_profiles as p
  join public.users as u on u.id = p.user_id
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active';
  if v_attorney is null then
    return;
  end if;
  select c.session_reference into v_reference from public.scheduling_session_claims() as c;
  if v_reference is not null then
    select s.* into v_session
    from public.application_sessions as s
    where s.auth_session_reference = v_reference
      and s.user_id = v_user;
    v_live := v_session.id is not null
      and v_session.ended_at is null
      and v_session.revoked_at is null
      and v_session.expires_at > v_now;
  end if;
  select p.outcome = 'selected' into v_configured
  from public.scheduling_policy('bookability', null, v_now) as p;
  select max(i.expires_at) into v_expires
  from public.instant_availability_intents as i
  join public.application_sessions as s on s.id = i.application_session_id
  where i.attorney_id = v_attorney
    and i.revoked_at is null
    and i.enabled_at <= v_now
    and i.expires_at > v_now
    and s.ended_at is null
    and s.revoked_at is null
    and s.expires_at > v_now;
  v_on := v_expires is not null and coalesce(v_configured, false);
  select count(*)::integer into v_others
  from public.instant_availability_intents as i
  join public.application_sessions as s on s.id = i.application_session_id
  where i.attorney_id = v_attorney
    and (v_session.id is null or s.id <> v_session.id)
    and i.revoked_at is null
    and i.expires_at > v_now
    and s.ended_at is null
    and s.revoked_at is null
    and s.expires_at > v_now;
  return query select
    v_on,
    case when v_on then v_expires end,
    v_live,
    case when v_live then v_session.expires_at end,
    coalesce(v_configured, false),
    v_others;
end;
$function$;

comment on function public.scheduling_renew_instant_lease(uuid, timestamptz) is
  'MVP-001 S4 (internal): moves a live, unrevoked, unexpired Instant intent lease forward to the earlier of the session expiry and now plus the presence window; nothing without a complete bookability policy. DEV-001 release 6: an observation of any live session of the attorney renews every live intent of that attorney, each bounded by its own session''s expiry.';
comment on function public.attorney_instant_status() is
  'MVP-001 S4: the caller''s Instant mode as the server sees it (aal2): current-session intent and its server expiry, session liveness and expiry, policy configured, other live sessions with Instant mode on. DEV-001 release 6: instant_on and intent_expires_at answer for the attorney (any live intent on a live session, with a complete policy; the latest expiry), so every signed-in session shows the one state the directory reads.';
