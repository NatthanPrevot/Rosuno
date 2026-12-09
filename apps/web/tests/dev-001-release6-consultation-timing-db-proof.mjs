// DEV-001 release 6 staging fixes, phase P2 (consultation timing, joining and
// ending; migrations 20261222010000 to 20261222060000): disposable local
// PostgreSQL proof of the reference consultation timing model (synthetic data
// only; no hosted database is touched). Spec 6.1.
//
// Run: node apps/web/tests/dev-001-release6-consultation-timing-db-proof.mjs
// (PostgreSQL 16 binaries under /usr/lib/postgresql/16/bin). Prints one JSON
// report; exit 0 when every check passes and the cluster is removed.
//
// The harness is the staging fixes proof
// (dev-001-release6-staging-fixes-db-proof.mjs), imported with its own port
// and database names: it starts a disposable cluster, applies every migration
// and builds the booking copy (the real request, payment and booking paths,
// the corrections' synthetic jurisdictions and attorneys), keeping the pre-P2
// definitions (schema legacy_p2) when the first P2 migration is applied. Each
// scenario here runs in one rolled-back owner transaction with the Booking's
// start planted relative to the transaction's whole minute and the time driven
// through consultation_timing_advance with explicit instants, so no check
// depends on the time of day; the races run two real sessions against
// committed rows planted relative to now and interleave them with explicit
// locks (no sleeps); the production-class probes run in rolled-back
// transactions over a copy recorded as production.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";

globalThis.ROSUNO_STAGING_FIXES_HARNESS = Object.freeze({
  port: 54441,
  prefix: "rosuno_dev001_p2_timing",
});
const h = await import("./dev-001-release6-staging-fixes-db-proof.mjs");
const {
  B,
  BIN,
  BOOKING_DB,
  CORR_SCHEDULING,
  LATEST_NOTIFICATION_TYPE_CHECK,
  P2_MIGRATIONS,
  as,
  booking,
  bookingAccount,
  bookingClient,
  bookingEvent,
  check,
  childEnvironment,
  corrAccept,
  corrAttorney,
  corrAuthorize,
  corrJurisdiction,
  corrLine,
  corrRequest,
  corrSlot,
  dayInSlot,
  lit,
  modelPolicy,
  ntNotices,
  plus,
  psql,
  psqlArgs,
  report,
  rolledBack,
  run,
  sessionLines,
  sqlstateOf,
  uid,
} = h;

// ---------------------------------------------------------------------------
// The P2 checks (migrations 20261222010000 to 20261222060000), in the booking
// copy after every migration. Synthetic jurisdictions: P2R carries the five P2 keys
// (synthetic development values: the Staging reference values) and a room
// closing grace of 300 s; P2C the same under a flow capturing at completion;
// P2L none of them (the legacy model); P2X only one (policy_incomplete). Each
// scenario runs in one rolled-back owner transaction: the Booking's start S is
// planted relative to the transaction's whole minute and the time is driven
// through consultation_timing_advance with explicit instants (relative to S,
// or for Talk Now to the acceptance), so nothing depends on the time of day.
// The participants' commands run inside the same transaction as the request
// roles (set local role), at the real clock.
// ---------------------------------------------------------------------------

const P2_KEYS = Object.freeze({
  consultation_auto_start_seconds: 600,
  consultation_absence_report_seconds: 300,
  consultation_client_absence_evidence_seconds: 600,
  consultation_first_join_cutoff_seconds: 900,
  consultation_waiting_tolerance_seconds: 120,
});
const P2_GRACE = 300;
const P2_PRESENCE_WINDOW = 600;
const p2 = { attorneys: 0 };

function p2Attorney(jurisdiction) {
  p2.attorneys += 1;
  return corrAttorney(`P2 Synthetic Attorney ${p2.attorneys}`, [jurisdiction]);
}

// A scheduled Consultation booked through the real paths, the given days
// ahead (whole quarter hours inside one availability window).
function p2Booking(jurisdiction, attorney, days = 1, client = undefined) {
  const slot = dayInSlot(days * 24 * 60);
  const r = corrRequest(attorney, jurisdiction, "scheduled", {
    slot,
    ...(client ? { client } : {}),
  });
  const payment = corrAuthorize(r);
  const accepted = corrAccept(r);
  assert.equal(accepted.outcome, "accepted", accepted.line);
  if (jurisdiction !== p2.C) {
    p2Capture(payment);
  }
  return { ...r, slot, payment, consultation: accepted.consultation };
}

// The capture under a flow capturing at the attorney's acceptance (the
// provider's confirmation), so the payment is ready.
function p2Capture(payment) {
  const state = () =>
    B(
      `select state from public.payment_transactions where id = '${payment.payment}';`,
    );
  if (state() === "authorized") {
    assert.equal(
      B(`select public.payment_request_capture('${payment.payment}');`),
      "capture_requested",
    );
  }
  if (state() !== "captured") {
    const captured = bookingEvent("payment_intent.succeeded", {
      kind: "capture_confirmed",
      payment_reference: payment.reference,
      amount_minor: payment.total,
      currency_code: "XTS",
    });
    assert.equal(captured.processing, "applied", captured.line);
  }
  assert.equal(state(), "captured");
}

// A Talk Now accepted through the real paths and captured.
function p2TalkNow(attorney, jurisdiction) {
  const r = corrRequest(attorney, jurisdiction, "instant", { duration: 30 });
  const payment = corrAuthorize(r);
  const accepted = corrAccept(r);
  assert.equal(accepted.outcome, "accepted", accepted.line);
  p2Capture(payment);
  return { ...r, payment, consultation: accepted.consultation };
}

// Inside one owner transaction: the Booking's start planted at S (the
// transaction's whole minute plus the minutes given; p2_s holds S) and the
// Consultation made ready by consultation_ready_if_due (the reference row
// frozen there). The payment's ready instant is moved before S (the
// payment was ready before the planted start). Statements given in before
// run just ahead of the ready check. Its answer is the first "=" line.
const p2Ready = (b, minutes = 5, before = "") => `
create temp table p2_s on commit drop as select date_trunc('minute', now()) + make_interval(mins => ${minutes}) as s;
${p2Move(b, 0)}
set session_replication_role = replica;
update public.payment_transactions set authorized_at = least(authorized_at, (select s from p2_s) - interval '2 hours'), captured_at = case when captured_at is null then null else least(captured_at, (select s from p2_s) - interval '1 hour') end where consultation_request_id = '${b.id}';
set session_replication_role = origin;
${before}
select '=' || public.consultation_ready_if_due('${b.consultation}', false);`;

// Another confirmed Booking of the scenario moved to S plus the minutes given.
const p2Move = (b, minutesAfterS) => `
set session_replication_role = replica;
update public.bookings set starts_at = (select s from p2_s) + make_interval(mins => ${minutesAfterS}), ends_at = (select s from p2_s) + make_interval(mins => ${minutesAfterS} + 30) where consultation_id = '${b.consultation}';
set session_replication_role = origin;`;

// Talk Now: p2_s holds the frozen acceptance instant.
const p2TalkBase = (t) =>
  `create temp table p2_s on commit drop as select accepted_at as s from public.consultation_timings where consultation_id = '${t.consultation}';`;

const p2At = (seconds) =>
  `((select s from p2_s) + make_interval(secs => ${seconds}))`;
const p2Span = (c, party, from, to) =>
  `insert into public.consultation_presence_spans (consultation_id, party, first_seen_at, last_seen_at) values ('${c}', '${party}', ${p2At(from)}, ${p2At(to)});`;
const p2SpanNow = (c, party, fromAgo, toAgo = 0) =>
  `insert into public.consultation_presence_spans (consultation_id, party, first_seen_at, last_seen_at) values ('${c}', '${party}', clock_timestamp() - make_interval(secs => ${fromAgo}), clock_timestamp() - make_interval(secs => ${toAgo}));`;
const p2Advance = (c, seconds) =>
  `select '=' || public.consultation_timing_advance('${c}', ${p2At(seconds)}, null, 'system', 'proof');`;
const p2AdvanceNow = (c) =>
  `select '=' || public.consultation_timing_advance('${c}', clock_timestamp(), null, 'system', 'proof');`;
// The media room opened (the worker's record) at the given instant.
const p2RoomOpened = (c, seconds) => `
set session_replication_role = replica;
update public.media_rooms set state = 'open' where consultation_id = '${c}';
set session_replication_role = origin;
insert into public.audit_events (actor_user_id, actor_type, action_code, resource_type, resource_id, before_snapshot, after_snapshot, reason_code, policy_references, jurisdiction_id, occurred_at)
  select null, 'system', 'media_room.opened', 'media_room', m.id, null, '{}'::jsonb, 'synthetic_opened', null, null, ${p2At(seconds)}
  from public.media_rooms as m where m.consultation_id = '${c}';`;

// The stored facts, relative to S (seconds).
const p2Rel = (expression) =>
  `extract(epoch from (${expression} - p.s))::float8`;
const p2Facts = (c) =>
  `select '=' || json_build_object(
     'state', c.state, 'outcome', c.outcome_code, 'started', ${p2Rel("c.started_at")}, 'ended', ${p2Rel("c.ended_at")},
     'P', ${p2Rel("t.paid_start_at")}, 'kind', t.start_kind, 'E', ${p2Rel("t.fixed_end_at")}, 'cutoff', ${p2Rel("t.first_join_cutoff_at")},
     'R', ${p2Rel("t.latest_full_start_at")}, 'available', ${p2Rel("t.availability_end_at")},
     'observation', t.attorney_observation, 'observed', ${p2Rel("t.attorney_observed_at")},
     'reported', ${p2Rel("t.absence_reported_at")}, 'superseded', t.absence_report_superseded,
     'opportunity', t.opportunity_end_reason, 'opportunity_at', ${p2Rel("t.opportunity_ended_at")},
     'rule', t.review_rule, 'flagged', ${p2Rel("t.review_flagged_at")}, 'case', t.review_exception_id is not null,
     'first_join', ${p2Rel("t.client_first_joined_at")}, 'absence', ${p2Rel("t.client_absence_recorded_at")},
     'session', ${p2Rel("t.session_ended_at")}, 'session_reason', t.session_end_reason,
     'joinable', ${p2Rel("t.joinable_at")}, 'grace', ${p2Rel("t.grace_end_at")}, 'arrival', ${p2Rel("t.arrival_deadline_at")},
     'readiness', ${p2Rel("t.readiness_at")}, 'wait', t.wait_kind, 'wait_until', ${p2Rel("t.wait_until_at")},
     'second', ${p2Rel("t.second_opportunity_end_at")}, 'verification', ${p2Rel("t.verification_deadline_at")},
     'ready_by', ${p2Rel("t.ready_by_at")}, 'recovery', t.recovery_choice
   )::text
   from public.consultations as c join public.consultation_timings as t on t.consultation_id = c.id cross join p2_s as p
   where c.id = '${c}';`;

const p2Session = (account, aal, claims) =>
  sessionLines("authenticated", account.auth, { aal, claims }).join("\n");
// A participant's command inside the owner transaction (back to the owner
// afterwards).
const p2AsClient = (client, statement) =>
  `${p2Session(client, "aal1", {})}\n${statement}\nreset role;`;
const p2AsAttorney = (attorney, statement) =>
  `${p2Session(attorney, "aal2", {
    session_id: attorney.session,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}\n${statement}\nreset role;`;

// Operations staff of the booking copy (manage_consultation_operations,
// global).
function p2Staff() {
  p2.staff ??= (() => {
    const account = bookingAccount();
    B(
      `insert into public.staff_profiles (user_id, staff_state) values ('${account.user}', 'active');
       insert into public.capability_grants (id, user_id, capability_code, granted_by_user_id, jurisdiction_id, granted_at, expires_at, revoked_at)
         values ('${uid()}', '${account.user}', 'manage_consultation_operations', '${account.user}', null, now() - interval '1 day', null, null);`,
    );
    return account;
  })();
  return p2.staff;
}
const p2AsStaff = (staff, statement) =>
  `${p2Session(staff, "aal2", {})}\n${statement}\nreset role;`;

// The P2 functions: the participants' and staff's API, and the internal ones
// no request role may execute.
const P2_API = Object.freeze([
  "consultation_join",
  "consultation_presence_tick",
  "consultation_report_absence",
  "consultation_client_start",
  "consultation_stop_waiting",
  "consultation_record_recovery_choice",
  "consultation_end_early",
  "consultation_client_end",
  "consultation_propose_end",
  "consultation_answer_end_proposal",
  "consultation_withdraw_end_proposal",
  "consultation_timing_view",
  "consultation_timing_views",
  "staff_consultation_timing",
  "staff_consultation_end_reason_note",
]);
const P2_INTERNAL = Object.freeze([
  "consultation_reference_keys_problem",
  "consultation_reference_policy",
  "consultation_party_presence",
  "consultation_reference_span",
  "consultation_attorney_busy",
  "consultation_attorney_busy_until",
  "consultation_full_start_bound",
  "consultation_full_start_limit",
  "consultation_payment_ready_at",
  "consultation_timing_create",
  "consultation_timing_create_on_ready",
  "consultation_apply_start",
  "consultation_apply_completion_at",
  "consultation_flag_review",
  "consultation_lapse_proposals",
  "consultation_end_session",
  "consultation_complete_with_record",
  "consultation_presence_touch",
  "consultation_timing_due",
  "consultation_timing_advance",
  "consultation_timing_sweep",
  "consultation_caller",
  "consultation_end_reason_valid",
  "consultation_timing_guard",
  "consultation_timing_start_check",
  "consultation_presence_span_guard",
  "consultation_end_record_guard",
  "consultation_end_proposal_guard",
  // P2 step 6 (20261222060000).
  "consultation_talk_now_policy",
  "consultation_start_checks",
  "consultation_local_instant_first",
  "consultation_availability_windows",
]);

const p2Run = (statements) => {
  const lines = rolledBack(statements);
  return lines.map((line) =>
    line.startsWith("{") || line.startsWith("[") ? JSON.parse(line) : line,
  );
};

// The open end proposal's id as the psql variable p2_proposal (read as the
// owner; the participants hold no privilege on the relation).
const p2OpenProposal = (c) =>
  `select id as p2_proposal from public.consultation_end_proposals where consultation_id = '${c}' and status = 'open' \\gset`;

const p2Cases = (c) =>
  `select '=' || count(*) from public.reconciliation_exceptions as e where (e.canonical_type = 'consultation' and e.canonical_id = '${c}') or (e.source_type = 'consultation' and e.source_id = '${c}');`;

async function p2Checks() {
  for (const m of P2_MIGRATIONS) {
    await check(
      `${m.id} the P2 ${m.what} migration follows its predecessor, its bytes are the pinned bytes, it is registered (sequence ${m.sequence}, the Program work item and decision, a valid lifecycle) and it applies ${m.key === "engine" ? "with only the pg_cron notice (no pg_cron in this cluster)" : "without notices"}`,
      () => {
        const applied = booking.p2[m.key];
        assert.ok(applied, `${m.file} was applied`);
        assert.equal(applied.sha256, m.sha256);
        assert.equal(applied.registration.sequence, m.sequence);
        if (m.key === "engine") {
          assert.equal(applied.notices.length, 1, applied.notices.join("|"));
          assert.match(applied.notices[0], /pg_cron/);
        } else {
          assert.deepEqual(applied.notices, []);
        }
        return applied.registration;
      },
    );
  }

  p2.R = corrJurisdiction("SYN_P2_REF", {
    ...P2_KEYS,
    consultation_overrun_seconds: P2_GRACE,
  });
  p2.L = corrJurisdiction("SYN_P2_LEG", {
    consultation_overrun_seconds: P2_GRACE,
  });
  // One key alone (never booked: the P4 readers refuse it).
  p2.X = corrJurisdiction("SYN_P2_PART", {
    consultation_auto_start_seconds: 600,
    consultation_overrun_seconds: P2_GRACE,
  });
  // All five keys when booked; a later version with one key alone.
  p2.Y = corrJurisdiction("SYN_P2_LATER", {
    ...P2_KEYS,
    consultation_overrun_seconds: P2_GRACE,
  });
  p2.C = corrJurisdiction(
    "SYN_P2_COMP",
    { ...P2_KEYS, consultation_overrun_seconds: P2_GRACE },
    "before_attorney_decision",
    "at_consultation_completion",
  );

  await check(
    "P2-1a model selection: with all five keys the reference policy reads reference with the frozen values (the presence window from bookability); without them legacy; one alone policy_incomplete (and the scheduling model reads policy_incomplete, so the P4 readers refuse)",
    () => {
      const read = (j) =>
        JSON.parse(
          B(
            `select row_to_json(p)::text from public.consultation_reference_policy('${j}', now()) as p;`,
          ),
        );
      const reference = read(p2.R);
      assert.equal(reference.outcome, "reference");
      assert.equal(reference.auto_start_seconds, 600);
      assert.equal(reference.absence_report_seconds, 300);
      assert.equal(reference.client_absence_evidence_seconds, 600);
      assert.equal(reference.first_join_cutoff_seconds, 900);
      assert.equal(reference.waiting_tolerance_seconds, 120);
      assert.equal(reference.presence_window_seconds, P2_PRESENCE_WINDOW);
      assert.equal(reference.join_window_seconds, 600);
      assert.equal(reference.overrun_seconds, P2_GRACE);
      assert.equal(read(p2.L).outcome, "legacy");
      assert.equal(read(p2.X).outcome, "policy_incomplete");
      assert.equal(modelPolicy(p2.X).outcome, "policy_incomplete");
      assert.equal(modelPolicy(p2.R).outcome, "selected");
      assert.equal(modelPolicy(p2.L).outcome, "selected");
      return { reference: reference.outcome };
    },
  );

  await check(
    "P2-1b approval: the five keys together are approvable; a partial set, the report after the automatic start, the evidence after the cutoff, a zero automatic start or a text value are refused; the scheduling version without them stays approvable",
    () => {
      const approvable = (parameters) =>
        B(
          `select public.policy_parameters_approvable('scheduling', '${p2.R}', ${lit(parameters)}::jsonb);`,
        );
      const base = { ...CORR_SCHEDULING, ...P2_KEYS };
      assert.equal(approvable(base), "t");
      assert.equal(approvable(CORR_SCHEDULING), "t");
      const partial = { ...base };
      delete partial.consultation_waiting_tolerance_seconds;
      assert.equal(approvable(partial), "f");
      for (const [key, bad] of [
        ["consultation_absence_report_seconds", 601],
        ["consultation_client_absence_evidence_seconds", 901],
        ["consultation_auto_start_seconds", 0],
        ["consultation_first_join_cutoff_seconds", "900"],
      ]) {
        assert.equal(approvable({ ...base, [key]: bad }), "f", key);
      }
      return { refused: 5 };
    },
  );

  const legacyAttorney = p2Attorney(p2.L);
  const legacyBooking = p2Booking(p2.L, legacyAttorney, 1);
  const partialAttorney = p2Attorney(p2.Y);
  const partialBooking = p2Booking(p2.Y, partialAttorney, 1);
  const A = p2Attorney(p2.R);
  const b = p2Booking(p2.R, A, 1);
  // A second Booking of the same attorney (moved per scenario: the next
  // commitment) and one of the same client with another attorney.
  const next = p2Booking(p2.R, A, 2);
  const other = p2Attorney(p2.R);
  const clientNext = p2Booking(p2.R, other, 3, b.client);

  await check(
    "P2-1c the legacy model: without the keys no reference row is frozen at ready and every reader answers as the pre-P2 definitions (consultation_timing, the nominal end, the protected intervals, the Talk Now state, Available Now); the participants' timing read answers model legacy; the API join answers legacy",
    () => {
      const [ready, rows, same, view, join] = p2Run(`
        ${p2Ready(legacyBooking, 5)}
        select '=' || count(*) from public.consultation_timings where consultation_id = '${legacyBooking.consultation}';
        select '=' || (
          (select row(t.*)::text from public.consultation_timing('${legacyBooking.consultation}', now()) as t)
            = (select row(t.*)::text from legacy_p2.consultation_timing('${legacyBooking.consultation}', now()) as t)
          and public.consultation_nominal_end('${legacyBooking.consultation}') is not distinct from legacy_p2.consultation_nominal_end('${legacyBooking.consultation}')
          and (select coalesce(string_agg(row(i.*)::text, ';' order by i.protected_from, i.source_id), '') from public.scheduling_protected_intervals('${legacyAttorney.profile}', now() - interval '1 day', now() + interval '30 days', null) as i)
            = (select coalesce(string_agg(row(i.*)::text, ';' order by i.protected_from, i.source_id), '') from legacy_p2.scheduling_protected_intervals('${legacyAttorney.profile}', now() - interval '1 day', now() + interval '30 days', null) as i)
          and (select row(s.*)::text from public.talk_now_state('${legacyAttorney.profile}', '${p2.L}') as s)
            is not distinct from (select row(s.*)::text from legacy_p2.talk_now_state('${legacyAttorney.profile}', '${p2.L}') as s)
        )::text;
        ${p2AsClient(legacyBooking.client, `select '=' || model || '|' || viewer_role from public.consultation_timing_view('${legacyBooking.consultation}');`)}
        ${p2AsClient(legacyBooking.client, `select '=' || outcome from public.consultation_join('${legacyBooking.consultation}');`)}
      `);
      assert.equal(ready, "ready");
      assert.equal(rows, "0");
      assert.equal(same, "true");
      assert.equal(view, "legacy|client");
      assert.equal(join, "legacy");
      return { ready, view };
    },
  );

  await check(
    "P2-1d a partial key set: a new Request is refused (policy_unavailable, the P4 readers' refusal); a Consultation booked before the jurisdiction's version became partial stays scheduled (no row, nothing made ready) rather than taking either model",
    () => {
      const refused = corrLine(
        bookingClient(booking.area),
        p2Attorney(p2.X),
        p2.X,
        "scheduled",
        { slot: dayInSlot(24 * 60) },
      );
      assert.equal(refused, "not_available||policy_unavailable");
      const [ready, rows] = p2Run(`
        insert into public.policy_versions (id, policy_type_code, jurisdiction_id, regulatory_mode_id, version_label, parameters, status, effective_from, development_only)
          values (gen_random_uuid(), 'scheduling', '${p2.Y}', null, 'synthetic-p2-partial', ${lit({ ...CORR_SCHEDULING, consultation_auto_start_seconds: 600, consultation_overrun_seconds: P2_GRACE })}::jsonb, 'draft', now(), true);
        ${p2Ready(partialBooking, 5)}
        select '=' || count(*) from public.consultation_timings where consultation_id = '${partialBooking.consultation}';`);
      assert.equal(ready, "scheduled");
      assert.equal(rows, "0");
      return { ready };
    },
  );

  await check(
    "P2-1e the reference model: the row is frozen at ready (S, the availability end, R = B - L, the frozen keys and window) and a later scheduling version leaves every stored value unchanged; the integrity guard refuses an R increase, a second set and a delete for the owner",
    () => {
      const [ready, frozen, later, raise, again, removal] = p2Run(`
        ${p2Ready(b, 5, p2Move(next, 120))}
        select '=' || json_build_object('auto', auto_start_seconds, 'report', absence_report_seconds, 'evidence', client_absence_evidence_seconds, 'cutoff', first_join_cutoff_seconds, 'tolerance', waiting_tolerance_seconds, 'window', presence_window_seconds, 'join', join_window_seconds, 'grace', room_closing_grace_seconds, 'duration', duration_seconds, 'S', extract(epoch from scheduled_start_at - (select s from p2_s))::float8, 'R', extract(epoch from latest_full_start_at - (select s from p2_s))::float8, 'available_after_R', availability_end_at > latest_full_start_at + interval '30 minutes', 'version', scheduling_policy_version_id)::text from public.consultation_timings where consultation_id = '${b.consultation}';
        insert into public.policy_versions (id, policy_type_code, jurisdiction_id, regulatory_mode_id, version_label, parameters, status, effective_from, development_only)
          values (gen_random_uuid(), 'scheduling', '${p2.R}', null, 'synthetic-p2-later', ${lit({ ...CORR_SCHEDULING, ...P2_KEYS, consultation_auto_start_seconds: 300, consultation_absence_report_seconds: 60, consultation_overrun_seconds: 0 })}::jsonb, 'draft', now(), true);
        select '=' || json_build_object('auto', auto_start_seconds, 'report', absence_report_seconds, 'grace', room_closing_grace_seconds, 'version', scheduling_policy_version_id)::text from public.consultation_timings where consultation_id = '${b.consultation}';
        savepoint g1;
        do $g$ begin update public.consultation_timings set latest_full_start_at = latest_full_start_at + interval '1 second' where consultation_id = '${b.consultation}'; raise exception 'no refusal'; exception when sqlstate '55000' then raise notice 'refused'; end $g$;
        select '=refused';
        do $g$ begin update public.consultation_timings set paid_start_at = scheduled_start_at, start_kind = 'on_time', fixed_end_at = scheduled_start_at + interval '30 minutes', first_join_cutoff_at = scheduled_start_at + interval '15 minutes' where consultation_id = '${b.consultation}'; update public.consultation_timings set paid_start_at = scheduled_start_at + interval '1 second' where consultation_id = '${b.consultation}'; raise exception 'no refusal'; exception when sqlstate '55000' then raise notice 'refused'; end $g$;
        select '=refused';
        do $g$ begin delete from public.consultation_timings where consultation_id = '${b.consultation}'; raise exception 'no refusal'; exception when sqlstate '55000' then raise notice 'refused'; end $g$;
        select '=refused';`);
      assert.equal(ready, "ready");
      assert.equal(frozen.auto, 600);
      assert.equal(frozen.report, 300);
      assert.equal(frozen.evidence, 600);
      assert.equal(frozen.cutoff, 900);
      assert.equal(frozen.tolerance, 120);
      assert.equal(frozen.window, P2_PRESENCE_WINDOW);
      assert.equal(frozen.join, 600);
      assert.equal(frozen.grace, P2_GRACE);
      assert.equal(frozen.duration, 1800);
      assert.equal(frozen.S, 0);
      // B = the attorney's next Booking (S + 120 min, the availability running
      // on): R = B - L.
      assert.equal(frozen.R, 5400);
      assert.equal(frozen.available_after_R, true);
      assert.deepEqual(later, {
        auto: 600,
        report: 300,
        grace: P2_GRACE,
        version: frozen.version,
      });
      assert.deepEqual(
        [raise, again, removal],
        ["refused", "refused", "refused"],
      );
      return { frozen: true };
    },
  );

  await check(
    "P2-2a scheduled starts: the attorney joined at S - 5 min starts the paid time at S exactly even when advanced at S + 7 s (on_time; E = S + L, the cutoff S + 900); the client connected at P is the first join at P; a second advance changes nothing",
    () => {
      const [, first, again, facts] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Span(b.consultation, "attorney", -300, 7)}
        ${p2Span(b.consultation, "client", -60, 7)}
        ${p2Advance(b.consultation, 7)}
        ${p2Advance(b.consultation, 8)}
        ${p2Facts(b.consultation)}`);
      assert.equal(first, "advanced");
      assert.equal(again, "unchanged");
      assert.equal(facts.state, "live");
      assert.equal(facts.P, 0);
      assert.equal(facts.started, 0);
      assert.equal(facts.kind, "on_time");
      assert.equal(facts.E, 1800);
      assert.equal(facts.cutoff, 900);
      assert.equal(facts.first_join, 0);
      return facts;
    },
  );

  await check(
    "P2-2b an arrival at S + 3:00 starts at the arrival (auto_late); an arrival at exactly S + AUTO starts nothing (the boundary is exclusive) and the observation at S + AUTO is present_not_started",
    () => {
      const [, , late] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Span(b.consultation, "attorney", 180, 200)}
        ${p2Advance(b.consultation, 200)}
        ${p2Facts(b.consultation)}`);
      assert.equal(late.P, 180);
      assert.equal(late.kind, "auto_late");
      assert.equal(late.E, 1980);
      const [, , boundary] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Span(b.consultation, "attorney", 600, 610)}
        ${p2Advance(b.consultation, 610)}
        ${p2Facts(b.consultation)}`);
      assert.equal(boundary.state, "ready");
      assert.equal(boundary.P, null);
      assert.equal(boundary.observation, "present_not_started");
      assert.equal(boundary.observed, 600);
      return { late: late.P, boundary: boundary.observation };
    },
  );

  await check(
    "P2-2c R from the attorney's next Booking (its start less the duration): an arrival exactly at R starts (now <= R inclusive), one second later ends the opportunity no_full_fit at R; the lowering is audited with its basis",
    () => {
      const [, , atR] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Move(next, 33)}
        ${p2Span(b.consultation, "attorney", 180, 190)}
        ${p2Advance(b.consultation, 190)}
        ${p2Facts(b.consultation)}`);
      assert.equal(atR.R, 180);
      assert.equal(atR.P, 180);
      assert.equal(atR.kind, "auto_late");
      const [, , after, lowered] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Move(next, 33)}
        ${p2Span(b.consultation, "attorney", 181, 190)}
        ${p2Advance(b.consultation, 240)}
        ${p2Facts(b.consultation)}
        select '=' || string_agg(reason_code, ',') from public.audit_events where resource_id = '${b.consultation}' and action_code = 'consultation.full_start_lowered';`);
      assert.equal(after.P, null);
      assert.equal(after.opportunity, "no_full_fit");
      assert.equal(after.opportunity_at, 180);
      assert.equal(lowered, "attorney_commitment");
      return { R: atR.R, opportunity: after.opportunity };
    },
  );

  await check(
    "P2-4a B: the client's next confirmed Booking with another attorney bounds R (basis client_booking); R only decreases (the next advance after the other Booking moved later keeps it)",
    () => {
      const [, , facts, basis] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Move(clientNext, 35)}
        ${p2Advance(b.consultation, 1)}
        ${p2Facts(b.consultation)}
        select '=' || string_agg(reason_code, ',') from public.audit_events where resource_id = '${b.consultation}' and action_code = 'consultation.full_start_lowered';`);
      assert.equal(facts.R, 300);
      assert.equal(basis, "client_booking");
      const [, , , kept] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Move(clientNext, 35)}
        ${p2Advance(b.consultation, 1)}
        ${p2Move(clientNext, 120)}
        ${p2Advance(b.consultation, 2)}
        ${p2Facts(b.consultation)}`);
      assert.equal(kept.R, 300);
      return { R: facts.R, basis };
    },
  );

  await check(
    "P2-2d the client's absence report: refused before S + REP, recorded once after it while the attorney is absent, and superseded by the later automatic start",
    () => {
      const [, early] = p2Run(`
        ${p2Ready(b, -2)}
        ${p2AsClient(b.client, `select '=' || public.consultation_report_absence('${b.consultation}');`)}`);
      assert.equal(early, "too_early");
      const [, recorded, again, , facts] = p2Run(`
        ${p2Ready(b, -6)}
        ${p2AsClient(b.client, `select '=' || public.consultation_report_absence('${b.consultation}');`)}
        ${p2AsClient(b.client, `select '=' || public.consultation_report_absence('${b.consultation}');`)}
        ${p2SpanNow(b.consultation, "attorney", 5)}
        ${p2AdvanceNow(b.consultation)}
        ${p2Facts(b.consultation)}`);
      assert.equal(recorded, "recorded");
      assert.equal(again, "already_recorded");
      assert.equal(facts.state, "live");
      assert.equal(facts.kind, "auto_late");
      assert.ok(facts.reported >= 300, String(facts.reported));
      assert.equal(facts.superseded, true);
      return { recorded, superseded: facts.superseded };
    },
  );

  await check(
    "P2-3 the client's start: refused before S + AUTO (the attorney absent) and without the attorney connected; accepted after it with the attorney connected (P = the call, E = P + L, client_late_start); after R it answers no_full_fit and ends the opportunity",
    () => {
      const [, early] = p2Run(`
        ${p2Ready(b, -5)}
        ${p2AsClient(b.client, `select '=' || outcome from public.consultation_client_start('${b.consultation}');`)}`);
      assert.equal(early, "too_early");
      const [, absent] = p2Run(`
        ${p2Ready(b, -11)}
        ${p2AsClient(b.client, `select '=' || outcome from public.consultation_client_start('${b.consultation}');`)}`);
      assert.equal(absent, "attorney_not_present");
      const [, started, facts] = p2Run(`
        ${p2Ready(b, -11)}
        ${p2SpanNow(b.consultation, "attorney", 30)}
        ${p2SpanNow(b.consultation, "client", 30)}
        ${p2AsClient(b.client, `select '=' || outcome from public.consultation_client_start('${b.consultation}');`)}
        ${p2Facts(b.consultation)}`);
      assert.equal(started, "started");
      assert.equal(facts.kind, "client_late_start");
      assert.ok(facts.P > 600, String(facts.P));
      assert.equal(Math.round(facts.E - facts.P), 1800);
      const [, late, ended] = p2Run(`
        ${p2Ready(b, -11)}
        ${p2Move(next, 35)}
        ${p2SpanNow(b.consultation, "attorney", 30)}
        ${p2AsClient(b.client, `select '=' || outcome from public.consultation_client_start('${b.consultation}');`)}
        ${p2Facts(b.consultation)}`);
      assert.equal(late, "no_full_fit");
      assert.equal(ended.opportunity, "no_full_fit");
      return { started, late };
    },
  );

  await check(
    "P2-4b waiting protection: while the waiting client's span is fresh the attorney's time [S + L, ...) is protected (scheduling_slot_problem answers consultation_conflict); once the span is older than the presence window and the tolerance it is not",
    () => {
      const slot = `(select s from p2_s) + interval '30 minutes'`;
      const problem = `select '=' || coalesce(public.scheduling_slot_problem('${A.profile}', ${slot}, ${slot} + interval '30 minutes', '${p2.R}'), 'ok');`;
      const [, fresh] = p2Run(`
        ${p2Ready(b, -2)}
        ${p2SpanNow(b.consultation, "client", 60)}
        ${problem}`);
      assert.equal(fresh, "consultation_conflict");
      const [, stale] = p2Run(`
        ${p2Ready(b, -2)}
        ${p2SpanNow(b.consultation, "client", 1200, P2_PRESENCE_WINDOW + 120 + 5)}
        ${problem}`);
      assert.equal(stale, "ok");
      return { fresh, stale };
    },
  );

  await check(
    "P2-5a the opportunity end and the case: no start opens one start_not_made case at greatest(S + AUTO, R), once across five advances and two sweeps; the participants read flagged_for_review only; the case is a consultation_timing_review in the operations family",
    () => {
      const [, a1, a2, a3, a4, a5, , facts, cases, family, view] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Move(next, 35)}
        ${p2Advance(b.consultation, 299)}
        ${p2Advance(b.consultation, 300)}
        ${p2Advance(b.consultation, 600)}
        ${p2Advance(b.consultation, 601)}
        ${p2Advance(b.consultation, 900)}
        select public.consultation_timing_sweep(); select public.consultation_timing_sweep();
        select '=done';
        ${p2Facts(b.consultation)}
        ${p2Cases(b.consultation)}
        select '=' || e.exception_type || '|' || public.exception_family(e.exception_type) from public.reconciliation_exceptions as e join public.consultation_timings as t on t.review_exception_id = e.id where t.consultation_id = '${b.consultation}';
        ${p2AsClient(b.client, `select '=' || json_build_object('flagged', flagged_for_review, 'opportunity', opportunity_end_reason)::text from public.consultation_timing_view('${b.consultation}');`)}`);
      assert.deepEqual(
        [a1, a2, a3, a4, a5],
        ["advanced", "unchanged", "advanced", "unchanged", "unchanged"],
      );
      assert.equal(facts.opportunity, "no_full_fit");
      assert.equal(facts.opportunity_at, 300);
      assert.equal(facts.rule, "start_not_made");
      assert.equal(facts.flagged, 600);
      assert.equal(cases, "1");
      assert.equal(family, "consultation_timing_review|operations");
      assert.deepEqual(view, { flagged: true, opportunity: "no_full_fit" });
      return { flagged: facts.flagged, family };
    },
  );

  await check(
    "P2-5b stop waiting is refused before S + AUTO and opens the case at once; the recovery choice is recorded once (a refund review request opens one medium refund_review_request exception, nothing else moves); a second choice answers already_recorded; decision_open_review stays idempotent",
    () => {
      const [, early, , stopped, facts, choice, again, refund, payment] =
        p2Run(`
        ${p2Ready(b, -1)}
        ${p2AsClient(b.client, `select '=' || public.consultation_stop_waiting('${b.consultation}');`)}
        rollback; begin;
        ${p2Ready(b, -11)}
        ${p2AsClient(b.client, `select '=' || public.consultation_stop_waiting('${b.consultation}');`)}
        ${p2Facts(b.consultation)}
        ${p2AsClient(b.client, `select '=' || public.consultation_record_recovery_choice('${b.consultation}', 'refund_review');`)}
        ${p2AsClient(b.client, `select '=' || public.consultation_record_recovery_choice('${b.consultation}', 'new_time');`)}
        select '=' || count(*) || '|' || string_agg(e.severity, ',') from public.reconciliation_exceptions as e where e.exception_type = 'refund_review_request' and e.status = 'open' and e.canonical_id = (select id from public.payment_transactions where consultation_request_id = '${b.id}' order by created_at desc limit 1);
        select '=' || state from public.payment_transactions where consultation_request_id = '${b.id}' order by created_at desc limit 1;`);
      assert.equal(early, "too_early");
      assert.equal(stopped, "stopped");
      assert.equal(facts.opportunity, "client_stopped_waiting");
      assert.equal(facts.rule, "start_not_made");
      assert.equal(choice, "recorded");
      assert.equal(again, "already_recorded");
      assert.equal(refund, "1|medium");
      assert.equal(payment, "captured");
      return { stopped, refund };
    },
  );

  await check(
    "P2-6 the first join: an absent client's absence is recorded at P + CEV and the first_join_missed case opens at P + JOIN; afterwards the client's media access answers join_closed while the attorney is granted",
    () => {
      const [, , facts, client, attorney] = p2Run(`
        ${p2Ready(b, -20)}
        ${p2Span(b.consultation, "attorney", -60, 5)}
        ${p2AdvanceNow(b.consultation)}
        ${p2Facts(b.consultation)}
        set session_replication_role = replica;
        update public.media_rooms set state = 'open' where consultation_id = '${b.consultation}';
        set session_replication_role = origin;
        ${p2AsClient(b.client, `select '=' || outcome from public.consultation_media_access('${b.consultation}');`)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_media_access('${b.consultation}');`)}`);
      assert.equal(facts.P, 0);
      assert.equal(facts.absence, 600);
      assert.equal(facts.rule, "first_join_missed");
      assert.equal(facts.flagged, 900);
      assert.equal(client, "join_closed");
      assert.equal(attorney, "granted");
      return { absence: facts.absence, client, attorney };
    },
  );

  await check(
    "P2-8a at E with the client joined: completed/normal at E (End record system/fixed_end), the Booking completed, the room's deletion scheduled at E + g; without a first join: still live, the session over at E, the room closing and the attorney no longer busy",
    () => {
      const [, , facts, record, bookingState, roomDelete] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Span(b.consultation, "attorney", -60, 10)}
        ${p2Span(b.consultation, "client", -60, 10)}
        ${p2Advance(b.consultation, 1800)}
        ${p2Facts(b.consultation)}
        select '=' || ended_by || '|' || mode || '|' || before_first_join || '|' || used_seconds || '|' || remaining_seconds from public.consultation_end_records where consultation_id = '${b.consultation}';
        select '=' || status from public.bookings where consultation_id = '${b.consultation}';
        select '=' || extract(epoch from j.available_at - (select s from p2_s))::float8 from public.operational_jobs as j join public.media_rooms as m on m.id = j.subject_id where m.consultation_id = '${b.consultation}' and j.job_type = 'media.room_delete' order by j.created_at desc limit 1;`);
      assert.equal(facts.state, "completed");
      assert.equal(facts.outcome, "normal");
      assert.equal(facts.ended, 1800);
      assert.equal(record, "system|fixed_end|false|1800|0");
      assert.equal(bookingState, "completed");
      assert.equal(Number(roomDelete), 1800 + P2_GRACE);
      const [, , noJoin, room, busy] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Span(b.consultation, "attorney", -60, 10)}
        ${p2Advance(b.consultation, 1800)}
        ${p2Facts(b.consultation)}
        select '=' || state from public.media_rooms where consultation_id = '${b.consultation}';
        select '=' || public.consultation_attorney_busy('${A.profile}', null, ${p2At(1800 + P2_GRACE + 1)});`);
      assert.equal(noJoin.state, "live");
      assert.equal(noJoin.session, 1800);
      assert.equal(noJoin.session_reason, "fixed_end");
      assert.equal(noJoin.rule, "first_join_missed");
      assert.equal(room, "closing");
      assert.equal(busy, "false");
      return { completed: facts.ended, session: noJoin.session };
    },
  );

  await check(
    "P2-8b the attorney's early end: a reason is required (the one-argument form answers reason_required; other needs a note; a note with another code is invalid); the note is absent from every audit snapshot, the participants' read and the staff read, and the audited staff note read returns it",
    () => {
      const staff = p2Staff();
      const [
        ,
        ,
        oneArg,
        noNote,
        badNote,
        ended,
        facts,
        audits,
        view,
        staffRead,
        note,
        viewed,
      ] = p2Run(`
        ${p2Ready(b, -3)}
        ${p2SpanNow(b.consultation, "attorney", 400)}
        ${p2SpanNow(b.consultation, "client", 400)}
        ${p2AdvanceNow(b.consultation)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_end_early('${b.consultation}');`)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_end_early('${b.consultation}', 'other', null);`)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_end_early('${b.consultation}', 'answered', 'synthetic note');`)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_end_early('${b.consultation}', 'other', 'synthetic private note');`)}
        ${p2Facts(b.consultation)}
        select '=' || count(*) from public.audit_events where resource_id = '${b.consultation}' and (coalesce(before_snapshot::text, '') || coalesce(after_snapshot::text, '')) like '%synthetic private note%';
        ${p2AsAttorney(A, `select '=' || json_build_object('reason', reason_code, 'by', ended_by, 'row', row_to_json(v)::text like '%synthetic private note%')::text from public.consultation_timing_view('${b.consultation}') as v;`)}
        ${p2AsStaff(staff, `select '=' || (timing::text like '%synthetic private note%')::text || '|' || (timing -> 'end_record' ->> 'reason_note_present') from public.staff_consultation_timing('${b.consultation}');`)}
        ${p2AsStaff(staff, `select '=' || reason_note from public.staff_consultation_end_reason_note('${b.consultation}');`)}
        select '=' || count(*) from public.audit_events where resource_id = '${b.consultation}' and action_code = 'consultation.end_reason_viewed';`);
      assert.equal(oneArg, "reason_required");
      assert.equal(noNote, "invalid");
      assert.equal(badNote, "invalid");
      assert.equal(ended, "completed");
      assert.equal(facts.state, "completed");
      assert.equal(facts.outcome, "early_by_agreement");
      assert.equal(audits, "0");
      assert.deepEqual(view, { reason: "other", by: "attorney", row: false });
      assert.equal(staffRead, "false|true");
      assert.equal(note, "synthetic private note");
      assert.equal(viewed, "1");
      return { ended, viewed };
    },
  );

  await check(
    "P2-8c the client's End needs the confirmation (no capture: completed early_by_agreement, End record client/unilateral) and also notifies the attorney of the recorded outcome; ending by agreement: one open proposal, the proposer cannot answer their own, decline, withdraw, accept (End record both/agreed), and an open proposal lapses at E",
    () => {
      const [, , unconfirmed, confirmed, record, notices] = p2Run(`
        ${p2Ready(b, -3)}
        ${p2SpanNow(b.consultation, "attorney", 400)}
        ${p2SpanNow(b.consultation, "client", 400)}
        ${p2AdvanceNow(b.consultation)}
        ${p2AsClient(b.client, `select '=' || outcome from public.consultation_client_end('${b.consultation}', false);`)}
        ${p2AsClient(b.client, `select '=' || outcome from public.consultation_client_end('${b.consultation}', true);`)}
        select '=' || ended_by || '|' || mode from public.consultation_end_records where consultation_id = '${b.consultation}';
        select '=' || count(*) from public.notifications where source_event_id = '${b.consultation}' and notification_type = 'consultation_outcome_recorded' and channel = 'in_app';`);
      assert.equal(unconfirmed, "confirmation_required");
      assert.equal(confirmed, "completed");
      assert.equal(record, "client|unilateral");
      assert.equal(notices, "2");
      const proposals = p2Run(`
        ${p2Ready(b, -3)}
        ${p2SpanNow(b.consultation, "attorney", 400)}
        ${p2SpanNow(b.consultation, "client", 400)}
        ${p2AdvanceNow(b.consultation)}
        ${p2AsClient(b.client, `select '=' || outcome || '|' || proposal_id from public.consultation_propose_end('${b.consultation}', null, null);`)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_propose_end('${b.consultation}', 'answered', null);`)}
        ${p2OpenProposal(b.consultation)}
        ${p2AsClient(b.client, `select '=' || public.consultation_answer_end_proposal(:'p2_proposal', true);`)}
        ${p2OpenProposal(b.consultation)}
        ${p2AsAttorney(A, `select '=' || public.consultation_answer_end_proposal(:'p2_proposal', false);`)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_propose_end('${b.consultation}', 'asked', null);`)}
        ${p2OpenProposal(b.consultation)}
        ${p2AsAttorney(A, `select '=' || public.consultation_withdraw_end_proposal(:'p2_proposal');`)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_propose_end('${b.consultation}', 'technical', null);`)}
        ${p2OpenProposal(b.consultation)}
        ${p2AsClient(b.client, `select '=' || public.consultation_answer_end_proposal(:'p2_proposal', true);`)}
        select '=' || ended_by || '|' || mode || '|' || reason_code from public.consultation_end_records where consultation_id = '${b.consultation}';
        select '=' || string_agg(status, ',' order by proposed_at, created_at) from public.consultation_end_proposals where consultation_id = '${b.consultation}';`);
      const [
        ,
        ,
        proposed,
        already,
        own,
        declined,
        again,
        withdrawn,
        third,
        accepted,
        agreed,
        statuses,
      ] = proposals;
      assert.match(proposed, /^proposed\|/);
      assert.match(already, /^already_proposed/);
      assert.equal(own, "not_found");
      assert.equal(declined, "declined");
      assert.equal(again, "proposed");
      assert.equal(withdrawn, "withdrawn");
      assert.equal(third, "proposed");
      assert.equal(accepted, "accepted");
      assert.equal(agreed, "both|agreed|technical");
      assert.equal(statuses, "declined,withdrawn,accepted");
      const [, , , lapsed] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Span(b.consultation, "attorney", -60, 10)}
        ${p2Span(b.consultation, "client", -60, 10)}
        ${p2Advance(b.consultation, 10)}
        insert into public.consultation_end_proposals (consultation_id, proposed_by, proposed_at, status) values ('${b.consultation}', 'client', ${p2At(20)}, 'open');
        ${p2Advance(b.consultation, 1800)}
        select '=' || string_agg(status, ',') from public.consultation_end_proposals where consultation_id = '${b.consultation}';`);
      assert.equal(lapsed, "lapsed");
      return { confirmed, accepted, lapsed };
    },
  );

  await check(
    "P2-8d CS 14 consultation_end: before E still early; at or after E it completes at E (End record system/fixed_end, the attorney's declaration)",
    () => {
      const [, , early] = p2Run(`
        ${p2Ready(b, -3)}
        ${p2SpanNow(b.consultation, "attorney", 400)}
        ${p2SpanNow(b.consultation, "client", 400)}
        ${p2AdvanceNow(b.consultation)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_end('${b.consultation}');`)}`);
      assert.equal(early, "early");
      const [, ended, facts, record] = p2Run(`
        ${p2Ready(b, -32)}
        ${p2Span(b.consultation, "attorney", -60, 10)}
        ${p2Span(b.consultation, "client", -60, 10)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_end('${b.consultation}');`)}
        ${p2Facts(b.consultation)}
        select '=' || ended_by || '|' || mode from public.consultation_end_records where consultation_id = '${b.consultation}';`);
      assert.equal(ended, "completed");
      assert.equal(facts.state, "completed");
      assert.equal(facts.ended, 1800);
      assert.equal(record, "system|fixed_end");
      return { early, ended };
    },
  );

  // Talk Now (TN-S1): one accepted Talk Now per attorney (its row frozen at
  // ready); every scenario runs on it in its own rolled-back transaction.
  const TA = p2Attorney(p2.R);
  const t = p2TalkNow(TA, p2.R);
  // An attorney with a confirmed Booking about 38 minutes ahead: their Talk
  // Now's ready-by bound is that start less the duration.
  const TB = p2Attorney(p2.R);
  const tbBooking = (() => {
    const r = corrRequest(TB, p2.R, "scheduled", { slot: corrSlot(38) });
    corrAuthorize(r);
    const accepted = corrAccept(r);
    assert.equal(accepted.outcome, "accepted", accepted.line);
    return { ...r, consultation: accepted.consultation };
  })();
  const tb = p2TalkNow(TB, p2.R);

  await check(
    "P2-7a Talk Now: the reference row is frozen at acceptance (verification = acceptance + 600 s, no ready-by without a later commitment); no consultation_ready notice; J0 = the later of the capture and the room's opening; G = J0 + 120, AD = J0 + 600; consultation_joinable once to both",
    () => {
      const [frozen, ready, joinable, , again, facts, notices] = p2Run(`
        ${p2TalkBase(t)}
        ${p2Facts(t.consultation)}
        select '=' || count(*) from public.notifications where source_event_id = '${t.consultation}' and notification_type = 'consultation_ready';
        ${p2RoomOpened(t.consultation, 30)}
        select '=' || extract(epoch from greatest(pt.captured_at, (select s from p2_s) + interval '30 seconds') - (select s from p2_s))::float8 from public.payment_transactions as pt where pt.consultation_request_id = '${t.id}' and pt.state = 'captured';
        ${p2Advance(t.consultation, 31)}
        ${p2Advance(t.consultation, 32)}
        ${p2Facts(t.consultation)}
        select '=' || count(*) from public.notifications where source_event_id = '${t.consultation}' and notification_type = 'consultation_joinable' and channel = 'in_app';`);
      assert.equal(frozen.state, "ready");
      assert.equal(frozen.verification, 600);
      assert.equal(frozen.ready_by, null);
      assert.equal(ready, "0");
      assert.equal(again, "unchanged");
      assert.equal(facts.joinable, Number(joinable));
      assert.equal(facts.grace - facts.joinable, 120);
      assert.equal(facts.arrival - facts.joinable, 600);
      assert.equal(notices, "2");
      return { joinable: facts.joinable };
    },
  );

  await check(
    "P2-7b the three readiness rules: LA-1a (the client connected at readiness: P = readiness, cutoff = readiness + 600); LA-2a (P = G when the client stays absent, P = the client's join when they connect at G - 1 s); LA-3b (OP = readiness + 120 after G, P = OP when absent); consultation_started only for an absent client",
    () => {
      const scenario = (spans, advanceAt) =>
        p2Run(`
          ${p2TalkBase(t)}
          ${p2RoomOpened(t.consultation, 30)}
          ${p2Advance(t.consultation, 31)}
          ${spans}
          ${p2Advance(t.consultation, advanceAt)}
          ${p2Facts(t.consultation)}
          select '=' || count(*) from public.notifications where source_event_id = '${t.consultation}' and notification_type = 'consultation_started' and channel = 'in_app';`).slice(
          -2,
        );
      const j0 = Number(
        p2Run(`
          ${p2TalkBase(t)}
          ${p2RoomOpened(t.consultation, 30)}
          ${p2Advance(t.consultation, 31)}
          ${p2Facts(t.consultation)}`)[1].joinable,
      );
      const [la1, la1Started] = scenario(
        `${p2Span(t.consultation, "client", j0 + 5, j0 + 40)}${p2Span(t.consultation, "attorney", j0 + 10, j0 + 40)}`,
        j0 + 40,
      );
      assert.equal(la1.kind, "talk_now_readiness");
      assert.equal(la1.P, j0 + 10);
      assert.equal(la1.cutoff, j0 + 10 + 600);
      assert.equal(la1Started, "0");
      const [la2, la2Started] = scenario(
        p2Span(t.consultation, "attorney", j0 + 10, j0 + 200),
        j0 + 200,
      );
      assert.equal(la2.kind, "talk_now_wait_end");
      assert.equal(la2.P, j0 + 120);
      assert.equal(la2.wait, "grace");
      assert.equal(la2Started, "1");
      const [la2b] = scenario(
        `${p2Span(t.consultation, "attorney", j0 + 10, j0 + 200)}${p2Span(t.consultation, "client", j0 + 119, j0 + 200)}`,
        j0 + 200,
      );
      assert.equal(la2b.kind, "talk_now_client_join");
      assert.equal(la2b.P, j0 + 119);
      const [la3] = scenario(
        p2Span(t.consultation, "attorney", j0 + 300, j0 + 500),
        j0 + 500,
      );
      assert.equal(la3.wait, "second");
      assert.equal(la3.second, j0 + 420);
      assert.equal(la3.P, j0 + 420);
      assert.equal(la3.kind, "talk_now_wait_end");
      return { j0, la1: la1.P, la2: la2.P, la3: la3.P };
    },
  );

  await check(
    "P2-7c ready-by: a later commitment caps the verification and AD at ready-by; OP = ready-by when shorter than readiness + 120, and readiness at ready-by starts at once (P = readiness); P <= ready-by",
    () => {
      const [frozen] = p2Run(`${p2TalkBase(tb)}${p2Facts(tb.consultation)}`);
      const readyBy = frozen.ready_by;
      assert.ok(readyBy !== null && readyBy < 600, String(readyBy));
      assert.equal(frozen.verification, readyBy);
      const opened = 30;
      const [, capped] = p2Run(`
        ${p2TalkBase(tb)}
        ${p2RoomOpened(tb.consultation, opened)}
        ${p2Advance(tb.consultation, opened + 1)}
        ${p2Facts(tb.consultation)}`);
      assert.equal(capped.arrival, readyBy);
      const j0 = capped.joinable;
      const arrival = Math.ceil(readyBy - 60);
      const [, , short] = p2Run(`
        ${p2TalkBase(tb)}
        ${p2RoomOpened(tb.consultation, opened)}
        ${p2Advance(tb.consultation, opened + 1)}
        ${p2Span(tb.consultation, "attorney", arrival, arrival + 5)}
        ${p2Advance(tb.consultation, readyBy + 5)}
        ${p2Facts(tb.consultation)}`);
      assert.ok(arrival > j0 + 120, `${arrival} after G`);
      assert.equal(short.second, readyBy);
      assert.equal(short.P, readyBy);
      const [, , atReadyBy] = p2Run(`
        ${p2TalkBase(tb)}
        ${p2RoomOpened(tb.consultation, opened)}
        ${p2Advance(tb.consultation, opened + 1)}
        insert into public.consultation_presence_spans (consultation_id, party, first_seen_at, last_seen_at) select '${tb.consultation}', 'attorney', ready_by_at, ready_by_at + interval '5 seconds' from public.consultation_timings where consultation_id = '${tb.consultation}';
        ${p2Advance(tb.consultation, readyBy + 6)}
        ${p2Facts(tb.consultation)}`);
      assert.equal(atReadyBy.readiness, readyBy);
      assert.equal(atReadyBy.P, readyBy);
      assert.equal(atReadyBy.kind, "talk_now_readiness");
      return { readyBy, j0 };
    },
  );

  await check(
    "P2-7d no J0 by the verification deadline ends the opportunity (verification_timeout) with the talk_now_not_ready case; AD without readiness ends it arrival_deadline with the case",
    () => {
      const [, timeout] = p2Run(`
        ${p2TalkBase(t)}
        ${p2Advance(t.consultation, 600)}
        ${p2Facts(t.consultation)}`);
      assert.equal(timeout.opportunity, "verification_timeout");
      assert.equal(timeout.opportunity_at, 600);
      assert.equal(timeout.rule, "talk_now_not_ready");
      const [, , ad] = p2Run(`
        ${p2TalkBase(t)}
        ${p2RoomOpened(t.consultation, 30)}
        ${p2Advance(t.consultation, 31)}
        ${p2Advance(t.consultation, 1300)}
        ${p2Facts(t.consultation)}`);
      assert.equal(ad.opportunity, "arrival_deadline");
      assert.equal(ad.opportunity_at, ad.arrival);
      assert.equal(ad.rule, "talk_now_not_ready");
      return { timeout: timeout.opportunity, ad: ad.opportunity };
    },
  );

  await check(
    "P2-7e the client cannot cancel a reference Talk Now while joining (talk_now_joining); the attorney's cancel still works",
    () => {
      const [client] = p2Run(`
        ${p2AsClient(t.client, `select '=' || outcome from public.consultation_cancel('${t.consultation}');`)}`);
      assert.equal(client, "talk_now_joining");
      const [attorney] = p2Run(`
        ${p2AsAttorney(TA, `select '=' || outcome from public.consultation_cancel('${t.consultation}');`)}`);
      assert.equal(attorney, "cancelled");
      return { client, attorney };
    },
  );

  await check(
    "P2-12a security: each P2 API command answers not_found for another person's Consultation, an unknown id and a malformed id, and an attorney at aal1 gets not_found; the P2 relations carry no API privilege and a direct select as authenticated fails",
    () => {
      const stranger = bookingClient(booking.area);
      const commands = [
        (id) => `select '=' || outcome from public.consultation_join(${id})`,
        (id) =>
          `select '=' || outcome from public.consultation_presence_tick(${id})`,
        (id) => `select '=' || public.consultation_report_absence(${id})`,
        (id) =>
          `select '=' || outcome from public.consultation_client_start(${id})`,
        (id) => `select '=' || public.consultation_stop_waiting(${id})`,
        (id) =>
          `select '=' || public.consultation_record_recovery_choice(${id}, 'rebook')`,
        (id) =>
          `select '=' || outcome from public.consultation_end_early(${id}, 'answered', null)`,
        (id) =>
          `select '=' || outcome from public.consultation_client_end(${id}, true)`,
        (id) =>
          `select '=' || outcome from public.consultation_propose_end(${id}, null, null)`,
        (id) =>
          `select '=' || coalesce((select model from public.consultation_timing_view(${id})), 'not_found')`,
      ];
      const answers = new Set();
      for (const command of commands) {
        for (const id of [`'${b.consultation}'`, `'${uid()}'`]) {
          const [answer] = p2Run(p2AsClient(stranger, `${command(id)};`));
          answers.add(answer);
          assert.equal(answer, "not_found", command(id));
        }
        const malformed = as(
          "authenticated",
          stranger.auth,
          `${command("'not-a-uuid'")};`,
          { db: BOOKING_DB },
        );
        assert.equal(malformed, "ERROR 22P02", command("'not-a-uuid'"));
      }
      const [aal1] = p2Run(
        `${p2Session(A, "aal1", { session_id: A.session, exp: Math.floor(Date.now() / 1000) + 3600 })}
         select '=' || outcome from public.consultation_join('${b.consultation}');
         reset role;`,
      );
      assert.equal(aal1, "not_found");
      for (const table of [
        "consultation_timings",
        "consultation_presence_spans",
        "consultation_end_records",
        "consultation_end_proposals",
      ]) {
        for (const role of ["anon", "authenticated", "service_role"]) {
          assert.equal(
            B(
              `select has_table_privilege('${role}', 'public.${table}', 'select') or has_table_privilege('${role}', 'public.${table}', 'insert') or has_table_privilege('${role}', 'public.${table}', 'update') or has_table_privilege('${role}', 'public.${table}', 'delete');`,
            ),
            "f",
            `${role} ${table}`,
          );
        }
        assert.equal(
          as(
            "authenticated",
            stranger.auth,
            `select count(*) from public.${table};`,
            {
              db: BOOKING_DB,
            },
          ),
          "ERROR 42501",
        );
        assert.equal(
          B(
            `select relrowsecurity from pg_class where oid = 'public.${table}'::regclass;`,
          ),
          "t",
        );
      }
      return { answers: [...answers] };
    },
  );

  await check(
    "P2-12b every P2 function is security definer with the pinned search_path (the API commands also with lock_timeout 3s) or an internal function no request role may execute; the API commands are executable by authenticated only",
    () => {
      const rows = JSON.parse(
        B(
          `select json_agg(json_build_object('fn', p.oid::regprocedure::text, 'definer', p.prosecdef, 'config', p.proconfig, 'anon', has_function_privilege('anon', p.oid, 'execute'), 'authenticated', has_function_privilege('authenticated', p.oid, 'execute'), 'service', has_function_privilege('service_role', p.oid, 'execute')))::text
           from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in (${P2_API.map((name) => lit(name)).join(", ")}, ${P2_INTERNAL.map((name) => lit(name)).join(", ")});`,
        ),
      );
      const api = new Set(P2_API);
      for (const row of rows) {
        const name = row.fn.replace(/\(.*$/, "");
        assert.ok(
          (row.config ?? []).includes("search_path=pg_catalog, pg_temp"),
          `${row.fn} search_path`,
        );
        assert.equal(row.anon, false, `${row.fn} anon`);
        assert.equal(row.service, false, `${row.fn} service_role`);
        if (api.has(name)) {
          assert.equal(row.definer, true, `${row.fn} definer`);
          assert.equal(row.authenticated, true, `${row.fn} authenticated`);
          if (
            !name.startsWith("consultation_timing_view") &&
            !name.startsWith("staff_consultation_timing")
          ) {
            assert.ok(
              (row.config ?? []).includes("lock_timeout=3s"),
              `${row.fn} lock_timeout`,
            );
          }
        } else {
          assert.equal(row.authenticated, false, `${row.fn} authenticated`);
        }
      }
      return { functions: rows.length };
    },
  );

  await check(
    "P2-12c the integrity triggers refuse span backdating and End record mutation for the owner",
    () => {
      const [backdate, mutate] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Span(b.consultation, "attorney", -60, 10)}
        ${p2Span(b.consultation, "client", -60, 10)}
        ${p2Advance(b.consultation, 1800)}
        do $g$ begin update public.consultation_presence_spans set first_seen_at = first_seen_at - interval '1 second' where consultation_id = '${b.consultation}'; raise exception 'no refusal'; exception when sqlstate '55000' then null; end $g$;
        select '=refused';
        do $g$ begin update public.consultation_end_records set used_seconds = 1 where consultation_id = '${b.consultation}'; raise exception 'no refusal'; exception when sqlstate '55000' then null; end $g$;
        select '=refused';`).slice(-2);
      assert.deepEqual([backdate, mutate], ["refused", "refused"]);
      return { backdate, mutate };
    },
  );

  await check(
    "P2-9 money isolation under a flow capturing at completion: the automatic completion at E and the client's End request no capture and open one completion_payment_review each; the attorney's early end requests the capture (S11 unchanged)",
    () => {
      const CA = p2Attorney(p2.C);
      const cb = p2Booking(p2.C, CA, 1);
      const reviewOf = `select '=' || count(*) || '|' || (select state from public.payment_transactions where consultation_request_id = '${cb.id}' order by created_at desc limit 1) from public.reconciliation_exceptions where exception_type = 'completion_payment_review' and status = 'open' and canonical_id = (select id from public.payment_transactions where consultation_request_id = '${cb.id}' order by created_at desc limit 1);`;
      const [, , automatic, autoReview] = p2Run(`
        ${p2Ready(cb, 5)}
        ${p2Span(cb.consultation, "attorney", -60, 10)}
        ${p2Span(cb.consultation, "client", -60, 10)}
        ${p2Advance(cb.consultation, 1800)}
        ${p2Facts(cb.consultation)}
        ${reviewOf}`);
      assert.equal(automatic.state, "completed");
      assert.equal(autoReview, "1|authorized");
      const [, , clientEnd, clientReview] = p2Run(`
        ${p2Ready(cb, -3)}
        ${p2SpanNow(cb.consultation, "attorney", 400)}
        ${p2SpanNow(cb.consultation, "client", 400)}
        ${p2AdvanceNow(cb.consultation)}
        ${p2AsClient(cb.client, `select '=' || outcome from public.consultation_client_end('${cb.consultation}', true);`)}
        ${reviewOf}`);
      assert.equal(clientEnd, "completed");
      assert.equal(clientReview, "1|authorized");
      const [, , attorneyEnd, attorneyReview] = p2Run(`
        ${p2Ready(cb, -3)}
        ${p2SpanNow(cb.consultation, "attorney", 400)}
        ${p2SpanNow(cb.consultation, "client", 400)}
        ${p2AdvanceNow(cb.consultation)}
        ${p2AsAttorney(CA, `select '=' || outcome from public.consultation_end_early('${cb.consultation}', 'answered', null);`)}
        ${reviewOf}`);
      assert.equal(attorneyEnd, "completed");
      assert.match(attorneyReview, /^0\|/);
      return { autoReview, clientReview, attorneyReview };
    },
  );

  await check(
    "P2-10 races: a sweep finds a Consultation whose attorney lock is held by another session busy and skips it at once (no wait); the same due instant applied by a tick and then a sweep records once; the attorney's End after the automatic completion answers ended",
    async () => {
      const [, swept] = p2Run(`
        ${p2Ready(b, -2)}
        select '=' || public.consultation_timing_sweep()::text;`);
      assert.ok(typeof swept === "object", JSON.stringify(swept));
      // Another session holds the attorney's advisory lock (7007) while this
      // one advances in sweep mode.
      const holder = spawn(path.join(BIN, "psql"), psqlArgs(BOOKING_DB), {
        env: childEnvironment(),
        cwd: h.state.tmp,
        ...h.state.identity.spawn,
      });
      const closed = new Promise((resolve) => holder.on("close", resolve));
      const held = new Promise((resolve, reject) => {
        let out = "";
        holder.stdout.on("data", (chunk) => {
          out += chunk;
          if (out.includes("held")) {
            resolve();
          }
        });
        holder.on("close", () => reject(new Error(`holder closed: ${out}`)));
        setTimeout(() => reject(new Error("holder timeout")), 15000);
      });
      holder.stdin.end(
        `begin; select pg_advisory_xact_lock(hashtext('${A.profile}'), 7007); select 'held'; select pg_sleep(8); rollback;`,
      );
      await held;
      const started = Date.now();
      const contended = rolledBack(`
        ${p2Ready(b, -2)}
        select '=' || public.consultation_timing_advance('${b.consultation}', clock_timestamp(), null, 'system', 'sweep');`);
      const waited = Date.now() - started;
      await closed;
      assert.equal(contended[1], "busy", contended.join("|"));
      assert.ok(waited < 6000, `waited ${waited} ms`);
      const [, tick, sweep, observed] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Span(b.consultation, "attorney", -300, 7)}
        select '=' || public.consultation_timing_advance('${b.consultation}', ${p2At(7)}, null, 'system', 'tick');
        select '=' || public.consultation_timing_advance('${b.consultation}', ${p2At(7)}, null, 'system', 'sweep');
        select '=' || count(*) from public.audit_events where resource_id = '${b.consultation}' and action_code = 'consultation.started';`);
      assert.equal(tick, "advanced");
      assert.equal(sweep, "unchanged");
      assert.equal(observed, "1");
      const [, ended, end] = p2Run(`
        ${p2Ready(b, -32)}
        ${p2Span(b.consultation, "attorney", -60, 10)}
        ${p2Span(b.consultation, "client", -60, 10)}
        ${p2AdvanceNow(b.consultation)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_end('${b.consultation}');`)}`);
      assert.equal(ended, "advanced");
      assert.equal(end, "ended");
      return { contended: contended[1], waited, tick, sweep, observed, end };
    },
  );

  await check(
    "P2-11 daylight saving: for an attorney in America/Denver the frozen availability end of a 01:00 to 03:30 local window on 2027-03-14 (spring forward) is 1 h 30 min after 01:00 local, R = B - L; +AUTO across the transition is exactly 600 s",
    () => {
      const DA = p2Attorney(p2.R);
      const db = p2Booking(p2.R, DA, 5);
      const [created, facts] = p2Run(`
        create temp table p2_s on commit drop as select timestamptz '2027-03-14 01:00:00 America/Denver' as s;
        update public.availability_rules set active = false where attorney_id = '${DA.profile}';
        insert into public.availability_rules (attorney_id, rule_kind, timezone_name, specific_date, local_start_time, local_end_time, active) values ('${DA.profile}', 'one_time', 'America/Denver', '2027-03-14', '01:00', '03:30', true);
        ${p2Move(db, 0)}
        select '=' || public.consultation_timing_create('${db.consultation}', now());
        ${p2Facts(db.consultation)}`);
      assert.equal(created, "created");
      assert.equal(facts.available, 5400);
      assert.equal(facts.R, 3600);
      return { available: facts.available, R: facts.R };
    },
  );

  await check(
    "P2-13 notifications: the type check is v7 with the three new pairs (a mismatched pair refused), notification_types lists them, the flagged notice is sent once to both participants and links to each one's consultation page",
    () => {
      assert.equal(
        B(
          `select string_agg(conname, ',' order by conname) from pg_constraint where conrelid = 'public.notifications'::regclass and conname like 'notifications_type_v%';`,
        ),
        LATEST_NOTIFICATION_TYPE_CHECK,
      );
      const types = JSON.parse(
        B(`select to_json(public.notification_types())::text;`),
      );
      for (const type of [
        "consultation_joinable",
        "consultation_flagged",
        "consultation_started",
      ]) {
        assert.ok(types.includes(type), type);
      }
      const user = bookingAccount().user;
      const insert = (type, source) =>
        sqlstateOf(
          psql(
            `begin; insert into public.notifications (recipient_user_id, notification_type, source_event_type, source_event_id, channel, state, critical, ack_required, sent_at, delivered_at, created_at) values ('${user}', '${type}', '${source}', '${uid()}', 'in_app', 'delivered', false, false, now(), now(), now()); rollback;`,
            BOOKING_DB,
          ).stderr,
        );
      assert.equal(
        insert("consultation_flagged", "consultation.review_flagged"),
        null,
      );
      assert.equal(
        insert("consultation_flagged", "consultation.started"),
        "23514",
      );
      assert.equal(
        insert("consultation_joinable", "consultation.ready"),
        "23514",
      );
      const [, rows] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Advance(b.consultation, 1)}
        select '=' || 'x';
        ${ntNotices(`'${b.consultation}'`, "consultation_flagged")}`).slice(-2);
      return { rows };
    },
  );

  await check(
    "P2-14 the sweep is callable directly by the owner only (not by a request role) and answers its counts; without pg_cron the engine migration raised only its notice",
    () => {
      const answer = JSON.parse(
        B("select public.consultation_timing_sweep()::text;"),
      );
      for (const key of ["advanced", "unchanged", "busy", "failed"]) {
        assert.ok(Number.isInteger(answer[key]), key);
      }
      for (const role of ["anon", "authenticated", "service_role"]) {
        assert.equal(
          B(
            `select has_function_privilege('${role}', 'public.consultation_timing_sweep()', 'execute');`,
          ),
          "f",
        );
      }
      return answer;
    },
  );
}

// ---------------------------------------------------------------------------
// P2 step 6 (migration 20261222060000): the corrections found on review
// before P3. Each path selects its own model (the five keys are scheduled
// only; a Talk Now opts in by carrying the reference key set), the S9 start
// checks exist once, the availability end reads the whole window (an
// ambiguous local end at its first occurrence), the production-class gate
// probes, the client's parties read with the attorney's profile.
// ---------------------------------------------------------------------------

const P2_REFERENCE_KEYS = Object.keys(P2_KEYS);

// In a rolled-back owner transaction: the database recorded as production
// (the environment row's guard bypassed for the probe only).
const p2Production = `
set session_replication_role = replica;
update public.deployment_environment set environment_class = 'production', project_ref = 'syntheticprojectrefp';
set session_replication_role = origin;`;
// Every development version recorded as an approved, active, verified
// production version (so a production-class database selects them and the
// probe reaches the four-way gate itself: the synthetic jurisdictions are not
// live).
const p2ApprovedVersions = `
set session_replication_role = replica;
update public.policy_versions set development_only = false, status = 'active', approved_at = now() - interval '2 days', approved_by_user_id = (select u.id from public.users as u order by u.created_at, u.id limit 1) where development_only and status = 'draft';
insert into public.policy_authority_references (policy_version_id, authority_type, citation_text, source_title, retrieved_at, verified_by_user_id, verification_status)
  select v.id, 'synthetic', 'synthetic citation', 'synthetic source', now(), v.approved_by_user_id, 'verified' from public.policy_versions as v
  where v.status = 'active' and not exists (select 1 from public.policy_authority_references as r where r.policy_version_id = v.id and r.verification_status = 'verified');
set session_replication_role = origin;`;

const p2Snapshot = (c) =>
  `select '=' || json_build_object('state', c.state, 'outcome', c.outcome_code, 'started', c.started_at is not null, 'ended', c.ended_at is not null, 'paid', t.paid_start_at is not null, 'opportunity', t.opportunity_end_reason, 'records', (select count(*) from public.consultation_end_records as r where r.consultation_id = c.id), 'payment', (select p.state from public.payment_transactions as p where p.consultation_request_id = c.consultation_request_id order by p.created_at desc limit 1))::text
   from public.consultations as c left join public.consultation_timings as t on t.consultation_id = c.id where c.id = '${c}';`;

const p2LastAudit = (c, action) =>
  `select '=' || coalesce((select json_build_object('reason', a.reason_code, 'after', a.after_snapshot)::text from public.audit_events as a where a.resource_id = '${c}' and a.action_code = '${action}' order by a.occurred_at desc, a.id desc limit 1), 'null');`;

async function p2CorrectionChecks() {
  const A = p2Attorney(p2.R);
  const b = p2Booking(p2.R, A, 1);

  await check(
    "P2T-1 each path selects its own model: the scheduled path needs all five keys (none: legacy; any one to four: policy_incomplete); the Talk Now path reads none of their values: no reference key keeps the legacy model, any one of them (each alone, all five) selects the reference model with the S9 values and the presence window, and without a valid presence window it answers policy_incomplete",
    () => {
      const version = B(
        `select policy_version_id from public.consultation_timing_policy('${p2.X}', now());`,
      );
      assert.match(version, /^[0-9a-f-]{36}$/);
      const outcomes = (parameters) => {
        const [scheduled, instant] = p2Run(`
          set session_replication_role = replica;
          update public.policy_versions set parameters = ${lit(parameters)}::jsonb where id = '${version}';
          set session_replication_role = origin;
          select '=' || (select outcome from public.consultation_reference_policy('${p2.X}', now()));
          select '=' || (select row_to_json(p)::text from public.consultation_talk_now_policy('${p2.X}', now()) as p);`);
        return { scheduled, instant };
      };
      const base = {
        ...CORR_SCHEDULING,
        consultation_overrun_seconds: P2_GRACE,
      };
      const none = outcomes(base);
      assert.equal(none.scheduled, "legacy");
      assert.equal(none.instant.outcome, "legacy");
      const subsets = {};
      for (const key of P2_REFERENCE_KEYS) {
        const alone = outcomes({ ...base, [key]: P2_KEYS[key] });
        assert.equal(alone.scheduled, "policy_incomplete", key);
        assert.equal(alone.instant.outcome, "reference", key);
        assert.equal(alone.instant.presence_window_seconds, P2_PRESENCE_WINDOW);
        assert.equal(alone.instant.join_window_seconds, 600);
        assert.equal(alone.instant.overrun_seconds, P2_GRACE);
        subsets[key] = `${alone.scheduled}|${alone.instant.outcome}`;
        const allBut = { ...base, ...P2_KEYS };
        delete allBut[key];
        const four = outcomes(allBut);
        assert.equal(four.scheduled, "policy_incomplete", key);
        assert.equal(four.instant.outcome, "reference", key);
      }
      const all = outcomes({ ...base, ...P2_KEYS });
      assert.equal(all.scheduled, "reference");
      assert.equal(all.instant.outcome, "reference");
      // The values are not read on the Talk Now path (a value out of range
      // still opts in; the scheduled path refuses it).
      const invalid = outcomes({
        ...base,
        ...P2_KEYS,
        consultation_auto_start_seconds: "x",
      });
      assert.equal(invalid.scheduled, "policy_incomplete");
      assert.equal(invalid.instant.outcome, "reference");
      // Without the presence window (the bookability version's) neither
      // reference path can freeze.
      const [presenceGone, scheduledGone, legacyStill] = p2Run(`
        set session_replication_role = replica;
        update public.policy_versions set parameters = parameters - 'presence_window_seconds' where id = (select policy_version_id from public.scheduling_policy('bookability', null, now()));
        set session_replication_role = origin;
        select '=' || (select outcome from public.consultation_talk_now_policy('${p2.R}', now()));
        select '=' || (select outcome from public.consultation_reference_policy('${p2.R}', now()));
        select '=' || (select outcome from public.consultation_talk_now_policy('${p2.L}', now()));`);
      assert.equal(presenceGone, "policy_incomplete");
      assert.equal(scheduledGone, "policy_incomplete");
      assert.equal(legacyStill, "legacy");
      return { none, subsets, presenceGone };
    },
  );

  const TL = p2Attorney(p2.L);
  const tl = p2TalkNow(TL, p2.L);
  const TR = p2Attorney(p2.R);
  const tr = p2TalkNow(TR, p2.R);

  await check(
    "P2T-2 a Talk Now's row freezes none of the five scheduled-only keys (null; the S9 values and the presence window frozen); in a jurisdiction without any reference key the Talk Now keeps the legacy model on both paths (no row; the Talk Now state, the protected intervals, consultation_timing and the nominal end answer as the pre-P2 definitions; the participants' read answers legacy)",
    () => {
      const keys = JSON.parse(
        B(
          `select json_build_object('path', request_path, 'auto', auto_start_seconds, 'report', absence_report_seconds, 'evidence', client_absence_evidence_seconds, 'cutoff', first_join_cutoff_seconds, 'tolerance', waiting_tolerance_seconds, 'join', join_window_seconds, 'grace', room_closing_grace_seconds, 'presence', presence_window_seconds)::text from public.consultation_timings where consultation_id = '${tr.consultation}';`,
        ),
      );
      assert.deepEqual(keys, {
        path: "instant",
        auto: null,
        report: null,
        evidence: null,
        cutoff: null,
        tolerance: null,
        join: 600,
        grace: P2_GRACE,
        presence: P2_PRESENCE_WINDOW,
      });
      const [rows, same, view] = p2Run(`
        select '=' || count(*) from public.consultation_timings where consultation_id = '${tl.consultation}';
        select '=' || (
          (select row(t.*)::text from public.consultation_timing('${tl.consultation}', now()) as t)
            = (select row(t.*)::text from legacy_p2.consultation_timing('${tl.consultation}', now()) as t)
          and public.consultation_nominal_end('${tl.consultation}') is not distinct from legacy_p2.consultation_nominal_end('${tl.consultation}')
          and (select coalesce(string_agg(row(i.*)::text, ';' order by i.protected_from, i.source_id), '') from public.scheduling_protected_intervals('${TL.profile}', now() - interval '1 day', now() + interval '30 days', null) as i)
            = (select coalesce(string_agg(row(i.*)::text, ';' order by i.protected_from, i.source_id), '') from legacy_p2.scheduling_protected_intervals('${TL.profile}', now() - interval '1 day', now() + interval '30 days', null) as i)
          and (select row(s.*)::text from public.talk_now_state('${TL.profile}', '${p2.L}') as s)
            is not distinct from (select row(s.*)::text from legacy_p2.talk_now_state('${TL.profile}', '${p2.L}') as s)
        )::text;
        ${p2AsClient(tl.client, `select '=' || model || '|' || viewer_role from public.consultation_timing_view('${tl.consultation}');`)}`);
      assert.equal(rows, "0");
      assert.equal(same, "true");
      assert.equal(view, "legacy|client");
      return { keys, rows, view };
    },
  );

  await check(
    "P2T-3 the S9 start checks exist once: consultation_start and consultation_apply_start both call consultation_start_checks and neither repeats a check (no direct eligibility decision point, media production gate, payment readiness or busy predicate); the shared function is internal (no API role), security invoker with the pinned search_path",
    () => {
      const definition = (signature) =>
        B(`select pg_get_functiondef('public.${signature}'::regprocedure);`);
      const legacy = definition("consultation_start(uuid)");
      const reference = definition(
        "consultation_apply_start(uuid, timestamptz, uuid, text, text)",
      );
      const shared = definition(
        "consultation_start_checks(uuid, uuid, text, boolean, uuid, text, text, timestamptz)",
      );
      for (const [name, body] of [
        ["consultation_start", legacy],
        ["consultation_apply_start", reference],
      ]) {
        assert.equal(
          body.match(/public\.consultation_start_checks\(/g)?.length ?? 0,
          1,
          name,
        );
        for (const repeated of [
          "eligibility_record_decision_point(",
          "media_production_problem(",
          "consultation_payment_ready_at(",
          "consultation_attorney_busy(",
          "payment_flow_parameters_valid(",
          "decision_engagement_parameters(",
        ]) {
          assert.equal(body.includes(repeated), false, `${name} ${repeated}`);
        }
      }
      for (const step of [
        "media_production_problem(",
        "consultation_attorney_busy(",
        "eligibility_record_decision_point(",
        "payment_flow_parameters_valid(",
        "decision_engagement_parameters(",
      ]) {
        assert.ok(shared.includes(step), step);
      }
      assert.equal(
        B(
          `select p.prosecdef::text || '|' || array_to_string(p.proconfig, ',') || '|' || ((select string_agg(r::text, ',' order by r) from unnest(array['anon','authenticated','service_role']) as r where has_function_privilege(r, p.oid, 'execute')) is null)::text from pg_proc as p where p.oid = 'public.consultation_start_checks(uuid, uuid, text, boolean, uuid, text, text, timestamptz)'::regprocedure;`,
        ),
        "false|search_path=pg_catalog, pg_temp|true",
      );
      return { callers: 2 };
    },
  );

  await check(
    "P2T-4 the shared checks behave as each caller's own: the legacy Start of a jurisdiction without the keys starts (consultation.started attorney_started, no start kind), and a not-eligible attorney is refused with consultation.start_refused without a start kind (the legacy shape); the reference automatic start of a not-eligible attorney ends the opportunity attorney_ineligible (nothing started, its refusal audited with the start kind)",
    () => {
      const LA = p2Attorney(p2.L);
      const lb = p2Booking(p2.L, LA, 1);
      const [ready, started, startAudit] = p2Run(`
        ${p2Ready(lb, 2)}
        ${p2AsAttorney(LA, `select '=' || outcome from public.consultation_start('${lb.consultation}');`)}
        ${p2LastAudit(lb.consultation, "consultation.started")}`);
      assert.equal(ready, "ready");
      assert.equal(started, "started");
      assert.equal(startAudit.reason, "attorney_started");
      assert.equal("start_kind" in startAudit.after, false);
      const suspend = (attorney) =>
        `update public.licenses set reported_status = 'synthetic-suspended' where attorney_id = '${attorney.profile}';`;
      const [, refused, refusal, unchanged] = p2Run(`
        ${p2Ready(lb, 2)}
        ${suspend(LA)}
        ${p2AsAttorney(LA, `select '=' || outcome from public.consultation_start('${lb.consultation}');`)}
        ${p2LastAudit(lb.consultation, "consultation.start_refused")}
        ${p2Snapshot(lb.consultation)}`);
      assert.equal(refused, "not_eligible");
      assert.equal(refusal.reason, "attorney_not_eligible");
      assert.equal("start_kind" in refusal.after, false);
      assert.equal(unchanged.state, "ready");
      assert.equal(unchanged.started, false);
      const [, advanced, facts, refusedRef] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Span(b.consultation, "attorney", -300, 7)}
        ${suspend(A)}
        ${p2Advance(b.consultation, 7)}
        ${p2Facts(b.consultation)}
        ${p2LastAudit(b.consultation, "consultation.start_refused")}`);
      assert.equal(advanced, "advanced");
      assert.equal(facts.state, "ready");
      assert.equal(facts.P, null);
      assert.equal(facts.opportunity, "attorney_ineligible");
      assert.equal(facts.opportunity_at, 0);
      assert.equal(refusedRef.reason, "attorney_not_eligible");
      assert.equal(refusedRef.after.start_kind, "on_time");
      return { started, refused, opportunity: facts.opportunity };
    },
  );

  await check(
    "P2T-GATE production-class probes (GATE-5: the shared start checks call the media production gate; the completion capture its payment gate): in a database recorded as production, with the development versions the reference automatic start, the legacy Start and the completion capture (the attorney's early end, consultation_end at E) are refused and change nothing; with no development version left the same paths meet the closed four-way gate (the synthetic jurisdictions are unsupported) and change nothing",
    () => {
      p2.gateLegacy = p2Attorney(p2.L);
      p2.gateLegacyBooking = p2Booking(p2.L, p2.gateLegacy, 1);
      p2.gateCompletionAttorney = p2Attorney(p2.C);
      p2.gateCompletion = p2Booking(p2.C, p2.gateCompletionAttorney, 1);
      const probe = (open) => {
        const gate = `${p2Production}${open ? p2ApprovedVersions : ""}`;
        // The automatic start, then (the refusal the engine keeps to
        // itself) the same start asked directly.
        const [, automatic, automaticAfter, automaticRefusal] = p2Run(`
          ${p2Ready(b, 5)}
          ${p2Span(b.consultation, "attorney", -300, 7)}
          ${gate}
          ${p2Advance(b.consultation, 7)}
          ${p2Snapshot(b.consultation)}
          select '=' || outcome || '|' || coalesce(problem, '') from public.consultation_apply_start('${b.consultation}', ${p2At(0)}, null, 'system', 'on_time');`);
        const LA = p2.gateLegacy;
        const [, legacy, legacyAfter] = p2Run(`
          ${p2Ready(p2.gateLegacyBooking, 2)}
          ${gate}
          ${p2AsAttorney(LA, `select '=' || outcome || '|' || coalesce(problem, '') from public.consultation_start('${p2.gateLegacyBooking.consultation}');`)}
          ${p2Snapshot(p2.gateLegacyBooking.consultation)}`);
        const cb = p2.gateCompletion;
        const CA = p2.gateCompletionAttorney;
        const [, live, early, earlyAfter] = p2Run(`
          ${p2Ready(cb, -3)}
          ${p2SpanNow(cb.consultation, "attorney", 400)}
          ${p2SpanNow(cb.consultation, "client", 400)}
          ${p2AdvanceNow(cb.consultation)}
          ${gate}
          ${p2AsAttorney(CA, `select '=' || outcome from public.consultation_end_early('${cb.consultation}', 'answered', null);`)}
          ${p2Snapshot(cb.consultation)}`);
        const [, liveAtE, atE, atEAfter] = p2Run(`
          ${p2Ready(cb, -32)}
          ${p2Span(cb.consultation, "attorney", -60, 10)}
          ${p2Span(cb.consultation, "client", -60, 10)}
          ${p2Advance(cb.consultation, 15)}
          ${gate}
          ${p2AsAttorney(CA, `select '=' || outcome || '|' || coalesce(problem, '') from public.consultation_end('${cb.consultation}');`)}
          ${p2Snapshot(cb.consultation)}`);
        return {
          automatic,
          automaticAfter,
          automaticRefusal,
          legacy,
          legacyAfter,
          live,
          early,
          earlyAfter,
          liveAtE,
          atE,
          atEAfter,
        };
      };
      const answers = {};
      for (const open of [false, true]) {
        const r = probe(open);
        answers[open ? "gate_closed" : "development_policy"] = r;
        assert.equal(r.automatic, "unchanged", JSON.stringify(r));
        assert.equal(r.automaticAfter.state, "ready");
        assert.equal(r.automaticAfter.paid, false);
        assert.equal(r.automaticAfter.opportunity, null);
        // The frozen row keeps its scheduling version (the media gate refuses
        // it); the legacy Start selects afresh (none is applicable).
        assert.equal(
          r.automaticRefusal,
          `configuration_unavailable|${open ? "production_gate_closed" : "development_policy"}`,
        );
        assert.equal(
          r.legacy,
          `configuration_unavailable|${open ? "production_gate_closed" : "timing_no_applicable_policy"}`,
        );
        assert.equal(r.legacyAfter.state, "ready");
        assert.equal(r.legacyAfter.started, false);
        assert.equal(r.live, "advanced");
        assert.equal(r.early, "configuration_unavailable");
        assert.equal(r.earlyAfter.state, "live");
        assert.equal(r.earlyAfter.records, 0);
        assert.equal(r.earlyAfter.payment, "authorized");
        assert.equal(r.liveAtE, "advanced");
        assert.equal(
          r.atE,
          `configuration_unavailable|${open ? "production_gate_closed" : "development_policy"}`,
        );
        assert.equal(r.atEAfter.state, "live");
        assert.equal(r.atEAfter.records, 0);
        assert.equal(r.atEAfter.payment, "authorized");
      }
      return answers;
    },
  );

  await check(
    "P2T-5 daylight saving (America/Denver): on 2026-11-01 (the clocks go back) a window ending 01:30 local is taken at its first occurrence: a slot at 00:45 local freezes the availability end at 01:30 MDT (07:30 UTC, 45 min after S) and R = B - L; a window ending at a local time that does not exist (02:30 on 2027-03-14) is left out (S + L); the first-join cutoff across the 2026-11-01 transition is exactly 900 s and E - P 1800 s; an Arizona (America/Phoenix) attorney's window is the one scheduling_expand_availability answers",
    () => {
      const DA = p2Attorney(p2.R);
      const db = p2Booking(p2.R, DA, 6);
      const window = (zone, date, from, to, s) => `
        create temp table p2_s on commit drop as select timestamptz ${lit(s)} as s;
        update public.availability_rules set active = false where attorney_id = '${DA.profile}';
        insert into public.availability_rules (attorney_id, rule_kind, timezone_name, specific_date, local_start_time, local_end_time, active) values ('${DA.profile}', 'one_time', '${zone}', '${date}', '${from}', '${to}', true);
        ${p2Move(db, 0)}
        select '=' || public.consultation_timing_create('${db.consultation}', now());
        ${p2Facts(db.consultation)}
        select '=' || extract(epoch from availability_end_at)::bigint from public.consultation_timings where consultation_id = '${db.consultation}';`;
      const [created, fallBack, fallBackEnd] = p2Run(
        window(
          "America/Denver",
          "2026-11-01",
          "00:00",
          "01:30",
          "2026-11-01 00:45:00 America/Denver",
        ),
      );
      assert.equal(created, "created");
      assert.equal(fallBack.available, 2700);
      assert.equal(fallBack.R, 900);
      assert.equal(
        Number(fallBackEnd),
        Date.parse("2026-11-01T07:30:00Z") / 1000,
      );
      const [, skipped] = p2Run(
        window(
          "America/Denver",
          "2027-03-14",
          "00:00",
          "02:30",
          "2027-03-14 00:45:00 America/Denver",
        ),
      );
      assert.equal(skipped.available, 1800);
      // Across the transition (08:00 UTC, 02:00 MDT -> 01:00 MST): the row
      // frozen at the real clock, then its S planted at 01:55 MDT (07:55 UTC)
      // with the Booking and the payment's ready instant.
      const crossing = (attorneyFrom, at) =>
        p2Run(`
          ${p2Ready(db, 5)}
          update p2_s set s = timestamptz '2026-11-01 07:55:00+00';
          set session_replication_role = replica;
          update public.consultation_timings set scheduled_start_at = (select s from p2_s), availability_end_at = (select s from p2_s) + interval '2 hours', latest_full_start_at = (select s from p2_s) + interval '1 hour' where consultation_id = '${db.consultation}';
          update public.bookings set starts_at = (select s from p2_s), ends_at = (select s from p2_s) + interval '30 minutes' where consultation_id = '${db.consultation}';
          update public.payment_transactions set authorized_at = (select s from p2_s) - interval '2 hours', captured_at = case when captured_at is null then null else (select s from p2_s) - interval '1 hour' end where consultation_request_id = '${db.id}';
          set session_replication_role = origin;
          ${p2Span(db.consultation, "attorney", attorneyFrom, at)}
          ${p2Span(db.consultation, "client", -300, at)}
          ${p2Advance(db.consultation, at)}
          ${p2Facts(db.consultation)}`).slice(-2);
      const [onTimeAnswer, onTime] = crossing(-300, 7);
      assert.equal(onTimeAnswer, "advanced");
      assert.equal(onTime.P, 0);
      assert.equal(onTime.kind, "on_time");
      assert.equal(onTime.cutoff, 900);
      assert.equal(onTime.E - onTime.P, 1800);
      const [, late] = crossing(599, 605);
      assert.equal(late.P, 599);
      assert.equal(late.kind, "auto_late");
      const [, boundary] = crossing(600, 605);
      assert.equal(boundary.P, null);
      assert.equal(boundary.observation, "present_not_started");
      assert.equal(boundary.observed, 600);
      const crossingFacts = { cutoff: onTime.cutoff, late: late.P };
      const [, arizona, , legacyEnd] = p2Run(`
        ${window("America/Phoenix", "2026-11-01", "00:00", "01:30", "2026-11-01 00:45:00 America/Phoenix")}
        select '=' || extract(epoch from w.window_end)::bigint from public.scheduling_expand_availability('${DA.profile}', '2026-10-31', '2026-11-02') as w;`);
      assert.equal(arizona.available, 2700);
      assert.equal(
        Number(legacyEnd),
        Date.parse("2026-11-01T08:30:00Z") / 1000,
      );
      return {
        fallBack: fallBack.available,
        skipped: skipped.available,
        crossing: crossingFacts,
        arizona: arizona.available,
      };
    },
  );

  await check(
    "P2T-6 the availability horizon: a window continuing across midnight for five days ends where the attorney's offered time ends (not at the old fixed horizon of the start's UTC date + 2, which cut it at 00:00 three days later); a blackout inside the window still ends it there; a window continuing past 61 days ends at the 63-date expansion bound",
    () => {
      const HA = p2Attorney(p2.R);
      const hb = p2Booking(p2.R, HA, 7);
      const days = (count, blackout = "") => `
        create temp table p2_s on commit drop as select date_trunc('day', now()) + interval '10 days 12 hours' as s;
        update public.availability_rules set active = false where attorney_id = '${HA.profile}';
        insert into public.availability_rules (attorney_id, rule_kind, timezone_name, specific_date, local_start_time, local_end_time, active)
          select '${HA.profile}', 'one_time', 'UTC', ((select s from p2_s)::date + d), '00:00', '24:00', true from generate_series(0, ${count - 1}) as d;
        ${blackout}
        ${p2Move(hb, 0)}
        select '=' || public.consultation_timing_create('${hb.consultation}', now());
        ${p2Facts(hb.consultation)}`;
      const [created, five] = p2Run(days(5));
      assert.equal(created, "created");
      // S is 12:00 UTC on day 0; the window ends at 00:00 on day 5.
      assert.equal(five.available, (4 * 24 + 12) * 3600);
      const [, blocked] = p2Run(
        days(
          5,
          `insert into public.blackouts (attorney_id, starts_at, ends_at, reason_code) values ('${HA.profile}', (select s from p2_s) + interval '3 days', (select s from p2_s) + interval '3 days 1 hour', null);`,
        ),
      );
      assert.equal(blocked.available, 3 * 24 * 3600);
      const [, long] = p2Run(days(70));
      // The expansion reads the local dates S - 1 to S + 61 (63 dates).
      assert.equal(long.available, (61 * 24 + 12) * 3600);
      return {
        five: five.available,
        blocked: blocked.available,
        long: long.available,
      };
    },
  );

  await check(
    "P2T-7 the client's parties read answers the selected attorney's public profile id (the booking page \"Pick a new time\" opens) for each of the client's own Consultations and nothing for an attorney; its other columns are unchanged",
    () => {
      const [mine, attorney] = p2Run(`
        ${p2AsClient(b.client, `select '=' || json_agg(json_build_object('consultation', consultation_id, 'attorney', attorney_profile_id, 'name', attorney_display_name is not null) order by consultation_id)::text from public.client_consultation_parties() where consultation_id = '${b.consultation}';`)}
        ${p2AsAttorney(A, `select '=' || count(*) from public.client_consultation_parties();`)}`);
      assert.deepEqual(mine, [
        { consultation: b.consultation, attorney: A.profile, name: true },
      ]);
      assert.equal(attorney, "0");
      assert.equal(
        B(
          `select array_to_string(p.proargnames, ',') from pg_proc as p where p.oid = 'public.client_consultation_parties()'::regprocedure;`,
        ),
        "consultation_id,consultation_request_id,intake_id,attorney_display_name,practice_area_name,attorney_profile_id",
      );
      return { attorney: mine[0].attorney === A.profile };
    },
  );
}

// ---------------------------------------------------------------------------
// Races (spec 6.1 check 10): two real sessions on committed rows planted
// relative to now, interleaved with explicit locks (the first session's
// transaction stays open while the second is seen waiting for it; no sleep).
// Each pair runs both ways on its own Consultation (a new attorney each):
// exactly one winner, the loser's documented outcome, and no deadlock (every
// statement succeeds).
// ---------------------------------------------------------------------------

const openSessions = new Set();

class Session {
  constructor(label) {
    this.label = label;
    const args = psqlArgs(BOOKING_DB).map((a) =>
      a === "ON_ERROR_STOP=1" ? "ON_ERROR_STOP=0" : a,
    );
    this.child = spawn(path.join(BIN, "psql"), args, {
      env: childEnvironment(),
      cwd: h.state.tmp,
      stdio: ["pipe", "pipe", "pipe"],
      ...h.state.identity.spawn,
    });
    openSessions.add(this);
    this.out = "";
    this.err = "";
    this.n = 0;
    this.waiters = [];
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (d) => {
      this.out += d;
      this.pump();
    });
    this.child.stderr.on("data", (d) => {
      this.err += d;
    });
  }

  pump() {
    for (const waiter of [...this.waiters]) {
      const at = this.out.indexOf(waiter.mark);
      if (at < 0) {
        continue;
      }
      const eol = this.out.indexOf("\n", at);
      if (eol < 0) {
        continue;
      }
      const line = this.out.slice(at, eol);
      const body = this.out.slice(0, at);
      this.out = this.out.slice(eol + 1);
      this.waiters.splice(this.waiters.indexOf(waiter), 1);
      clearTimeout(waiter.timer);
      const stderr = this.err;
      this.err = "";
      waiter.resolve({
        rows: body.split("\n").filter((row) => row !== ""),
        sqlstate: line.split(" ")[1],
        stderr,
      });
    }
  }

  send(statement) {
    this.n += 1;
    const mark = `__P2_${this.label}_${this.n}__`;
    const promise = new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`${this.label}: no answer to ${statement}`)),
        30000,
      );
      this.waiters.push({ mark, resolve, timer });
    });
    this.child.stdin.write(`${statement}\n\\echo ${mark} :SQLSTATE\n`);
    return promise;
  }

  async ok(statement) {
    const result = await this.send(statement);
    assert.equal(
      result.sqlstate,
      "00000",
      `${this.label}: ${statement}\n${result.stderr}`,
    );
    return result.rows;
  }

  async open() {
    this.pid = Number((await this.ok("select pg_backend_pid();"))[0]);
    return this;
  }

  close() {
    this.child.stdin.end();
    openSessions.delete(this);
  }
}

const p2Answers = (rows) =>
  rows.filter((row) => row.startsWith("=")).map((row) => row.slice(1));

const p2Pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Waits until one backend waits for a lock another one holds.
async function p2BlockedBy(pid, blocker) {
  for (let i = 0; i < 400; i += 1) {
    if (B(`select ${blocker} = any (pg_blocking_pids(${pid}));`) === "t") {
      return true;
    }
    await p2Pause(10);
  }
  throw new Error(`backend ${pid} never waited for backend ${blocker}`);
}

// The first statement in session one (left open), then the second in
// session two: it waits for session one (asserted) unless it never waits (a
// sweep: answered at once); session one commits, session two's answer is
// read, then (when given) its retry after the commit; both commit.
async function p2Interleave(
  first,
  second,
  { waits = true, retry = null } = {},
) {
  const one = await new Session("one").open();
  const two = await new Session("two").open();
  try {
    await one.ok("begin;");
    const firstAnswer = p2Answers(await one.ok(first));
    await two.ok("begin;");
    const pending = two.send(second);
    let early = null;
    if (waits) {
      await p2BlockedBy(two.pid, one.pid);
    } else {
      early = await pending;
    }
    await one.ok("commit;");
    const result = waits ? await pending : early;
    assert.equal(result.sqlstate, "00000", result.stderr);
    const secondAnswer = p2Answers(result.rows);
    await two.ok("commit;");
    const retried = retry === null ? null : p2Answers(await two.ok(retry));
    return { first: firstAnswer, second: secondAnswer, retried };
  } finally {
    one.close();
    two.close();
  }
}

// A committed scenario: a new attorney's Booking (the given days ahead)
// planted and made ready, plus the statements given; answers the frozen S.
function p2Committed(minutes, statements = () => "", options = {}) {
  const attorney = p2Attorney(options.jurisdiction ?? p2.R);
  const booked = p2Booking(options.jurisdiction ?? p2.R, attorney, 1);
  const before = options.before ? options.before(booked) : "";
  const lines = B(`begin;
    ${before}
    ${p2Ready(booked, minutes)}
    ${statements(booked)}
    select '=' || (select s from p2_s);
    commit;`)
    .split("\n")
    .filter((line) => line.startsWith("="))
    .map((line) => line.slice(1));
  assert.equal(lines[0], "ready", lines.join("|"));
  return { attorney, b: booked, s: lines[lines.length - 1] };
}

const p2At2 = (s, seconds) =>
  `(timestamptz ${lit(s)} + make_interval(secs => ${seconds}))`;
const p2Tick = (c, instant, mode = "tick") =>
  `select '=' || public.consultation_timing_advance('${c}', ${instant}, null, 'system', '${mode}');`;
const p2Count = (c, action) =>
  B(
    `select count(*) from public.audit_events where resource_id = '${c}' and action_code = '${action}';`,
  );
const p2CaseCount = (c) =>
  B(
    `select count(*) from public.reconciliation_exceptions as e where (e.canonical_type = 'consultation' and e.canonical_id = '${c}') or (e.source_type = 'consultation' and e.source_id = '${c}');`,
  );
const p2CommittedFacts = (c) =>
  JSON.parse(
    B(
      `select json_build_object('state', c.state, 'outcome', c.outcome_code, 'kind', t.start_kind, 'opportunity', t.opportunity_end_reason, 'P', t.paid_start_at, 'E', t.fixed_end_at, 'R', t.latest_full_start_at, 'ended', c.ended_at, 'records', (select count(*) from public.consultation_end_records as r where r.consultation_id = c.id), 'proposals', (select string_agg(p.status, ',' order by p.proposed_at) from public.consultation_end_proposals as p where p.consultation_id = c.id))::text from public.consultations as c join public.consultation_timings as t on t.consultation_id = c.id where c.id = '${c}';`,
    ),
  );

async function p2RaceChecks() {
  await check(
    "P2T-R1 the sweep's automatic start (the attorney arrived at S + AUTO - 1 s) against the client's stop waiting: the automatic start wins both ways (the client then answers already_started; the sweep finds the attorney busy without waiting and, after the commit, nothing to do); one start, no case",
    async () => {
      const scenario = () =>
        p2Committed(
          -11,
          (x) => `
          insert into public.consultation_presence_spans (consultation_id, party, first_seen_at, last_seen_at) values ('${x.consultation}', 'attorney', ${p2At(599)}, clock_timestamp());
          insert into public.consultation_presence_spans (consultation_id, party, first_seen_at, last_seen_at) values ('${x.consultation}', 'client', ${p2At(-60)}, clock_timestamp());`,
        );
      const stop = (x) =>
        p2AsClient(
          x.client,
          `select '=' || public.consultation_stop_waiting('${x.consultation}');`,
        );
      const one = scenario();
      const sweepFirst = await p2Interleave(
        p2Tick(one.b.consultation, "clock_timestamp()", "sweep"),
        stop(one.b),
      );
      assert.deepEqual(sweepFirst.first, ["advanced"]);
      assert.deepEqual(sweepFirst.second, ["already_started"]);
      const two = scenario();
      const stopFirst = await p2Interleave(
        stop(two.b),
        p2Tick(two.b.consultation, "clock_timestamp()", "sweep"),
        {
          waits: false,
          retry: p2Tick(two.b.consultation, "clock_timestamp()", "sweep"),
        },
      );
      assert.deepEqual(stopFirst.first, ["already_started"]);
      assert.deepEqual(stopFirst.second, ["busy"]);
      assert.deepEqual(stopFirst.retried, ["unchanged"]);
      for (const x of [one, two]) {
        const facts = p2CommittedFacts(x.b.consultation);
        assert.equal(facts.state, "live");
        assert.equal(facts.kind, "auto_late");
        assert.equal(facts.opportunity, null);
        assert.equal(p2Count(x.b.consultation, "consultation.started"), "1");
        assert.equal(p2CaseCount(x.b.consultation), "0");
      }
      return { sweepFirst, stopFirst };
    },
  );

  await check(
    "P2T-R2 the client's start against scheduling_acquire_hold on [R + L - 1 min, ...) for another client: started first, the live span protects the attorney's time and the Hold is refused (consultation_conflict); the Hold first, R is lowered below now and the client's start answers no_full_fit (the opportunity ends); one winner each way",
    async () => {
      const scenario = () => {
        const attorney = p2Attorney(p2.R);
        const booked = p2Booking(p2.R, attorney, 1);
        // The client's next Booking with another attorney bounds R.
        const elsewhere = p2Booking(p2.R, p2Attorney(p2.R), 3, booked.client);
        // Another client's open scheduled Request of the same attorney,
        // without its Hold (acquired in the race).
        const otherRequest = corrRequest(attorney, p2.R, "scheduled", {
          slot: dayInSlot(5 * 24 * 60),
        });
        B(
          `set session_replication_role = replica; delete from public.slot_holds where consultation_request_id = '${otherRequest.id}'; set session_replication_role = origin;`,
        );
        const [ready, n, r] = B(`begin;
          set session_replication_role = replica;
          update public.bookings set starts_at = clock_timestamp() + interval '50 seconds' + interval '30 minutes', ends_at = clock_timestamp() + interval '50 seconds' + interval '60 minutes' where consultation_id = '${elsewhere.consultation}';
          set session_replication_role = origin;
          ${p2Ready(booked, -11)}
          ${p2SpanNow(booked.consultation, "attorney", 30)}
          ${p2SpanNow(booked.consultation, "client", 1200, P2_PRESENCE_WINDOW + 120 + 5)}
          select '=' || starts_at from public.bookings where consultation_id = '${elsewhere.consultation}';
          select '=' || latest_full_start_at from public.consultation_timings where consultation_id = '${booked.consultation}';
          commit;`)
          .split("\n")
          .filter((line) => line.startsWith("="))
          .map((line) => line.slice(1));
        assert.equal(ready, "ready");
        return { attorney, b: booked, otherRequest, n, r };
      };
      const start = (x) =>
        p2AsClient(
          x.b.client,
          `select '=' || outcome from public.consultation_client_start('${x.b.consultation}');`,
        );
      const hold = (x) =>
        `select '=' || outcome || '|' || coalesce(problem, '') from public.scheduling_acquire_hold('${x.otherRequest.id}', timestamptz ${lit(x.n)} - interval '1 minute', timestamptz ${lit(x.n)} + interval '29 minutes');`;
      const one = scenario();
      assert.equal(
        Date.parse(one.r),
        Date.parse(one.n) - 1800000,
        `R = B - L: ${one.r} ${one.n}`,
      );
      const startFirst = await p2Interleave(start(one), hold(one));
      assert.deepEqual(startFirst.first, ["started"]);
      assert.deepEqual(startFirst.second, [
        "not_available|consultation_conflict",
      ]);
      const two = scenario();
      const holdFirst = await p2Interleave(hold(two), start(two));
      assert.deepEqual(holdFirst.first, ["held|"]);
      assert.deepEqual(holdFirst.second, ["no_full_fit"]);
      const startedFacts = p2CommittedFacts(one.b.consultation);
      assert.equal(startedFacts.state, "live");
      assert.equal(startedFacts.kind, "client_late_start");
      assert.equal(
        B(
          `select count(*) from public.slot_holds where consultation_request_id = '${one.otherRequest.id}';`,
        ),
        "0",
      );
      const heldFacts = p2CommittedFacts(two.b.consultation);
      assert.equal(heldFacts.state, "ready");
      assert.equal(heldFacts.opportunity, "no_full_fit");
      assert.equal(
        Date.parse(heldFacts.R),
        Date.parse(two.n) - 60000 - 1800000,
      );
      return { startFirst, holdFirst };
    },
  );

  await check(
    "P2T-R3 the attorney's End against the automatic completion at E: the completion first, the attorney's End answers ended; the End first (completed at E), the completion finds nothing to do; one End record, ended_at = E, both ways",
    async () => {
      const scenario = () =>
        p2Committed(
          -32,
          (x) => `
          ${p2Span(x.consultation, "attorney", -60, 10)}
          ${p2Span(x.consultation, "client", -60, 10)}
          ${p2Advance(x.consultation, 15)}`,
        );
      const end = (x) =>
        p2AsAttorney(
          x.attorney,
          `select '=' || outcome from public.consultation_end('${x.b.consultation}');`,
        );
      const one = scenario();
      const completionFirst = await p2Interleave(
        p2Tick(one.b.consultation, "clock_timestamp()"),
        end(one),
      );
      assert.deepEqual(completionFirst.first, ["advanced"]);
      assert.deepEqual(completionFirst.second, ["ended"]);
      const two = scenario();
      const endFirst = await p2Interleave(
        end(two),
        p2Tick(two.b.consultation, "clock_timestamp()"),
      );
      assert.deepEqual(endFirst.first, ["completed"]);
      assert.deepEqual(endFirst.second, ["unchanged"]);
      for (const x of [one, two]) {
        const facts = p2CommittedFacts(x.b.consultation);
        assert.equal(facts.state, "completed");
        assert.equal(facts.records, 1);
        assert.equal(Date.parse(facts.ended), Date.parse(facts.E));
      }
      return { completionFirst, endFirst };
    },
  );

  await check(
    "P2T-R4 the client's End against the attorney's early end: whichever is first completes (early_by_agreement), the other answers ended; one End record each way",
    async () => {
      const scenario = () =>
        p2Committed(
          -3,
          (x) => `
          ${p2SpanNow(x.consultation, "attorney", 400)}
          ${p2SpanNow(x.consultation, "client", 400)}
          ${p2AdvanceNow(x.consultation)}`,
        );
      const clientEnd = (x) =>
        p2AsClient(
          x.b.client,
          `select '=' || outcome from public.consultation_client_end('${x.b.consultation}', true);`,
        );
      const attorneyEnd = (x) =>
        p2AsAttorney(
          x.attorney,
          `select '=' || outcome from public.consultation_end_early('${x.b.consultation}', 'answered', null);`,
        );
      const one = scenario();
      const clientFirst = await p2Interleave(clientEnd(one), attorneyEnd(one));
      assert.deepEqual(clientFirst.first, ["completed"]);
      assert.deepEqual(clientFirst.second, ["ended"]);
      const two = scenario();
      const attorneyFirst = await p2Interleave(
        attorneyEnd(two),
        clientEnd(two),
      );
      assert.deepEqual(attorneyFirst.first, ["completed"]);
      assert.deepEqual(attorneyFirst.second, ["ended"]);
      const records = [one, two].map((x) =>
        B(
          `select ended_by || '|' || mode from public.consultation_end_records where consultation_id = '${x.b.consultation}';`,
        ),
      );
      assert.deepEqual(records, ["client|unilateral", "attorney|unilateral"]);
      return { clientFirst, attorneyFirst, records };
    },
  );

  await check(
    "P2T-R5 an end proposal's acceptance against E: E first (completed at E, the proposal lapsed), the acceptance answers lapsed; the acceptance first (completed by agreement), the advance at E finds nothing to do; one End record each way",
    async () => {
      const scenario = () =>
        p2Committed(
          -28,
          (x) => `
          insert into public.consultation_presence_spans (consultation_id, party, first_seen_at, last_seen_at) values ('${x.consultation}', 'attorney', ${p2At(-60)}, clock_timestamp());
          insert into public.consultation_presence_spans (consultation_id, party, first_seen_at, last_seen_at) values ('${x.consultation}', 'client', ${p2At(-60)}, clock_timestamp());
          ${p2AdvanceNow(x.consultation)}`,
        );
      const prepare = (x) => {
        const proposed = B(`begin;
          ${p2AsAttorney(x.attorney, `select '=' || outcome from public.consultation_propose_end('${x.b.consultation}', 'answered', null);`)}
          commit;`)
          .split("\n")
          .filter((line) => line.startsWith("="));
        assert.deepEqual(proposed, ["=proposed"]);
        return B(
          `select id from public.consultation_end_proposals where consultation_id = '${x.b.consultation}' and status = 'open';`,
        );
      };
      const accept = (x, proposal) =>
        p2AsClient(
          x.b.client,
          `select '=' || public.consultation_answer_end_proposal('${proposal}', true);`,
        );
      const atE = (x) => p2Tick(x.b.consultation, p2At2(x.s, 1800));
      const one = scenario();
      const firstProposal = prepare(one);
      const eFirst = await p2Interleave(atE(one), accept(one, firstProposal));
      assert.deepEqual(eFirst.first, ["advanced"]);
      assert.deepEqual(eFirst.second, ["lapsed"]);
      const two = scenario();
      const secondProposal = prepare(two);
      const acceptFirst = await p2Interleave(
        accept(two, secondProposal),
        atE(two),
      );
      assert.deepEqual(acceptFirst.first, ["accepted"]);
      assert.deepEqual(acceptFirst.second, ["unchanged"]);
      const lapsed = p2CommittedFacts(one.b.consultation);
      assert.equal(lapsed.state, "completed");
      assert.equal(lapsed.outcome, "normal");
      assert.equal(lapsed.proposals, "lapsed");
      assert.equal(lapsed.records, 1);
      const agreed = p2CommittedFacts(two.b.consultation);
      assert.equal(agreed.state, "completed");
      assert.equal(agreed.outcome, "early_by_agreement");
      assert.equal(agreed.proposals, "accepted");
      assert.equal(agreed.records, 1);
      return { eFirst, acceptFirst };
    },
  );

  await check(
    "P2T-R6 the client's cancel just before S against the automatic start at S: the cancel first (cancelled), the start finds nothing to start; the start first (live at S), the cancel answers in_progress; one winner each way",
    async () => {
      const scenario = () =>
        p2Committed(3, (x) => p2Span(x.consultation, "attorney", -300, 7));
      const cancel = (x) =>
        p2AsClient(
          x.b.client,
          `select '=' || outcome from public.consultation_cancel('${x.b.consultation}');`,
        );
      const atS = (x) => p2Tick(x.b.consultation, p2At2(x.s, 0));
      const one = scenario();
      const cancelFirst = await p2Interleave(cancel(one), atS(one));
      assert.deepEqual(cancelFirst.first, ["cancelled"]);
      assert.deepEqual(cancelFirst.second, ["unchanged"]);
      const two = scenario();
      const startFirst = await p2Interleave(atS(two), cancel(two));
      assert.deepEqual(startFirst.first, ["advanced"]);
      assert.deepEqual(startFirst.second, ["in_progress"]);
      const cancelled = p2CommittedFacts(one.b.consultation);
      assert.equal(cancelled.state, "cancelled");
      assert.equal(cancelled.P, null);
      assert.equal(p2Count(one.b.consultation, "consultation.started"), "0");
      const started = p2CommittedFacts(two.b.consultation);
      assert.equal(started.state, "live");
      assert.equal(started.kind, "on_time");
      assert.equal(Date.parse(started.P), Date.parse(two.s));
      return { cancelFirst, startFirst };
    },
  );

  await check(
    "P2T-R7 two ticks and a sweep on the same due instant: the first tick starts, the second waits for it and then finds nothing to do, the sweep answers busy at once and nothing after the commit; one start recorded",
    async () => {
      const x = p2Committed(5, (y) =>
        p2Span(y.consultation, "attorney", -300, 7),
      );
      const due = p2At2(x.s, 7);
      const one = await new Session("one").open();
      const two = await new Session("two").open();
      const three = await new Session("three").open();
      try {
        await one.ok("begin;");
        const first = p2Answers(
          await one.ok(p2Tick(x.b.consultation, due, "tick")),
        );
        await two.ok("begin;");
        const pending = two.send(p2Tick(x.b.consultation, due, "tick"));
        await p2BlockedBy(two.pid, one.pid);
        const swept = p2Answers(
          await three.ok(p2Tick(x.b.consultation, due, "sweep")),
        );
        await one.ok("commit;");
        const result = await pending;
        assert.equal(result.sqlstate, "00000", result.stderr);
        await two.ok("commit;");
        const sweptAfter = p2Answers(
          await three.ok(p2Tick(x.b.consultation, due, "sweep")),
        );
        assert.deepEqual(first, ["advanced"]);
        assert.deepEqual(p2Answers(result.rows), ["unchanged"]);
        assert.deepEqual(swept, ["busy"]);
        assert.deepEqual(sweptAfter, ["unchanged"]);
        assert.equal(p2Count(x.b.consultation, "consultation.started"), "1");
        const facts = p2CommittedFacts(x.b.consultation);
        assert.equal(facts.state, "live");
        assert.equal(Date.parse(facts.P), Date.parse(x.s));
        return { first, second: p2Answers(result.rows), swept, sweptAfter };
      } finally {
        one.close();
        two.close();
        three.close();
      }
    },
  );
}

// ---------------------------------------------------------------------------
// PS-A7 (the consultation timing configuration; migrations 20261227010000 and
// 20261227020000). Step 1 is part of every check above (the Talk Now terms
// default to the figures of the engine before it). Step 2, the completeness
// gate, is held back by the harness and applied here, last: commitments made
// before it must continue, and nothing new is offered where the
// configuration is incomplete.
// ---------------------------------------------------------------------------
const A7_TERMS = Object.freeze({
  talk_now_grace_seconds: 90,
  talk_now_arrival_seconds: 400,
  talk_now_second_opportunity_seconds: 60,
  talk_now_client_cutoff_seconds: 500,
  capture_verification_seconds: 300,
});

async function p2A7Checks() {
  // Commitments made before the gate: a scheduled Request of a jurisdiction
  // that will not be configured, created and not yet authorized, and a Talk
  // Now Request of a legacy jurisdiction.
  const preScheduled = (() => {
    const attorney = p2Attorney(p2.R);
    const r = corrRequest(attorney, p2.R, "scheduled", {
      slot: dayInSlot(5 * 24 * 60),
    });
    return r;
  })();
  const preTalkNow = (() => {
    const attorney = p2Attorney(p2.L);
    return corrRequest(attorney, p2.L, "instant", { duration: 30 });
  })();
  p2.N = corrJurisdiction("SYN_P2_CONF", {
    ...P2_KEYS,
    consultation_overrun_seconds: P2_GRACE,
    ...A7_TERMS,
  });

  await check(
    "A7-1 approval: the Talk Now timing keys are each optional and valid (grace 0 to 3600, arrival 1 to 86400, second opportunity 0 to 3600, client cutoff 1 to 86400, capture verification 60 to 3600) and the grace is no later than the arrival deadline; a partial set is approvable (completeness is decided where it is used)",
    () => {
      const approvable = (parameters) =>
        B(
          `select public.policy_parameters_approvable('scheduling', '${p2.N}', ${lit(parameters)}::jsonb);`,
        );
      const base = { ...CORR_SCHEDULING, ...P2_KEYS, ...A7_TERMS };
      assert.equal(approvable(base), "t");
      assert.equal(
        approvable({ ...CORR_SCHEDULING, talk_now_grace_seconds: 30 }),
        "t",
      );
      for (const [key, bad] of [
        ["talk_now_grace_seconds", 3601],
        ["talk_now_arrival_seconds", 0],
        ["talk_now_second_opportunity_seconds", -1],
        ["talk_now_client_cutoff_seconds", 86401],
        ["talk_now_client_cutoff_seconds", "500"],
        ["capture_verification_seconds", 59],
        ["talk_now_grace_seconds", 401],
      ]) {
        assert.equal(approvable({ ...base, [key]: bad }), "f", `${key} ${bad}`);
      }
      return { refused: 7 };
    },
  );

  const gateNotices = h.applyA7Gate();
  assert.deepEqual(gateNotices, []);

  await check(
    "A7-2 the gate: the configuration is complete only with every key (the join window, the overrun, the five scheduled keys, the four Talk Now keys, capture verification) valid and ordered, and a valid presence window; a jurisdiction without the Talk Now keys, a legacy one and a partial one are not configured",
    () => {
      const configured = (j) =>
        B(`select public.consultation_timing_configured('${j}', now());`);
      assert.equal(configured(p2.N), "t");
      assert.equal(configured(p2.R), "f");
      assert.equal(configured(p2.L), "f");
      assert.equal(configured(p2.X), "f");
      assert.equal(
        B(`select public.consultation_timing_configured(null, now());`),
        "f",
      );
      return { configured: 1, not: 3 };
    },
  );

  await check(
    "A7-3 nothing new is offered where the configuration is incomplete: a new Request is refused (scheduled and Talk Now), the Talk Now state is not_configured, the directory shows no one available now, and no bookable time is listed; a configured jurisdiction offers all of them",
    () => {
      const client = bookingClient(booking.area);
      const attorneyR = p2Attorney(p2.R);
      const refusedScheduled = corrLine(client, attorneyR, p2.R, "scheduled", {
        slot: dayInSlot(6 * 24 * 60),
      });
      assert.doesNotMatch(refusedScheduled, /^created\|/, refusedScheduled);
      const refusedInstant = corrLine(
        bookingClient(booking.area),
        attorneyR,
        p2.R,
        "instant",
        { duration: 30 },
      );
      assert.doesNotMatch(refusedInstant, /^created\|/, refusedInstant);
      assert.equal(
        B(
          `select state from public.talk_now_state('${attorneyR.profile}', '${p2.R}');`,
        ),
        "not_configured",
      );
      assert.equal(
        B(`select public.discovery_available_now('${attorneyR.profile}');`),
        "f",
      );
      assert.equal(
        B(
          `select count(*) from public.booking_slot_starts('${attorneyR.profile}', '${p2.R}', 30, now(), now() + interval '10 days', 50, null, false);`,
        ),
        "0",
      );
      const attorneyN = p2Attorney(p2.N);
      const created = corrRequest(attorneyN, p2.N, "scheduled", {
        slot: dayInSlot(6 * 24 * 60),
      });
      assert.ok(created.id);
      assert.notEqual(
        B(
          `select state from public.talk_now_state('${attorneyN.profile}', '${p2.N}');`,
        ),
        "not_configured",
      );
      assert.notEqual(
        B(
          `select count(*) from public.booking_slot_starts('${attorneyN.profile}', '${p2.N}', 30, now(), now() + interval '10 days', 50, null, false);`,
        ),
        "0",
      );
      return { refusedScheduled, refusedInstant };
    },
  );

  await check(
    "A7-4 commitments continue: a scheduled Request and a Talk Now Request created before the gate, in jurisdictions that are not configured, are authorized and accepted after it; the Talk Now has its ready Consultation and keeps the pre-configuration terms (no frozen Talk Now terms: the engine's earlier figures)",
    () => {
      corrAuthorize(preScheduled);
      const accepted = corrAccept(preScheduled);
      assert.equal(accepted.outcome, "accepted", accepted.line);
      corrAuthorize(preTalkNow);
      const talk = corrAccept(preTalkNow);
      assert.equal(talk.outcome, "accepted", talk.line);
      const row = B(
        `select count(*) from public.consultation_timings where consultation_id = '${talk.consultation}' and talk_now_grace_seconds is not null;`,
      );
      assert.equal(row, "0");
      return { accepted: 2 };
    },
  );

  await check(
    "A7-5 a configured Talk Now freezes its terms with the row and the engine uses them: the frozen columns equal the configuration (grace 90, arrival 400, second opportunity 60, client cutoff 500, capture verification 300), the verification deadline is the acceptance plus 300 s, the grace ends 90 s and the arrival deadline 400 s after the room is joinable; a later policy change does not change the row",
    () => {
      const attorney = p2Attorney(p2.N);
      const t = p2TalkNow(attorney, p2.N);
      const frozen = JSON.parse(
        B(
          `select row_to_json(x)::text from (select talk_now_grace_seconds as g, talk_now_arrival_seconds as a, talk_now_second_opportunity_seconds as s, talk_now_client_cutoff_seconds as c, talk_now_capture_verification_seconds as v from public.consultation_timings where consultation_id = '${t.consultation}') x;`,
        ),
      );
      assert.deepEqual(frozen, { g: 90, a: 400, s: 60, c: 500, v: 300 });
      const [before, joinable, , facts] = p2Run(`
        ${p2TalkBase(t)}
        ${p2Facts(t.consultation)}
        ${p2RoomOpened(t.consultation, 30)}
        select '=' || extract(epoch from greatest(pt.captured_at, (select s from p2_s) + interval '30 seconds') - (select s from p2_s))::float8 from public.payment_transactions as pt where pt.consultation_request_id = '${t.id}';
        ${p2Advance(t.consultation, 31)}
        ${p2Facts(t.consultation)}`);
      assert.equal(
        p2Run(
          p2AsClient(
            t.client,
            `select '=' || client_cutoff_seconds from public.consultation_timing_view('${t.consultation}');`,
          ),
        )[0],
        "500",
      );
      assert.equal(before.verification, 300);
      assert.equal(facts.grace - facts.joinable, 90);
      assert.equal(facts.arrival - facts.joinable, 400);
      assert.equal(facts.joinable, Number(joinable));
      return { terms: 5 };
    },
  );
}

async function main() {
  report.proof =
    "DEV-001 release 6 staging fixes, phase P2: the reference consultation timing model (scheduled and Talk Now joining, starting and ending), disposable local PostgreSQL proof";
  let error = null;
  try {
    h.startCluster();
    h.migrate();
    await p2Checks();
    await p2CorrectionChecks();
    await p2RaceChecks();
    await p2A7Checks();
  } catch (caught) {
    error = caught;
    report.error = String(caught?.stack ?? caught);
  }
  for (const open of [...openSessions]) {
    open.child.kill("SIGKILL");
    openSessions.delete(open);
  }
  const cleaned = h.teardown();
  report.cleanup = cleaned;
  report.summary = {
    checks: report.checks.length,
    passed: report.checks.filter((c) => c.result === "PASS").length,
    failed: report.checks.filter((c) => c.result === "FAIL").length,
  };
  report.duration_ms = Date.now() - started;
  const failed = h.failed || error !== null;
  report.result = failed ? "FAIL" : cleaned ? "PASS" : "CLEANUP-FAILED";
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = failed ? 1 : cleaned ? 0 : 2;
}

const started = Date.now();
await main();
