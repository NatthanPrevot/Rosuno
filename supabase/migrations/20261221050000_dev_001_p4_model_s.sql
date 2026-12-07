-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, phase P4 (the complete scheduling model), step 5: Model S, the scheduled response deadline measured in
-- the attorney's working time. No timing value is introduced: the model reads the Model S group of the scheduling
-- policy (scheduled_response_hours, model_s_target_share_percent, model_s_overnight_floor_seconds,
-- model_s_overnight_working_cap_seconds and scheduled_minimum_response_seconds, 20261221010000), the attorney's own
-- confirmed response hours and effective zone (20261221020000), the effective preparation buffer and the protected
-- intervals (20261221030000). Model S applies in a jurisdiction only while model_s_enabled (the whole group set there);
-- otherwise every answer below is exactly today's: every slot answer, every offered start, every Request's deadline and
-- Hold expiry, and every audit snapshot.
--
-- Added (internal: security invoker, stable, the pinned search_path pg_catalog, pg_temp, executable by no API role):
-- 1. public.scheduling_weekly_spans(p_hours, p_zone, p_from, p_to) returns tstzmultirange: the absolute spans of a
--    weekly schedule in the policy shape ({"mon": [["08:00","20:00"]], ...}) on the zone's clock, for every local date
--    from the day before date(p_from) to the day after date(p_to), each boundary converted with
--    scheduling_local_instant (a boundary in a daylight-saving gap or overlap drops that span for that date, the
--    availability rule), merged and cut to [p_from, p_to). A null schedule, zone or bound answers empty.
-- 2. public.scheduling_response_spans(p_attorney, p_jurisdiction, p_from, p_to) returns tstzmultirange: the attorney's
--    confirmed response hours (scheduling_attorney_policy.attorney_hours) in attorney_effective_zone; empty when not
--    confirmed, confirmed with none, or without a zone.
-- 3. public.scheduling_working_spans(p_attorney, p_jurisdiction, p_from, p_to, p_exclude_hold) returns tstzmultirange:
--    the response spans less every protected interval (scheduling_protected_intervals, p_exclude_hold left out).
-- 4. public.scheduling_working_seconds(p_spans, p_a, p_b) returns bigint: the working seconds in [p_a, p_b).
-- 5. public.scheduling_working_reach(p_spans, p_a, p_seconds) returns timestamptz: the first instant at which p_seconds
--    working seconds have elapsed from p_a (p_a for 0; null when never).
-- 6. public.scheduling_model_s_compute(p_spans, p_t, p_slot_start, p_prep_s, p_pre_slot_s, p_ceiling_s, p_minimum_s,
--    p_share_pct, p_floor_s, p_cap_s) returns table (outcome, deadline, cutoff, working_seconds, snapshot): the model on
--    given working spans, t in whole seconds and floor_min / ceil_min whole UTC minutes:
--    X = floor_min(s - prep - pre_slot); c = floor_min(t + ceiling); E = min(X, c); offered iff E > t and
--    U = W[t, E) >= minimum; UX = W[t, X); T = min(U, max(minimum, floor(UX * share / 100)));
--    K0 = min(floor_min(t + overnight floor), E); r = reach(min(T, overnight cap)); K = E when r is null, else
--    min(E, max(K0, r)); target = min(T, W[t, K)); Dx = reach(target), or when null or after K the last working
--    instant at or before K; D = ceil_min(Dx). outcome offered or not_offered; cutoff E; working_seconds U; snapshot
--    {t, s, X, E, U, T, K, D}.
-- 7. public.scheduling_model_s(p_attorney, p_jurisdiction, p_reach, p_slot_start, p_exclude_hold) returns table (outcome,
--    deadline, cutoff, working_seconds, snapshot): outcome disabled (Model S not enabled), policy_unavailable (no
--    selected scheduling policy, a malformed key, or no scheduled response window), not_receiving (no effective zone,
--    response hours not confirmed or confirmed with none), not_offered or offered; the attorney's working spans from
--    the reach to the cut-off.
-- 8. public.scheduling_model_s_reach(p_jurisdiction, p_at) returns timestamptz: the listing reach, p_at plus the unpaid
--    reservation when the scheduled payment is authorized before the attorney's decision (the reservation key, else the
--    scheduled response window, else 0), else p_at (booking_slot_starts' reservation).
--
-- Added (client reads: security definer, stable, the same search_path, executable by authenticated only):
-- 9. public.client_referral_deadline_preview(p_referral_id, p_slot_start) returns table (referral_id, outcome,
--    model_s_latest): for one of the caller's own scheduled Referrals, the Model S outcome and deadline D for that start
--    at the listing reach now. D never moves earlier when the reach is later, so it is the latest deadline a Request
--    paid by then can get. Another client's, an unknown and a null id answer no row alike; a Talk Now Referral answers
--    no row. client_referral_response_window is unchanged.
-- 10. public.client_request_response_preview(p_request_id) returns table (request_id, response_window_seconds,
--    hold_pre_slot_interval_seconds, model_s_latest): for one of the caller's own scheduled Requests still in the payment
--    step (created or slot_held, its Hold active), the scheduled response window and pre-slot interval a confirmation
--    now would use and, with Model S enabled and the start offered, D at the latest confirmation (its response
--    deadline; its own Hold left out): the latest deadline its attorney can get. Any other Request answers no row.
--
-- Replaced forward (create or replace; the same signatures, results, languages, volatilities, security modes,
-- search_paths, owners and privileges; each body copied from its latest definition with only the marked changes):
-- 11. public.scheduling_slot_problem (latest 20261221030000): with Model S enabled, a slot that passes every other check
--    is answered not_receiving or not_offered at the listing reach (the same predicate as booking_slot_starts); request
--    creation refuses it not_available with that problem through its existing Bookability and Hold handling.
-- 12. public.booking_slot_starts (latest 20261221030000): with Model S enabled, an attorney not receiving offers no
--    start, and a start is offered only when the model offers it at the listing reach (working spans read once).
-- 13. public.request_create (latest 20261220110000): a scheduled Request whose payment flow authorizes at the
--    attorney's acceptance (the reach is the creation) stores the response deadline min(now + window, D); the Hold's
--    expiry follows it through the existing earliest-of (the Hold window, the pre-slot instant, the quote).
-- 14. public.payment_advance_request (latest 20261220110000): in the scheduled branch (slot_held -> awaiting_attorney),
--    with Model S enabled, D at the confirmation (the Request's own Hold left out) replaces the reservation-based
--    deadline: the response deadline and the Hold expiry become, later only, the earliest of D, now plus the Hold
--    window and the quote's validity (the integrity triggers' existing bound, unchanged); not_offered and not_receiving
--    end the Request not sent (request_expire_not_sent, the Hold released and the authorization voided by the existing
--    trigger); the audit after-snapshot records model_s {t, s, X, E, U, T, K, D}. The minimum response time check is
--    unchanged.
--
-- The integrity triggers (consultation_request_integrity, slot_hold_integrity) are unchanged: D <= X <= s - pre_slot and
-- D <= c <= t + ceiling, so their single later-only extension bound already admits it. No job is added: D is stored,
-- and the existing request expiry sweep and request_expire_if_due end the Request when it passes.
--
-- No relation, column, constraint, index, trigger, policy, type, capability code, seed or default is added or changed,
-- and nothing is written except the existing Request, Hold, Bookability Evaluation and audit rows.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies and drop the
-- ten added functions; nothing is stored.


-- ---------------------------------------------------------------------------
-- Working time (internal).
-- ---------------------------------------------------------------------------

create function public.scheduling_weekly_spans(
  p_hours jsonb,
  p_zone text,
  p_from timestamptz,
  p_to timestamptz
)
returns tstzmultirange
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_spans tstzmultirange;
begin
  if p_hours is null
     or jsonb_typeof(p_hours) is distinct from 'object'
     or p_zone is null
     or p_from is null
     or p_to is null
     or p_from >= p_to then
    return '{}'::tstzmultirange;
  end if;
  select coalesce(range_agg(tstzrange(x.span_start, x.span_end, '[)')), '{}'::tstzmultirange)
  into v_spans
  from (
    select
      public.scheduling_local_instant(d.local_day + (s.span ->> 0)::interval, p_zone) as span_start,
      public.scheduling_local_instant(d.local_day + (s.span ->> 1)::interval, p_zone) as span_end
    from generate_series(
      ((p_from at time zone p_zone)::date - 1)::timestamp,
      ((p_to at time zone p_zone)::date + 1)::timestamp,
      interval '1 day'
    ) as d(local_day)
    cross join lateral jsonb_array_elements(
      case
        when jsonb_typeof(
          p_hours -> (array['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])[extract(isodow from d.local_day)::integer]
        ) = 'array'
          then p_hours -> (array['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])[extract(isodow from d.local_day)::integer]
        else '[]'::jsonb
      end
    ) as s(span)
  ) as x
  where x.span_start is not null
    and x.span_end is not null
    and x.span_start < x.span_end;
  return v_spans * tstzmultirange(tstzrange(p_from, p_to, '[)'));
end;
$function$;

create function public.scheduling_response_spans(
  p_attorney uuid,
  p_jurisdiction uuid,
  p_from timestamptz,
  p_to timestamptz
)
returns tstzmultirange
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select public.scheduling_weekly_spans(
    (
      select case when a.hours_confirmed then a.attorney_hours end
      from public.scheduling_attorney_policy(p_attorney, p_jurisdiction, clock_timestamp()) as a
    ),
    public.attorney_effective_zone(p_attorney),
    p_from,
    p_to
  );
$function$;

create function public.scheduling_working_spans(
  p_attorney uuid,
  p_jurisdiction uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_exclude_hold uuid
)
returns tstzmultirange
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select public.scheduling_response_spans(p_attorney, p_jurisdiction, p_from, p_to) - coalesce(
    (
      select range_agg(tstzrange(i.protected_from, i.protected_to, '[)'))
      from public.scheduling_protected_intervals(p_attorney, p_from, p_to, p_exclude_hold) as i
      where i.protected_from < i.protected_to
    ),
    '{}'::tstzmultirange
  );
$function$;

create function public.scheduling_working_seconds(p_spans tstzmultirange, p_a timestamptz, p_b timestamptz)
returns bigint
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select case
    when p_spans is null or p_a is null or p_b is null or p_a >= p_b then 0::bigint
    else coalesce(
      (
        select floor(sum(extract(epoch from upper(r) - lower(r))))::bigint
        from unnest(p_spans * tstzmultirange(tstzrange(p_a, p_b, '[)'))) as r
      ),
      0::bigint
    )
  end;
$function$;

create function public.scheduling_working_reach(p_spans tstzmultirange, p_a timestamptz, p_seconds bigint)
returns timestamptz
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  r tstzrange;
  v_left numeric;
  v_length numeric;
begin
  if p_spans is null or p_a is null or p_seconds is null or p_seconds < 0 then
    return null;
  end if;
  if p_seconds = 0 then
    return p_a;
  end if;
  v_left := p_seconds;
  for r in
    select x
    from unnest(p_spans * tstzmultirange(tstzrange(p_a, null, '[)'))) as x
    order by lower(x)
  loop
    if upper_inf(r) then
      return lower(r) + make_interval(secs => v_left::double precision);
    end if;
    v_length := extract(epoch from upper(r) - lower(r));
    if v_length >= v_left then
      return lower(r) + make_interval(secs => v_left::double precision);
    end if;
    v_left := v_left - v_length;
  end loop;
  return null;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Model S (internal).
-- ---------------------------------------------------------------------------

create function public.scheduling_model_s_compute(
  p_spans tstzmultirange,
  p_t timestamptz,
  p_slot_start timestamptz,
  p_prep_s integer,
  p_pre_slot_s integer,
  p_ceiling_s integer,
  p_minimum_s integer,
  p_share_pct integer,
  p_floor_s integer,
  p_cap_s integer
)
returns table (
  outcome text,
  deadline timestamptz,
  cutoff timestamptz,
  working_seconds bigint,
  snapshot jsonb
)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_t timestamptz;
  v_x timestamptz;
  v_c timestamptz;
  v_e timestamptz;
  v_u bigint;
  v_ux bigint;
  v_target bigint;
  v_k0 timestamptz;
  v_r timestamptz;
  v_k timestamptz;
  v_goal bigint;
  v_dx timestamptz;
  v_d timestamptz;
begin
  if p_t is null
     or p_slot_start is null
     or p_pre_slot_s is null
     or p_ceiling_s is null
     or p_minimum_s is null
     or p_share_pct is null
     or p_floor_s is null
     or p_cap_s is null then
    return query select 'policy_unavailable'::text, null::timestamptz, null::timestamptz, null::bigint, null::jsonb;
    return;
  end if;
  v_t := to_timestamp(floor(extract(epoch from p_t)));
  v_x := to_timestamp(
    floor(extract(epoch from p_slot_start - make_interval(secs => coalesce(p_prep_s, 0) + p_pre_slot_s)) / 60) * 60
  );
  v_c := to_timestamp(floor(extract(epoch from v_t + make_interval(secs => p_ceiling_s)) / 60) * 60);
  v_e := least(v_x, v_c);
  v_u := public.scheduling_working_seconds(p_spans, v_t, v_e);
  if v_e <= v_t or v_u < p_minimum_s then
    return query select 'not_offered'::text, null::timestamptz, v_e, v_u,
      jsonb_build_object('t', v_t, 's', p_slot_start, 'X', v_x, 'E', v_e, 'U', v_u);
    return;
  end if;
  v_ux := public.scheduling_working_seconds(p_spans, v_t, v_x);
  v_target := least(v_u, greatest(p_minimum_s::bigint, floor(v_ux::numeric * p_share_pct / 100)::bigint));
  v_k0 := least(to_timestamp(floor(extract(epoch from v_t + make_interval(secs => p_floor_s)) / 60) * 60), v_e);
  v_r := public.scheduling_working_reach(p_spans, v_t, least(v_target, p_cap_s::bigint));
  v_k := case when v_r is null then v_e else least(v_e, greatest(v_k0, v_r)) end;
  v_goal := least(v_target, public.scheduling_working_seconds(p_spans, v_t, v_k));
  v_dx := public.scheduling_working_reach(p_spans, v_t, v_goal);
  if v_dx is null or v_dx > v_k then
    select coalesce(max(upper(r)), v_k) into v_dx
    from unnest(p_spans * tstzmultirange(tstzrange(v_t, v_k, '[]'))) as r;
    v_dx := least(v_dx, v_k);
  end if;
  v_d := to_timestamp(ceil(extract(epoch from v_dx) / 60) * 60);
  return query select 'offered'::text, v_d, v_e, v_u,
    jsonb_build_object('t', v_t, 's', p_slot_start, 'X', v_x, 'E', v_e, 'U', v_u, 'T', v_target, 'K', v_k, 'D', v_d);
end;
$function$;

create function public.scheduling_model_s(
  p_attorney uuid,
  p_jurisdiction uuid,
  p_reach timestamptz,
  p_slot_start timestamptz,
  p_exclude_hold uuid
)
returns table (
  outcome text,
  deadline timestamptz,
  cutoff timestamptz,
  working_seconds bigint,
  snapshot jsonb
)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  a record;
  v_t timestamptz;
  v_x timestamptz;
begin
  select x.* into a from public.scheduling_attorney_policy(p_attorney, p_jurisdiction, clock_timestamp()) as x;
  if a.outcome is distinct from 'selected' then
    return query select 'policy_unavailable'::text, null::timestamptz, null::timestamptz, null::bigint, null::jsonb;
    return;
  end if;
  if not coalesce(a.model_s_enabled, false) then
    return query select 'disabled'::text, null::timestamptz, null::timestamptz, null::bigint, null::jsonb;
    return;
  end if;
  if a.scheduled_ceiling_s is null or a.pre_slot_s is null or p_reach is null or p_slot_start is null then
    return query select 'policy_unavailable'::text, null::timestamptz, null::timestamptz, null::bigint, null::jsonb;
    return;
  end if;
  if public.attorney_effective_zone(p_attorney) is null or not coalesce(a.receiving, false) then
    return query select 'not_receiving'::text, null::timestamptz, null::timestamptz, null::bigint, null::jsonb;
    return;
  end if;
  v_t := to_timestamp(floor(extract(epoch from p_reach)));
  v_x := to_timestamp(
    floor(extract(epoch from p_slot_start - make_interval(secs => coalesce(a.prep_s, 0) + a.pre_slot_s)) / 60) * 60
  );
  return query
  select c.*
  from public.scheduling_model_s_compute(
    case
      when v_x > v_t then public.scheduling_working_spans(p_attorney, p_jurisdiction, v_t, v_x, p_exclude_hold)
      else '{}'::tstzmultirange
    end,
    v_t, p_slot_start, coalesce(a.prep_s, 0), a.pre_slot_s, a.scheduled_ceiling_s, a.minimum_response_s,
    a.share_pct, a.overnight_floor_s, a.overnight_cap_s
  ) as c;
end;
$function$;

create function public.scheduling_model_s_reach(p_jurisdiction uuid, p_at timestamptz)
returns timestamptz
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select p_at + make_interval(secs => case
    when (
      select f.authorization_timing
      from public.payment_flow_for_path(p_jurisdiction, 'scheduled', p_at) as f
      where f.outcome = 'selected'
    ) = 'before_attorney_decision' then coalesce(
      public.scheduling_optional_parameter(p_jurisdiction, 'scheduled_payment_reservation_seconds', p_at),
      (
        select w.window_seconds
        from public.request_response_window(p_jurisdiction, 'scheduled', p_at) as w
        where w.outcome = 'selected'
      ),
      0
    )
    else 0
  end);
$function$;

-- ---------------------------------------------------------------------------
-- The Review's deadline preview (client read).
-- ---------------------------------------------------------------------------

create function public.client_referral_deadline_preview(p_referral_id uuid, p_slot_start timestamptz)
returns table (
  referral_id uuid,
  outcome text,
  model_s_latest timestamptz
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select f.referral_id, m.outcome, case when m.outcome = 'offered' then m.deadline end
  from public.request_client_referral(p_referral_id) as f
  cross join lateral public.scheduling_model_s(
    f.attorney_id,
    f.jurisdiction_id,
    public.scheduling_model_s_reach(f.jurisdiction_id, clock_timestamp()),
    p_slot_start,
    null
  ) as m
  where p_slot_start is not null
    and f.request_path = 'scheduled';
$function$;

create function public.client_request_response_preview(p_request_id uuid)
returns table (
  request_id uuid,
  response_window_seconds integer,
  hold_pre_slot_interval_seconds integer,
  model_s_latest timestamptz
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    r.id,
    (
      select w.window_seconds
      from public.request_response_window(f.jurisdiction_id, 'scheduled', clock_timestamp()) as w
      where w.outcome = 'selected'
    ),
    (
      select (p.parameters ->> 'hold_pre_slot_interval_seconds')::integer
      from public.scheduling_policy('scheduling', f.jurisdiction_id, clock_timestamp()) as p
      where p.outcome = 'selected'
    ),
    (
      select case when m.outcome = 'offered' then m.deadline end
      from public.scheduling_model_s(
        r.selected_attorney_id,
        f.jurisdiction_id,
        greatest(r.response_deadline_at, clock_timestamp()),
        h.slot_start_at,
        h.id
      ) as m
    )
  from public.users as u
  join public.client_profiles as c on c.user_id = u.id
  join public.consultation_requests as r on r.client_id = c.id and r.id = p_request_id
  join public.referrals as f on f.id = r.referral_id
  join public.slot_holds as h on h.consultation_request_id = r.id and h.released_at is null
  where p_request_id is not null
    and u.auth_user_id = auth.uid()
    and u.account_state = 'active'
    and r.request_path = 'scheduled'
    and r.state in ('created', 'slot_held');
$function$;


-- ---------------------------------------------------------------------------
-- The slot check (latest 20261221030000): Model S at the listing reach.
-- ---------------------------------------------------------------------------

create or replace function public.scheduling_slot_problem(
  p_attorney uuid,
  p_slot_start timestamptz,
  p_slot_end timestamptz,
  p_jurisdiction uuid
)
returns text
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_outcome text;
  v_parameters jsonb;
  -- DEV-001 release 6 staging fixes (P4): the effective buffers, grid and notice; the buffered slot; the conflicts.
  v_buffers record;
  v_from timestamptz;
  v_to timestamptz;
  v_kinds text[];
  -- DEV-001 release 6 staging fixes (P4, Model S): the model's answer at the listing reach.
  v_model_s text;
begin
  if p_attorney is null
     or p_slot_start is null
     or p_slot_end is null
     or p_slot_start >= p_slot_end
     or p_slot_end - p_slot_start > interval '1 day' then
    return 'invalid';
  end if;
  select p.outcome, p.parameters
  into v_outcome, v_parameters
  from public.scheduling_policy('scheduling', p_jurisdiction, v_now) as p;
  if v_outcome is distinct from 'selected' then
    return 'policy_unavailable';
  end if;
  -- DEV-001 release 6 staging fixes (P4): a malformed P4 key fails closed.
  select b.* into v_buffers from public.scheduling_attorney_buffers(p_attorney, p_jurisdiction, v_now) as b;
  if v_buffers.outcome is distinct from 'selected' then
    return 'policy_unavailable';
  end if;
  -- DEV-001 release 6 staging fixes (P4): the effective minimum notice (the attorney's own when offered).
  if p_slot_start < v_now + make_interval(secs => v_buffers.notice_s) then
    return 'notice';
  end if;
  -- DEV-001 release 6 staging fixes (P4): the start grid on the attorney's clock.
  if v_buffers.grid_min is not null
     and not public.scheduling_start_on_grid(
       p_slot_start, v_buffers.grid_min, public.attorney_effective_zone(p_attorney)
     ) then
    return 'not_on_grid';
  end if;
  v_from := p_slot_start - make_interval(secs => v_buffers.prep_s);
  v_to := p_slot_end + make_interval(secs => v_buffers.rec_s);
  if not exists (
    select 1
    from public.scheduling_expand_availability(
      p_attorney,
      (v_from at time zone 'UTC')::date - 1,
      (v_to at time zone 'UTC')::date + 1
    ) as w
    where w.window_start <= v_from
      and w.window_end >= v_to
  ) then
    return 'outside_availability';
  end if;
  if exists (
    select 1
    from public.blackouts as b
    where b.attorney_id = p_attorney
      and tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(v_from, v_to, '[)')
  ) then
    return 'blackout';
  end if;
  -- DEV-001 release 6 staging fixes (P4): every commitment's protected time (bare intervals when no buffer is set).
  select coalesce(array_agg(distinct i.kind), array[]::text[]) into v_kinds
  from public.scheduling_protected_intervals(p_attorney, v_from, v_to, null) as i;
  if 'booking' = any (v_kinds) then
    return 'booking_conflict';
  end if;
  -- DEV-001 release 6 staging fixes (reconciliation B-A1; P4: and its recovery): a live or accepted Talk Now.
  if 'consultation' = any (v_kinds) or 'recovery' = any (v_kinds) then
    return 'consultation_conflict';
  end if;
  if 'hold' = any (v_kinds) then
    return 'hold_conflict';
  end if;
  -- DEV-001 release 6 staging fixes (P4, Model S): with the response-hours model on, the slot must leave the attorney
  -- the minimum working time before its cut-off from the listing reach (booking_slot_starts' predicate).
  select m.outcome into v_model_s
  from public.scheduling_model_s(
    p_attorney, p_jurisdiction, public.scheduling_model_s_reach(p_jurisdiction, v_now), p_slot_start, null
  ) as m;
  if v_model_s in ('not_receiving', 'not_offered', 'policy_unavailable') then
    return v_model_s;
  end if;
  return null;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The offered starts (latest 20261221030000): Model S at the listing reach.
-- ---------------------------------------------------------------------------

create or replace function public.booking_slot_starts(
  p_attorney uuid,
  p_jurisdiction uuid,
  p_duration_minutes integer,
  p_from timestamptz,
  p_to timestamptz,
  p_limit integer
)
returns table (slot_start timestamptz, slot_end timestamptz)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
set jit = off
as $function$
#variable_conflict use_column
declare
  v_length interval;
  v_now timestamptz;
  v_to timestamptz;
  v_parameters jsonb;
  v_pre_slot interval;
  v_minimum bigint;
  v_reservation bigint := 0;
  v_earliest timestamptz;
  -- DEV-001 release 6 staging fixes (P4): the effective buffers, grid, notice and zone.
  v_buffers record;
  v_prep interval;
  v_rec interval;
  v_zone text;
  -- DEV-001 release 6 staging fixes (P4, Model S): the attorney's policy, the listing reach and the working spans.
  v_model record;
  v_reach timestamptz;
  v_spans tstzmultirange;
begin
  if p_attorney is null
     or p_jurisdiction is null
     or p_duration_minutes is null
     or p_duration_minutes not between 1 and 1440
     or p_from is null
     or p_to is null
     or p_from >= p_to
     or p_limit is null
     or p_limit not between 1 and 1000 then
    return;
  end if;
  v_length := make_interval(mins => p_duration_minutes);
  v_now := clock_timestamp();
  -- DEV-001 release 6 staging fixes (owner decision of 2026-12-07): the booking horizon (14 days when unset).
  v_to := public.scheduling_booking_horizon_end(p_attorney, p_jurisdiction, v_now);
  -- Request creation's refusals that do not depend on the client (request_create, scheduling_acquire_hold): the
  -- jurisdiction's scheduling policy, referral policy and scheduled response window selected now (else
  -- policy_unavailable), and the attorney's active Holds below the pending Hold cap (else cap_reached).
  select p.parameters into v_parameters
  from public.scheduling_policy('scheduling', p_jurisdiction, v_now) as p
  where p.outcome = 'selected';
  if v_parameters is null
     or (
       select s.outcome
       from public.policy_select_version('referral', p_jurisdiction, null, v_now) as s
       where s.policy_version_id is not null
     ) is distinct from 'selected'
     or (
       select w.outcome
       from public.request_response_window(p_jurisdiction, 'scheduled', v_now) as w
     ) is distinct from 'selected'
     or (
       select count(*)
       from public.slot_holds as h
       where h.attorney_id = p_attorney
         and h.released_at is null
         and h.expires_at > v_now
     ) >= (v_parameters ->> 'pending_hold_cap')::bigint then
    return;
  end if;
  -- DEV-001 release 6 staging fixes (P4): a malformed P4 key offers nothing.
  select b.* into v_buffers from public.scheduling_attorney_buffers(p_attorney, p_jurisdiction, v_now) as b;
  if v_buffers.outcome is distinct from 'selected' then
    return;
  end if;
  -- The Hold request_create takes expires at the earliest of now plus the hold response window, the start minus the
  -- pre-slot interval and the response deadline (both of the others lie after now): a start whose pre-slot instant
  -- is not after now is refused too_late, so it is never offered.
  v_pre_slot := make_interval(secs => (v_parameters ->> 'hold_pre_slot_interval_seconds')::bigint);
  -- DEV-001 release 6 staging fixes (reconciliation A-A9): with a minimum response time configured, a start is kept
  -- only when its start less the pre-slot interval leaves the unpaid reservation plus that minimum after now.
  v_earliest := v_now;
  v_minimum := public.scheduling_optional_parameter(p_jurisdiction, 'scheduled_minimum_response_seconds', v_now);
  if v_minimum is not null then
    if (
      select f.authorization_timing
      from public.payment_flow_for_path(p_jurisdiction, 'scheduled', v_now) as f
      where f.outcome = 'selected'
    ) = 'before_attorney_decision' then
      v_reservation := coalesce(
        public.scheduling_optional_parameter(p_jurisdiction, 'scheduled_payment_reservation_seconds', v_now),
        (
          select w.window_seconds
          from public.request_response_window(p_jurisdiction, 'scheduled', v_now) as w
          where w.outcome = 'selected'
        ),
        0
      );
    end if;
    v_earliest := v_now + make_interval(secs => v_reservation + v_minimum);
  end if;
  -- DEV-001 release 6 staging fixes (P4, Model S): with the response-hours model on, an attorney not receiving
  -- scheduled requests offers no start, and a start is kept only when the model offers it at the listing reach (the
  -- working spans read once, to the horizon).
  select a.* into v_model from public.scheduling_attorney_policy(p_attorney, p_jurisdiction, v_now) as a;
  if coalesce(v_model.model_s_enabled, false) then
    if not coalesce(v_model.receiving, false)
       or public.attorney_effective_zone(p_attorney) is null
       or v_model.scheduled_ceiling_s is null then
      return;
    end if;
    v_reach := to_timestamp(floor(extract(epoch from public.scheduling_model_s_reach(p_jurisdiction, v_now))));
    v_spans := public.scheduling_working_spans(p_attorney, p_jurisdiction, v_reach, greatest(v_to, v_reach), null);
  end if;
  -- DEV-001 release 6 staging fixes (P4): with a buffer or the grid configured, the candidates come from the open parts
  -- (not truncated at the notice), the buffered slot inside one open part and one availability window.
  if v_buffers.buffered or v_buffers.grid_min is not null then
    v_prep := make_interval(secs => v_buffers.prep_s);
    v_rec := make_interval(secs => v_buffers.rec_s);
    v_zone := public.attorney_effective_zone(p_attorney);
    if v_buffers.grid_min is not null and v_zone is null then
      return;
    end if;
    return query
    with rule_windows as materialized (
      select w.window_start, w.window_end
      from public.scheduling_expand_availability(
        p_attorney,
        (v_now at time zone 'UTC')::date - 1,
        (v_to at time zone 'UTC')::date + 1
      ) as w
    ),
    parts as materialized (
      select o.part_start, o.part_end
      from public.scheduling_open_parts(p_attorney, p_jurisdiction, v_now, v_to) as o
    )
    select s.start_at, s.start_at + v_length
    from (
      select g as start_at
      from parts as o
      cross join lateral generate_series(
        to_timestamp(
          (
            ceil(extract(epoch from o.part_start + v_prep) / (case when v_buffers.grid_min is null then 1800 else 900 end))
            * (case when v_buffers.grid_min is null then 1800 else 900 end)
          )::double precision
        ),
        o.part_end - v_length - v_rec,
        case when v_buffers.grid_min is null then interval '30 minutes' else interval '15 minutes' end
      ) as g
    ) as s
    where s.start_at >= p_from
      and s.start_at < p_to
      and s.start_at >= v_now + make_interval(secs => v_buffers.notice_s)
      and s.start_at - v_pre_slot > v_now
      and s.start_at - v_pre_slot >= v_earliest
      and public.scheduling_start_on_grid(s.start_at, v_buffers.grid_min, v_zone)
      -- DEV-001 release 6 staging fixes (P4, Model S).
      and (
        v_spans is null
        or (
          select c.outcome
          from public.scheduling_model_s_compute(
            v_spans, v_reach, s.start_at, v_buffers.prep_s, v_model.pre_slot_s, v_model.scheduled_ceiling_s,
            v_model.minimum_response_s, v_model.share_pct, v_model.overnight_floor_s, v_model.overnight_cap_s
          ) as c
        ) = 'offered'
      )
      and exists (
        select 1
        from rule_windows as r
        where r.window_start <= s.start_at - v_prep
          and r.window_end >= s.start_at + v_length + v_rec
      )
    order by s.start_at
    limit p_limit;
    return;
  end if;
  return query
  with rule_windows as materialized (
    select w.window_start, w.window_end
    from public.scheduling_expand_availability(
      p_attorney,
      (v_now at time zone 'UTC')::date - 1,
      (v_to at time zone 'UTC')::date + 1
    ) as w
  )
  select s.start_at, s.start_at + v_length
  from (
    select g as start_at
    from public.scheduling_offered_windows(p_attorney, p_jurisdiction, 1000) as w
    cross join lateral generate_series(
      to_timestamp((ceil(extract(epoch from w.window_start) / 1800) * 1800)::double precision),
      w.window_end - v_length,
      interval '30 minutes'
    ) as g
  ) as s
  where s.start_at >= p_from
    and s.start_at < p_to
    and s.start_at - v_pre_slot > v_now
    and s.start_at - v_pre_slot >= v_earliest
    -- DEV-001 release 6 staging fixes (P4, Model S).
    and (
      v_spans is null
      or (
        select c.outcome
        from public.scheduling_model_s_compute(
          v_spans, v_reach, s.start_at, v_buffers.prep_s, v_model.pre_slot_s, v_model.scheduled_ceiling_s,
          v_model.minimum_response_s, v_model.share_pct, v_model.overnight_floor_s, v_model.overnight_cap_s
        ) as c
      ) = 'offered'
    )
    and exists (
      select 1
      from rule_windows as r
      where r.window_start <= s.start_at
        and r.window_end >= s.start_at + v_length
    )
  order by s.start_at
  limit p_limit;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Request creation (latest 20261220110000): D under the at-acceptance flow.
-- ---------------------------------------------------------------------------

create or replace function public.request_create(
  p_referral_id uuid,
  p_path text,
  p_modality text,
  p_duration_minutes integer,
  p_slot_start timestamptz,
  p_client_message text
)
returns table (outcome text, request_id uuid, problem text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_user uuid;
  v_client uuid;
  v_intake uuid;
  v_state text;
  v_referral public.referrals;
  v_path text;
  v_area uuid;
  v_now timestamptz;
  v_refusal text;
  v_problem text;
  v_selection text;
  v_referral_policy uuid;
  v_limit record;
  v_window record;
  v_request uuid;
  v_evaluation uuid;
  v_area_evaluation uuid;
  v_result text;
  v_bookability uuid;
  v_bookability_result text;
  v_slot_end timestamptz;
  v_quote record;
  v_calculated timestamptz;
  v_fee uuid;
  v_hold_outcome text;
  v_hold uuid;
  v_hold_problem text;
  v_final_state text := 'created';
  v_policy_references jsonb;
  v_flow record;
  v_open uuid;
  v_reservation bigint;
  -- DEV-001 release 6 staging fixes (P4, Model S): the deadline at the creation under the at-acceptance flow.
  v_model_s_outcome text;
  v_model_s_deadline timestamptz;
begin
  if p_referral_id is null
     or p_path is null
     or p_path not in ('instant', 'scheduled')
     or p_modality is null
     or p_modality !~ '^[a-z][a-z0-9_]{1,31}$'
     or p_duration_minutes is null
     or p_duration_minutes not between 1 and 1440
     or (p_path = 'scheduled' and p_slot_start is null)
     or (p_path = 'instant' and p_slot_start is not null)
     or (p_client_message is not null and btrim(p_client_message) = '') then
    return query select 'invalid'::text, null::uuid, null::text;
    return;
  end if;
  -- Beyond the technical ceiling (PS-A1), longer than any configurable maximum.
  if p_client_message is not null and char_length(p_client_message) > 20000 then
    return query select 'message_too_long'::text, null::uuid, null::text;
    return;
  end if;
  select l.user_id, l.client_id into v_user, v_client from public.lock_current_client() as l;
  if v_client is null then
    return query select 'not_found'::text, null::uuid, null::text;
    return;
  end if;
  select r.intake_id into v_intake
  from public.referrals as r
  join public.intakes as i on i.id = r.intake_id
  where r.id = p_referral_id
    and i.client_id = v_client;
  if not found then
    return query select 'not_found'::text, null::uuid, null::text;
    return;
  end if;
  perform 1
  from public.intakes as i
  where i.id = v_intake
    and i.client_id = v_client
  for update;
  v_state := public.intake_expire_if_due(v_intake);
  if v_state is null or v_state not in ('submitted', 'active') then
    return query select 'intake_not_ready'::text, null::uuid, null::text;
    return;
  end if;
  select r.* into v_referral
  from public.referrals as r
  where r.id = p_referral_id
  for update;
  if exists (select 1 from public.consultation_requests as q where q.referral_id = p_referral_id) then
    return query select 'already_requested'::text, null::uuid, null::text;
    return;
  end if;
  if v_referral.outcome_code is not null or v_referral.attorney_id is null then
    return query select 'not_available'::text, null::uuid, 'referral_ended'::text;
    return;
  end if;
  -- DEV-001 release 5: no Request (scheduled or Talk Now) in a jurisdiction on the waitlist, restricted or suspended,
  -- read under a share lock on the jurisdiction so that a concurrent lifecycle change either waits for this Request or
  -- is seen here.
  perform 1
  from public.jurisdictions as j
  where j.id = v_referral.jurisdiction_id
  for share;
  if public.jurisdiction_marketplace_closed(v_referral.jurisdiction_id) then
    return query select 'not_available'::text, null::uuid, 'jurisdiction_closed'::text;
    return;
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): no Request (scheduled or Talk Now) for an attorney whose
  -- account has not recorded a verified second factor: the directory never lists one, and the marker is never
  -- cleared, so this refuses only a Referral made otherwise.
  if not exists (
    select 1
    from public.attorney_profiles as p
    join public.users as u on u.id = p.user_id
    where p.id = v_referral.attorney_id
      and u.mfa_enrolled_at is not null
      -- DEV-001 release 6 (pass 18a, owner decision register row 38): nor for one who has not gone live or has paused their listing.
      and public.attorney_marketplace_live(p.id)
  ) then
    return query select 'not_available'::text, null::uuid, 'not_listed'::text;
    return;
  end if;
  v_path := public.request_referral_path(p_referral_id);
  if v_path is distinct from p_path then
    return query select 'invalid'::text, null::uuid, null::text;
    return;
  end if;
  -- DEV-001 release 6 staging fixes (D-B): no Request (scheduled or Talk Now) unless the practice area of the latest
  -- saved version of the Referral's legal matter is one the attorney is approved for in the Referral's jurisdiction
  -- now (booking_matter_matches).
  if not public.booking_matter_matches(v_intake, v_referral.attorney_id, v_referral.jurisdiction_id, clock_timestamp()) then
    return query select 'not_available'::text, null::uuid, 'practice_area_mismatch'::text;
    return;
  end if;
  -- DEV-001 release 6 staging fixes (reconciliation A-A5): one unpaid reservation per client. Another Request of the
  -- client still in the payment step (created, payment_authorized or slot_held, not past its deadline, quote or Hold)
  -- is answered with its id, so the client can continue or withdraw it. The client is locked (lock_current_client).
  select q.id into v_open
  from public.consultation_requests as q
  where q.client_id = v_client
    and q.state in ('created', 'payment_authorized', 'slot_held')
    and not coalesce(public.request_expired_due(q.id), false)
  order by q.created_at desc, q.id desc
  limit 1;
  if v_open is not null then
    return query select 'payment_pending'::text, v_open, null::text;
    return;
  end if;
  -- DEV-001 release 6 staging fixes (reconciliation A-A6, TN-T02): one open Talk Now per client, until its
  -- Consultation is over.
  if p_path = 'instant' then
    select q.id into v_open
    from public.consultation_requests as q
    where q.client_id = v_client
      and q.request_path = 'instant'
      and (
        (q.state in ('created', 'payment_authorized', 'awaiting_attorney')
         and not coalesce(public.request_expired_due(q.id), false))
        or exists (
          select 1
          from public.consultations as c
          where c.consultation_request_id = q.id
            and c.state in ('created', 'ready', 'live')
            and c.ended_at is null
            and (
              c.started_at is not null
              or exists (
                select 1
                from public.consultation_timing(c.id, clock_timestamp()) as t
                where t.outcome = 'selected'
                  and t.closes_at > clock_timestamp()
              )
            )
        )
      )
    order by q.created_at desc, q.id desc
    limit 1;
    if v_open is not null then
      return query select 'talk_now_open'::text, v_open, null::text;
      return;
    end if;
  end if;
  -- DEV-001 release 6 staging fixes (reconciliation B-A2, S1b): no scheduled slot overlapping a confirmed Booking of
  -- the client or an active Hold of one of the client's undecided Requests (touching is allowed).
  if p_path = 'scheduled' and (
    exists (
      select 1
      from public.bookings as b
      join public.consultations as c on c.id = b.consultation_id
      where c.client_id = v_client
        and b.status = 'confirmed'
        and tstzrange(b.starts_at, b.ends_at, '[)')
            && tstzrange(p_slot_start, p_slot_start + make_interval(mins => p_duration_minutes), '[)')
    )
    or exists (
      select 1
      from public.slot_holds as h
      join public.consultation_requests as q on q.id = h.consultation_request_id
      where q.client_id = v_client
        and q.state in ('created', 'payment_authorized', 'slot_held', 'awaiting_attorney')
        and h.released_at is null
        and h.expires_at > clock_timestamp()
        and tstzrange(h.slot_start_at, h.slot_end_at, '[)')
            && tstzrange(p_slot_start, p_slot_start + make_interval(mins => p_duration_minutes), '[)')
    )
  ) then
    return query select 'not_available'::text, null::uuid, 'client_overlap'::text;
    return;
  end if;
  select case
    when p.client_filter_context ->> 'practice_area_id'
         ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then (p.client_filter_context ->> 'practice_area_id')::uuid
  end
  into v_area
  from public.referral_presentations as p
  where p.referral_id = p_referral_id
    and p.attorney_id = v_referral.attorney_id
  limit 1;
  -- The attorney's scheduling lock before any Request or Hold row (S4 lock order).
  perform public.scheduling_lock_attorney(v_referral.attorney_id);
  begin
    v_now := clock_timestamp();

    -- 1. The referral policy of the Referral's jurisdiction.
    select s.outcome, s.policy_version_id
    into v_selection, v_referral_policy
    from public.policy_select_version('referral', v_referral.jurisdiction_id, null, v_now) as s;
    if v_selection is distinct from 'selected' or v_referral_policy is null then
      v_refusal := 'policy_unavailable';
      raise exception 'request refused' using errcode = 'RS601';
    end if;

    -- 1a. The message limit of that referral policy (PS-A3 section 3.3), only when a message is given.
    if p_client_message is not null then
      select l.outcome, l.maximum_characters
      into v_limit
      from public.request_message_limit(v_referral_policy) as l;
      if v_limit.outcome = 'absent' then
        v_refusal := 'message_not_permitted';
        raise exception 'request refused' using errcode = 'RS601';
      end if;
      if v_limit.outcome is distinct from 'set' then
        v_refusal := 'policy_unavailable';
        raise exception 'request refused' using errcode = 'RS601';
      end if;
      if char_length(p_client_message) > v_limit.maximum_characters then
        v_refusal := 'message_too_long';
        raise exception 'request refused' using errcode = 'RS601';
      end if;
    end if;

    -- 2. The response window for the path.
    select w.outcome, w.policy_version_id, w.window_seconds
    into v_window
    from public.request_response_window(v_referral.jurisdiction_id, p_path, v_now) as w;
    if v_window.outcome is distinct from 'selected' then
      v_refusal := 'policy_unavailable';
      raise exception 'request refused' using errcode = 'RS601';
    end if;

    -- 2a. DEV-001 release 6 staging fixes (reconciliation A-A1, A-A2): the payment flow, read once; when it
    -- authorizes before the attorney decision and the path's reservation key is set, the unpaid Request (and so its
    -- Hold) is kept for the reservation, not the response window, which starts when the payment is confirmed.
    select f.* into v_flow
    from public.payment_flow_for_path(v_referral.jurisdiction_id, p_path, v_now) as f;
    if v_flow.outcome = 'selected' and v_flow.authorization_timing = 'before_attorney_decision' then
      v_reservation := public.scheduling_optional_parameter(
        v_referral.jurisdiction_id, p_path || '_payment_reservation_seconds', v_now
      );
    end if;

    -- 2b. DEV-001 release 6 staging fixes (P4, Model S): a scheduled Request authorized at the attorney's acceptance
    -- reaches the attorney now: with the response-hours model on and the start offered, its deadline is D now (never
    -- beyond the window), and the Hold's expiry follows it (scheduling_acquire_hold's earliest-of). A start not offered
    -- is refused at step 5 (scheduling_slot_problem).
    if p_path = 'scheduled'
       and v_flow.outcome = 'selected'
       and v_flow.authorization_timing = 'at_attorney_acceptance' then
      select m.outcome, m.deadline into v_model_s_outcome, v_model_s_deadline
      from public.scheduling_model_s(v_referral.attorney_id, v_referral.jurisdiction_id, v_now, p_slot_start, null) as m;
    end if;

    -- 3. The Request, with its duration and the client's message as given.
    insert into public.consultation_requests (
      intake_id, client_id, selected_attorney_id, referral_id, request_path,
      referral_policy_version_id, requested_modality, requested_duration_minutes, client_message,
      state, response_deadline_at
    ) values (
      v_intake, v_client, v_referral.attorney_id, p_referral_id, p_path,
      v_referral_policy, p_modality, p_duration_minutes, p_client_message,
      'created',
      -- DEV-001 release 6 staging fixes (P4, Model S): D when offered (2b).
      case
        when v_model_s_outcome = 'offered' then least(
          clock_timestamp() + make_interval(secs => coalesce(v_reservation, v_window.window_seconds)),
          v_model_s_deadline
        )
        else clock_timestamp() + make_interval(secs => coalesce(v_reservation, v_window.window_seconds))
      end
    )
    returning id into v_request;

    -- 4. Fresh eligibility (jurisdiction context, and the filtered practice-area context).
    select d.evaluation_id, d.result
    into v_evaluation, v_result
    from public.eligibility_record_decision_point(
      v_referral.attorney_id, v_referral.jurisdiction_id, null, v_now
    ) as d;
    if v_result is distinct from 'eligible' then
      v_refusal := 'not_available';
      v_problem := 'not_eligible';
      raise exception 'request refused' using errcode = 'RS601';
    end if;
    if v_area is not null then
      select d.evaluation_id, d.result
      into v_area_evaluation, v_result
      from public.eligibility_record_decision_point(
        v_referral.attorney_id, v_referral.jurisdiction_id, v_area, v_now
      ) as d;
      if v_result is distinct from 'eligible' then
        v_refusal := 'not_available';
        v_problem := 'not_eligible';
        raise exception 'request refused' using errcode = 'RS601';
      end if;
      v_evaluation := v_area_evaluation;
    end if;

    -- 5. Fresh Bookability for the Request.
    if p_path = 'scheduled' then
      v_slot_end := p_slot_start + make_interval(mins => p_duration_minutes);
    end if;
    select b.result, b.evaluation_id
    into v_bookability_result, v_bookability
    from public.scheduling_evaluate_bookability(
      v_referral.attorney_id, v_evaluation, 'consultation_request', v_request,
      p_modality, p_slot_start, v_slot_end
    ) as b;
    if v_bookability_result is distinct from 'bookable' then
      v_refusal := 'not_available';
      select f ->> 'reason' into v_problem
      from public.bookability_evaluations as e
      cross join lateral jsonb_array_elements(e.constraint_results) with ordinality as x(f, n)
      where e.id = v_bookability
        and (f ->> 'passed') is distinct from 'true'
      order by x.n
      limit 1;
      v_problem := coalesce(v_problem, 'not_bookable');
      raise exception 'request refused' using errcode = 'RS601';
    end if;

    -- 6. The quote from the attorney's current offer and the Fee Calculation.
    select q.* into v_quote
    from public.pricing_quote(
      v_referral.attorney_id, v_referral.jurisdiction_id, p_modality, p_duration_minutes, v_now
    ) as q;
    if v_quote.outcome is distinct from 'priced' then
      v_refusal := coalesce(v_quote.outcome, 'policy_unavailable');
      raise exception 'request refused' using errcode = 'RS601';
    end if;
    v_calculated := clock_timestamp();
    insert into public.fee_calculations (
      consultation_request_id, fee_policy_version_id, attorney_listed_price_minor,
      platform_fee_minor, client_fee_minor, tax_or_other_required_fee_minor,
      total_client_amount_minor, currency_code, quote_valid_until, calculated_at,
      supersedes_fee_calculation_id, calculation_snapshot
    ) values (
      v_request, v_quote.fee_policy_version_id, v_quote.attorney_listed_price_minor,
      v_quote.platform_fee_minor, v_quote.client_fee_minor, v_quote.tax_or_other_required_fee_minor,
      v_quote.total_client_amount_minor, v_quote.currency_code,
      v_calculated + make_interval(secs => v_quote.quote_validity_seconds), v_calculated,
      null, v_quote.calculation_snapshot
    )
    returning id into v_fee;

    -- 7. Scheduled: the Hold (exactly the offer's duration), then slot_held.
    if p_path = 'scheduled' then
      select a.outcome, a.hold_id, a.problem
      into v_hold_outcome, v_hold, v_hold_problem
      from public.scheduling_acquire_hold(v_request, p_slot_start, v_slot_end) as a;
      if v_hold_outcome is distinct from 'held' then
        v_refusal := case
          when v_hold_outcome in ('not_available', 'cap_reached', 'too_late', 'policy_unavailable')
            then v_hold_outcome
          else 'not_available'
        end;
        v_problem := v_hold_problem;
        raise exception 'request refused' using errcode = 'RS601';
      end if;
      -- DEV-001 release 6 staging fixes (M1): the response deadline becomes the Hold's expiry, which ends the
      -- scheduled Request when it passes (never later than the stored deadline: the Hold never outlives it).
      update public.consultation_requests as r
      set state = 'slot_held',
          response_deadline_at = least(
            r.response_deadline_at,
            (select h.expires_at from public.slot_holds as h where h.id = v_hold)
          )
      where r.id = v_request;
      v_final_state := 'slot_held';
    end if;

    -- 7a. MVP-001 S7 (G-3 seam): when the payment_flow policy selected for the Referral's jurisdiction and its
    -- single active Regulatory Mode authorizes the scheduled path at the attorney's acceptance (no authorization
    -- before the decision), the scheduled Request moves slot_held -> awaiting_attorney now (DM section 9). Anything
    -- else (no selectable flow, authorization before the decision, the instant path) leaves the state as it is.
    if p_path = 'scheduled' then
      -- (The flow was read at step 2a, for this path and instant.)
      if v_flow.outcome = 'selected' and v_flow.authorization_timing = 'at_attorney_acceptance' then
        update public.consultation_requests as r
        set state = 'awaiting_attorney'
        where r.id = v_request;
        v_final_state := 'awaiting_attorney';
      end if;
    end if;

    -- 8. One audit event.
    select case when jsonb_typeof(e.policy_references) = 'array' then e.policy_references else '[]'::jsonb end
    into v_policy_references
    from public.eligibility_evaluations as e
    where e.id = v_evaluation;
    v_policy_references := coalesce(v_policy_references, '[]'::jsonb) || jsonb_build_array(
      jsonb_build_object('policy_type_code', 'referral', 'policy_version_id', v_referral_policy),
      jsonb_build_object('policy_type_code', 'fee', 'policy_version_id', v_quote.fee_policy_version_id),
      jsonb_build_object(
        'policy_type_code', 'fee',
        'policy_version_id', v_quote.calculation_snapshot -> 'inputs' -> 'platform_fee_policy_version_id'
      ),
      jsonb_build_object('policy_type_code', 'scheduling', 'policy_version_id', v_window.policy_version_id)
    );
    if v_final_state = 'awaiting_attorney' then
      v_policy_references := v_policy_references || jsonb_build_array(
        jsonb_build_object('policy_type_code', 'payment_flow', 'policy_version_id', v_flow.policy_version_id)
      );
    end if;
    insert into public.audit_events (
      actor_user_id, actor_type, action_code, resource_type, resource_id,
      before_snapshot, after_snapshot, reason_code, policy_references,
      jurisdiction_id, occurred_at
    ) values (
      v_user, 'client', 'consultation_request.created', 'consultation_request', v_request,
      null,
      jsonb_build_object(
        'referral_id', p_referral_id,
        'intake_id', v_intake,
        'attorney_id', v_referral.attorney_id,
        'request_path', p_path,
        'requested_modality', p_modality,
        'duration_minutes', p_duration_minutes,
        'state', v_final_state,
        'eligibility_evaluation_id', v_evaluation,
        'bookability_evaluation_id', v_bookability,
        'fee_calculation_id', v_fee,
        'offer_id', v_quote.calculation_snapshot -> 'inputs' -> 'offer' -> 'id',
        'hold_id', v_hold,
        'attorney_listed_price_minor', v_quote.attorney_listed_price_minor,
        'platform_fee_minor', v_quote.platform_fee_minor,
        'client_fee_minor', v_quote.client_fee_minor,
        'tax_or_other_required_fee_minor', v_quote.tax_or_other_required_fee_minor,
        'total_client_amount_minor', v_quote.total_client_amount_minor,
        'currency_code', v_quote.currency_code,
        'quote_valid_until', v_calculated + make_interval(secs => v_quote.quote_validity_seconds),
        'payment_reservation_seconds', v_reservation
      ),
      null, v_policy_references, v_referral.jurisdiction_id, clock_timestamp()
    );
  exception
    when sqlstate 'RS601' then
      return query select v_refusal, null::uuid, v_problem;
      return;
    when unique_violation then
      return query select 'already_requested'::text, null::uuid, null::text;
      return;
    when foreign_key_violation then
      return query select 'not_available'::text, null::uuid, null::text;
      return;
  end;
  return query select 'created'::text, v_request, null::text;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The payment confirmation's advance (latest 20261220110000): D at the confirmation.
-- ---------------------------------------------------------------------------

create or replace function public.payment_advance_request(p_payment public.payment_transactions)
returns boolean
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_request public.consultation_requests;
  v_parameters jsonb;
  v_before text;
  v_now timestamptz;
  v_jurisdiction uuid;
  v_window integer;
  v_deadline timestamptz;
  v_eligibility uuid;
  v_bookable text;
  v_bookability uuid;
  v_problem text;
  v_hold public.slot_holds;
  v_scheduling jsonb;
  v_quote_until timestamptz;
  v_minimum bigint;
  v_extended boolean := false;
  -- DEV-001 release 6 staging fixes (P4, Model S): the model at the confirmation.
  v_model_s_outcome text;
  v_model_s_deadline timestamptz;
  v_model_s_snapshot jsonb;
begin
  select r.* into v_request from public.consultation_requests as r where r.id = p_payment.consultation_request_id;
  select v.parameters into v_parameters from public.policy_versions as v where v.id = p_payment.payment_flow_policy_version_id;
  if not public.payment_flow_parameters_valid(v_parameters)
     or (v_parameters -> v_request.request_path ->> 'authorization') is distinct from 'before_attorney_decision' then
    return false;
  end if;
  v_before := v_request.state;
  v_deadline := v_request.response_deadline_at;
  v_now := clock_timestamp();
  select f.jurisdiction_id into v_jurisdiction from public.referrals as f where f.id = v_request.referral_id;
  v_quote_until := (public.payment_current_fee_calculation(v_request.id)).quote_valid_until;
  if v_request.request_path = 'instant' and v_request.state = 'created' then
    -- DEV-001 release 6 staging fixes (owner decision of 2026-12-07): the attorney's instant Bookability again, now,
    -- before the Request reaches them (recorded); an attorney no longer bookable is never sent the Request.
    select e.eligibility_evaluation_id into v_eligibility
    from public.bookability_evaluations as e
    where e.context_type = 'consultation_request'
      and e.context_id = v_request.id
    order by e.evaluated_at desc, e.id desc
    limit 1;
    select b.result, b.evaluation_id into v_bookable, v_bookability
    from public.scheduling_evaluate_bookability(
      v_request.selected_attorney_id, v_eligibility, 'consultation_request', v_request.id,
      v_request.requested_modality, null, null
    ) as b;
    if v_bookable = 'not_bookable' then
      select f ->> 'reason' into v_problem
      from public.bookability_evaluations as e
      cross join lateral jsonb_array_elements(e.constraint_results) with ordinality as x(f, n)
      where e.id = v_bookability
        and (f ->> 'passed') is distinct from 'true'
      order by x.n
      limit 1;
      perform public.request_expire_not_sent(
        v_request, 'attorney_unavailable',
        jsonb_build_object(
          'payment_transaction_id', p_payment.id,
          'bookability_evaluation_id', v_bookability,
          'problem', coalesce(v_problem, 'not_bookable')
        )
      );
      return false;
    end if;
    -- DEV-001: the instant response window restarts now, when the Request reaches the attorney.
    select w.window_seconds into v_window
    from public.request_response_window(v_jurisdiction, 'instant', v_now) as w
    where w.outcome = 'selected';
    if v_window is not null then
      v_deadline := greatest(
        v_request.response_deadline_at,
        least(
          v_now + make_interval(secs => v_window),
          coalesce(v_quote_until, 'infinity'::timestamptz)
        )
      );
    end if;
    update public.consultation_requests as r set state = 'payment_authorized' where r.id = v_request.id;
    update public.consultation_requests as r
    set state = 'awaiting_attorney',
        response_deadline_at = v_deadline
    where r.id = v_request.id;
  elsif v_request.request_path = 'scheduled' and v_request.state = 'slot_held' then
    select h.* into v_hold
    from public.slot_holds as h
    where h.consultation_request_id = v_request.id
      and h.released_at is null;
    -- DEV-001 release 6 staging fixes (reconciliation A-A1): with a scheduled reservation configured, the attorney's
    -- window runs from now, once, later only: the earliest of now plus the scheduled response window, now plus the
    -- Hold window, the slot start less the pre-slot interval and the quote's validity.
    -- DEV-001 release 6 staging fixes (P4, Model S): with the response-hours model on, D at the confirmation (the
    -- Request's own Hold left out) replaces that deadline: later only, the earliest of D, now plus the Hold window and
    -- the quote's validity; a start the model no longer offers, or an attorney not receiving, ends the Request not
    -- sent.
    if v_hold.id is not null then
      select m.outcome, m.deadline, m.snapshot
      into v_model_s_outcome, v_model_s_deadline, v_model_s_snapshot
      from public.scheduling_model_s(
        v_request.selected_attorney_id, v_jurisdiction, v_now, v_hold.slot_start_at, v_hold.id
      ) as m;
    end if;
    if v_model_s_outcome in ('not_offered', 'not_receiving') then
      perform public.request_expire_not_sent(
        v_request, v_model_s_outcome,
        jsonb_build_object(
          'payment_transaction_id', p_payment.id,
          'model_s', v_model_s_snapshot
        )
      );
      return false;
    end if;
    if v_model_s_outcome = 'offered' then
      select p.parameters into v_scheduling
      from public.scheduling_policy('scheduling', v_jurisdiction, v_now) as p
      where p.outcome = 'selected';
      if v_scheduling is not null then
        v_deadline := greatest(
          v_request.response_deadline_at,
          least(
            v_model_s_deadline,
            v_now + make_interval(secs => (v_scheduling ->> 'hold_response_window_seconds')::bigint),
            coalesce(v_quote_until, 'infinity'::timestamptz)
          )
        );
        v_extended := v_deadline > v_request.response_deadline_at and v_deadline > v_hold.expires_at;
      end if;
    elsif v_hold.id is not null
       and public.scheduling_optional_parameter(v_jurisdiction, 'scheduled_payment_reservation_seconds', v_now) is not null then
      select w.window_seconds into v_window
      from public.request_response_window(v_jurisdiction, 'scheduled', v_now) as w
      where w.outcome = 'selected';
      select p.parameters into v_scheduling
      from public.scheduling_policy('scheduling', v_jurisdiction, v_now) as p
      where p.outcome = 'selected';
      if v_window is not null and v_scheduling is not null then
        v_deadline := greatest(
          v_request.response_deadline_at,
          least(
            v_now + make_interval(secs => v_window),
            v_now + make_interval(secs => (v_scheduling ->> 'hold_response_window_seconds')::bigint),
            v_hold.slot_start_at - make_interval(secs => (v_scheduling ->> 'hold_pre_slot_interval_seconds')::bigint),
            coalesce(v_quote_until, 'infinity'::timestamptz)
          )
        );
        v_extended := v_deadline > v_request.response_deadline_at and v_deadline > v_hold.expires_at;
      end if;
    end if;
    -- DEV-001 release 6 staging fixes (reconciliation A-A9): a configured minimum response time; a Request that would
    -- leave the attorney less is never sent and its authorization is released.
    v_minimum := public.scheduling_optional_parameter(v_jurisdiction, 'scheduled_minimum_response_seconds', v_now);
    if v_minimum is not null
       and least(v_deadline, coalesce(v_quote_until, 'infinity'::timestamptz)) - v_now
           < make_interval(secs => v_minimum) then
      perform public.request_expire_not_sent(
        v_request, 'response_time_too_short',
        jsonb_build_object(
          'payment_transaction_id', p_payment.id,
          'minimum_response_seconds', v_minimum,
          'response_deadline_at', v_deadline
        )
      );
      return false;
    end if;
    update public.consultation_requests as r
    set state = 'awaiting_attorney',
        response_deadline_at = v_deadline
    where r.id = v_request.id;
    if v_extended then
      update public.slot_holds as h
      set expires_at = v_deadline
      where h.id = v_hold.id;
    end if;
  else
    return false;
  end if;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    null, 'system', 'consultation_request.payment_authorized', 'consultation_request', v_request.id,
    jsonb_build_object(
      'state', v_before,
      'response_deadline_at', v_request.response_deadline_at,
      'hold_expires_at', v_hold.expires_at
    ),
    jsonb_build_object(
      'state', 'awaiting_attorney',
      'payment_transaction_id', p_payment.id,
      'response_deadline_at', v_deadline,
      'hold_expires_at', case when v_extended then v_deadline else v_hold.expires_at end,
      'bookability_evaluation_id', v_bookability
    ) || case
      -- DEV-001 release 6 staging fixes (P4, Model S): the model's values when it set the deadline.
      when v_model_s_outcome = 'offered' then jsonb_build_object('model_s', v_model_s_snapshot)
      else '{}'::jsonb
    end,
    'payment_authorized',
    jsonb_build_array(
      jsonb_build_object('policy_type_code', 'payment_flow', 'policy_version_id', p_payment.payment_flow_policy_version_id)
    ),
    p_payment.jurisdiction_id, clock_timestamp()
  );
  return true;
end;
$function$;


-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.scheduling_weekly_spans(jsonb, text, timestamptz, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.scheduling_response_spans(uuid, uuid, timestamptz, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.scheduling_working_spans(uuid, uuid, timestamptz, timestamptz, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.scheduling_working_seconds(tstzmultirange, timestamptz, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.scheduling_working_reach(tstzmultirange, timestamptz, bigint)
  from public, anon, authenticated, service_role;
revoke all on function public.scheduling_model_s_compute(
  tstzmultirange, timestamptz, timestamptz, integer, integer, integer, integer, integer, integer, integer
) from public, anon, authenticated, service_role;
revoke all on function public.scheduling_model_s(uuid, uuid, timestamptz, timestamptz, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.scheduling_model_s_reach(uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.client_referral_deadline_preview(uuid, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.client_referral_deadline_preview(uuid, timestamptz) to authenticated;
revoke all on function public.client_request_response_preview(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.client_request_response_preview(uuid) to authenticated;

comment on function public.scheduling_weekly_spans(jsonb, text, timestamptz, timestamptz) is
  'DEV-001 release 6 staging fixes (P4, internal): the absolute spans of a weekly schedule (the policy shape) on a zone''s clock within [p_from, p_to); a boundary in a daylight-saving gap or overlap drops that span for that date; empty for a null schedule, zone or bound.';
comment on function public.scheduling_response_spans(uuid, uuid, timestamptz, timestamptz) is
  'DEV-001 release 6 staging fixes (P4, internal): the attorney''s confirmed response hours in their effective zone within [p_from, p_to); empty when not confirmed, confirmed with none or without a zone.';
comment on function public.scheduling_working_spans(uuid, uuid, timestamptz, timestamptz, uuid) is
  'DEV-001 release 6 staging fixes (P4, internal): the attorney''s response spans less every protected interval (the given Hold left out).';
comment on function public.scheduling_working_seconds(tstzmultirange, timestamptz, timestamptz) is
  'DEV-001 release 6 staging fixes (P4, internal): the working seconds of the spans in [p_a, p_b).';
comment on function public.scheduling_working_reach(tstzmultirange, timestamptz, bigint) is
  'DEV-001 release 6 staging fixes (P4, internal): the first instant at which p_seconds working seconds of the spans have elapsed from p_a (p_a for 0; null when never).';
comment on function public.scheduling_model_s_compute(
  tstzmultirange, timestamptz, timestamptz, integer, integer, integer, integer, integer, integer, integer
) is
  'DEV-001 release 6 staging fixes (P4, internal): Model S on given working spans: offered or not_offered, the deadline D, the cut-off E, the working seconds U and the snapshot {t, s, X, E, U, T, K, D}.';
comment on function public.scheduling_model_s(uuid, uuid, timestamptz, timestamptz, uuid) is
  'DEV-001 release 6 staging fixes (P4, internal): Model S for an attorney, a jurisdiction, a reach and a start: disabled, policy_unavailable, not_receiving, not_offered or offered, with the deadline D, the cut-off, the working seconds and the snapshot.';
comment on function public.scheduling_model_s_reach(uuid, timestamptz) is
  'DEV-001 release 6 staging fixes (P4, internal): the listing reach, p_at plus the scheduled unpaid reservation when the payment is authorized before the attorney''s decision (the key, else the window, else 0).';
comment on function public.client_referral_deadline_preview(uuid, timestamptz) is
  'DEV-001 release 6 staging fixes (P4): for one of the caller''s own scheduled Referrals and a start, the Model S outcome and, when offered, the latest response deadline a Request paid now can get (model_s_latest); another client''s, an unknown and a null id answer no row alike.';
comment on function public.client_request_response_preview(uuid) is
  'DEV-001 release 6 staging fixes (P4): for one of the caller''s own scheduled Requests in the payment step, the scheduled response window and pre-slot interval a confirmation now would use and, under Model S, the latest deadline its attorney can get (model_s_latest); any other Request answers no row.';
