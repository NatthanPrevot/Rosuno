-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, phase P2 (consultation timing, joining and ending), step 4: ending a reference-model Consultation.
-- GMP v1.1 section 7.1, capability E, grant DEV-001. No policy value is introduced.
--
-- Every completion goes through consultation_apply_completion_at (20261222020000) with its End record inserted first:
-- the capture is allowed only when the attorney declared the end (the attorney's early end, an agreed end, the
-- attorney's End at E: today's S11 rows 20/21); the automatic completion at E and the client's End request no capture
-- (spec A-1, A-2: one completion_payment_review under a flow capturing at completion). Under the configured capture at
-- acceptance nothing financial happens at any completion. Neither an End nor a reason opens a review case.
--
-- Added commands (security definer, the pinned search_path pg_catalog, pg_temp, lock_timeout 3s, executable by
-- authenticated only; another person's Consultation, an unknown or malformed id and an attorney at aal1 answer
-- not_found):
-- 1. public.consultation_end_early(p_consultation_id, p_reason_code, p_reason_note) -> (outcome, problem, ended_at):
--    the attorney (aal2) ends a live reference-model Consultation before E with a required reason (answered, asked,
--    technical, other; other needs a note of 1..1000 characters, the others take none: invalid). The client joined:
--    completed/early_by_agreement, End record (attorney, unilateral, the reason). Not joined: the session is over
--    (session_ended), End record before_first_join. The audit carries the reason code only, never the note.
--    Outcomes: completed, session_ended, invalid, not_found, denied, not_started, ended, not_early, legacy,
--    configuration_unavailable, conflict.
-- 2. public.consultation_client_end(p_consultation_id, p_confirmed) -> (outcome, problem, ended_at): the client ends a
--    live reference-model Consultation before E, with the confirmation (else confirmation_required):
--    completed/early_by_agreement, End record (client, unilateral, no reason). Outcomes: completed,
--    confirmation_required, not_found, not_started, ended, not_early, not_applicable, configuration_unavailable,
--    conflict.
-- 3. public.consultation_propose_end(p_consultation_id, p_reason_code, p_reason_note) -> (outcome, proposal_id): either
--    participant proposes ending now (the attorney with a reason, the client without); one open proposal at a time.
--    Outcomes: proposed, already_proposed, not_live, invalid, not_found.
-- 4. public.consultation_answer_end_proposal(p_proposal_id, p_accept) -> outcome: the other participant accepts
--    (completed/early_by_agreement, End record both/agreed with the proposer's reason) or declines. Outcomes:
--    accepted, declined, withdrawn, lapsed, not_live, not_found, conflict, configuration_unavailable.
-- 5. public.consultation_withdraw_end_proposal(p_proposal_id) -> outcome: the proposer withdraws. Outcomes: withdrawn,
--    accepted, declined, lapsed, not_found.
--
-- Replaced forward (create or replace; the same signatures, results, languages, volatilities, security modes,
-- search_paths, owners and privileges; each body copied from its latest definition with only the marked changes):
-- 6. public.consultation_end_early(uuid) (latest 20261127020000): a reference-model Consultation answers
--    reason_required (the reasoned overload records it); legacy unchanged.
-- 7. public.consultation_end (latest 20261220130000): a reference-model Consultation at or after E records the fixed-end
--    completion at E (End record system/fixed_end, the capture allowed: the attorney declared it), or, the client never
--    having joined, the session end (session_ended); before E the CS 14 refusal early is unchanged; legacy unchanged.
--
-- Added internal function: public.consultation_end_reason_valid(p_code, p_note) (immutable, no API role).
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies and revoke the
-- commands; the End records and proposals stay.

create function public.consultation_end_reason_valid(p_code text, p_note text)
returns boolean
language sql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select coalesce(
    p_code in ('answered', 'asked', 'technical', 'other')
    and (
      (p_code = 'other' and p_note is not null and char_length(p_note) between 1 and 1000 and btrim(p_note) <> '')
      or (p_code <> 'other' and p_note is null)
    ),
    false);
$function$;

-- ---------------------------------------------------------------------------
-- The attorney's reasoned early end.
-- ---------------------------------------------------------------------------

create function public.consultation_end_early(p_consultation_id uuid, p_reason_code text, p_reason_note text)
returns table (outcome text, problem text, ended_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_caller record;
  v_now timestamptz;
  v_c public.consultations;
  v_t public.consultation_timings;
  v_answer record;
begin
  if public.rosuno_environment_status() <> 'ok' then
    return query select 'configuration_unavailable'::text, public.rosuno_environment_status(), null::timestamptz;
    return;
  end if;
  select x.* into v_caller from public.consultation_caller(p_consultation_id) as x;
  if v_caller.outcome = 'denied' then
    return query select 'denied'::text, null::text, null::timestamptz;
    return;
  end if;
  if v_caller.outcome is distinct from 'ok' or v_caller.role is distinct from 'attorney' then
    return query select 'not_found'::text, null::text, null::timestamptz;
    return;
  end if;
  if not public.consultation_end_reason_valid(p_reason_code, p_reason_note) then
    return query select 'invalid'::text, null::text, null::timestamptz;
    return;
  end if;
  if not exists (select 1 from public.consultation_timings as t where t.consultation_id = p_consultation_id) then
    return query select 'legacy'::text, null::text, null::timestamptz;
    return;
  end if;
  perform public.scheduling_lock_attorney(v_caller.attorney_id);
  v_now := clock_timestamp();
  perform public.consultation_timing_advance(p_consultation_id, v_now, v_caller.user_id, 'attorney', 'command');
  perform public.request_expire_if_due(v_caller.consultation_request_id, false);
  select c.* into v_c from public.consultations as c where c.id = p_consultation_id for update;
  perform public.consultation_lock_booking(p_consultation_id);
  perform 1 from public.media_rooms as m where m.consultation_id = p_consultation_id for update;
  perform public.consultation_lock_live_payment(v_caller.consultation_request_id);
  select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id for update;
  if v_c.state in ('completed', 'cancelled', 'no_show', 'technical_failure') or v_t.session_ended_at is not null then
    return query select 'ended'::text, v_c.state, null::timestamptz;
    return;
  end if;
  if v_c.state is distinct from 'live' then
    return query select 'not_started'::text, v_c.state, null::timestamptz;
    return;
  end if;
  if v_now >= v_t.fixed_end_at then
    return query select 'not_early'::text, null::text, null::timestamptz;
    return;
  end if;
  if v_t.client_first_joined_at is not null then
    return query
      select a.outcome, a.problem, a.ended_at
      from public.consultation_complete_with_record(
        p_consultation_id, 'attorney', 'unilateral', p_reason_code, p_reason_note, v_now, 'early_by_agreement', true,
        v_caller.user_id, 'attorney', 'attorney_completed_early'
      ) as a;
    return;
  end if;
  -- Before the client's first join: recorded separately (SPEC:428); the session is over and staff decide (A-4).
  insert into public.consultation_end_records (
    consultation_id, ended_by, mode, reason_code, reason_note, before_first_join, paid_start_at, ended_at,
    used_seconds, remaining_seconds
  ) values (
    p_consultation_id, 'attorney', 'unilateral', p_reason_code, p_reason_note, true, v_t.paid_start_at,
    greatest(v_now, v_t.paid_start_at),
    floor(extract(epoch from (greatest(v_now, v_t.paid_start_at) - v_t.paid_start_at)))::integer,
    greatest(0, floor(extract(epoch from (v_t.fixed_end_at - v_now))))::integer
  );
  perform public.consultation_end_session(p_consultation_id, v_now, 'attorney_end');
  perform public.decision_audit(
    v_caller.user_id, 'attorney', 'consultation.ended_before_first_join', 'consultation', p_consultation_id,
    jsonb_build_object('state', 'live'),
    jsonb_build_object('session_ended_at', v_now, 'reason_code', p_reason_code, 'before_first_join', true),
    'attorney_ended_early', null, v_caller.jurisdiction_id
  );
  return query select 'session_ended'::text, null::text, v_now;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The client's End.
-- ---------------------------------------------------------------------------

create function public.consultation_client_end(p_consultation_id uuid, p_confirmed boolean)
returns table (outcome text, problem text, ended_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_caller record;
  v_now timestamptz;
  v_c public.consultations;
  v_t public.consultation_timings;
begin
  if public.rosuno_environment_status() <> 'ok' then
    return query select 'configuration_unavailable'::text, public.rosuno_environment_status(), null::timestamptz;
    return;
  end if;
  select x.* into v_caller from public.consultation_caller(p_consultation_id) as x;
  if v_caller.outcome is distinct from 'ok' or v_caller.role is distinct from 'client' then
    return query select 'not_found'::text, null::text, null::timestamptz;
    return;
  end if;
  if p_confirmed is not true then
    return query select 'confirmation_required'::text, null::text, null::timestamptz;
    return;
  end if;
  if not exists (select 1 from public.consultation_timings as t where t.consultation_id = p_consultation_id) then
    return query select 'not_applicable'::text, null::text, null::timestamptz;
    return;
  end if;
  perform public.scheduling_lock_attorney(v_caller.attorney_id);
  v_now := clock_timestamp();
  perform public.consultation_timing_advance(p_consultation_id, v_now, v_caller.user_id, 'client', 'command');
  perform public.request_expire_if_due(v_caller.consultation_request_id, false);
  select c.* into v_c from public.consultations as c where c.id = p_consultation_id for update;
  perform public.consultation_lock_booking(p_consultation_id);
  perform 1 from public.media_rooms as m where m.consultation_id = p_consultation_id for update;
  perform public.consultation_lock_live_payment(v_caller.consultation_request_id);
  select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id for update;
  if v_c.state in ('completed', 'cancelled', 'no_show', 'technical_failure') or v_t.session_ended_at is not null then
    return query select 'ended'::text, v_c.state, null::timestamptz;
    return;
  end if;
  if v_c.state is distinct from 'live' then
    return query select 'not_started'::text, v_c.state, null::timestamptz;
    return;
  end if;
  if v_now >= v_t.fixed_end_at then
    return query select 'not_early'::text, null::text, null::timestamptz;
    return;
  end if;
  return query
    select a.outcome, a.problem, a.ended_at
    from public.consultation_complete_with_record(
      p_consultation_id, 'client', 'unilateral', null, null, v_now, 'early_by_agreement', false,
      v_caller.user_id, 'client', 'client_completed_early'
    ) as a;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Ending by agreement (spec A-3: a proposal row, not a lifecycle state).
-- ---------------------------------------------------------------------------

create function public.consultation_propose_end(p_consultation_id uuid, p_reason_code text, p_reason_note text)
returns table (outcome text, proposal_id uuid)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_caller record;
  v_now timestamptz;
  v_c public.consultations;
  v_t public.consultation_timings;
  v_open uuid;
  v_id uuid;
begin
  select x.* into v_caller from public.consultation_caller(p_consultation_id) as x;
  if v_caller.outcome is distinct from 'ok' then
    return query select 'not_found'::text, null::uuid;
    return;
  end if;
  if (v_caller.role = 'attorney' and not public.consultation_end_reason_valid(p_reason_code, p_reason_note))
     or (v_caller.role = 'client' and (p_reason_code is not null or p_reason_note is not null)) then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  if not exists (select 1 from public.consultation_timings as t where t.consultation_id = p_consultation_id) then
    return query select 'not_live'::text, null::uuid;
    return;
  end if;
  perform public.scheduling_lock_attorney(v_caller.attorney_id);
  v_now := clock_timestamp();
  perform public.consultation_timing_advance(p_consultation_id, v_now, v_caller.user_id, v_caller.role, 'command');
  select c.* into v_c from public.consultations as c where c.id = p_consultation_id for update;
  select t.* into v_t from public.consultation_timings as t where t.consultation_id = p_consultation_id for update;
  if v_c.state is distinct from 'live' or v_t.session_ended_at is not null or v_now >= v_t.fixed_end_at then
    return query select 'not_live'::text, null::uuid;
    return;
  end if;
  select p.id into v_open
  from public.consultation_end_proposals as p
  where p.consultation_id = p_consultation_id and p.status = 'open'
  for update;
  if v_open is not null then
    return query select 'already_proposed'::text, v_open;
    return;
  end if;
  insert into public.consultation_end_proposals (
    consultation_id, proposed_by, reason_code, reason_note, proposed_at, status
  ) values (
    p_consultation_id, v_caller.role, p_reason_code, p_reason_note, v_now, 'open'
  )
  returning id into v_id;
  perform public.decision_audit(
    v_caller.user_id, v_caller.role, 'consultation.end_proposed', 'consultation', p_consultation_id,
    null, jsonb_build_object('proposal_id', v_id, 'proposed_by', v_caller.role, 'reason_code', p_reason_code),
    'end_proposed', null, v_caller.jurisdiction_id
  );
  return query select 'proposed'::text, v_id;
end;
$function$;

create function public.consultation_answer_end_proposal(p_proposal_id uuid, p_accept boolean)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_consultation uuid;
  v_caller record;
  v_now timestamptz;
  v_c public.consultations;
  v_t public.consultation_timings;
  v_p public.consultation_end_proposals;
  v_answer record;
begin
  if p_proposal_id is null or p_accept is null then
    return 'not_found';
  end if;
  select p.consultation_id into v_consultation from public.consultation_end_proposals as p where p.id = p_proposal_id;
  if v_consultation is null then
    return 'not_found';
  end if;
  select x.* into v_caller from public.consultation_caller(v_consultation) as x;
  if v_caller.outcome is distinct from 'ok' then
    return 'not_found';
  end if;
  if public.rosuno_environment_status() <> 'ok' then
    return 'configuration_unavailable';
  end if;
  perform public.scheduling_lock_attorney(v_caller.attorney_id);
  v_now := clock_timestamp();
  perform public.consultation_timing_advance(v_consultation, v_now, v_caller.user_id, v_caller.role, 'command');
  perform public.request_expire_if_due(v_caller.consultation_request_id, false);
  select c.* into v_c from public.consultations as c where c.id = v_consultation for update;
  perform public.consultation_lock_booking(v_consultation);
  perform 1 from public.media_rooms as m where m.consultation_id = v_consultation for update;
  perform public.consultation_lock_live_payment(v_caller.consultation_request_id);
  select t.* into v_t from public.consultation_timings as t where t.consultation_id = v_consultation for update;
  select p.* into v_p from public.consultation_end_proposals as p where p.id = p_proposal_id for update;
  if v_p.proposed_by = v_caller.role then
    return 'not_found';
  end if;
  if v_p.status <> 'open' then
    return v_p.status;
  end if;
  if v_c.state is distinct from 'live' or v_t.session_ended_at is not null or v_now >= v_t.fixed_end_at then
    perform public.consultation_lapse_proposals(v_consultation, v_now);
    return 'lapsed';
  end if;
  if not p_accept then
    update public.consultation_end_proposals as p set status = 'declined', decided_at = v_now where p.id = p_proposal_id;
    perform public.decision_audit(
      v_caller.user_id, v_caller.role, 'consultation.end_proposal_declined', 'consultation', v_consultation,
      null, jsonb_build_object('proposal_id', p_proposal_id), 'end_declined', null, v_caller.jurisdiction_id
    );
    return 'declined';
  end if;
  begin
    update public.consultation_end_proposals as p set status = 'accepted', decided_at = v_now where p.id = p_proposal_id;
    select a.* into v_answer
    from public.consultation_complete_with_record(
      v_consultation, 'both', 'agreed', v_p.reason_code, v_p.reason_note, v_now, 'early_by_agreement', true,
      v_caller.user_id, v_caller.role, 'agreed_completed_early'
    ) as a;
    if v_answer.outcome is distinct from 'completed' then
      raise exception 'the agreed end did not apply' using errcode = 'RS904';
    end if;
  exception
    when sqlstate 'RS904' then
      return coalesce(v_answer.outcome, 'conflict');
  end;
  return 'accepted';
end;
$function$;

create function public.consultation_withdraw_end_proposal(p_proposal_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_consultation uuid;
  v_caller record;
  v_now timestamptz;
  v_p public.consultation_end_proposals;
begin
  if p_proposal_id is null then
    return 'not_found';
  end if;
  select p.consultation_id into v_consultation from public.consultation_end_proposals as p where p.id = p_proposal_id;
  if v_consultation is null then
    return 'not_found';
  end if;
  select x.* into v_caller from public.consultation_caller(v_consultation) as x;
  if v_caller.outcome is distinct from 'ok' then
    return 'not_found';
  end if;
  perform public.scheduling_lock_attorney(v_caller.attorney_id);
  v_now := clock_timestamp();
  perform public.consultation_timing_advance(v_consultation, v_now, v_caller.user_id, v_caller.role, 'command');
  perform 1 from public.consultations as c where c.id = v_consultation for update;
  perform 1 from public.consultation_timings as t where t.consultation_id = v_consultation for update;
  select p.* into v_p from public.consultation_end_proposals as p where p.id = p_proposal_id for update;
  if v_p.proposed_by is distinct from v_caller.role then
    return 'not_found';
  end if;
  if v_p.status <> 'open' then
    return v_p.status;
  end if;
  update public.consultation_end_proposals as p set status = 'withdrawn', decided_at = v_now where p.id = p_proposal_id;
  perform public.decision_audit(
    v_caller.user_id, v_caller.role, 'consultation.end_proposal_withdrawn', 'consultation', v_consultation,
    null, jsonb_build_object('proposal_id', p_proposal_id), 'end_withdrawn', null, v_caller.jurisdiction_id
  );
  return 'withdrawn';
end;
$function$;

-- ---------------------------------------------------------------------------
-- The one-argument early end (latest 20261127020000): reason_required for the reference model.
-- ---------------------------------------------------------------------------

create or replace function public.consultation_end_early(p_consultation_id uuid)
returns table (outcome text, problem text, ended_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_environment text;
  v_profile public.attorney_profiles;
  v_request_id uuid;
  v_consultation public.consultations;
  v_room public.media_rooms;
  v_payment public.payment_transactions;
  v_jurisdiction uuid;
  v_nominal timestamptz;
begin
  if p_consultation_id is null then
    return query select 'invalid'::text, null::text, null::timestamptz;
    return;
  end if;
  v_environment := public.rosuno_environment_status();
  if v_environment <> 'ok' then
    return query select 'configuration_unavailable'::text, v_environment, null::timestamptz;
    return;
  end if;
  v_profile := public.lock_current_attorney_profile(false);
  if v_profile.id is null or v_profile.profile_state is distinct from 'approved' then
    return query select 'denied'::text, null::text, null::timestamptz;
    return;
  end if;
  select c.consultation_request_id into v_request_id
  from public.consultations as c
  where c.id = p_consultation_id
    and c.attorney_id = v_profile.id;
  if not found then
    return query select 'not_found'::text, null::text, null::timestamptz;
    return;
  end if;
  -- DEV-001 release 6 staging fixes (P2): a reference-model Consultation's early end carries a reason (the 3-argument
  -- form); nothing changes here.
  if exists (select 1 from public.consultation_timings as t where t.consultation_id = p_consultation_id) then
    return query select 'reason_required'::text, null::text, null::timestamptz;
    return;
  end if;
  perform public.scheduling_lock_attorney(v_profile.id);
  perform public.request_expire_if_due(v_request_id, false);
  select c.* into v_consultation from public.consultations as c where c.id = p_consultation_id for update;
  perform public.consultation_lock_booking(p_consultation_id);
  select m.* into v_room from public.media_rooms as m where m.consultation_id = p_consultation_id for update;
  v_payment := public.consultation_lock_live_payment(v_request_id);
  select f.jurisdiction_id into v_jurisdiction
  from public.consultation_requests as r
  join public.referrals as f on f.id = r.referral_id
  where r.id = v_request_id;
  if v_consultation.state in ('completed', 'cancelled', 'no_show', 'technical_failure') then
    return query select 'ended'::text, v_consultation.state, null::timestamptz;
    return;
  end if;
  if v_consultation.state is distinct from 'live' then
    return query select 'not_started'::text, v_consultation.state, null::timestamptz;
    return;
  end if;
  -- Early means before the nominal end; at or after it the attorney's declaration is the normal end (S9).
  v_nominal := public.consultation_nominal_end(p_consultation_id);
  if v_nominal is null or clock_timestamp() >= v_nominal then
    return query select 'not_early'::text, null::text, null::timestamptz;
    return;
  end if;
  return query
    select a.outcome, a.problem, a.ended_at
    from public.consultation_apply_completion(
      v_consultation, v_payment, 'early_by_agreement', v_profile.user_id, 'attorney', 'consultation.completed',
      'attorney_completed_early', v_jurisdiction, jsonb_build_object('nominal_end_at', v_nominal)
    ) as a;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The attorney's End (latest 20261220130000): the fixed-end completion at E for the reference model.
-- ---------------------------------------------------------------------------

create or replace function public.consultation_end(p_consultation_id uuid)
returns table (outcome text, problem text, ended_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_environment text;
  v_profile public.attorney_profiles;
  v_request_id uuid;
  v_request public.consultation_requests;
  v_consultation public.consultations;
  v_room public.media_rooms;
  v_payment public.payment_transactions;
  v_jurisdiction uuid;
  v_now timestamptz;
  v_flow jsonb;
  v_capture text;
  v_problem text;
  v_capture_answer text;
  v_exception uuid;
  v_nominal timestamptz;
  v_reference public.consultation_timings;
  v_target timestamptz;
  v_floor timestamptz;
begin
  if p_consultation_id is null then
    return query select 'invalid'::text, null::text, null::timestamptz;
    return;
  end if;
  v_environment := public.rosuno_environment_status();
  if v_environment <> 'ok' then
    return query select 'configuration_unavailable'::text, v_environment, null::timestamptz;
    return;
  end if;
  v_profile := public.lock_current_attorney_profile(false);
  if v_profile.id is null or v_profile.profile_state is distinct from 'approved' then
    return query select 'denied'::text, null::text, null::timestamptz;
    return;
  end if;
  select c.consultation_request_id into v_request_id
  from public.consultations as c
  where c.id = p_consultation_id
    and c.attorney_id = v_profile.id;
  if not found then
    return query select 'not_found'::text, null::text, null::timestamptz;
    return;
  end if;
  perform public.scheduling_lock_attorney(v_profile.id);
  perform public.request_expire_if_due(v_request_id, false);
  perform public.consultation_ready_if_due(p_consultation_id, false);
  -- DEV-001 release 6 staging fixes (P2): a reference-model Consultation is advanced first (the lock order: the
  -- attorney, then the Consultation, the room, the payment and the timing), up to now but never to its fixed end E,
  -- so the attorney's declaration at or after E is not preceded by the automatic completion. Before the paid start E
  -- is unknown: each step stops before the earliest E a later start could give (the last step's instant plus L).
  select r.* into v_reference from public.consultation_timings as r where r.consultation_id = p_consultation_id;
  if v_reference.consultation_id is not null then
    v_now := clock_timestamp();
    v_floor := coalesce(v_reference.scheduled_start_at, v_reference.accepted_at);
    loop
      v_target := least(
        v_now,
        coalesce(v_reference.fixed_end_at, v_floor + make_interval(secs => v_reference.duration_seconds))
          - interval '1 microsecond'
      );
      perform public.consultation_timing_advance(p_consultation_id, v_target, v_profile.user_id, 'attorney', 'command');
      select r.* into v_reference from public.consultation_timings as r where r.consultation_id = p_consultation_id;
      exit when v_target >= v_now
        or v_reference.opportunity_ended_at is not null
        or v_reference.session_ended_at is not null
        or v_target = v_reference.fixed_end_at - interval '1 microsecond';
      v_floor := v_target;
    end loop;
  end if;
  select c.* into v_consultation from public.consultations as c where c.id = p_consultation_id;
  select m.* into v_room from public.media_rooms as m where m.consultation_id = p_consultation_id for update;
  select pt.* into v_payment
  from public.payment_transactions as pt
  where pt.consultation_request_id = v_request_id
    and pt.state not in ('failed', 'cancelled', 'authorization_released')
  order by pt.created_at desc, pt.id desc
  limit 1
  for update;
  select r.* into v_request from public.consultation_requests as r where r.id = v_request_id;
  select f.jurisdiction_id into v_jurisdiction from public.referrals as f where f.id = v_request.referral_id;
  if v_consultation.state in ('completed', 'cancelled', 'no_show', 'technical_failure') then
    return query select 'ended'::text, v_consultation.state, null::timestamptz;
    return;
  end if;
  if v_consultation.state is distinct from 'live' then
    return query select 'not_started'::text, v_consultation.state, null::timestamptz;
    return;
  end if;
  -- DEV-001 release 6 staging fixes (reconciliation C-1): before the nominal end the end is early, recorded by
  -- consultation_end_early (the mirror of its not_early).
  v_nominal := public.consultation_nominal_end(p_consultation_id);
  if v_nominal is not null and clock_timestamp() < v_nominal then
    return query select 'early'::text, null::text, null::timestamptz;
    return;
  end if;
  -- DEV-001 release 6 staging fixes (P2): a reference-model Consultation at or after E (advanced above to just before
  -- E): the fixed-end completion at E, the capture allowed (the attorney declared it); without a first join the
  -- session is over (A-4).
  select r.* into v_reference from public.consultation_timings as r where r.consultation_id = p_consultation_id;
  if v_reference.consultation_id is not null then
    if v_reference.session_ended_at is not null then
      return query select 'ended'::text, 'live'::text, null::timestamptz;
      return;
    end if;
    if v_reference.client_first_joined_at is null then
      perform public.consultation_end_session(p_consultation_id, v_reference.fixed_end_at, 'fixed_end');
      return query select 'session_ended'::text, null::text, v_reference.fixed_end_at;
      return;
    end if;
    return query
      select a.outcome, a.problem, a.ended_at
      from public.consultation_complete_with_record(
        p_consultation_id, 'system', 'fixed_end', null, null, v_reference.fixed_end_at, 'normal', true,
        v_profile.user_id, 'attorney', 'attorney_completed'
      ) as a;
    return;
  end if;
  v_now := clock_timestamp();
  if v_payment.id is not null then
    select v.parameters into v_flow from public.policy_versions as v where v.id = v_payment.payment_flow_policy_version_id;
    if not public.payment_flow_parameters_valid(v_flow) then
      return query select 'configuration_unavailable'::text, 'payment_flow_policy_incomplete'::text, null::timestamptz;
      return;
    end if;
    v_capture := v_flow -> v_consultation.request_path ->> 'capture';
  end if;
  -- Ending is protective (it closes media access): it needs no timing configuration and, in a production-class
  -- database, the four-way gate only when the governing flow captures at completion (the end then requests a capture
  -- or surfaces why it cannot). MVP-001 S11 review correction R5: the gate covers every version the payment recorded
  -- (payment_capture_gate_problem, as D3), not only the payment_flow version: the earlier check is kept and widened,
  -- and its refusal is unchanged.
  if v_capture = 'at_consultation_completion' then
    v_problem := coalesce(
      public.media_production_problem(
        v_jurisdiction,
        jsonb_build_array(jsonb_build_object(
          'policy_type_code', 'payment_flow', 'policy_version_id', v_payment.payment_flow_policy_version_id,
          'regulatory_mode_id', v_payment.regulatory_mode_id
        )),
        v_now
      ),
      public.payment_capture_gate_problem(v_payment)
    );
    if v_problem is not null then
      return query select 'configuration_unavailable'::text, v_problem, null::timestamptz;
      return;
    end if;
  end if;
  begin
    update public.consultations as c
    set state = 'completed',
        ended_at = clock_timestamp(),
        outcome_code = 'normal'
    where c.id = p_consultation_id
    returning c.* into v_consultation;
    -- S11: the confirmed Booking is completed with the Consultation (DM section 2.7).
    perform public.consultation_complete_booking(p_consultation_id);
    if v_capture = 'at_consultation_completion' then
      if v_payment.state = 'authorized' then
        v_capture_answer := public.payment_request_capture(v_payment.id);
        if v_capture_answer is distinct from 'capture_requested' then
          raise exception 'the capture could not be requested' using errcode = 'RS901';
        end if;
      else
        -- The configured capture cannot be requested from this state: surfaced for human resolution, never absorbed.
        v_exception := public.payment_open_exception(
          'consultation', p_consultation_id, v_payment.id, 'capture_unavailable_at_completion', 'high',
          jsonb_build_object('payment_state', v_payment.state, 'capture_timing', v_capture, 'consultation_state', 'completed')
        );
      end if;
    end if;
    select pt.* into v_payment from public.payment_transactions as pt where pt.id = v_payment.id;
    perform public.decision_audit(
      v_profile.user_id, 'attorney', 'consultation.completed', 'consultation', p_consultation_id,
      jsonb_build_object('state', 'live'),
      jsonb_build_object(
        'state', 'completed',
        'ended_at', v_consultation.ended_at,
        'outcome_code', 'normal',
        'payment_transaction_id', v_payment.id,
        'payment_state', v_payment.state,
        'capture_timing', v_capture,
        'capture_requested', v_capture_answer is not null,
        'reconciliation_exception_id', v_exception,
        'media_room_id', v_room.id
      ),
      'attorney_completed',
      case when v_payment.id is null then null else jsonb_build_array(
        jsonb_build_object('policy_type_code', 'payment_flow', 'policy_version_id', v_payment.payment_flow_policy_version_id)
      ) end,
      v_jurisdiction
    );
  exception
    when sqlstate 'RS901' then
      return query select 'conflict'::text, null::text, null::timestamptz;
      return;
  end;
  return query select 'completed'::text, null::text, v_consultation.ended_at;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.consultation_end_reason_valid(text, text) from public, anon, authenticated, service_role;
revoke all on function public.consultation_end_early(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.consultation_client_end(uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.consultation_propose_end(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.consultation_answer_end_proposal(uuid, boolean)
  from public, anon, authenticated, service_role;
revoke all on function public.consultation_withdraw_end_proposal(uuid) from public, anon, authenticated, service_role;
grant execute on function public.consultation_end_early(uuid, text, text) to authenticated;
grant execute on function public.consultation_client_end(uuid, boolean) to authenticated;
grant execute on function public.consultation_propose_end(uuid, text, text) to authenticated;
grant execute on function public.consultation_answer_end_proposal(uuid, boolean) to authenticated;
grant execute on function public.consultation_withdraw_end_proposal(uuid) to authenticated;

comment on function public.consultation_end_reason_valid(text, text) is
  'DEV-001 release 6 staging fixes (P2, internal): an attorney''s end reason: answered, asked or technical with no note, or other with a note of 1..1000 characters.';
comment on function public.consultation_end_early(uuid, text, text) is
  'DEV-001 release 6 staging fixes (P2): the attorney ends a live reference-model Consultation before E with a required reason (completed/early_by_agreement once the client joined; otherwise the session is over, recorded before the first join). The note is never audited. Outcomes: completed, session_ended, invalid, not_found, denied, not_started, ended, not_early, legacy, configuration_unavailable, conflict.';
comment on function public.consultation_client_end(uuid, boolean) is
  'DEV-001 release 6 staging fixes (P2, spec A-2): the client ends a live reference-model Consultation before E with the confirmation (completed/early_by_agreement; End record client/unilateral; no capture: A-1). Outcomes: completed, confirmation_required, not_found, not_started, ended, not_early, not_applicable, configuration_unavailable, conflict.';
comment on function public.consultation_propose_end(uuid, text, text) is
  'DEV-001 release 6 staging fixes (P2, spec A-3): a participant proposes ending a live reference-model Consultation now (the attorney with a reason); one open proposal at a time. Outcomes: proposed, already_proposed, not_live, invalid, not_found.';
comment on function public.consultation_answer_end_proposal(uuid, boolean) is
  'DEV-001 release 6 staging fixes (P2, spec A-3): the other participant accepts (completed/early_by_agreement; End record both/agreed with the proposer''s reason) or declines an open end proposal. Outcomes: accepted, declined, withdrawn, lapsed, not_live, not_found, conflict, configuration_unavailable.';
comment on function public.consultation_withdraw_end_proposal(uuid) is
  'DEV-001 release 6 staging fixes (P2, spec A-3): the proposer withdraws their open end proposal. Outcomes: withdrawn, accepted, declined, lapsed, not_found.';
comment on function public.consultation_end_early(uuid) is
  'MVP-001 S11: the attorney declares the early completion by agreement of one of their own live Consultations before its nominal end (completed, completion reason early_by_agreement, PM row 21; payment as the normal end, no refund); the Media Room closes; audited. DEV-001 P2: a reference-model Consultation answers reason_required. Outcomes: completed, invalid, denied, not_found, not_started, ended, not_early, reason_required, configuration_unavailable, conflict.';
comment on function public.consultation_end(uuid) is
  'MVP-001 S9, replaced forward by S11 and DEV-001: the attorney declares normal completion of one of their own live Consultations (completed, completion reason normal, PM row 20) at or after its nominal end (before it: early); DEV-001 P2: a reference-model Consultation is completed at its fixed end E (End record system/fixed_end, the capture allowed), or its session ends when the client never joined (session_ended). Outcomes: completed, session_ended, early, invalid, denied, not_found, not_started, ended, configuration_unavailable, conflict.';
