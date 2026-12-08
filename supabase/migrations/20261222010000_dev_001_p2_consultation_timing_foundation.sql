-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes, phase P2 (consultation timing, joining and ending), step 1: the foundation. The reference timing model's
-- stored facts per Consultation, the presence spans, the End records and the end-by-agreement proposals, their integrity
-- guards, the five optional scheduling keys (approval and the typed read) and the internal readers of the reference
-- policy and of a party's presence. GMP v1.1 section 7.1, capability E, grant DEV-001; the owner's direction of
-- 2026-12-07 (PHASE-BRIEF; PHASES-ADDENDUM). No timing value is introduced: the five keys have no default and no seed,
-- and nothing reads the new relations until 20261222020000.
--
-- Anti-duplication (why each value has no existing home):
-- - consultation_timings: the deadlines of one Consultation frozen at their creating transition (the latest full start,
--   the Talk Now joining instants, the paid start, the fixed end, the first-join cutoff, the opportunity end, the
--   review flag). consultations holds only the DM section 2.4 lifecycle (state, started_at, ended_at, outcome_code);
--   bookings holds the booked slot; media_rooms the provider room; consultation_timing() derives a window from the
--   policy on every read and stores nothing. None can hold a frozen per-Consultation deadline without changing its
--   meaning or adding a lifecycle state.
-- - consultation_presence_spans: when each participant was connected to the waiting room or the room (the attendance
--   evidence of LOCKED MVP M11). session_participation_records are the provider's media evidence, written by the media
--   observer after the fact; instant_availability_intents and application_sessions record an attorney's Talk Now
--   switch and sign-in, not presence in one Consultation.
-- - consultation_end_records: who ended a Consultation, how (unilateral, agreed, fixed end), the attorney's reason and
--   the time used and remaining. consultations.outcome_code is the DM vocabulary (early_by_agreement for every early
--   end) and audit_events are append-only snapshots that must never hold the reason note (S11R R4 redaction).
-- - consultation_end_proposals: an open proposal to end by agreement while the Consultation stays live (spec A-3:
--   deliberately not a lifecycle state). No relation records a pending two-party decision about a Consultation.
--
-- Added relations (each: row level security on with no policy; no API role holds any privilege; read and written only
-- through the definer functions of 20261222020000 onward; every change audited by its command; no delete or truncate):
-- 1. public.consultation_timings (consultation_id primary key and foreign key): model 'reference_v1', the governing
--    scheduling version and its frozen values, the scheduled facts (S, the availability end, R), the Talk Now facts
--    (acceptance, ready-by, verification deadline, J0, G, AD, readiness, the wait), the shared facts (the +10
--    observation, the +5 report, P, the start kind, E, the first-join cutoff, the client's first join, the absence
--    record, the opportunity end, the recovery choice and refund review request, the session end, the review flag).
-- 2. public.consultation_presence_spans: one row per continuous connection of one party (first_seen_at, last_seen_at).
-- 3. public.consultation_end_records (consultation_id primary key): ended_by, mode, reason_code, reason_note (1..1000,
--    required iff other), before_first_join, paid_start_at, ended_at, used_seconds, remaining_seconds.
-- 4. public.consultation_end_proposals: proposed_by, reason_code, reason_note, proposed_at, status, decided_at; at most
--    one open proposal per Consultation.
--
-- Integrity (triggers, security definer, executable by no API role, applying to every role including the owner):
-- - timings: frozen and identity columns never change; every instant and fact is recorded once; latest_full_start_at
--   and ready_by_at may only decrease; the opportunity end and the paid start exclude each other; paid_start_at equals
--   consultations.started_at (deferred, checked at commit).
-- - spans: only last_seen_at moves, and only forward.
-- - end records: inserted once, immutable.
-- - proposals: only status and decided_at change, once, from open.
--
-- Replaced forward (create or replace; the same signatures, results, languages, volatilities, security modes,
-- search_paths, owners and privileges; each body copied from its latest definition with only the marked changes):
-- 5. public.policy_parameters_approvable (latest 20261221010000): the scheduling branch accepts the five optional keys
--    consultation_auto_start_seconds and consultation_first_join_cutoff_seconds (1..86400) and
--    consultation_absence_report_seconds, consultation_client_absence_evidence_seconds and
--    consultation_waiting_tolerance_seconds (0..86400), all five or none, with report <= auto start and evidence <=
--    cutoff.
-- 6. public.scheduling_model_policy (latest 20261221010000): a present malformed P2 key, a partial P2 group or a broken
--    ordering answers policy_incomplete (so every P4 reader refuses: policy_unavailable), as for the P4 keys.
-- 7. public.exception_family (latest 20261127080000): consultation_timing_review is an operations type;
--    refund_review_request and completion_payment_review stay financial (the default).
--
-- Added internal functions (security invoker, stable, executable by no API role):
-- 8. public.consultation_reference_policy(p_jurisdiction, p_as_of): the S9 timing values with the five keys and the
--    global bookability presence_window_seconds: 'reference' (all present and valid), 'legacy' (none of the five), or
--    the refusal (policy_incomplete for a partial or malformed set or no readable presence window).
-- 9. public.consultation_party_presence(p_consultation, p_party, p_as_of): confirmed (the latest span seen within the
--    frozen presence window), uncertain (within the window plus the waiting tolerance) or absent.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the earlier bodies; the new
-- relations hold records and are never dropped while any row exists.

-- ---------------------------------------------------------------------------
-- The relations.
-- ---------------------------------------------------------------------------

create table public.consultation_timings (
  consultation_id uuid primary key references public.consultations (id) on update restrict on delete restrict,
  request_path text not null,
  model text not null,
  scheduling_policy_version_id uuid not null references public.policy_versions (id) on update restrict on delete restrict,
  duration_seconds integer not null,
  join_window_seconds integer not null,
  room_closing_grace_seconds integer not null,
  presence_window_seconds integer not null,
  auto_start_seconds integer,
  absence_report_seconds integer,
  client_absence_evidence_seconds integer,
  first_join_cutoff_seconds integer,
  waiting_tolerance_seconds integer,
  scheduled_start_at timestamptz,
  availability_end_at timestamptz,
  latest_full_start_at timestamptz,
  accepted_at timestamptz,
  ready_by_at timestamptz,
  verification_deadline_at timestamptz,
  joinable_at timestamptz,
  grace_end_at timestamptz,
  arrival_deadline_at timestamptz,
  readiness_at timestamptz,
  wait_kind text,
  wait_until_at timestamptz,
  second_opportunity_end_at timestamptz,
  attorney_observation text,
  attorney_observed_at timestamptz,
  absence_reported_at timestamptz,
  absence_report_superseded boolean not null default false,
  paid_start_at timestamptz,
  start_kind text,
  fixed_end_at timestamptz,
  first_join_cutoff_at timestamptz,
  client_first_joined_at timestamptz,
  client_absence_recorded_at timestamptz,
  opportunity_ended_at timestamptz,
  opportunity_end_reason text,
  recovery_choice text,
  recovery_choice_at timestamptz,
  refund_review_requested_at timestamptz,
  -- The two review ids reference reconciliation_exceptions by id only, as every reader of that table does (no foreign
  -- key: its rows are never deleted, and its own no-truncate guard stays the refusal of a truncate).
  refund_review_exception_id uuid,
  session_ended_at timestamptz,
  session_end_reason text,
  review_flagged_at timestamptz,
  review_rule text,
  review_exception_id uuid,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint consultation_timings_request_path_check check (request_path in ('scheduled', 'instant')),
  constraint consultation_timings_model_check check (model = 'reference_v1'),
  constraint consultation_timings_duration_check check (duration_seconds between 60 and 86400),
  constraint consultation_timings_values_check check (
    join_window_seconds between 0 and 86400
    and room_closing_grace_seconds between 0 and 86400
    and presence_window_seconds between 1 and 86400
    and (auto_start_seconds is null or auto_start_seconds between 1 and 86400)
    and (absence_report_seconds is null or absence_report_seconds between 0 and 86400)
    and (client_absence_evidence_seconds is null or client_absence_evidence_seconds between 0 and 86400)
    and (first_join_cutoff_seconds is null or first_join_cutoff_seconds between 1 and 86400)
    and (waiting_tolerance_seconds is null or waiting_tolerance_seconds between 0 and 86400)
  ),
  constraint consultation_timings_keys_check check (
    num_nonnulls(
      auto_start_seconds, absence_report_seconds, client_absence_evidence_seconds, first_join_cutoff_seconds,
      waiting_tolerance_seconds
    ) in (0, 5)
    and (request_path = 'instant' or auto_start_seconds is not null)
  ),
  constraint consultation_timings_path_check check (
    (
      request_path = 'scheduled'
      and scheduled_start_at is not null
      and availability_end_at is not null
      and latest_full_start_at is not null
      and num_nonnulls(
        accepted_at, ready_by_at, verification_deadline_at, joinable_at, grace_end_at, arrival_deadline_at,
        readiness_at, wait_kind, wait_until_at, second_opportunity_end_at
      ) = 0
    )
    or (
      request_path = 'instant'
      and accepted_at is not null
      and verification_deadline_at is not null
      and num_nonnulls(scheduled_start_at, availability_end_at, latest_full_start_at, attorney_observation,
        absence_reported_at) = 0
    )
  ),
  constraint consultation_timings_enumerations_check check (
    (wait_kind is null or wait_kind in ('grace', 'second'))
    and (attorney_observation is null or attorney_observation in ('started', 'present_not_started', 'uncertain', 'absent'))
    and (start_kind is null or start_kind in (
      'on_time', 'auto_late', 'client_late_start', 'talk_now_readiness', 'talk_now_client_join', 'talk_now_wait_end'
    ))
    and (opportunity_end_reason is null or opportunity_end_reason in (
      'client_stopped_waiting', 'no_full_fit', 'attorney_ineligible', 'verification_timeout', 'ready_by_passed',
      'arrival_deadline'
    ))
    and (recovery_choice is null or recovery_choice in ('new_time', 'another_attorney', 'refund_review'))
    and (session_end_reason is null or session_end_reason in ('fixed_end', 'attorney_end'))
    and (review_rule is null or review_rule in ('start_not_made', 'talk_now_not_ready', 'first_join_missed'))
  ),
  constraint consultation_timings_pairs_check check (
    (wait_kind is null) = (wait_until_at is null)
    and (attorney_observation is null) = (attorney_observed_at is null)
    and (opportunity_ended_at is null) = (opportunity_end_reason is null)
    and (recovery_choice is null) = (recovery_choice_at is null)
    and (refund_review_requested_at is null) = (refund_review_exception_id is null)
    and (session_ended_at is null) = (session_end_reason is null)
    and (review_flagged_at is null) = (review_rule is null)
    and num_nonnulls(paid_start_at, start_kind, fixed_end_at, first_join_cutoff_at) in (0, 4)
    and num_nonnulls(joinable_at, grace_end_at, arrival_deadline_at) in (0, 3)
    and (second_opportunity_end_at is null or wait_kind = 'second')
    and (absence_report_superseded = false or absence_reported_at is not null)
    and not (paid_start_at is not null and opportunity_ended_at is not null)
    and (session_ended_at is null or paid_start_at is not null)
    and (client_first_joined_at is null or paid_start_at is not null)
    and (client_absence_recorded_at is null or paid_start_at is not null)
    and (refund_review_requested_at is null or recovery_choice is not null)
  ),
  constraint consultation_timings_order_check check (
    (fixed_end_at is null or fixed_end_at > paid_start_at)
    and (client_first_joined_at is null or client_first_joined_at >= paid_start_at)
    and (latest_full_start_at is null or latest_full_start_at >= scheduled_start_at)
    and (grace_end_at is null or (grace_end_at >= joinable_at and arrival_deadline_at >= joinable_at))
  )
);

alter table public.consultation_timings enable row level security;
revoke all on table public.consultation_timings from public, anon, authenticated, service_role;

create table public.consultation_presence_spans (
  id uuid primary key default gen_random_uuid(),
  consultation_id uuid not null references public.consultations (id) on update restrict on delete restrict,
  party text not null,
  first_seen_at timestamptz not null,
  last_seen_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint consultation_presence_spans_party_check check (party in ('client', 'attorney')),
  constraint consultation_presence_spans_order_check check (last_seen_at >= first_seen_at)
);

create index consultation_presence_spans_latest_idx
  on public.consultation_presence_spans (consultation_id, party, last_seen_at desc);

alter table public.consultation_presence_spans enable row level security;
revoke all on table public.consultation_presence_spans from public, anon, authenticated, service_role;

create table public.consultation_end_records (
  consultation_id uuid primary key references public.consultations (id) on update restrict on delete restrict,
  ended_by text not null,
  mode text not null,
  reason_code text,
  reason_note text,
  before_first_join boolean not null,
  paid_start_at timestamptz not null,
  ended_at timestamptz not null,
  used_seconds integer not null,
  remaining_seconds integer not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint consultation_end_records_ended_by_check check (ended_by in ('attorney', 'client', 'both', 'system')),
  constraint consultation_end_records_mode_check check (mode in ('unilateral', 'agreed', 'fixed_end')),
  constraint consultation_end_records_reason_check check (
    (reason_code is null or reason_code in ('answered', 'asked', 'technical', 'other'))
    and (reason_note is null or char_length(reason_note) between 1 and 1000)
    and ((reason_code = 'other') = (reason_note is not null))
    and (ended_by in ('attorney', 'both') or reason_code is null)
    and (ended_by <> 'attorney' or mode <> 'unilateral' or reason_code is not null)
    and ((mode = 'fixed_end') = (ended_by = 'system'))
    and ((mode = 'agreed') = (ended_by = 'both'))
  ),
  constraint consultation_end_records_time_check check (
    ended_at >= paid_start_at and used_seconds >= 0 and remaining_seconds >= 0
  )
);

alter table public.consultation_end_records enable row level security;
revoke all on table public.consultation_end_records from public, anon, authenticated, service_role;

create table public.consultation_end_proposals (
  id uuid primary key default gen_random_uuid(),
  consultation_id uuid not null references public.consultations (id) on update restrict on delete restrict,
  proposed_by text not null,
  reason_code text,
  reason_note text,
  proposed_at timestamptz not null,
  status text not null,
  decided_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  constraint consultation_end_proposals_proposed_by_check check (proposed_by in ('client', 'attorney')),
  constraint consultation_end_proposals_reason_check check (
    (reason_code is null or reason_code in ('answered', 'asked', 'technical', 'other'))
    and (reason_note is null or char_length(reason_note) between 1 and 1000)
    and ((reason_code = 'other') = (reason_note is not null))
    and ((proposed_by = 'attorney') = (reason_code is not null))
  ),
  constraint consultation_end_proposals_status_check check (
    status in ('open', 'accepted', 'declined', 'withdrawn', 'lapsed')
    and ((status = 'open') = (decided_at is null))
    and (decided_at is null or decided_at >= proposed_at)
  )
);

create unique index consultation_end_proposals_one_open_idx
  on public.consultation_end_proposals (consultation_id)
  where status = 'open';

alter table public.consultation_end_proposals enable row level security;
revoke all on table public.consultation_end_proposals from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Integrity guards.
-- ---------------------------------------------------------------------------

create function public.consultation_timing_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_old jsonb;
  v_new jsonb;
  v_key text;
begin
  if tg_op in ('DELETE', 'TRUNCATE') then
    raise exception 'consultation timings are never deleted' using errcode = '55000';
  end if;
  if tg_op = 'INSERT' then
    new.created_at := clock_timestamp();
    new.updated_at := new.created_at;
    return new;
  end if;
  v_old := to_jsonb(old);
  v_new := to_jsonb(new);
  -- Identity and frozen values never change.
  foreach v_key in array array[
    'consultation_id', 'request_path', 'model', 'scheduling_policy_version_id', 'duration_seconds',
    'join_window_seconds', 'room_closing_grace_seconds', 'presence_window_seconds', 'auto_start_seconds',
    'absence_report_seconds', 'client_absence_evidence_seconds', 'first_join_cutoff_seconds',
    'waiting_tolerance_seconds', 'scheduled_start_at', 'availability_end_at', 'accepted_at',
    'verification_deadline_at', 'created_at'
  ] loop
    if v_old -> v_key is distinct from v_new -> v_key then
      raise exception 'a consultation timing keeps its frozen value %', v_key using errcode = '55000';
    end if;
  end loop;
  -- Every recorded fact is recorded once.
  foreach v_key in array array[
    'joinable_at', 'grace_end_at', 'arrival_deadline_at', 'readiness_at', 'wait_kind', 'wait_until_at',
    'second_opportunity_end_at', 'attorney_observation', 'attorney_observed_at', 'absence_reported_at',
    'paid_start_at', 'start_kind', 'fixed_end_at', 'first_join_cutoff_at', 'client_first_joined_at',
    'client_absence_recorded_at', 'opportunity_ended_at', 'opportunity_end_reason', 'recovery_choice_at',
    'refund_review_requested_at', 'refund_review_exception_id', 'session_ended_at', 'session_end_reason',
    'review_flagged_at', 'review_rule', 'review_exception_id'
  ] loop
    if jsonb_typeof(v_old -> v_key) is distinct from 'null' and v_old -> v_key is distinct from v_new -> v_key then
      raise exception 'a consultation timing fact is recorded once: %', v_key using errcode = '55000';
    end if;
  end loop;
  -- The recovery choice is recorded once, except that a refund review may follow another choice once.
  if old.recovery_choice is not null and new.recovery_choice is distinct from old.recovery_choice
     and not (new.recovery_choice = 'refund_review' and old.recovery_choice <> 'refund_review') then
    raise exception 'a consultation timing fact is recorded once: recovery_choice' using errcode = '55000';
  end if;
  if old.absence_report_superseded and not new.absence_report_superseded then
    raise exception 'a superseded report stays superseded' using errcode = '55000';
  end if;
  -- The latest full start and the ready-by bound only decrease.
  if new.latest_full_start_at is distinct from old.latest_full_start_at
     and (new.latest_full_start_at is null or new.latest_full_start_at > old.latest_full_start_at) then
    raise exception 'the latest full start only decreases' using errcode = '55000';
  end if;
  if new.ready_by_at is distinct from old.ready_by_at
     and (old.ready_by_at is null or new.ready_by_at is null or new.ready_by_at > old.ready_by_at) then
    raise exception 'the ready-by bound only decreases' using errcode = '55000';
  end if;
  new.updated_at := clock_timestamp();
  return new;
end;
$function$;

create trigger consultation_timings_guard
before insert or update or delete on public.consultation_timings
for each row execute function public.consultation_timing_guard();

create trigger consultation_timings_no_truncate
before truncate on public.consultation_timings
for each statement execute function public.consultation_timing_guard();

-- The paid start is the Consultation's recorded start (checked at commit, after both rows are written).
create function public.consultation_timing_start_check()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_started timestamptz;
  v_paid timestamptz;
begin
  select t.paid_start_at into v_paid from public.consultation_timings as t where t.consultation_id = new.consultation_id;
  if v_paid is null then
    return null;
  end if;
  select c.started_at into v_started from public.consultations as c where c.id = new.consultation_id;
  if v_started is distinct from v_paid then
    raise exception 'the paid start is the consultation''s recorded start' using errcode = '23514';
  end if;
  return null;
end;
$function$;

create constraint trigger consultation_timings_start_check
after insert or update of paid_start_at on public.consultation_timings
deferrable initially deferred
for each row execute function public.consultation_timing_start_check();

create function public.consultation_presence_span_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $function$
begin
  if tg_op in ('DELETE', 'TRUNCATE') then
    raise exception 'presence spans are never deleted' using errcode = '55000';
  end if;
  if tg_op = 'INSERT' then
    new.created_at := clock_timestamp();
    return new;
  end if;
  if new.id is distinct from old.id
     or new.consultation_id is distinct from old.consultation_id
     or new.party is distinct from old.party
     or new.first_seen_at is distinct from old.first_seen_at
     or new.created_at is distinct from old.created_at
     or new.last_seen_at < old.last_seen_at then
    raise exception 'a presence span only extends forward' using errcode = '55000';
  end if;
  return new;
end;
$function$;

create trigger consultation_presence_spans_guard
before insert or update or delete on public.consultation_presence_spans
for each row execute function public.consultation_presence_span_guard();

create trigger consultation_presence_spans_no_truncate
before truncate on public.consultation_presence_spans
for each statement execute function public.consultation_presence_span_guard();

create function public.consultation_end_record_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $function$
begin
  if tg_op = 'INSERT' then
    new.created_at := clock_timestamp();
    return new;
  end if;
  raise exception 'an end record is immutable' using errcode = '55000';
end;
$function$;

create trigger consultation_end_records_guard
before insert or update or delete on public.consultation_end_records
for each row execute function public.consultation_end_record_guard();

create trigger consultation_end_records_no_truncate
before truncate on public.consultation_end_records
for each statement execute function public.consultation_end_record_guard();

create function public.consultation_end_proposal_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $function$
begin
  if tg_op in ('DELETE', 'TRUNCATE') then
    raise exception 'end proposals are never deleted' using errcode = '55000';
  end if;
  if tg_op = 'INSERT' then
    if new.status is distinct from 'open' then
      raise exception 'an end proposal is created open' using errcode = '23514';
    end if;
    new.created_at := clock_timestamp();
    return new;
  end if;
  if old.status <> 'open'
     or new.id is distinct from old.id
     or new.consultation_id is distinct from old.consultation_id
     or new.proposed_by is distinct from old.proposed_by
     or new.reason_code is distinct from old.reason_code
     or new.reason_note is distinct from old.reason_note
     or new.proposed_at is distinct from old.proposed_at
     or new.created_at is distinct from old.created_at then
    raise exception 'an end proposal changes only its status, once' using errcode = '55000';
  end if;
  return new;
end;
$function$;

create trigger consultation_end_proposals_guard
before insert or update or delete on public.consultation_end_proposals
for each row execute function public.consultation_end_proposal_guard();

create trigger consultation_end_proposals_no_truncate
before truncate on public.consultation_end_proposals
for each statement execute function public.consultation_end_proposal_guard();

-- ---------------------------------------------------------------------------
-- Approval validation (latest 20261221010000): the five P2 keys.
-- ---------------------------------------------------------------------------

create or replace function public.policy_parameters_approvable(
  p_policy_type_code text,
  p_jurisdiction_id uuid,
  p_parameters jsonb
)
returns boolean
language sql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select case p_policy_type_code
    when 'fee' then
      case
        when p_jurisdiction_id is null then public.pricing_platform_parameters_valid(p_parameters)
        else public.pricing_fee_parameters_valid(p_parameters)
      end
    when 'referral' then
      coalesce(
        jsonb_typeof(p_parameters) = 'object'
        and (
          not (p_parameters ? 'request_message_maximum_characters')
          or public.pricing_integer_within(p_parameters -> 'request_message_maximum_characters', 1, 20000)
        )
        and (
          not (p_parameters ? 'outcome_codes')
          or (
            jsonb_typeof(p_parameters -> 'outcome_codes') = 'array'
            and jsonb_array_length(p_parameters -> 'outcome_codes') between 1 and 100
            and not exists (
              select 1 from jsonb_array_elements(p_parameters -> 'outcome_codes') as c
              where jsonb_typeof(c) <> 'string' or (c #>> '{}') collate "C" !~ '^[a-z][a-z0-9_]{1,63}$'
            )
            and (select count(distinct c) from jsonb_array_elements_text(p_parameters -> 'outcome_codes') as c)
                = jsonb_array_length(p_parameters -> 'outcome_codes')
          )
        ),
        false)
    when 'payment_flow' then public.payment_flow_parameters_valid(p_parameters)
    when 'engagement' then public.engagement_parameters_valid(p_parameters)
    when 'scheduling' then
      coalesce(
        jsonb_typeof(p_parameters) is distinct from 'object'
        or (
          (
            not (p_parameters ? 'consultation_join_window_seconds')
            or public.pricing_integer_within(p_parameters -> 'consultation_join_window_seconds', 0, 86400)
          )
          and (
            not (p_parameters ? 'consultation_overrun_seconds')
            or public.pricing_integer_within(p_parameters -> 'consultation_overrun_seconds', 0, 86400)
          )
          and public.policy_optional_whole_within(p_parameters, 'hold_response_window_seconds', 1, 2592000)
          and public.policy_optional_whole_within(p_parameters, 'hold_pre_slot_interval_seconds', 0, 2592000)
          and public.policy_optional_whole_within(p_parameters, 'pending_hold_cap', 1, 10000)
          and public.policy_optional_whole_within(p_parameters, 'minimum_notice_seconds', 0, 31536000)
          and public.policy_optional_whole_within(
            p_parameters, 'instant_request_response_window_seconds', 1, 2592000)
          and public.policy_optional_whole_within(
            p_parameters, 'scheduled_request_response_window_seconds', 1, 2592000)
          -- DEV-001 release 6 staging fixes (reconciliation corrections): the optional reservation, minimum response
          -- time and booking horizon keys.
          and public.policy_optional_whole_within(
            p_parameters, 'scheduled_payment_reservation_seconds', 1, 2592000)
          and public.policy_optional_whole_within(
            p_parameters, 'instant_payment_reservation_seconds', 1, 2592000)
          and public.policy_optional_whole_within(
            p_parameters, 'scheduled_minimum_response_seconds', 1, 2592000)
          and public.policy_optional_whole_within(p_parameters, 'booking_horizon_days', 1, 56)
          -- DEV-001 release 6 staging fixes (P4, the scheduling model): buffers, grid, capture verification, the
          -- response hours and the Model S values, and the attorneys' option sets, each optional.
          and public.policy_optional_whole_within(p_parameters, 'preparation_buffer_seconds', 0, 3600)
          and public.policy_optional_whole_within(p_parameters, 'recovery_buffer_seconds', 0, 3600)
          and (
            not (p_parameters ? 'start_grid_minutes')
            or (
              public.pricing_integer_within(p_parameters -> 'start_grid_minutes', 15, 60)
              and (p_parameters -> 'start_grid_minutes') in ('15'::jsonb, '30'::jsonb, '60'::jsonb)
            )
          )
          and public.policy_optional_whole_within(p_parameters, 'capture_verification_seconds', 60, 3600)
          and (
            not (p_parameters ? 'scheduled_response_hours')
            or public.scheduling_response_hours_valid(p_parameters -> 'scheduled_response_hours')
          )
          and public.policy_optional_whole_within(p_parameters, 'model_s_target_share_percent', 1, 100)
          and public.policy_optional_whole_within(p_parameters, 'model_s_overnight_floor_seconds', 0, 86400)
          and public.policy_optional_whole_within(p_parameters, 'model_s_overnight_working_cap_seconds', 60, 86400)
          and (
            not (p_parameters ? 'attorney_preparation_buffer_options_seconds')
            or public.policy_whole_number_set_valid(
              p_parameters -> 'attorney_preparation_buffer_options_seconds', 0, 3600, 10)
          )
          and (
            not (p_parameters ? 'attorney_recovery_buffer_options_seconds')
            or public.policy_whole_number_set_valid(
              p_parameters -> 'attorney_recovery_buffer_options_seconds', 0, 3600, 10)
          )
          and (
            not (p_parameters ? 'attorney_minimum_notice_options_seconds')
            or public.policy_whole_number_set_valid(
              p_parameters -> 'attorney_minimum_notice_options_seconds', 0, 31536000, 10)
          )
          -- Cross-field (hard): the time kept before a held time is never longer than the minimum notice (compared
          -- as JSON numbers when both are numbers; any other value is refused by its own check above).
          and (
            jsonb_typeof(p_parameters -> 'hold_pre_slot_interval_seconds') is distinct from 'number'
            or jsonb_typeof(p_parameters -> 'minimum_notice_seconds') is distinct from 'number'
            or (p_parameters -> 'hold_pre_slot_interval_seconds') <= (p_parameters -> 'minimum_notice_seconds')
          )
          -- DEV-001 release 6 staging fixes (P2, the consultation timing): the five reference keys, each optional,
          -- all five or none, the +5 report no later than the automatic start and the absence evidence no later than
          -- the first-join cutoff (compared as JSON numbers once each is valid).
          and public.policy_optional_whole_within(p_parameters, 'consultation_auto_start_seconds', 1, 86400)
          and public.policy_optional_whole_within(p_parameters, 'consultation_absence_report_seconds', 0, 86400)
          and public.policy_optional_whole_within(
            p_parameters, 'consultation_client_absence_evidence_seconds', 0, 86400)
          and public.policy_optional_whole_within(p_parameters, 'consultation_first_join_cutoff_seconds', 1, 86400)
          and public.policy_optional_whole_within(p_parameters, 'consultation_waiting_tolerance_seconds', 0, 86400)
          and (
            (
              p_parameters ? 'consultation_auto_start_seconds'
              and p_parameters ? 'consultation_absence_report_seconds'
              and p_parameters ? 'consultation_client_absence_evidence_seconds'
              and p_parameters ? 'consultation_first_join_cutoff_seconds'
              and p_parameters ? 'consultation_waiting_tolerance_seconds'
            )
            or not (
              p_parameters ? 'consultation_auto_start_seconds'
              or p_parameters ? 'consultation_absence_report_seconds'
              or p_parameters ? 'consultation_client_absence_evidence_seconds'
              or p_parameters ? 'consultation_first_join_cutoff_seconds'
              or p_parameters ? 'consultation_waiting_tolerance_seconds'
            )
          )
          and (
            jsonb_typeof(p_parameters -> 'consultation_absence_report_seconds') is distinct from 'number'
            or jsonb_typeof(p_parameters -> 'consultation_auto_start_seconds') is distinct from 'number'
            or (p_parameters -> 'consultation_absence_report_seconds')
               <= (p_parameters -> 'consultation_auto_start_seconds')
          )
          and (
            jsonb_typeof(p_parameters -> 'consultation_client_absence_evidence_seconds') is distinct from 'number'
            or jsonb_typeof(p_parameters -> 'consultation_first_join_cutoff_seconds') is distinct from 'number'
            or (p_parameters -> 'consultation_client_absence_evidence_seconds')
               <= (p_parameters -> 'consultation_first_join_cutoff_seconds')
          )
          -- Cross-field (hard): the Model S group is all or nothing.
          and (
            (
              p_parameters ? 'scheduled_response_hours'
              and p_parameters ? 'model_s_target_share_percent'
              and p_parameters ? 'model_s_overnight_floor_seconds'
              and p_parameters ? 'model_s_overnight_working_cap_seconds'
              and p_parameters ? 'scheduled_minimum_response_seconds'
            )
            or not (
              p_parameters ? 'scheduled_response_hours'
              or p_parameters ? 'model_s_target_share_percent'
              or p_parameters ? 'model_s_overnight_floor_seconds'
              or p_parameters ? 'model_s_overnight_working_cap_seconds'
            )
          )
        ),
        false)
    when 'notification' then
      coalesce(
        jsonb_typeof(p_parameters) is distinct from 'object'
        or (
          public.notification_parameters_valid(p_parameters)
          -- DEV-001 release 6 staging fixes (P4): the optional reminder offsets.
          and (
            not (p_parameters ? 'consultation_reminder_offsets_seconds')
            or public.policy_whole_number_set_valid(
              p_parameters -> 'consultation_reminder_offsets_seconds', 60, 604800, 4)
          )
        ),
        false)
    when 'eligibility' then coalesce(public.eligibility_parameters_valid(p_parameters), false)
    when 'bookability' then
      coalesce(
        jsonb_typeof(p_parameters) = 'object'
        and public.pricing_integer_within(p_parameters -> 'presence_window_seconds', 1, 86400),
        false)
    when 'complaint' then coalesce(public.complaint_parameters_valid(p_parameters), false)
    when 'practice_area_request' then coalesce(public.practice_area_request_parameters_valid(p_parameters), false)
    when 'profile_photo' then coalesce(public.profile_photo_parameters_valid(p_parameters), false)
    else true
  end;
$function$;

-- ---------------------------------------------------------------------------
-- The scheduling model's policy (latest 20261221010000): a malformed P2 key fails the read closed.
-- ---------------------------------------------------------------------------

create or replace function public.scheduling_model_policy(p_jurisdiction uuid, p_at timestamptz)
returns table (
  outcome text,
  policy_version_id uuid,
  prep_s integer,
  rec_s integer,
  grid_min integer,
  verification_s integer,
  response_hours jsonb,
  share_pct integer,
  overnight_floor_s integer,
  overnight_cap_s integer,
  prep_options integer[],
  rec_options integer[],
  notice_options integer[],
  pre_slot_s integer,
  notice_s integer,
  minimum_response_s integer,
  scheduled_ceiling_s integer,
  instant_window_s integer,
  scheduled_reservation_s integer,
  instant_reservation_s integer,
  horizon_days integer,
  join_window_s integer,
  grace_s integer,
  model_s_enabled boolean,
  fit_enabled boolean
)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_outcome text;
  v_id uuid;
  v_parameters jsonb;
  v_raw jsonb;
  v_bad boolean := false;
  v_prep integer;
  v_rec integer;
  v_grid integer;
  v_verification integer;
  v_hours jsonb;
  v_share integer;
  v_floor integer;
  v_cap integer;
  v_prep_options integer[];
  v_rec_options integer[];
  v_notice_options integer[];
  v_minimum integer;
  v_group integer;
begin
  if p_jurisdiction is null or p_at is null then
    return query select 'invalid'::text, null::uuid, null::integer, null::integer, null::integer, null::integer,
      null::jsonb, null::integer, null::integer, null::integer, null::integer[], null::integer[], null::integer[],
      null::integer, null::integer, null::integer, null::integer, null::integer, null::integer, null::integer,
      null::integer, null::integer, null::integer, false, false;
    return;
  end if;
  select p.outcome, p.policy_version_id, p.parameters
  into v_outcome, v_id, v_parameters
  from public.scheduling_policy('scheduling', p_jurisdiction, p_at) as p;
  if v_outcome is distinct from 'selected' then
    return query select coalesce(v_outcome, 'no_applicable_policy'), v_id, null::integer, null::integer,
      null::integer, null::integer, null::jsonb, null::integer, null::integer, null::integer, null::integer[],
      null::integer[], null::integer[], null::integer, null::integer, null::integer, null::integer, null::integer,
      null::integer, null::integer, null::integer, null::integer, null::integer, false, false;
    return;
  end if;
  select v.parameters into v_raw from public.policy_versions as v where v.id = v_id;
  -- Each optional key: unset (absent) reads null; present and malformed fails the whole read closed.
  if v_raw ? 'preparation_buffer_seconds' then
    if public.pricing_integer_within(v_raw -> 'preparation_buffer_seconds', 0, 3600) then
      v_prep := (v_raw ->> 'preparation_buffer_seconds')::numeric::integer;
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'recovery_buffer_seconds' then
    if public.pricing_integer_within(v_raw -> 'recovery_buffer_seconds', 0, 3600) then
      v_rec := (v_raw ->> 'recovery_buffer_seconds')::numeric::integer;
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'start_grid_minutes' then
    if public.pricing_integer_within(v_raw -> 'start_grid_minutes', 15, 60)
       and (v_raw -> 'start_grid_minutes') in ('15'::jsonb, '30'::jsonb, '60'::jsonb) then
      v_grid := (v_raw ->> 'start_grid_minutes')::numeric::integer;
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'capture_verification_seconds' then
    if public.pricing_integer_within(v_raw -> 'capture_verification_seconds', 60, 3600) then
      v_verification := (v_raw ->> 'capture_verification_seconds')::numeric::integer;
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'scheduled_response_hours' then
    if public.scheduling_response_hours_valid(v_raw -> 'scheduled_response_hours') then
      v_hours := v_raw -> 'scheduled_response_hours';
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'model_s_target_share_percent' then
    if public.pricing_integer_within(v_raw -> 'model_s_target_share_percent', 1, 100) then
      v_share := (v_raw ->> 'model_s_target_share_percent')::numeric::integer;
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'model_s_overnight_floor_seconds' then
    if public.pricing_integer_within(v_raw -> 'model_s_overnight_floor_seconds', 0, 86400) then
      v_floor := (v_raw ->> 'model_s_overnight_floor_seconds')::numeric::integer;
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'model_s_overnight_working_cap_seconds' then
    if public.pricing_integer_within(v_raw -> 'model_s_overnight_working_cap_seconds', 60, 86400) then
      v_cap := (v_raw ->> 'model_s_overnight_working_cap_seconds')::numeric::integer;
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'attorney_preparation_buffer_options_seconds' then
    if public.policy_whole_number_set_valid(v_raw -> 'attorney_preparation_buffer_options_seconds', 0, 3600, 10) then
      select array_agg((e #>> '{}')::numeric::integer order by (e #>> '{}')::numeric) into v_prep_options
      from jsonb_array_elements(v_raw -> 'attorney_preparation_buffer_options_seconds') as e;
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'attorney_recovery_buffer_options_seconds' then
    if public.policy_whole_number_set_valid(v_raw -> 'attorney_recovery_buffer_options_seconds', 0, 3600, 10) then
      select array_agg((e #>> '{}')::numeric::integer order by (e #>> '{}')::numeric) into v_rec_options
      from jsonb_array_elements(v_raw -> 'attorney_recovery_buffer_options_seconds') as e;
    else
      v_bad := true;
    end if;
  end if;
  if v_raw ? 'attorney_minimum_notice_options_seconds' then
    if public.policy_whole_number_set_valid(v_raw -> 'attorney_minimum_notice_options_seconds', 0, 31536000, 10) then
      select array_agg((e #>> '{}')::numeric::integer order by (e #>> '{}')::numeric) into v_notice_options
      from jsonb_array_elements(v_raw -> 'attorney_minimum_notice_options_seconds') as e;
    else
      v_bad := true;
    end if;
  end if;
  -- The Model S group is all or nothing: response hours, the three model_s_* keys and the CS minimum response time.
  v_minimum := public.scheduling_optional_parameter(p_jurisdiction, 'scheduled_minimum_response_seconds', p_at)::integer;
  v_group := (case when v_raw ? 'scheduled_response_hours' then 1 else 0 end)
    + (case when v_raw ? 'model_s_target_share_percent' then 1 else 0 end)
    + (case when v_raw ? 'model_s_overnight_floor_seconds' then 1 else 0 end)
    + (case when v_raw ? 'model_s_overnight_working_cap_seconds' then 1 else 0 end);
  if v_group > 0 and (v_group < 4 or v_minimum is null) then
    v_bad := true;
  end if;
  -- DEV-001 release 6 staging fixes (P2): the five consultation timing keys are all or none, each valid, ordered.
  if public.consultation_reference_keys_problem(v_raw) then
    v_bad := true;
  end if;
  if v_bad then
    return query select 'policy_incomplete'::text, v_id, null::integer, null::integer, null::integer, null::integer,
      null::jsonb, null::integer, null::integer, null::integer, null::integer[], null::integer[], null::integer[],
      null::integer, null::integer, null::integer, null::integer, null::integer, null::integer, null::integer,
      null::integer, null::integer, null::integer, false, false;
    return;
  end if;
  return query select
    'selected'::text,
    v_id,
    v_prep,
    v_rec,
    v_grid,
    v_verification,
    v_hours,
    v_share,
    v_floor,
    v_cap,
    v_prep_options,
    v_rec_options,
    v_notice_options,
    (v_parameters ->> 'hold_pre_slot_interval_seconds')::integer,
    (v_parameters ->> 'minimum_notice_seconds')::integer,
    v_minimum,
    (
      select w.window_seconds
      from public.request_response_window(p_jurisdiction, 'scheduled', p_at) as w
      where w.outcome = 'selected'
    ),
    (
      select w.window_seconds
      from public.request_response_window(p_jurisdiction, 'instant', p_at) as w
      where w.outcome = 'selected'
    ),
    public.scheduling_optional_parameter(p_jurisdiction, 'scheduled_payment_reservation_seconds', p_at)::integer,
    public.scheduling_optional_parameter(p_jurisdiction, 'instant_payment_reservation_seconds', p_at)::integer,
    public.scheduling_optional_parameter(p_jurisdiction, 'booking_horizon_days', p_at)::integer,
    case
      when public.pricing_integer_within(v_raw -> 'consultation_join_window_seconds', 0, 86400)
        then (v_raw ->> 'consultation_join_window_seconds')::numeric::integer
    end,
    case
      when public.pricing_integer_within(v_raw -> 'consultation_overrun_seconds', 0, 86400)
        then (v_raw ->> 'consultation_overrun_seconds')::numeric::integer
    end,
    v_group = 4,
    v_prep is not null or v_rec is not null or v_verification is not null;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The family of an exception type (latest 20261127080000): the consultation timing review.
-- ---------------------------------------------------------------------------

create or replace function public.exception_family(p_exception_type text)
returns text
language sql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select case
    when p_exception_type in (
      'eligibility_change_review', 'jurisdiction_change_review', 'rejoin_review', 'client_account_review'
    ) then 'compliance'
    when p_exception_type in (
      'media_session_mismatch', 'media_activity_outside_consultation', 'media_unrecognized_participant',
      'media_room_missing', 'media_unknown_room', 'notification_delivery_failed',
      -- DEV-001 release 6 staging fixes (P2): the automatic consultation timing review (refund_review_request and
      -- completion_payment_review are financial, the default).
      'consultation_timing_review'
    ) then 'operations'
    else 'financial'
  end;
$function$;

-- ---------------------------------------------------------------------------
-- The reference policy and a party's presence (internal).
-- ---------------------------------------------------------------------------

-- True when the five P2 keys are present in part, or present and malformed, or out of order (the approval rules).
create function public.consultation_reference_keys_problem(p_raw jsonb)
returns boolean
language sql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select case
    when jsonb_typeof(p_raw) is distinct from 'object' then false
    when not (
      p_raw ? 'consultation_auto_start_seconds'
      or p_raw ? 'consultation_absence_report_seconds'
      or p_raw ? 'consultation_client_absence_evidence_seconds'
      or p_raw ? 'consultation_first_join_cutoff_seconds'
      or p_raw ? 'consultation_waiting_tolerance_seconds'
    ) then false
    else not coalesce(
      public.pricing_integer_within(p_raw -> 'consultation_auto_start_seconds', 1, 86400)
      and public.pricing_integer_within(p_raw -> 'consultation_absence_report_seconds', 0, 86400)
      and public.pricing_integer_within(p_raw -> 'consultation_client_absence_evidence_seconds', 0, 86400)
      and public.pricing_integer_within(p_raw -> 'consultation_first_join_cutoff_seconds', 1, 86400)
      and public.pricing_integer_within(p_raw -> 'consultation_waiting_tolerance_seconds', 0, 86400)
      and (p_raw ->> 'consultation_absence_report_seconds')::numeric
          <= (p_raw ->> 'consultation_auto_start_seconds')::numeric
      and (p_raw ->> 'consultation_client_absence_evidence_seconds')::numeric
          <= (p_raw ->> 'consultation_first_join_cutoff_seconds')::numeric,
      false)
  end;
$function$;

create function public.consultation_reference_policy(p_jurisdiction uuid, p_as_of timestamptz)
returns table (
  outcome text,
  policy_version_id uuid,
  join_window_seconds integer,
  overrun_seconds integer,
  auto_start_seconds integer,
  absence_report_seconds integer,
  client_absence_evidence_seconds integer,
  first_join_cutoff_seconds integer,
  waiting_tolerance_seconds integer,
  presence_window_seconds integer
)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_timing record;
  v_raw jsonb;
  v_presence record;
begin
  select p.* into v_timing from public.consultation_timing_policy(p_jurisdiction, p_as_of) as p;
  if v_timing.outcome is distinct from 'selected' then
    return query select coalesce(v_timing.outcome, 'no_applicable_policy'), v_timing.policy_version_id,
      null::integer, null::integer, null::integer, null::integer, null::integer, null::integer, null::integer,
      null::integer;
    return;
  end if;
  select v.parameters into v_raw from public.policy_versions as v where v.id = v_timing.policy_version_id;
  if not (
    v_raw ? 'consultation_auto_start_seconds'
    or v_raw ? 'consultation_absence_report_seconds'
    or v_raw ? 'consultation_client_absence_evidence_seconds'
    or v_raw ? 'consultation_first_join_cutoff_seconds'
    or v_raw ? 'consultation_waiting_tolerance_seconds'
  ) then
    return query select 'legacy'::text, v_timing.policy_version_id, v_timing.join_window_seconds,
      v_timing.overrun_seconds, null::integer, null::integer, null::integer, null::integer, null::integer,
      null::integer;
    return;
  end if;
  select p.outcome, p.parameters into v_presence from public.scheduling_policy('bookability', null, p_as_of) as p;
  if public.consultation_reference_keys_problem(v_raw)
     or v_presence.outcome is distinct from 'selected'
     or not coalesce(public.pricing_integer_within(v_presence.parameters -> 'presence_window_seconds', 1, 86400), false)
  then
    return query select 'policy_incomplete'::text, v_timing.policy_version_id, null::integer, null::integer,
      null::integer, null::integer, null::integer, null::integer, null::integer, null::integer;
    return;
  end if;
  return query select
    'reference'::text,
    v_timing.policy_version_id,
    v_timing.join_window_seconds,
    v_timing.overrun_seconds,
    (v_raw ->> 'consultation_auto_start_seconds')::numeric::integer,
    (v_raw ->> 'consultation_absence_report_seconds')::numeric::integer,
    (v_raw ->> 'consultation_client_absence_evidence_seconds')::numeric::integer,
    (v_raw ->> 'consultation_first_join_cutoff_seconds')::numeric::integer,
    (v_raw ->> 'consultation_waiting_tolerance_seconds')::numeric::integer,
    (v_presence.parameters ->> 'presence_window_seconds')::numeric::integer;
end;
$function$;

-- A party's presence at an instant: the latest span begun by then.
create function public.consultation_party_presence(p_consultation uuid, p_party text, p_as_of timestamptz)
returns text
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select coalesce((
    select case
      when s.last_seen_at >= p_as_of - make_interval(secs => t.presence_window_seconds) then 'confirmed'
      when s.last_seen_at > p_as_of
        - make_interval(secs => t.presence_window_seconds + coalesce(t.waiting_tolerance_seconds, 0)) then 'uncertain'
      else 'absent'
    end
    from public.consultation_timings as t
    join public.consultation_presence_spans as s on s.consultation_id = t.consultation_id
    where t.consultation_id = p_consultation
      and s.party = p_party
      and s.first_seen_at <= p_as_of
    order by s.first_seen_at desc, s.id desc
    limit 1
  ), 'absent');
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.consultation_timing_guard() from public, anon, authenticated, service_role;
revoke all on function public.consultation_timing_start_check() from public, anon, authenticated, service_role;
revoke all on function public.consultation_presence_span_guard() from public, anon, authenticated, service_role;
revoke all on function public.consultation_end_record_guard() from public, anon, authenticated, service_role;
revoke all on function public.consultation_end_proposal_guard() from public, anon, authenticated, service_role;
revoke all on function public.consultation_reference_keys_problem(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.consultation_reference_policy(uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.consultation_party_presence(uuid, text, timestamptz)
  from public, anon, authenticated, service_role;

comment on table public.consultation_timings is
  'DEV-001 release 6 staging fixes (P2): the reference timing model''s facts of one Consultation, frozen at their creating transition; no row means the legacy S9 model. Owner-only; written by the P2 definer functions.';
comment on table public.consultation_presence_spans is
  'DEV-001 release 6 staging fixes (P2): one continuous connection of one participant to a reference-model Consultation (the attendance evidence). Staff-only reads.';
comment on table public.consultation_end_records is
  'DEV-001 release 6 staging fixes (P2): who ended a reference-model Consultation, how, the attorney''s reason and the time used and remaining. The reason note is never in an audit snapshot or a participant read.';
comment on table public.consultation_end_proposals is
  'DEV-001 release 6 staging fixes (P2, spec A-3): a proposal to end a live Consultation by agreement; not a lifecycle state.';
comment on function public.consultation_timing_guard() is
  'DEV-001 release 6 staging fixes (P2, internal): consultation_timings integrity: frozen values, facts recorded once, the latest full start and ready-by only decrease, no delete or truncate.';
comment on function public.consultation_timing_start_check() is
  'DEV-001 release 6 staging fixes (P2, internal, deferred): the paid start equals consultations.started_at.';
comment on function public.consultation_presence_span_guard() is
  'DEV-001 release 6 staging fixes (P2, internal): a presence span only extends its last_seen_at forward; no delete or truncate.';
comment on function public.consultation_end_record_guard() is
  'DEV-001 release 6 staging fixes (P2, internal): an end record is inserted once and immutable.';
comment on function public.consultation_end_proposal_guard() is
  'DEV-001 release 6 staging fixes (P2, internal): an end proposal is created open and changes only its status and decision time, once.';
comment on function public.consultation_reference_keys_problem(jsonb) is
  'DEV-001 release 6 staging fixes (P2, internal): true when the five consultation timing keys are present in part, malformed or out of order.';
comment on function public.consultation_reference_policy(uuid, timestamptz) is
  'DEV-001 release 6 staging fixes (P2, internal): the S9 timing values with the five reference keys and the global presence window: reference, legacy (none of the five) or the refusal (policy_incomplete).';
comment on function public.consultation_party_presence(uuid, text, timestamptz) is
  'DEV-001 release 6 staging fixes (P2, internal): confirmed, uncertain or absent for one participant at an instant, from the latest presence span begun by then and the frozen presence window and waiting tolerance.';
comment on function public.policy_parameters_approvable(text, uuid, jsonb) is
  'MVP-001 S6 (PS-A3 section 3.4) and later: a version''s parameters match its policy type''s schema before approval; DEV-001 release 6 staging fixes: the scheduling branch also accepts the optional reservation, minimum response, booking horizon, (P4) buffer, grid, capture verification, response hours, Model S and attorney option-set keys and (P2) the five consultation timing keys (all or none; report <= auto start; evidence <= cutoff), with pre_slot no longer than the minimum notice and the Model S group all or nothing; the notification branch the reminder offsets.';
comment on function public.scheduling_model_policy(uuid, timestamptz) is
  'DEV-001 release 6 staging fixes (P4, internal): the jurisdiction''s selected scheduling version, typed: every optional P4 key (null when unset; a present malformed key, a partial Model S group or (P2) a partial, malformed or out-of-order consultation timing key set answers policy_incomplete) and the existing values the scheduling model reads, with model_s_enabled and fit_enabled.';
comment on function public.exception_family(text) is
  'MVP-001 S11 (internal): the review family of an exception type: compliance (eligibility_change_review, jurisdiction_change_review, rejoin_review, client_account_review), operations (the S9 media types, notification_delivery_failed and (DEV-001 P2) consultation_timing_review) or financial (every other type, refund_review_request and completion_payment_review and an unknown one included). Executable by no API role.';
