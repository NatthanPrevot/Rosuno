-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- server's observation of a provider session whose token was silently renewed.
--
-- The hosted-test defect (D11): a signed-in attorney was told that the session is "no longer recognised" by Talk Now
-- after the identity provider renewed the access token in the background. Renewal keeps the provider session (the same
-- session_id claim) and issues a token with a later expiry. When no page observed the session before the earlier
-- token's expiry (a hidden or closed tab), the stored expiry of its application session had passed, and
-- public.scheduling_observe_session (MVP-001 S4, 20261120020000) answered no_session before it moved the stored
-- expiry forward to the renewed token's, so the session could never be observed again until a new sign-in.
--
-- This migration replaces only that function's body (create or replace; the same signature, result, language,
-- volatility, security mode, search_path, owner, privileges and comment). The one change: the current request's
-- verified token (its session_id and exp claims, read by scheduling_session_claims, an expiry still in the future)
-- re-observes its own application session and moves the stored expiry forward first; only then is the session judged.
-- Everything else is unchanged:
-- - a request without readable claims, with an expired token or without a User still answers no_session;
-- - a session that has ended (signed out: scheduling_end_session) or been revoked still answers no_session, and its
--   expiry is never moved (the S4 integrity trigger also fixes it);
-- - a provider session recorded for another User still answers denied;
-- - the first observation still creates the application session with one audit event;
-- - an Instant intent is never revived: its own server lease is renewed only while unexpired
--   (scheduling_renew_instant_lease), so an intent that lapsed while the session was unobserved stays off until the
--   attorney turns Instant mode on again.
-- No relation, column, constraint, index, trigger, policy, capability code or other function is added or changed.

create or replace function public.scheduling_observe_session(p_user uuid)
returns table (outcome text, session_id uuid, session_expires_at timestamptz)
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_reference text;
  v_token_expiry timestamptz;
  v_now timestamptz := clock_timestamp();
  v_session public.application_sessions;
  v_id uuid;
begin
  select c.session_reference, c.token_expires_at
  into v_reference, v_token_expiry
  from public.scheduling_session_claims() as c;
  if p_user is null or v_reference is null or v_token_expiry <= v_now then
    return query select 'no_session'::text, null::uuid, null::timestamptz;
    return;
  end if;
  insert into public.application_sessions (user_id, auth_session_reference, started_at, expires_at)
  values (p_user, v_reference, v_now, v_token_expiry)
  on conflict (auth_session_reference) do nothing
  returning id into v_id;
  if v_id is not null then
    perform public.scheduling_audit(
      p_user, 'attorney', 'application_session.started', 'application_session', v_id,
      null, jsonb_build_object('expires_at', v_token_expiry), null
    );
  end if;
  select s.* into v_session
  from public.application_sessions as s
  where s.auth_session_reference = v_reference
  for update;
  if v_session.user_id is distinct from p_user then
    return query select 'denied'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if v_session.ended_at is not null or v_session.revoked_at is not null then
    return query select 'no_session'::text, null::uuid, null::timestamptz;
    return;
  end if;
  -- The current verified token of this same provider session (unexpired, checked above) re-observes it: its later
  -- expiry is recorded first, so a session renewed while no page observed it is observed again.
  if v_token_expiry > v_session.expires_at then
    update public.application_sessions as s
    set expires_at = v_token_expiry
    where s.id = v_session.id;
    v_session.expires_at := v_token_expiry;
  end if;
  if v_session.expires_at <= clock_timestamp() then
    return query select 'no_session'::text, null::uuid, null::timestamptz;
    return;
  end if;
  return query select 'observed'::text, v_session.id, v_session.expires_at;
end;
$function$;
