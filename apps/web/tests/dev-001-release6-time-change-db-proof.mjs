// DEV-001 release 6 staging fixes, phase P3 (rescheduling as a time change, the
// client's withdrawal and cancellation with a pending or accepted change;
// migrations 20261224010000 to 20261224040000): disposable local PostgreSQL
// proof (synthetic data only; no hosted database is touched). Spec 6.1.
//
// Run: node apps/web/tests/dev-001-release6-time-change-db-proof.mjs
// (PostgreSQL 16 binaries under /usr/lib/postgresql/16/bin). Prints one JSON
// report; exit 0 when every check passes and the cluster is removed.
//
// The harness is the staging fixes proof
// (dev-001-release6-staging-fixes-db-proof.mjs), imported with its own port
// and database names: it starts a disposable cluster, applies every migration
// and builds the booking copy (the real request, payment and booking paths,
// the corrections' synthetic jurisdictions and attorneys, available all day in
// a zone whose local midnight is about twelve hours away when the proof
// starts). Every Booking here is made through request_create, the client's
// authorization, attorney_accept_request and the provider's capture event, on
// half-hour starts at most nine hours ahead, so nothing depends on the time
// of day; a few scenarios plant a Booking's start relative to now (the proof
// cannot wait for time to pass). The daylight-saving checks use fixed dates
// (America/Denver 2027-03-14 and 2027-11-07, America/Los_Angeles 2026-11-01,
// America/Phoenix) through the immutable deadline, the decision checks and
// the accept path on planted fixed-date Bookings. The races run two real
// sessions against committed rows, interleaved with explicit locks (the
// first transaction stays open while the second is seen waiting for it); the
// lapse scenarios use a three-second response window and wait for it.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { assertRegisteredLifecycle } from "./migration-lifecycle.mjs";

globalThis.ROSUNO_STAGING_FIXES_HARNESS = Object.freeze({
  port: 54443,
  prefix: "rosuno_dev001_p3_time_change",
});
const h = await import("./dev-001-release6-staging-fixes-db-proof.mjs");
const {
  B,
  BIN,
  BOOKING_DB,
  CORR_SCHEDULING,
  LATEST_NOTIFICATION_TYPE_CHECK,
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
  corrRequest,
  lit,
  plus,
  psql,
  psqlArgs,
  report,
  rolledBack,
  sessionLines,
  sha256,
  sqlstateOf,
  uid,
} = h;

const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";
const RELATIONS_DECISION =
  "DEC-20261207-DEV-001-PROGRAM-RELATIONS-AND-SCHEDULING-SYSTEM";
const P3_MIGRATIONS = Object.freeze([
  {
    key: "relation",
    file: "20261224010000_dev_001_p3_time_change_relation_and_slot_checks.sql",
    sha256: "2808b702bf13bcffce34f9a806abb0cc354369a2a09bba07540b4cdecd34afdb",
    sequence: 153,
    previous:
      "20261223020000_dev_001_availability_repeated_hour_first_occurrence",
    decisions: [PROGRAM_DECISION, RELATIONS_DECISION],
  },
  {
    key: "commands",
    file: "20261224020000_dev_001_p3_time_change_commands_and_reads.sql",
    sha256: "3bcbb1d3b7a82434cfb8381faa2387e4b9dad71e65ec2b0a21e615ab190cb3c4",
    sequence: 154,
    previous: "20261224010000_dev_001_p3_time_change_relation_and_slot_checks",
    decisions: [PROGRAM_DECISION],
  },
  {
    key: "notifications",
    file: "20261224030000_dev_001_p3_time_change_notifications.sql",
    sha256: "f3b0ad384a0e287e03afcc5f56e5b802e6bb8a61a06e47da81e9b783dba162ba",
    sequence: 155,
    previous: "20261224020000_dev_001_p3_time_change_commands_and_reads",
    decisions: [PROGRAM_DECISION],
  },
  {
    key: "cancellation",
    file: "20261224040000_dev_001_p3_cancellation_time_change_context.sql",
    sha256: "302c56617ed9102110a0a6446667c59b6e95a84f827453023aa3a6d770267d0d",
    sequence: 156,
    previous: "20261224030000_dev_001_p3_time_change_notifications",
    decisions: [PROGRAM_DECISION],
  },
  // DEV-001 release 6 staging fixes (P3 limitations): the attorney's reads
  // for the reference displays.
  {
    key: "attorney_reads",
    file: "20261224050000_dev_001_p3_attorney_time_change_reads.sql",
    sha256: "459a24a744af0e5e313a0d8a25ec92f097cd7735630947741d320adf2e786276",
    sequence: 157,
    previous: "20261224040000_dev_001_p3_cancellation_time_change_context",
    decisions: [PROGRAM_DECISION],
  },
]);

// The Staging reference value of the one new key (configuration only).
const F = 300;
const W = CORR_SCHEDULING.scheduled_request_response_window_seconds;
const H = CORR_SCHEDULING.hold_response_window_seconds;
const P = CORR_SCHEDULING.hold_pre_slot_interval_seconds;
const J = CORR_SCHEDULING.consultation_join_window_seconds;

const read = (name) =>
  JSON.parse(fs.readFileSync(path.join(REPOSITORY_ROOT, name), "utf8"));

// ---------------------------------------------------------------------------
// The world
// ---------------------------------------------------------------------------

const tc = { attorneys: 0, J: {} };

// A half-hour start at least the given minutes from now (on the 1800 s grid
// booking_slot_starts generates when no start grid is set).
const half = (minutes) =>
  new Date(
    Math.ceil((Date.now() + minutes * 60000) / 1800000) * 1800000,
  ).toISOString();
const seconds = (a, b) => (Date.parse(a) - Date.parse(b)) / 1000;

function tcAttorney(jurisdiction) {
  tc.attorneys += 1;
  return corrAttorney(`P3 Synthetic Attorney ${tc.attorneys}`, [jurisdiction]);
}

// The capture under a flow capturing at the attorney's acceptance (the
// provider's confirmation).
function tcCapture(payment) {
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

const paymentStateOf = (b) =>
  B(
    `select state from public.payment_transactions where id = '${b.payment.payment}';`,
  );

// A scheduled Consultation booked through the real paths at the start given
// (captured unless asked otherwise: "authorized" stops after the provider's
// authorization, "capture_pending" after Rosuno's capture request).
function tcBooking(jurisdiction, attorney, slot, options = {}) {
  const { client, payment: wanted = "captured" } = options;
  const r = corrRequest(attorney, jurisdiction, "scheduled", {
    slot,
    ...(client ? { client } : {}),
  });
  const payment = corrAuthorize(r);
  const accepted = corrAccept(r);
  assert.equal(accepted.outcome, "accepted", accepted.line);
  const b = { ...r, slot, payment, consultation: accepted.consultation };
  if (wanted === "captured") {
    tcCapture(payment);
  } else if (wanted === "capture_pending") {
    if (paymentStateOf(b) === "authorized") {
      assert.equal(
        B(`select public.payment_request_capture('${payment.payment}');`),
        "capture_requested",
      );
    }
    assert.equal(paymentStateOf(b), "capture_pending");
  } else {
    assert.equal(paymentStateOf(b), "authorized");
  }
  b.booking = currentBooking(b).id;
  return b;
}

// A Talk Now accepted through the real paths.
function tcTalkNow(attorney, jurisdiction, duration = 60) {
  const r = corrRequest(attorney, jurisdiction, "instant", { duration });
  const payment = corrAuthorize(r);
  const accepted = corrAccept(r);
  assert.equal(accepted.outcome, "accepted", accepted.line);
  return { ...r, payment, consultation: accepted.consultation };
}

// A new Referral of the client to the attorney (as the harness's corrLine),
// for a request_create run in a race session.
function tcReferral(client, attorney, jurisdiction) {
  const referral = uid();
  const evaluation = uid();
  const ordinal = (booking.ordinals.get(client.intake) ?? 0) + 1;
  booking.ordinals.set(client.intake, ordinal);
  const lawyer = attorney.profile;
  B(
    `begin;
     insert into public.referrals (id, intake_id, attorney_id, jurisdiction_id, attempt_ordinal, allocation_method) values ('${referral}', '${client.intake}', '${lawyer}', '${jurisdiction}', ${ordinal}, 'client_selected');
     insert into public.eligibility_evaluations (id, attorney_id, jurisdiction_id, context_type, context_id, evaluated_at, policy_references, result, factor_results, evidence_references, as_of) values ('${evaluation}', '${lawyer}', '${jurisdiction}', 'jurisdiction', null, now(), '[]'::jsonb, 'eligible', '[]'::jsonb, '{}'::jsonb, now());
     insert into public.referral_eligible_pool_entries (referral_id, attorney_id, eligibility_evaluation_id, eligible_as_of) values ('${referral}', '${lawyer}', '${evaluation}', now());
     insert into public.referral_presentations (referral_id, attorney_id, display_position, client_filter_context, narrowing_actor, shown_at) values ('${referral}', '${lawyer}', 1, null, 'platform', now());
     insert into public.bookability_evaluations (attorney_id, eligibility_evaluation_id, context_type, context_id, evaluated_at, as_of, modality, presence_observed, availability_basis, constraint_results, result) values ('${lawyer}', '${evaluation}', 'referral', '${referral}', now(), now(), 'unselected', null, '{"request_path": "scheduled"}'::jsonb, '[]'::jsonb, 'bookable');
     commit;`,
  );
  return referral;
}
const requestCreateSql = (referral, slot) =>
  `select '=' || outcome || '|' || coalesce(problem, '') from public.request_create(${lit(referral)}, 'scheduled', 'synthetic_video', 30, ${lit(slot)}::timestamptz, null::text);`;

// The scheduling version of a jurisdiction replaced by another (the earlier
// ends now, the new one starts now): a later configuration.
function swapScheduling(jurisdiction, parameters) {
  B(
    `begin;
     set local session_replication_role = replica;
     update public.policy_versions set effective_until = now() where policy_type_code = 'scheduling' and jurisdiction_id = '${jurisdiction}' and effective_until is null;
     insert into public.policy_versions (id, policy_type_code, jurisdiction_id, regulatory_mode_id, version_label, parameters, status, effective_from, development_only)
       values ('${uid()}', 'scheduling', '${jurisdiction}', null, ${lit(`synthetic-p3-${uid().slice(0, 8)}`)}, ${lit(parameters)}::jsonb, 'draft', now(), true);
     commit;`,
  );
}

const clientSession = (client) =>
  sessionLines("authenticated", client.auth).join("\n");
const attorneySession = (attorney, aal = "aal2") =>
  sessionLines("authenticated", attorney.auth, {
    aal,
    claims: {
      session_id: attorney.session,
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
  }).join("\n");
const asClient = (client, statement, commit = true) =>
  as("authenticated", client.auth, statement, { db: BOOKING_DB, commit });
const asAttorney = (
  attorney,
  statement,
  { aal = "aal2", commit = true } = {},
) =>
  as("authenticated", attorney.auth, statement, {
    db: BOOKING_DB,
    aal,
    claims: {
      session_id: attorney.session,
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    commit,
  });
const json = (line) => {
  assert.ok(!line.startsWith("ERROR"), line);
  return JSON.parse(line);
};

const proposeSql = (b, start) =>
  `select row_to_json(x)::text from public.client_request_time_change('${b.consultation}', ${lit(start)}::timestamptz) as x;`;
const propose = (b, start, client = b.client) =>
  json(asClient(client, proposeSql(b, start)));
const decideSql = (id, decision) =>
  `select row_to_json(x)::text from public.attorney_decide_time_change(${lit(id)}, ${lit(decision)}) as x;`;
const decide = (attorney, id, decision, aal = "aal2") =>
  json(asAttorney(attorney, decideSql(id, decision), { aal }));
const withdrawSql = (id) =>
  `select row_to_json(x)::text from public.client_withdraw_time_change(${lit(id)}) as x;`;
const withdraw = (client, id) => json(asClient(client, withdrawSql(id)));
const cancelSql = (b) =>
  `select row_to_json(x)::text from public.consultation_cancel('${b.consultation}') as x;`;

const changeRow = (id) =>
  json(
    B(
      `select row_to_json(t)::text from public.consultation_time_changes as t where t.id = ${lit(id)};`,
    ),
  );
const changesOf = (b) =>
  json(
    B(
      `select coalesce(json_agg(row_to_json(t) order by t.requested_at, t.id), '[]')::text from public.consultation_time_changes as t where t.consultation_id = '${b.consultation}';`,
    ),
  );
const bookingsOf = (b) =>
  json(
    B(
      `select coalesce(json_agg(row_to_json(x) order by x.created_at, x.id), '[]')::text from public.bookings as x where x.consultation_id = '${b.consultation}';`,
    ),
  );
const currentBooking = (b) =>
  bookingsOf(b).find((x) => x.status === "confirmed");
const consultationState = (b) =>
  B(`select state from public.consultations where id = '${b.consultation}';`);
const totalChanges = () =>
  B("select count(*) from public.consultation_time_changes;");
const paymentSnapshot = (b) =>
  B(
    `select to_jsonb(p)::text from public.payment_transactions as p where p.consultation_request_id = '${b.id}' order by p.created_at, p.id;`,
  );
const feeSnapshot = (b) =>
  B(
    `select coalesce(json_agg(to_jsonb(f) order by f.created_at, f.id), '[]')::text from public.fee_calculations as f where f.consultation_request_id = '${b.id}';`,
  );
const auditCount = (resource, action) =>
  Number(
    B(
      `select count(*) from public.audit_events where resource_id = ${lit(resource)} and action_code = ${lit(action)};`,
    ),
  );
const lastAudit = (resource, action) =>
  json(
    B(
      `select json_build_object('actor_type', actor_type, 'reason', reason_code, 'before', before_snapshot, 'after', after_snapshot, 'policy_references', policy_references)::text from public.audit_events where resource_id = ${lit(resource)} and action_code = ${lit(action)} order by occurred_at desc, id desc limit 1;`,
    ),
  );
const notices = (id) =>
  json(
    B(
      `select coalesce(json_agg(json_build_object('recipient', n.recipient_user_id, 'type', n.notification_type, 'source', n.source_event_type, 'channel', n.channel, 'link', public.notification_link_path(n), 'role', public.notification_recipient_role(n)) order by n.notification_type, n.channel), '[]')::text from public.notifications as n where n.source_event_id = ${lit(id)};`,
    ),
  );
// Starts booking_slot_starts offers the attorney for [from, to) (owner).
const offered = (attorney, jurisdiction, from, to) =>
  B(
    `select coalesce(string_agg(to_char(slot_start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), ',' order by slot_start), '') from public.booking_slot_starts('${attorney.profile}', '${jurisdiction}', 30, ${lit(from)}::timestamptz, ${lit(to)}::timestamptz, 100);`,
  )
    .split(",")
    .filter((x) => x !== "");
const iso = (timestamp) => new Date(timestamp).toISOString();
const isoZ = (timestamp) => iso(timestamp).replace(".000Z", "Z");

// The owner statement's error SQLSTATE in a rolled-back transaction (or OK).
function ownerAttempt(statements) {
  const result = psql(`begin;\n${statements}\nrollback;\n`, BOOKING_DB);
  tc.lastError = result.stderr + result.stdout;
  return result.status === 0 ? "OK" : sqlstateOf(result.stderr);
}
// As a request role in a rolled-back transaction: the SQLSTATE or OK.
function roleAttempt(role, sub, statement) {
  const result = psql(
    ["begin;", ...sessionLines(role, sub), statement, "rollback;", ""].join(
      "\n",
    ),
    BOOKING_DB,
  );
  return result.status === 0 ? "OK" : sqlstateOf(result.stderr);
}

// Operations staff of the booking copy (manage_consultation_operations).
function tcStaff() {
  tc.staff ??= (() => {
    const account = bookingAccount();
    B(
      `insert into public.staff_profiles (user_id, staff_state) values ('${account.user}', 'active');
       insert into public.capability_grants (id, user_id, capability_code, granted_by_user_id, jurisdiction_id, granted_at, expires_at, revoked_at)
         values ('${uid()}', '${account.user}', 'manage_consultation_operations', '${account.user}', null, now() - interval '1 day', null, null);`,
    );
    return account;
  })();
  return tc.staff;
}
const asStaff = (statement) =>
  as("authenticated", tcStaff().auth, statement, {
    db: BOOKING_DB,
    aal: "aal2",
  });

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function seed() {
  // The room closing grace is 0 (consultation_timing needs it set).
  const grace = { consultation_overrun_seconds: 0 };
  const keys = { ...grace, reschedule_minimum_response_seconds: F };
  // T: the Staging reference values (W 3 h, H 4 h, P 5 min, J 10 min, F 5 min).
  tc.J.T = corrJurisdiction("SYN_P3_T", keys);
  // U: the key unset (rescheduling unavailable).
  tc.J.U = corrJurisdiction("SYN_P3_UNSET", grace);
  // N: the join window later unset (policy_unavailable).
  tc.J.N = corrJurisdiction("SYN_P3_NOJOIN", keys);
  // M: F = 1 h (the respond_by floor); E: F = W (exactly F).
  tc.J.M = corrJurisdiction("SYN_P3_MIN", {
    ...grace,
    reschedule_minimum_response_seconds: 3600,
  });
  tc.J.E = corrJurisdiction("SYN_P3_EXACT", {
    ...grace,
    reschedule_minimum_response_seconds: W,
  });
  // Z: a one-day booking horizon; C: a pending Hold cap of two.
  tc.J.Z = corrJurisdiction("SYN_P3_HORIZON", {
    ...keys,
    booking_horizon_days: 1,
  });
  tc.J.C = corrJurisdiction("SYN_P3_CAP", { ...keys, pending_hold_cap: 2 });
  // Q: a 15-minute start grid and a 30-day horizon (more than 1000 public
  // starts for an attorney available all day; final retest).
  tc.J.Q = corrJurisdiction("SYN_P3_QUARTER", {
    ...keys,
    start_grid_minutes: 15,
    booking_horizon_days: 30,
  });
  // A: capture at completion (an accepted Booking stays authorized).
  tc.J.A = corrJurisdiction(
    "SYN_P3_AUTH",
    keys,
    "before_attorney_decision",
    "at_consultation_completion",
  );
  // L: later a three-second response window and F = 1 s (the lapse).
  tc.J.L = corrJurisdiction("SYN_P3_LAPSE", keys);
  // R: the races (the Staging reference values).
  tc.J.R = corrJurisdiction("SYN_P3_RACE", keys);
}

// ---------------------------------------------------------------------------
// Registration and posture
// ---------------------------------------------------------------------------

async function registrationChecks() {
  await check(
    "P3-MIG-1 the five migrations follow migration 152 in order with their pinned bytes, are registered (sequences 153 to 157, each depending on the one before, the Program work item and decision, 153 also the relations and scheduling decision, a rollback plan and a valid lifecycle) and are Program migration refs; the relations decision records consultation_time_changes and the owner's AMB-R7 and AC-5 answers; the notification type check is v8",
    () => {
      const files = fs
        .readdirSync(MIGRATIONS)
        .filter(
          (f) =>
            f.endsWith(".sql") &&
            // PS-A7 step 2 (the completeness gate) is applied only by the consultation
            // timing proof: this proof's commitments predate it.
            !f.includes("_ps_a7_timing_configuration_step2_gate"),
        )
        .sort();
      const registered = read(
        "governance/migrations/reviewed-migrations.json",
      ).migrations;
      const program = read("governance/work-items/index.json").work_items.find(
        (item) => item.work_item_id === PROGRAM_WORK_ITEM,
      );
      const detail = {};
      for (const m of P3_MIGRATIONS) {
        const at = files.indexOf(m.file);
        assert.ok(at > 0, m.file);
        assert.equal(files[at - 1], `${m.previous}.sql`);
        const digest = sha256(fs.readFileSync(path.join(MIGRATIONS, m.file)));
        assert.equal(digest, m.sha256, m.file);
        const id = m.file.replace(/\.sql$/, "");
        const row = registered.find(
          (r) => r.artifact_path === `supabase/migrations/${m.file}`,
        );
        assert.ok(row, `${m.file} is registered`);
        assert.equal(row.migration_id, id);
        assert.equal(row.migration_kind, "product");
        assert.equal(row.sequence, m.sequence);
        assert.equal(
          row.sequence,
          registered.find((r) => r.migration_id === m.previous).sequence + 1,
        );
        assert.deepEqual(row.depends_on, [m.previous]);
        assert.ok(row.work_item_refs.includes(PROGRAM_WORK_ITEM));
        assert.deepEqual(row.decision_refs, m.decisions);
        assert.ok(typeof row.rollback_plan === "string" && row.rollback_plan);
        assert.ok(
          program.migration_refs.includes(id),
          `${id} is a Program ref`,
        );
        detail[m.key] = {
          sequence: row.sequence,
          sha256: digest,
          lifecycle: assertRegisteredLifecycle(row),
        };
      }
      // A later migration needs its register entry, not an edit of this proof.
      const last = files.indexOf(P3_MIGRATIONS[P3_MIGRATIONS.length - 1].file);
      for (const later of files.slice(last + 1)) {
        assert.ok(
          registered.some(
            (r) => r.artifact_path === `supabase/migrations/${later}`,
          ),
          `${later} is registered`,
        );
      }
      const decision = read("governance/decision-log.json").decisions.find(
        (d) => d.decision_id === RELATIONS_DECISION,
      );
      assert.ok(
        decision.decision.includes(
          "consultation_time_changes (20261224010000)",
        ),
      );
      assert.ok(
        decision.evidence.some((line) =>
          line.startsWith(
            "Owner answer, 2026-12-07 (session): the client may withdraw their own pending time change in one tap (AMB-R7)",
          ),
        ),
      );
      assert.ok(
        decision.evidence.some((line) => line.includes("(P3 AC-5 resolved)")),
      );
      assert.equal(
        LATEST_NOTIFICATION_TYPE_CHECK,
        "notifications_type_v8_check",
      );
      assert.equal(
        B(
          "select string_agg(conname, ',' order by conname) from pg_constraint where conrelid = 'public.notifications'::regclass and conname like 'notifications_type_v%';",
        ),
        "notifications_type_v8_check",
      );
      return detail;
    },
  );
}

const API = Object.freeze({
  "client_request_time_change(uuid,timestamp with time zone)": "v",
  "attorney_decide_time_change(uuid,text)": "v",
  "client_withdraw_time_change(uuid)": "v",
  "client_time_change_starts(uuid,timestamp with time zone,timestamp with time zone)":
    "s",
  "consultation_time_change_states(uuid[])": "s",
  "attorney_time_changes()": "s",
  "staff_consultation_time_changes(uuid)": "s",
  // DEV-001 release 6 staging fixes (P3 limitations, 20261224050000).
  "attorney_payment_earnings()": "s",
  "attorney_consultation_client_zones(uuid[])": "s",
  "attorney_released_times(timestamp with time zone,timestamp with time zone)":
    "s",
});
const INTERNAL = Object.freeze([
  ["time_change_policy(uuid,timestamp with time zone)", false],
  [
    "time_change_deadline(timestamp with time zone,timestamp with time zone,timestamp with time zone,bigint,bigint,bigint,bigint,bigint,timestamp with time zone)",
    false,
  ],
  [
    "time_change_payment_problem(payment_transactions,timestamp with time zone,timestamp with time zone)",
    false,
  ],
  ["time_change_lapse_if_due(uuid,boolean)", false],
  ["time_change_end_with_consultation()", false],
  ["consultation_time_change_integrity()", false],
  ["consultation_time_change_consistency()", false],
  ["time_change_notification_events()", true],
  [
    "scheduling_slot_problem_except(uuid,timestamp with time zone,timestamp with time zone,uuid,uuid,timestamp with time zone)",
    false,
  ],
  [
    "scheduling_open_parts(uuid,uuid,timestamp with time zone,timestamp with time zone,uuid)",
    false,
  ],
  ["scheduling_offered_windows(uuid,uuid,integer,uuid)", false],
  [
    "booking_slot_starts(uuid,uuid,integer,timestamp with time zone,timestamp with time zone,integer,uuid,boolean)",
    false,
  ],
  [
    "scheduling_client_overlap(uuid,timestamp with time zone,timestamp with time zone,uuid)",
    false,
  ],
  ["time_change_decision_problem(consultation_time_changes,uuid)", false],
]);
const executors = (signature) =>
  B(
    `select coalesce(string_agg(r, ',' order by r), '') from unnest(array['anon','authenticated','service_role']) as r where has_function_privilege(r, 'public.${signature}', 'execute');`,
  );
const routineShape = (signature) =>
  json(
    B(
      `select json_build_object('definer', p.prosecdef, 'volatility', p.provolatile, 'config', p.proconfig, 'owner', pg_get_userbyid(p.proowner))::text from pg_proc as p where p.oid = 'public.${signature}'::regprocedure;`,
    ),
  );

async function postureChecks() {
  await check(
    "P3-1a the relation: row level security on with no policy, no privilege for any API role (a read, insert, update or delete as anon, authenticated or service_role is refused 42501), its triggers (the integrity guard before update or delete and before truncate, the composition guard, the conflict guard, the notification trigger) and the one-pending index",
    () => {
      assert.equal(
        B(
          "select relrowsecurity::text || '|' || (select count(*) from pg_policies where schemaname = 'public' and tablename = 'consultation_time_changes') from pg_class where oid = 'public.consultation_time_changes'::regclass;",
        ),
        "true|0",
      );
      assert.equal(
        B(
          `select count(*) from unnest(array['anon','authenticated','service_role']) as r cross join unnest(array['select','insert','update','delete','truncate','references','trigger']) as p where has_table_privilege(r, 'public.consultation_time_changes', p);`,
        ),
        "0",
      );
      const refused = {};
      for (const role of ["anon", "authenticated", "service_role"]) {
        for (const statement of [
          "select count(*) from public.consultation_time_changes;",
          "delete from public.consultation_time_changes;",
          "update public.consultation_time_changes set state = state;",
          `insert into public.consultation_time_changes (consultation_id) values ('${uid()}');`,
        ]) {
          const answer = roleAttempt(
            role,
            role === "anon" ? null : uid(),
            statement,
          );
          assert.equal(answer, "42501", `${role}: ${statement}`);
          refused[role] = answer;
        }
      }
      assert.equal(
        B(
          "select string_agg(tgname || ':' || tgtype, ',' order by tgname) from pg_trigger where tgrelid = 'public.consultation_time_changes'::regclass and not tgisinternal;",
        ),
        // before row update or delete (27), before truncate statement (34),
        // before row insert (7, twice), after row insert or update (21).
        "consultation_time_changes_change_guard:27,consultation_time_changes_composition_guard:7,consultation_time_changes_conflict_guard:7,consultation_time_changes_no_truncate:34,consultation_time_changes_notification_events:21",
      );
      assert.equal(
        B(
          "select indexdef from pg_indexes where indexname = 'consultation_time_changes_one_pending_idx';",
        ),
        "CREATE UNIQUE INDEX consultation_time_changes_one_pending_idx ON public.consultation_time_changes USING btree (consultation_id) WHERE (state = 'awaiting_attorney'::text)",
      );
      return refused;
    },
  );
  await check(
    "P3-1b the functions: the seven participant and staff functions and the three attorney reads of 20261224050000 (the earnings with the Consultation's state, the clients' zones and the released times) are security definer with the pinned search_path, executable by authenticated only (the three commands volatile with lock_timeout 3s, the four reads stable); every internal function (helpers, guards, slot checks, the except overloads, the notification trigger) is executable by no API role, invoker except the definer notification trigger; the sweep stays executable by no API role",
    () => {
      const detail = {};
      for (const [signature, volatility] of Object.entries(API)) {
        const shape = routineShape(signature);
        assert.equal(shape.definer, true, signature);
        assert.equal(shape.volatility, volatility, signature);
        assert.equal(shape.owner, "postgres");
        assert.ok(
          shape.config.includes("search_path=pg_catalog, pg_temp"),
          signature,
        );
        if (volatility === "v") {
          assert.ok(shape.config.includes("lock_timeout=3s"), signature);
        }
        assert.equal(executors(signature), "authenticated", signature);
        detail[signature] = shape.config;
      }
      for (const [signature, definer] of INTERNAL) {
        const shape = routineShape(signature);
        assert.equal(shape.definer, definer, signature);
        assert.ok(
          shape.config.includes("search_path=pg_catalog, pg_temp"),
          signature,
        );
        assert.equal(executors(signature), "", signature);
      }
      assert.equal(executors("scheduling_expiry_sweep()"), "");
      return detail;
    },
  );
}

// ---------------------------------------------------------------------------
// The request, its deadline and its refusals
// ---------------------------------------------------------------------------

async function requestChecks() {
  await check(
    "P3-2a the request on the response window basis: respond_by = now + W exactly (the request instant), the current Booking stays confirmed, the change holds the new time (gone from booking_slot_starts and the public starts; another client's request_create there is refused not_available), the audit records the deadline terms and the attorney's calendar shows the held time at aal2 only",
    () => {
      const attorney = tcAttorney(tc.J.T);
      const cur = half(6 * 60);
      const b = tcBooking(tc.J.T, attorney, cur);
      const target = plus(cur, 60);
      assert.ok(
        offered(attorney, tc.J.T, target, plus(target, 1)).length === 1,
      );
      const answer = propose(b, target);
      assert.equal(answer.outcome, "requested", JSON.stringify(answer));
      const row = changeRow(answer.time_change_id);
      assert.equal(row.state, "awaiting_attorney");
      assert.equal(row.respond_by_basis, "response_window");
      assert.equal(seconds(row.respond_by, row.requested_at), W);
      assert.equal(Date.parse(answer.respond_by), Date.parse(row.respond_by));
      assert.equal(Date.parse(row.slot_start_at), Date.parse(target));
      assert.equal(seconds(row.slot_end_at, row.slot_start_at), 1800);
      assert.equal(row.current_booking_id, b.booking);
      assert.equal(row.initiated_by, "client");
      assert.equal(currentBooking(b).id, b.booking);
      assert.equal(consultationState(b), "scheduled");
      assert.deepEqual(offered(attorney, tc.J.T, target, plus(target, 1)), []);
      assert.equal(
        as(
          "anon",
          null,
          `select count(*) from public.public_attorney_booking_starts('${attorney.profile}', '${tc.J.T}', 'synthetic_video', 30, ${lit(target)}::timestamptz, ${lit(plus(target, 1))}::timestamptz);`,
          { db: BOOKING_DB },
        ),
        "0",
      );
      const other = bookingClient(booking.area);
      const referral = tcReferral(other, attorney, tc.J.T);
      const refused = asClient(other, requestCreateSql(referral, target));
      assert.match(refused, /^=not_available\|/);
      const audit = lastAudit(
        b.consultation,
        "consultation_time_change.requested",
      );
      assert.equal(audit.actor_type, "client");
      assert.equal(audit.after.time_change_id, row.id);
      assert.equal(audit.after.basis, "response_window");
      assert.equal(audit.after.minimum_seconds, F);
      assert.equal(audit.before.booking_id, b.booking);
      assert.equal(seconds(audit.after.cap, cur), -Math.max(P, J));
      assert.equal(audit.policy_references[0].policy_type_code, "scheduling");
      // The calendar: the held time at aal2 only.
      const calendar = (aal) =>
        asAttorney(
          attorney,
          `select coalesce(string_agg(entry_kind || ':' || entry_state, ',' order by starts_at), 'none') from public.attorney_schedule_calendar((${lit(target)}::timestamptz at time zone 'UTC')::date - 1, 3) where entry_id = '${row.id}';`,
          { aal, commit: false },
        );
      assert.equal(calendar("aal2"), "time_change:pending");
      assert.equal(calendar("aal1"), "none");
      tc.pending = { attorney, b, row };
      return { respond_by: row.respond_by, refused };
    },
  );

  await check(
    "P3-2b the two other bases: a new time inside the response window binds at its cutoff (respond_by = new start - P, new_slot_cutoff) and a current start sooner than both binds at its cap (respond_by = current start - max(P, J), current_start_cap)",
    () => {
      const one = tcAttorney(tc.J.T);
      const b1 = tcBooking(tc.J.T, one, half(6 * 60));
      const near = half(90);
      const a1 = propose(b1, near);
      assert.equal(a1.outcome, "requested", JSON.stringify(a1));
      const r1 = changeRow(a1.time_change_id);
      assert.equal(r1.respond_by_basis, "new_slot_cutoff");
      assert.equal(seconds(r1.respond_by, near), -P);
      const two = tcAttorney(tc.J.T);
      const cur = half(60);
      const b2 = tcBooking(tc.J.T, two, cur);
      const later = plus(cur, 120);
      const a2 = propose(b2, later);
      assert.equal(a2.outcome, "requested", JSON.stringify(a2));
      const r2 = changeRow(a2.time_change_id);
      assert.equal(r2.respond_by_basis, "current_start_cap");
      assert.equal(seconds(r2.respond_by, cur), -Math.max(P, J));
      return { cutoff: r1.respond_by, cap: r2.respond_by };
    },
  );

  await check(
    "P3-3a refusals before the slot reasons, in order, each writing nothing: invalid (null, a start off the whole minute), not_found (another client, the attorney, an unknown Consultation), not_reschedulable (Talk Now), ended (cancelled), too_late (ready), change_pending (with its respond_by), policy_unavailable (the key unset; the join window unset), payment_unsettled (capture_pending; authorized with a later start; an authorized earlier start allowed)",
    () => {
      const detail = {};
      const before = () => totalChanges();
      const attorney = tcAttorney(tc.J.T);
      const b = tcBooking(tc.J.T, attorney, half(5 * 60));
      const target = plus(b.slot, 90);
      let count = before();
      assert.equal(
        asClient(
          b.client,
          `select outcome from public.client_request_time_change('${b.consultation}', null);`,
        ),
        "invalid",
      );
      assert.equal(propose(b, plus(target, 0.5)).outcome, "invalid");
      assert.equal(
        propose(b, target, bookingClient(booking.area)).outcome,
        "not_found",
      );
      assert.equal(
        json(asAttorney(attorney, proposeSql(b, target))).outcome,
        "not_found",
      );
      assert.equal(
        propose({ consultation: uid() }, target, b.client).outcome,
        "not_found",
      );
      assert.equal(before(), count);
      // Talk Now.
      const talker = tcAttorney(tc.J.T);
      const talk = tcTalkNow(talker, tc.J.T, 30);
      detail.talk = propose(talk, half(5 * 60));
      assert.equal(detail.talk.outcome, "not_reschedulable");
      // Cancelled.
      const gone = tcBooking(tc.J.T, tcAttorney(tc.J.T), half(5 * 60));
      assert.equal(
        json(asClient(gone.client, cancelSql(gone))).outcome,
        "cancelled",
      );
      detail.ended = propose(gone, plus(gone.slot, 90));
      assert.deepEqual(
        [detail.ended.outcome, detail.ended.problem],
        ["ended", "cancelled"],
      );
      // Ready (the start planted five minutes ahead: the join window is open).
      const soon = tcBooking(tc.J.T, tcAttorney(tc.J.T), half(5 * 60));
      B(
        `begin; set local session_replication_role = replica;
         update public.bookings set starts_at = date_trunc('minute', now()) + interval '6 minutes', ends_at = date_trunc('minute', now()) + interval '36 minutes' where id = '${soon.booking}';
         commit;`,
      );
      detail.ready = propose(soon, half(5 * 60));
      assert.deepEqual(
        [detail.ready.outcome, detail.ready.problem],
        ["too_late", "consultation_open"],
      );
      assert.equal(consultationState(soon), "ready");
      // A pending change.
      const first = propose(b, target);
      assert.equal(first.outcome, "requested");
      count = before();
      detail.pending = propose(b, plus(target, 60));
      assert.equal(detail.pending.outcome, "change_pending");
      assert.equal(detail.pending.time_change_id, first.time_change_id);
      assert.equal(
        Date.parse(detail.pending.respond_by),
        Date.parse(first.respond_by),
      );
      assert.equal(before(), count);
      // The key unset; the join window unset.
      const unset = tcBooking(tc.J.U, tcAttorney(tc.J.U), half(5 * 60));
      detail.unset = propose(unset, plus(unset.slot, 90));
      assert.deepEqual(
        [detail.unset.outcome, detail.unset.problem],
        ["policy_unavailable", "unset"],
      );
      const nojoin = tcBooking(tc.J.N, tcAttorney(tc.J.N), half(5 * 60));
      const { consultation_join_window_seconds: _join, ...withoutJoin } =
        CORR_SCHEDULING;
      swapScheduling(tc.J.N, {
        ...withoutJoin,
        consultation_overrun_seconds: 0,
        reschedule_minimum_response_seconds: F,
      });
      detail.nojoin = propose(nojoin, plus(nojoin.slot, 90));
      assert.deepEqual(
        [detail.nojoin.outcome, detail.nojoin.problem],
        ["policy_unavailable", "policy_unavailable"],
      );
      // The payment rule.
      const pendingCapture = tcBooking(
        tc.J.T,
        tcAttorney(tc.J.T),
        half(5 * 60),
        {
          payment: "capture_pending",
        },
      );
      detail.capturePending = propose(
        pendingCapture,
        plus(pendingCapture.slot, 90),
      );
      assert.deepEqual(
        [detail.capturePending.outcome, detail.capturePending.problem],
        ["payment_unsettled", "capture_pending"],
      );
      const authorized = tcBooking(tc.J.A, tcAttorney(tc.J.A), half(5 * 60), {
        payment: "authorized",
      });
      detail.authorizedLater = propose(authorized, plus(authorized.slot, 90));
      assert.deepEqual(
        [detail.authorizedLater.outcome, detail.authorizedLater.problem],
        ["payment_unsettled", "authorized"],
      );
      detail.authorizedEarlier = propose(
        authorized,
        plus(authorized.slot, -120),
      );
      assert.equal(
        detail.authorizedEarlier.outcome,
        "requested",
        JSON.stringify(detail.authorizedEarlier),
      );
      return detail;
    },
  );

  await check(
    "P3-3b the slot reasons in the reference order (RS-T02 to RS-T07), each writing nothing: not_on_grid, overlaps_current_time, not_feasible (outside_availability, blackout, booking_conflict, hold_conflict, consultation_conflict for an accepted Talk Now, client_overlap, horizon), not_receiving (the attorney paused), not_offered:cap_reached (counting a time change), deadline_under_minimum (the cap and the respond_by variants); exactly F is allowed",
    () => {
      const detail = {};
      const attorney = tcAttorney(tc.J.T);
      const b = tcBooking(tc.J.T, attorney, half(5 * 60));
      const count = totalChanges();
      const expect = (answer, problem) => {
        assert.deepEqual(
          [answer.outcome, answer.problem],
          ["not_available", problem],
          JSON.stringify(answer),
        );
        return answer.problem;
      };
      detail.grid = expect(propose(b, plus(b.slot, 75)), "not_on_grid");
      detail.overlap = expect(propose(b, b.slot), "overlaps_current_time");
      // Outside availability: only the current Booking's hours remain.
      const outside = tcBooking(tc.J.T, tcAttorney(tc.J.T), half(5 * 60));
      B(
        `begin;
         create temp table z on commit drop as select timezone_name as zone from public.availability_rules where attorney_id = '${outside.attorney.profile}' and active limit 1;
         update public.availability_rules set active = false where attorney_id = '${outside.attorney.profile}' and active;
         insert into public.availability_rules (attorney_id, rule_kind, timezone_name, specific_date, local_start_time, local_end_time, active)
           select '${outside.attorney.profile}', 'one_time', z.zone, (${lit(outside.slot)}::timestamptz at time zone z.zone)::date,
                  ((${lit(outside.slot)}::timestamptz - interval '1 hour') at time zone z.zone)::time,
                  ((${lit(outside.slot)}::timestamptz + interval '90 minutes') at time zone z.zone)::time, true from z;
         commit;`,
      );
      detail.outside = expect(
        propose(outside, plus(outside.slot, 180)),
        "not_feasible:outside_availability",
      );
      // A blackout over the new time.
      B(
        `insert into public.blackouts (attorney_id, starts_at, ends_at, reason_code) values ('${attorney.profile}', ${lit(plus(b.slot, 120))}::timestamptz, ${lit(plus(b.slot, 150))}::timestamptz, 'synthetic');`,
      );
      detail.blackout = expect(
        propose(b, plus(b.slot, 120)),
        "not_feasible:blackout",
      );
      // Another confirmed Booking of the attorney.
      const otherBooking = tcBooking(tc.J.T, attorney, plus(b.slot, -120));
      detail.booking = expect(
        propose(b, otherBooking.slot),
        "not_feasible:booking_conflict",
      );
      // Another client's undecided Request (its Hold).
      const held = corrRequest(attorney, tc.J.T, "scheduled", {
        slot: plus(b.slot, -60),
      });
      detail.hold = expect(
        propose(b, plus(b.slot, -60)),
        "not_feasible:hold_conflict",
      );
      assert.equal(held.state, "slot_held");
      // An accepted Talk Now of the attorney (now to now + 60 min).
      const talker = tcAttorney(tc.J.T);
      const talking = tcBooking(tc.J.T, talker, half(5 * 60));
      tcTalkNow(talker, tc.J.T, 60);
      detail.consultation = expect(
        propose(talking, half(12)),
        "not_feasible:consultation_conflict",
      );
      // The client's own Hold with another attorney.
      const busy = tcBooking(tc.J.T, tcAttorney(tc.J.T), half(5 * 60));
      corrRequest(tcAttorney(tc.J.T), tc.J.T, "scheduled", {
        slot: plus(busy.slot, 90),
        client: busy.client,
      });
      detail.client = expect(
        propose(busy, plus(busy.slot, 90)),
        "not_feasible:client_overlap",
      );
      // Beyond the booking horizon (one day).
      const far = tcBooking(tc.J.Z, tcAttorney(tc.J.Z), half(120));
      detail.horizon = expect(
        propose(far, plus(far.slot, 48 * 60)),
        "not_feasible:horizon",
      );
      // The attorney paused.
      const paused = tcBooking(tc.J.T, tcAttorney(tc.J.T), half(5 * 60));
      B(
        `update public.attorney_marketplace_listings set listing_state = 'paused', changed_at = statement_timestamp() where attorney_id = '${paused.attorney.profile}';`,
      );
      detail.receiving = expect(
        propose(paused, plus(paused.slot, 90)),
        "not_receiving",
      );
      // The pending Hold cap (two): another Consultation's time change and
      // another client's Hold.
      const capped = tcAttorney(tc.J.C);
      const c1 = tcBooking(tc.J.C, capped, half(4 * 60));
      const c2 = tcBooking(tc.J.C, capped, plus(c1.slot, 60));
      assert.equal(propose(c2, plus(c1.slot, 180)).outcome, "requested");
      corrRequest(capped, tc.J.C, "scheduled", { slot: plus(c1.slot, 240) });
      detail.cap = expect(
        propose(c1, plus(c1.slot, 300)),
        "not_offered:cap_reached",
      );
      // The floor: the cap under F (the current start planted 14 minutes
      // ahead: cap = start - 10 min).
      const late = tcBooking(tc.J.T, tcAttorney(tc.J.T), half(5 * 60));
      B(
        `begin; set local session_replication_role = replica;
         update public.bookings set starts_at = date_trunc('minute', now()) + interval '14 minutes', ends_at = date_trunc('minute', now()) + interval '44 minutes' where id = '${late.booking}';
         commit;`,
      );
      detail.capFloor = expect(
        propose(late, half(3 * 60)),
        "deadline_under_minimum",
      );
      assert.equal(consultationState(late), "scheduled");
      // The floor: respond_by under F (F = 1 h, the new time within the hour).
      const quick = tcBooking(tc.J.M, tcAttorney(tc.J.M), half(5 * 60));
      detail.respondFloor = expect(
        propose(quick, half(15)),
        "deadline_under_minimum",
      );
      assert.equal(totalChanges(), String(Number(count) + 1));
      // Exactly F (F = W, the response window basis): allowed.
      const exact = tcBooking(tc.J.E, tcAttorney(tc.J.E), half(6 * 60));
      const allowed = propose(exact, plus(exact.slot, 60));
      assert.equal(allowed.outcome, "requested", JSON.stringify(allowed));
      const row = changeRow(allowed.time_change_id);
      assert.equal(seconds(row.respond_by, row.requested_at), W);
      detail.exact = row.respond_by_basis;
      return detail;
    },
  );
}

// ---------------------------------------------------------------------------
// Decisions, withdrawal, lapse and the reads
// ---------------------------------------------------------------------------

async function decisionChecks() {
  await check(
    "P3-4 accept: the current Booking superseded (superseded_at), one new confirmed Booking (supersedes_booking_id the old one, same length and parties), the change accepted with new_booking_id, the Consultation still scheduled, the payment and the Fee Calculation byte-identical, every read on the new time (client_consultation, attorney_consultation, staff_consultation, consultation_view, consultation_nominal_end, consultation_timing), the old time offered again, audits accepted and booking.superseded",
    () => {
      const { attorney, b, row } = tc.pending;
      const payment = paymentSnapshot(b);
      const fee = feeSnapshot(b);
      const answer = decide(attorney, row.id, "accept");
      assert.equal(answer.outcome, "accepted", JSON.stringify(answer));
      assert.equal(Date.parse(answer.starts_at), Date.parse(row.slot_start_at));
      const bookings = bookingsOf(b);
      assert.equal(bookings.length, 2);
      const [old, now] = bookings;
      assert.equal(old.id, b.booking);
      assert.equal(old.status, "superseded");
      assert.ok(old.superseded_at);
      assert.equal(now.status, "confirmed");
      assert.equal(now.id, answer.booking_id);
      assert.equal(now.supersedes_booking_id, old.id);
      assert.equal(now.attorney_id, old.attorney_id);
      assert.equal(now.client_id, old.client_id);
      assert.equal(
        seconds(now.ends_at, now.starts_at),
        seconds(old.ends_at, old.starts_at),
      );
      assert.equal(Date.parse(now.starts_at), Date.parse(row.slot_start_at));
      const changed = changeRow(row.id);
      assert.equal(changed.state, "accepted");
      assert.equal(changed.new_booking_id, now.id);
      assert.ok(
        Date.parse(changed.decided_at) < Date.parse(changed.respond_by),
      );
      assert.equal(consultationState(b), "scheduled");
      assert.equal(paymentSnapshot(b), payment);
      assert.equal(feeSnapshot(b), fee);
      const start = Date.parse(now.starts_at);
      const end = Date.parse(now.ends_at);
      const startOf = (line) => Date.parse(json(line).booking_starts_at);
      assert.equal(
        startOf(
          asClient(
            b.client,
            `select row_to_json(x)::text from public.client_consultation('${b.consultation}') as x;`,
            false,
          ),
        ),
        start,
      );
      // consultation_view is internal (the owner reads it).
      assert.equal(
        startOf(
          B(
            `select row_to_json(x)::text from public.consultation_view('${b.consultation}') as x;`,
          ),
        ),
        start,
      );
      assert.equal(
        startOf(
          asAttorney(
            attorney,
            `select row_to_json(x)::text from public.attorney_consultation('${b.consultation}') as x;`,
            { commit: false },
          ),
        ),
        start,
      );
      assert.equal(
        startOf(
          asStaff(
            `select row_to_json(x)::text from public.staff_consultation('${b.consultation}') as x;`,
          ),
        ),
        start,
      );
      assert.equal(
        Date.parse(
          B(`select public.consultation_nominal_end('${b.consultation}');`)
            .replace(" ", "T")
            .replace(/\+00$/, "Z"),
        ),
        end,
      );
      const timing = json(
        B(
          `select row_to_json(x)::text from public.consultation_timing('${b.consultation}', now()) as x;`,
        ),
      );
      assert.equal(seconds(timing.opens_at, now.starts_at), -J);
      assert.deepEqual(
        offered(attorney, tc.J.T, old.starts_at, plus(old.starts_at, 1)),
        [isoZ(old.starts_at)],
      );
      assert.equal(
        auditCount(b.consultation, "consultation_time_change.accepted"),
        1,
      );
      const superseded = lastAudit(old.id, "booking.superseded");
      assert.equal(superseded.after.superseded_by_booking_id, now.id);
      assert.equal(superseded.after.payment_state, "captured");
      assert.equal(superseded.after.time_change_id, row.id);
      tc.moved = { attorney, b, row, old, now };
      return { old: old.starts_at, new: now.starts_at };
    },
  );

  await check(
    "P3-5 a failed re-check (a blackout added over the new time) answers not_available and leaves the change awaiting and the Booking unchanged; the attorney may still decline: only the change moves (declined) and the new time is offered again; a decided change answers already_decided; another attorney's change not_found; aal1 denied",
    () => {
      const attorney = tcAttorney(tc.J.T);
      const b = tcBooking(tc.J.T, attorney, half(5 * 60));
      const target = plus(b.slot, 90);
      const asked = propose(b, target);
      assert.equal(asked.outcome, "requested");
      B(
        `insert into public.blackouts (attorney_id, starts_at, ends_at, reason_code) values ('${attorney.profile}', ${lit(target)}::timestamptz, ${lit(plus(target, 30))}::timestamptz, 'synthetic');`,
      );
      const refused = decide(attorney, asked.time_change_id, "accept");
      assert.deepEqual(
        [refused.outcome, refused.problem],
        ["not_available", "blackout"],
      );
      assert.equal(changeRow(asked.time_change_id).state, "awaiting_attorney");
      assert.deepEqual(
        bookingsOf(b).map((x) => [x.id, x.status]),
        [[b.booking, "confirmed"]],
      );
      assert.equal(
        decide(tcAttorney(tc.J.T), asked.time_change_id, "decline").outcome,
        "not_found",
      );
      assert.equal(
        decide(attorney, asked.time_change_id, "decline", "aal1").outcome,
        "denied",
      );
      assert.equal(
        decide(attorney, asked.time_change_id, "maybe").outcome,
        "invalid",
      );
      B(
        `delete from public.blackouts where attorney_id = '${attorney.profile}';`,
      );
      assert.deepEqual(offered(attorney, tc.J.T, target, plus(target, 1)), []);
      const declined = decide(attorney, asked.time_change_id, "decline");
      assert.equal(declined.outcome, "declined");
      const row = changeRow(asked.time_change_id);
      assert.equal(row.state, "declined");
      assert.equal(row.new_booking_id, null);
      assert.deepEqual(
        bookingsOf(b).map((x) => [x.id, x.status]),
        [[b.booking, "confirmed"]],
      );
      assert.deepEqual(offered(attorney, tc.J.T, target, plus(target, 1)), [
        isoZ(target),
      ]);
      const again = decide(attorney, asked.time_change_id, "accept");
      assert.deepEqual(
        [again.outcome, again.problem],
        ["already_decided", "declined"],
      );
      assert.equal(
        auditCount(b.consultation, "consultation_time_change.declined"),
        1,
      );
      tc.declined = { attorney, b, id: asked.time_change_id };
      return { refused, declined };
    },
  );

  await check(
    "P3-6 withdrawal (AMB-R7): the client's one tap closes the change (closed_reason client_withdrawal), the Booking, payment and Fee Calculation are untouched, the attorney's pending item disappears (attorney_time_changes lists it as ended), the time is offered again; a second withdrawal answers already_decided, another client not_found, the attorney's accept already_decided; audited",
    () => {
      const attorney = tcAttorney(tc.J.T);
      const b = tcBooking(tc.J.T, attorney, half(5 * 60));
      const target = plus(b.slot, 90);
      const asked = propose(b, target);
      assert.equal(asked.outcome, "requested");
      const listed = () =>
        json(
          asAttorney(
            attorney,
            "select coalesce(json_agg(row_to_json(x)), '[]')::text from public.attorney_time_changes() as x;",
            { commit: false },
          ),
        );
      assert.deepEqual(
        listed().map((x) => [x.time_change_id, x.state]),
        [[asked.time_change_id, "awaiting_attorney"]],
      );
      const bookings = JSON.stringify(bookingsOf(b));
      const payment = paymentSnapshot(b);
      const fee = feeSnapshot(b);
      assert.equal(
        withdraw(bookingClient(booking.area), asked.time_change_id).outcome,
        "not_found",
      );
      const answer = withdraw(b.client, asked.time_change_id);
      assert.equal(answer.outcome, "withdrawn");
      const row = changeRow(asked.time_change_id);
      assert.equal(row.state, "closed");
      assert.equal(row.closed_reason, "client_withdrawal");
      assert.ok(Date.parse(row.decided_at) < Date.parse(row.respond_by));
      assert.equal(JSON.stringify(bookingsOf(b)), bookings);
      assert.equal(paymentSnapshot(b), payment);
      assert.equal(feeSnapshot(b), fee);
      assert.deepEqual(
        listed().map((x) => [x.time_change_id, x.state, x.closed_reason]),
        [[asked.time_change_id, "closed", "client_withdrawal"]],
      );
      assert.deepEqual(offered(attorney, tc.J.T, target, plus(target, 1)), [
        isoZ(target),
      ]);
      const twice = withdraw(b.client, asked.time_change_id);
      assert.deepEqual(
        [twice.outcome, twice.problem],
        ["already_decided", "closed"],
      );
      const late = decide(attorney, asked.time_change_id, "accept");
      assert.deepEqual(
        [late.outcome, late.problem],
        ["already_decided", "closed"],
      );
      assert.equal(withdraw(b.client, uid()).outcome, "not_found");
      const audit = lastAudit(
        b.consultation,
        "consultation_time_change.withdrawn",
      );
      assert.equal(audit.actor_type, "client");
      assert.equal(audit.after.closed_reason, "client_withdrawal");
      // A new change can be requested afterwards.
      assert.equal(propose(b, target).outcome, "requested");
      tc.withdrawn = { attorney, b, id: asked.time_change_id };
      return { answer, row: row.state };
    },
  );

  await check(
    "P3-7 the lapse at respond_by (a later configuration: W = 3 s, F = 1 s): every read reports the due change lapsed before any sweep; the sweep lapses it (decided_at = respond_by, audited as the system) and answers time_changes_lapsed; the attorney's accept then answers expired with respond_by; a new request lapses a due change in its own transaction; the client's withdrawal of a due change answers expired",
    async () => {
      const attorney = tcAttorney(tc.J.L);
      const b1 = tcBooking(tc.J.L, attorney, half(4 * 60));
      const b2 = tcBooking(tc.J.L, attorney, plus(b1.slot, 60));
      const b3 = tcBooking(tc.J.L, attorney, plus(b1.slot, 120));
      // The race of accept and the sweep (P3-R4) uses two more.
      tc.lapseRace = [
        tcBooking(tc.J.L, attorney, plus(b1.slot, 180)),
        tcBooking(tc.J.L, attorney, plus(b1.slot, 240)),
      ];
      tc.lapseAttorney = attorney;
      swapScheduling(tc.J.L, {
        ...CORR_SCHEDULING,
        consultation_overrun_seconds: 0,
        scheduled_request_response_window_seconds: 3,
        reschedule_minimum_response_seconds: 1,
      });
      const a1 = propose(b1, plus(b1.slot, 360));
      const a2 = propose(b2, plus(b1.slot, 390));
      const a3 = propose(b3, plus(b1.slot, 420));
      for (const a of [a1, a2, a3]) {
        assert.equal(a.outcome, "requested", JSON.stringify(a));
        assert.equal(
          changeRow(a.time_change_id).respond_by_basis,
          "response_window",
        );
        assert.equal(
          seconds(
            changeRow(a.time_change_id).respond_by,
            changeRow(a.time_change_id).requested_at,
          ),
          3,
        );
      }
      await pause(3500);
      const states = json(
        asClient(
          b1.client,
          `select row_to_json(x)::text from public.consultation_time_change_states(array['${b1.consultation}']::uuid[]) as x;`,
          false,
        ),
      );
      assert.equal(states.state, "lapsed");
      assert.equal(Date.parse(states.decided_at), Date.parse(a1.respond_by));
      assert.equal(changeRow(a1.time_change_id).state, "awaiting_attorney");
      const sweep = json(B("select public.scheduling_expiry_sweep()::text;"));
      assert.ok(sweep.time_changes_lapsed >= 3, JSON.stringify(sweep));
      assert.equal(sweep.time_changes_busy, 0);
      const r1 = changeRow(a1.time_change_id);
      assert.equal(r1.state, "lapsed");
      assert.equal(Date.parse(r1.decided_at), Date.parse(r1.respond_by));
      const audit = lastAudit(
        b1.consultation,
        "consultation_time_change.lapsed",
      );
      assert.equal(audit.actor_type, "system");
      const expired = decide(attorney, a1.time_change_id, "accept");
      assert.equal(expired.outcome, "expired");
      assert.equal(Date.parse(expired.starts_at), Date.parse(a1.respond_by));
      // The in-transaction lapse: a new request with no sweep.
      const a4 = propose(b2, plus(b1.slot, 450));
      assert.equal(a4.outcome, "requested");
      await pause(3500);
      const a5 = propose(b2, plus(b1.slot, 480));
      assert.equal(a5.outcome, "requested", JSON.stringify(a5));
      assert.equal(changeRow(a4.time_change_id).state, "lapsed");
      const w = withdraw(b2.client, a5.time_change_id);
      assert.equal(w.outcome, "withdrawn");
      const a6 = propose(b3, plus(b1.slot, 510));
      assert.equal(a6.outcome, "requested");
      await pause(3500);
      assert.equal(withdraw(b3.client, a6.time_change_id).outcome, "expired");
      assert.equal(changeRow(a6.time_change_id).state, "lapsed");
      tc.lapsed = { b1, id: a1.time_change_id };
      return { sweep };
    },
  );

  await check(
    "P3-8 the participants' reads: consultation_time_change_states (the client's request_open and request_closes_at = current start - max(P, J) - F, then change_pending with withdraw_open; the attorney's decision_open at aal2, nothing at aal1; another user nothing; the move's moved_from times after an accept), client_time_change_starts (the attorney's starts less the current Booking's, the client's other commitments and while pending nothing; a range over 32 days nothing; another client nothing), attorney_time_changes and staff_consultation_time_changes (the change and the Booking chain; a client nothing)",
    () => {
      const attorney = tcAttorney(tc.J.T);
      const b = tcBooking(tc.J.T, attorney, half(5 * 60));
      const states = (who, aal = "aal1", ids = [b.consultation]) =>
        json(
          as(
            "authenticated",
            who.auth,
            `select coalesce(json_agg(row_to_json(x)), '[]')::text from public.consultation_time_change_states(array[${ids.map((x) => `'${x}'`).join(",")}]::uuid[]) as x;`,
            {
              db: BOOKING_DB,
              aal,
              claims: who.session
                ? {
                    session_id: who.session,
                    exp: Math.floor(Date.now() / 1000) + 3600,
                  }
                : {},
            },
          ),
        );
      const open = states(b.client)[0];
      assert.equal(open.viewer_role, "client");
      assert.equal(open.request_open, true);
      assert.equal(open.request_unavailable, null);
      assert.equal(open.time_change_id, null);
      // Final retest (migration 20261225010000): with no time change the
      // flags are false, never null (the application reads booleans).
      assert.strictEqual(open.withdraw_open, false);
      assert.strictEqual(open.decision_open, false);
      const attorneyOpen = states(attorney, "aal2")[0];
      assert.strictEqual(attorneyOpen.time_change_id, null);
      assert.strictEqual(attorneyOpen.decision_open, false);
      assert.strictEqual(attorneyOpen.withdraw_open, false);
      assert.equal(
        seconds(open.request_closes_at, b.slot),
        -Math.max(P, J) - F,
      );
      const starts = (who, from, to) =>
        asClient(
          who,
          `select coalesce(string_agg(to_char(slot_start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), ',' order by slot_start), 'none') from public.client_time_change_starts('${b.consultation}', ${lit(from)}::timestamptz, ${lit(to)}::timestamptz);`,
          false,
        )
          .split(",")
          .filter((x) => x !== "none");
      const from = plus(b.slot, -120);
      const to = plus(b.slot, 180);
      const list = starts(b.client, from, to);
      assert.ok(list.length > 4, list.join(","));
      assert.ok(!list.includes(isoZ(b.slot)));
      assert.ok(list.includes(isoZ(plus(b.slot, 90))));
      // The client's commitment with another attorney leaves its starts out.
      corrRequest(tcAttorney(tc.J.T), tc.J.T, "scheduled", {
        slot: plus(b.slot, 120),
        client: b.client,
      });
      const fewer = starts(b.client, from, to);
      assert.ok(!fewer.includes(isoZ(plus(b.slot, 120))));
      assert.ok(fewer.includes(isoZ(plus(b.slot, 90))));
      assert.deepEqual(starts(b.client, from, plus(from, 33 * 24 * 60)), []);
      assert.deepEqual(starts(bookingClient(booking.area), from, to), []);
      const asked = propose(b, plus(b.slot, 90));
      assert.equal(asked.outcome, "requested");
      assert.deepEqual(starts(b.client, from, to), []);
      const pending = states(b.client)[0];
      assert.equal(pending.state, "awaiting_attorney");
      assert.equal(pending.request_open, false);
      assert.equal(pending.request_unavailable, "change_pending");
      assert.equal(pending.withdraw_open, true);
      assert.equal(pending.decision_open, false);
      assert.equal(Date.parse(pending.from_start), Date.parse(b.slot));
      assert.equal(Date.parse(pending.to_start), Date.parse(plus(b.slot, 90)));
      const asAttorneyView = states(attorney, "aal2")[0];
      assert.equal(asAttorneyView.viewer_role, "attorney");
      assert.equal(asAttorneyView.decision_open, true);
      assert.equal(asAttorneyView.request_open, false);
      assert.equal(asAttorneyView.request_closes_at, null);
      assert.deepEqual(states(attorney, "aal1"), []);
      assert.deepEqual(states(bookingClient(booking.area)), []);
      assert.deepEqual(states(b.client, "aal1", []), []);
      // After an accepted move: the move's times.
      const { b: movedB, old, now } = tc.moved;
      const moved = states(movedB.client, "aal1", [movedB.consultation])[0];
      assert.equal(moved.state, "accepted");
      assert.equal(
        Date.parse(moved.moved_from_start),
        Date.parse(old.starts_at),
      );
      assert.equal(Date.parse(moved.moved_at), Date.parse(now.created_at));
      assert.equal(moved.request_open, true);
      // Staff: the change and the chain.
      const staff = json(
        asStaff(
          `select coalesce(json_agg(row_to_json(x)), '[]')::text from public.staff_consultation_time_changes('${movedB.consultation}') as x;`,
        ),
      );
      assert.deepEqual(staff.map((x) => [x.entry_kind, x.state]).sort(), [
        ["booking", "confirmed"],
        ["booking", "superseded"],
        ["time_change", "accepted"],
      ]);
      assert.equal(
        asClient(
          movedB.client,
          `select count(*) from public.staff_consultation_time_changes('${movedB.consultation}');`,
          false,
        ),
        "0",
      );
      return { closes: open.request_closes_at, starts: list.length };
    },
  );
}

// ---------------------------------------------------------------------------
// Cancellation
// ---------------------------------------------------------------------------

const cancellationContext = (b) =>
  json(
    B(
      `select evidence_reference::text from public.reconciliation_exceptions where canonical_id = '${b.payment.payment}' and exception_type = 'cancellation_payment_review' order by detected_at desc, id desc limit 1;`,
    ),
  );

async function cancellationChecks() {
  await check(
    "P3-9 cancellation while a change is pending closes it (closed_reason consultation_cancelled, audited as the system, no time-change notice), cancels the confirmed Booking and records time_change_pending and time_change_id in the review exception and the audit; after a move it records original_booking_starts_at (the first Booking) and booking_supersessions = 1, and the start cutoff (start_passed) is measured from the current Booking",
    () => {
      const attorney = tcAttorney(tc.J.T);
      const b = tcBooking(tc.J.T, attorney, half(5 * 60));
      const asked = propose(b, plus(b.slot, 90));
      assert.equal(asked.outcome, "requested");
      const cancelled = json(asClient(b.client, cancelSql(b)));
      assert.equal(cancelled.outcome, "cancelled");
      const row = changeRow(asked.time_change_id);
      assert.equal(row.state, "closed");
      assert.equal(row.closed_reason, "consultation_cancelled");
      assert.deepEqual(
        bookingsOf(b).map((x) => x.status),
        ["cancelled"],
      );
      const context = cancellationContext(b);
      assert.equal(context.time_change_pending, true);
      assert.equal(context.time_change_id, asked.time_change_id);
      assert.equal(context.booking_supersessions, 0);
      assert.equal(
        Date.parse(context.original_booking_starts_at),
        Date.parse(b.slot),
      );
      const audit = lastAudit(b.consultation, "consultation.cancelled");
      assert.equal(audit.after.time_change_pending, true);
      assert.equal(audit.after.time_change_id, asked.time_change_id);
      assert.equal(
        lastAudit(b.consultation, "consultation_time_change.closed").actor_type,
        "system",
      );
      assert.deepEqual(
        notices(asked.time_change_id).map((n) => n.type),
        ["time_change_requested", "time_change_requested"].slice(
          0,
          notices(asked.time_change_id).length,
        ),
      );
      // After a move (moved earlier), the current start planted a minute ago
      // while the first start is still ahead: start_passed.
      const mover = tcAttorney(tc.J.T);
      const m = tcBooking(tc.J.T, mover, half(6 * 60));
      const earlier = propose(m, plus(m.slot, -120));
      assert.equal(earlier.outcome, "requested");
      assert.equal(
        decide(mover, earlier.time_change_id, "accept").outcome,
        "accepted",
      );
      const current = currentBooking(m);
      const m2 = tcBooking(tc.J.T, tcAttorney(tc.J.T), half(6 * 60));
      const second = propose(m2, plus(m2.slot, 60));
      assert.equal(second.outcome, "requested");
      assert.equal(
        decide(m2.attorney, second.time_change_id, "accept").outcome,
        "accepted",
      );
      const afterMove = json(asAttorney(m2.attorney, cancelSql(m2)));
      assert.equal(afterMove.outcome, "cancelled");
      const moved = cancellationContext(m2);
      assert.equal(moved.booking_supersessions, 1);
      assert.equal(moved.time_change_pending, false);
      assert.equal(moved.time_change_id, null);
      assert.equal(
        Date.parse(moved.original_booking_starts_at),
        Date.parse(m2.slot),
      );
      assert.deepEqual(
        bookingsOf(m2).map((x) => x.status),
        ["superseded", "cancelled"],
      );
      B(
        `begin; set local session_replication_role = replica;
         update public.bookings set starts_at = date_trunc('minute', now()) - interval '1 minute', ends_at = date_trunc('minute', now()) + interval '29 minutes' where id = '${current.id}';
         commit;`,
      );
      const passed = json(asClient(m.client, cancelSql(m)));
      assert.equal(passed.outcome, "start_passed", JSON.stringify(passed));
      return { context, moved };
    },
  );
}

// ---------------------------------------------------------------------------
// Integrity and the conflict guard (as the owner)
// ---------------------------------------------------------------------------

async function integrityChecks() {
  await check(
    "P3-10 the integrity guards apply to the owner: a delete, a truncate, a change of any column but the decision on a pending change and any change of a decided change are refused (55000); the composition guard refuses a row created decided, a cancelled Consultation's and one changing the length (23514)",
    () => {
      const pending = tc.withdrawn.b;
      const pendingId = changesOf(pending).find(
        (x) => x.state === "awaiting_attorney",
      ).id;
      const decidedId = tc.declined.id;
      const answers = {
        delete: ownerAttempt(
          `delete from public.consultation_time_changes where id = '${pendingId}';`,
        ),
        truncate: ownerAttempt("truncate public.consultation_time_changes;"),
        column: ownerAttempt(
          `update public.consultation_time_changes set slot_start_at = slot_start_at + interval '30 minutes', slot_end_at = slot_end_at + interval '30 minutes' where id = '${pendingId}';`,
        ),
        respond_by: ownerAttempt(
          `update public.consultation_time_changes set respond_by = respond_by - interval '1 minute' where id = '${pendingId}';`,
        ),
        reopen: ownerAttempt(
          `update public.consultation_time_changes set state = 'awaiting_attorney', decided_at = null where id = '${decidedId}';`,
        ),
        redecide: ownerAttempt(
          `update public.consultation_time_changes set state = 'closed', closed_reason = 'client_withdrawal' where id = '${decidedId}';`,
        ),
      };
      assert.deepEqual(answers, {
        delete: "55000",
        truncate: "55000",
        column: "55000",
        respond_by: "55000",
        reopen: "55000",
        redecide: "55000",
      });
      const b = tc.declined.b;
      const insert = (overrides) => {
        const row = {
          consultation_id: `'${b.consultation}'`,
          current_booking_id: `'${b.booking}'`,
          attorney_id: `'${b.attorney.profile}'`,
          client_id: `(select client_id from public.consultations where id = '${b.consultation}')`,
          initiated_by: "'client'",
          slot_start_at: `${lit(plus(b.slot, 120))}::timestamptz`,
          slot_end_at: `${lit(plus(b.slot, 150))}::timestamptz`,
          requested_at: "now()",
          respond_by: "now() + interval '1 hour'",
          respond_by_basis: "'response_window'",
          state: "'awaiting_attorney'",
          ...overrides,
        };
        return ownerAttempt(
          `insert into public.consultation_time_changes (${Object.keys(row).join(", ")}) values (${Object.values(row).join(", ")});`,
        );
      };
      const composition = {
        valid: insert({}),
        decided: insert({ state: "'declined'", decided_at: "now()" }),
        length: insert({
          slot_end_at: `${lit(plus(b.slot, 180))}::timestamptz`,
        }),
        cancelled: (() => {
          const gone = tcBooking(tc.J.T, tcAttorney(tc.J.T), half(5 * 60));
          json(asClient(gone.client, cancelSql(gone)));
          return ownerAttempt(
            `insert into public.consultation_time_changes (consultation_id, current_booking_id, attorney_id, client_id, initiated_by, slot_start_at, slot_end_at, requested_at, respond_by, respond_by_basis, state)
             select c.id, '${gone.booking}', c.attorney_id, c.client_id, 'client', ${lit(plus(gone.slot, 120))}::timestamptz, ${lit(plus(gone.slot, 150))}::timestamptz, now(), now() + interval '1 hour', 'response_window', 'awaiting_attorney' from public.consultations as c where c.id = '${gone.consultation}';`,
          );
        })(),
      };
      assert.deepEqual(composition, {
        valid: "OK",
        decided: "23514",
        length: "23514",
        cancelled: "23514",
      });
      return { answers, composition };
    },
  );

  await check(
    "P3-11 the conflict guard (one scheduling lock, both directions, as the owner): an active Hold over an active time change, a confirmed Booking of another Consultation over it, a time change over another active time change, over an active Hold and over a confirmed Booking are refused 23P01; the accept path's own-Consultation Booking is allowed (P3-4); a lapsed change no longer conflicts",
    () => {
      const attorney = tcAttorney(tc.J.T);
      const a = tcBooking(tc.J.T, attorney, half(4 * 60));
      const other = tcBooking(tc.J.T, attorney, plus(a.slot, 60));
      const target = plus(a.slot, 180);
      // Another client's Request at the held time made before the change, its
      // Hold removed as the owner (committed): the Hold inserted again below.
      const early = corrRequest(attorney, tc.J.T, "scheduled", {
        slot: target,
      });
      B(
        `begin; set local session_replication_role = replica;
         delete from public.slot_holds where consultation_request_id = '${early.id}';
         commit;`,
      );
      const asked = propose(a, target);
      assert.equal(asked.outcome, "requested", JSON.stringify(asked));
      const otherClient = `(select client_id from public.consultations where id = '${other.consultation}')`;
      const holdOverChange = ownerAttempt(
        `insert into public.slot_holds (consultation_request_id, attorney_id, slot_start_at, slot_end_at, held_at, expires_at)
           values ('${early.id}', '${attorney.profile}', ${lit(target)}::timestamptz, ${lit(plus(target, 30))}::timestamptz, now(), now() + interval '1 hour');`,
      );
      const holdError = tc.lastError;
      const answers = {
        hold_over_change: holdOverChange,
        booking_over_change: ownerAttempt(
          `update public.bookings set status = 'superseded', superseded_at = now() where id = '${other.booking}';
           insert into public.bookings (consultation_id, attorney_id, client_id, starts_at, ends_at, status, supersedes_booking_id)
             values ('${other.consultation}', '${attorney.profile}', ${otherClient}, ${lit(target)}::timestamptz, ${lit(plus(target, 30))}::timestamptz, 'confirmed', '${other.booking}');`,
        ),
        change_over_change: ownerAttempt(
          `insert into public.consultation_time_changes (consultation_id, current_booking_id, attorney_id, client_id, initiated_by, slot_start_at, slot_end_at, requested_at, respond_by, respond_by_basis, state)
             values ('${other.consultation}', '${other.booking}', '${attorney.profile}', ${otherClient}, 'client', ${lit(target)}::timestamptz, ${lit(plus(target, 30))}::timestamptz, now(), now() + interval '1 hour', 'response_window', 'awaiting_attorney');`,
        ),
        change_over_booking: ownerAttempt(
          `insert into public.consultation_time_changes (consultation_id, current_booking_id, attorney_id, client_id, initiated_by, slot_start_at, slot_end_at, requested_at, respond_by, respond_by_basis, state)
             values ('${other.consultation}', '${other.booking}', '${attorney.profile}', ${otherClient}, 'client', ${lit(a.slot)}::timestamptz, ${lit(plus(a.slot, 30))}::timestamptz, now(), now() + interval '1 hour', 'response_window', 'awaiting_attorney');`,
        ),
      };
      // Another client's undecided Request (its Hold) for the time change.
      corrRequest(attorney, tc.J.T, "scheduled", { slot: plus(a.slot, 240) });
      answers.change_over_hold = ownerAttempt(
        `insert into public.consultation_time_changes (consultation_id, current_booking_id, attorney_id, client_id, initiated_by, slot_start_at, slot_end_at, requested_at, respond_by, respond_by_basis, state)
           values ('${other.consultation}', '${other.booking}', '${attorney.profile}', ${otherClient}, 'client', ${lit(plus(a.slot, 240))}::timestamptz, ${lit(plus(a.slot, 270))}::timestamptz, now(), now() + interval '1 hour', 'response_window', 'awaiting_attorney');`,
      );
      // The direct inserts of a free time are allowed (the guard is the only
      // difference).
      answers.change_free = ownerAttempt(
        `insert into public.consultation_time_changes (consultation_id, current_booking_id, attorney_id, client_id, initiated_by, slot_start_at, slot_end_at, requested_at, respond_by, respond_by_basis, state)
           values ('${other.consultation}', '${other.booking}', '${attorney.profile}', ${otherClient}, 'client', ${lit(plus(a.slot, 330))}::timestamptz, ${lit(plus(a.slot, 360))}::timestamptz, now(), now() + interval '1 hour', 'response_window', 'awaiting_attorney');`,
      );
      answers.booking_free = ownerAttempt(
        `update public.bookings set status = 'superseded', superseded_at = now() where id = '${other.booking}';
         insert into public.bookings (consultation_id, attorney_id, client_id, starts_at, ends_at, status, supersedes_booking_id)
           values ('${other.consultation}', '${attorney.profile}', ${otherClient}, ${lit(plus(a.slot, 330))}::timestamptz, ${lit(plus(a.slot, 360))}::timestamptz, 'confirmed', '${other.booking}');`,
      );
      // A lapsed change no longer conflicts (requested_at and respond_by
      // planted an hour earlier, so respond_by is past).
      answers.after_lapse = ownerAttempt(
        `set local session_replication_role = replica;
         update public.consultation_time_changes
           set requested_at = requested_at - interval '1 hour',
               respond_by = requested_at - interval '1 hour' + interval '1 second'
           where id = '${asked.time_change_id}';
         set local session_replication_role = origin;
         update public.bookings set status = 'superseded', superseded_at = now() where id = '${other.booking}';
         insert into public.bookings (consultation_id, attorney_id, client_id, starts_at, ends_at, status, supersedes_booking_id)
           values ('${other.consultation}', '${attorney.profile}', ${otherClient}, ${lit(target)}::timestamptz, ${lit(plus(target, 30))}::timestamptz, 'confirmed', '${other.booking}');`,
      );
      tc.debugLapse = tc.lastError;
      assert.match(
        holdError,
        /active slot hold conflicts with an active time change/,
      );
      assert.deepEqual(
        answers,
        {
          hold_over_change: "23P01",
          booking_over_change: "23P01",
          change_over_change: "23P01",
          change_over_booking: "23P01",
          change_over_hold: "23P01",
          change_free: "OK",
          booking_free: "OK",
          after_lapse: "OK",
        },
        tc.debugLapse,
      );
      return answers;
    },
  );
}

// ---------------------------------------------------------------------------
// Notifications and the policy validator
// ---------------------------------------------------------------------------

async function notificationChecks() {
  await check(
    "P3-12 notifications (v8): requested -> the attorney, accepted -> the client, declined and lapsed -> the client (time_change_not_accepted), withdrawn -> the attorney (time_change_withdrawn), each once per channel with its source event; links (the attorney's pending item, the recipient's Consultation); a replay adds nothing; a change closed with its Consultation notifies no one; notification_types lists the four",
    () => {
      const attorneyUser = (x) =>
        B(
          `select user_id from public.attorney_profiles where id = '${x.profile}';`,
        );
      const clientUser = (b) => b.client.user;
      const one = (list, type, source, recipient, link, role) => {
        const rows = list.filter((n) => n.type === type);
        assert.ok(rows.length >= 1, `${type}: ${JSON.stringify(list)}`);
        const channels = rows.map((n) => n.channel);
        assert.equal(new Set(channels).size, channels.length, type);
        for (const n of rows) {
          assert.equal(n.source, source);
          assert.equal(n.recipient, recipient);
          assert.equal(n.link, link);
          assert.equal(n.role, role);
        }
        return channels;
      };
      const moved = tc.moved;
      const movedList = notices(moved.row.id);
      const detail = {
        requested: one(
          movedList,
          "time_change_requested",
          "consultation_time_change.requested",
          attorneyUser(moved.attorney),
          `/attorney/requests#time-change-${moved.row.id}`,
          "attorney",
        ),
        accepted: one(
          movedList,
          "time_change_accepted",
          "consultation_time_change.accepted",
          clientUser(moved.b),
          `/client/consultations/${moved.b.consultation}`,
          "client",
        ),
      };
      assert.equal(
        movedList.length,
        detail.requested.length + detail.accepted.length,
      );
      detail.declined = one(
        notices(tc.declined.id),
        "time_change_not_accepted",
        "consultation_time_change.declined",
        clientUser(tc.declined.b),
        `/client/consultations/${tc.declined.b.consultation}`,
        "client",
      );
      detail.lapsed = one(
        notices(tc.lapsed.id),
        "time_change_not_accepted",
        "consultation_time_change.lapsed",
        clientUser(tc.lapsed.b1),
        `/client/consultations/${tc.lapsed.b1.consultation}`,
        "client",
      );
      detail.withdrawn = one(
        notices(tc.withdrawn.id),
        "time_change_withdrawn",
        "consultation_time_change.withdrawn",
        attorneyUser(tc.withdrawn.attorney),
        `/attorney/consultations/${tc.withdrawn.b.consultation}`,
        "attorney",
      );
      // Replay: the same emission adds nothing.
      const before = B("select count(*) from public.notifications;");
      B(
        `select public.notification_emit('${clientUser(moved.b)}', 'time_change_accepted', 'consultation_time_change.accepted', '${moved.row.id}');
         select public.notification_emit('${attorneyUser(tc.withdrawn.attorney)}', 'time_change_withdrawn', 'consultation_time_change.withdrawn', '${tc.withdrawn.id}');`,
      );
      assert.equal(B("select count(*) from public.notifications;"), before);
      // Closed with its Consultation: only the request's notice.
      const attorney = tcAttorney(tc.J.T);
      const b = tcBooking(tc.J.T, attorney, half(5 * 60));
      const asked = propose(b, plus(b.slot, 90));
      json(asAttorney(attorney, cancelSql(b)));
      assert.equal(
        changeRow(asked.time_change_id).closed_reason,
        "consultation_cancelled",
      );
      assert.deepEqual(
        [...new Set(notices(asked.time_change_id).map((n) => n.type))],
        ["time_change_requested"],
      );
      const types = B(
        "select array_to_string(public.notification_types(), ',');",
      ).split(",");
      for (const type of [
        "time_change_requested",
        "time_change_accepted",
        "time_change_not_accepted",
        "time_change_withdrawn",
      ]) {
        assert.ok(types.includes(type), type);
      }
      return detail;
    },
  );

  await check(
    'P3-13 the policy key: policy_parameters_approvable accepts reschedule_minimum_response_seconds absent, 1, 300 and 86400 and refuses 0, 86401, 1.5, "300" and null; at run time a malformed stored value fails closed (time_change_policy answers policy_unavailable) and an absent one answers unset',
    () => {
      const approvable = (value) => {
        const parameters = { ...CORR_SCHEDULING };
        if (value !== undefined) {
          parameters.reschedule_minimum_response_seconds = value;
        }
        return B(
          `select public.policy_parameters_approvable('scheduling', '${tc.J.T}', ${lit(parameters)}::jsonb);`,
        );
      };
      const answers = Object.fromEntries(
        [
          ["absent", undefined],
          ["1", 1],
          ["300", 300],
          ["86400", 86400],
          ["0", 0],
          ["86401", 86401],
          ["1.5", 1.5],
          ["string", "300"],
          ["null", null],
        ].map(([name, value]) => [name, approvable(value)]),
      );
      assert.deepEqual(answers, {
        absent: "t",
        1: "t",
        300: "t",
        86400: "t",
        0: "f",
        86401: "f",
        1.5: "f",
        string: "f",
        null: "f",
      });
      const runtime = rolledBack(
        `set local session_replication_role = replica;
         update public.policy_versions set parameters = parameters || '{"reschedule_minimum_response_seconds": "abc"}'::jsonb where policy_type_code = 'scheduling' and jurisdiction_id = '${tc.J.T}' and effective_until is null;
         select '=' || outcome from public.time_change_policy('${tc.J.T}', now());
         select '=' || outcome from public.time_change_policy('${tc.J.U}', now());
         select '=' || outcome || '|' || minimum_seconds from public.time_change_policy('${tc.J.E}', now());`,
      );
      assert.deepEqual(runtime, [
        "policy_unavailable",
        "unset",
        `selected|${W}`,
      ]);
      return { answers, runtime };
    },
  );
}

// ---------------------------------------------------------------------------
// Daylight saving on fixed dates
// ---------------------------------------------------------------------------

const utc = (expression) =>
  `to_char((${expression}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

async function dstChecks() {
  await check(
    "P3-14 the deadline across daylight saving (America/Denver, fixed dates): respond_by = now + W in seconds when the clocks go forward (01:30 MST -> 05:30 MDT) and back (01:30 MDT -> 03:30 MST); the cap = current start - max(P, J) in seconds across each transition; the basis follows the absolute instants",
    () => {
      const deadline = (now, current, next) =>
        B(
          `select ${utc("d.cap")} || '|' || ${utc("d.respond_by")} || '|' || d.basis || '|' || to_char(${lit(now)}::timestamptz at time zone 'America/Denver', 'HH24:MI') || '>' || to_char(d.respond_by at time zone 'America/Denver', 'HH24:MI')
           from public.time_change_deadline(${lit(now)}::timestamptz, ${lit(current)}::timestamptz, ${lit(next)}::timestamptz, ${W}, ${H}, ${P}, ${J}, 0, null) as d;`,
        );
      const spring = deadline(
        "2027-03-14T08:30:00Z",
        "2027-03-14T16:00:00Z",
        "2027-03-15T15:00:00Z",
      );
      assert.equal(
        spring,
        "2027-03-14T15:50:00Z|2027-03-14T11:30:00Z|response_window|01:30>05:30",
      );
      const fall = deadline(
        "2027-11-07T07:30:00Z",
        "2027-11-07T16:00:00Z",
        "2027-11-08T16:00:00Z",
      );
      assert.equal(
        fall,
        "2027-11-07T15:50:00Z|2027-11-07T10:30:00Z|response_window|01:30>03:30",
      );
      // The cap across each transition (current start just after it).
      const springCap = deadline(
        "2027-03-14T07:00:00Z",
        "2027-03-14T09:05:00Z",
        "2027-03-15T15:00:00Z",
      );
      assert.equal(springCap.split("|")[0], "2027-03-14T08:55:00Z");
      assert.equal(springCap.split("|")[2], "current_start_cap");
      const fallCap = deadline(
        "2027-11-07T07:00:00Z",
        "2027-11-07T09:05:00Z",
        "2027-11-08T16:00:00Z",
      );
      assert.equal(fallCap.split("|")[0], "2027-11-07T08:55:00Z");
      assert.equal(fallCap.split("|")[2], "current_start_cap");
      return { spring, fall, springCap, fallCap };
    },
  );

  await check(
    "P3-15 accepting a move across daylight saving (America/Denver hours 08:00-17:00 every day, fixed-date Bookings planted): Fri 2027-03-12 09:00 MST (16:00Z) -> Mon 2027-03-15 09:00 MDT (15:00Z) and Fri 2027-11-05 09:00 MDT (15:00Z) -> Mon 2027-11-08 09:00 MST (16:00Z): the new Booking keeps the length and the local time; the decision checks follow local hours (07:30 local refused on both sides); a one-time 01:00-04:00 on 2027-03-14 is 08:00Z-10:00Z (the skipped hour has no instant) and 01:00-03:00 on 2027-11-07 is 07:00Z-10:00Z (the repeated hour at its first occurrence)",
    () => {
      const detail = {};
      for (const [name, from, to] of [
        ["spring", "2027-03-12T16:00:00Z", "2027-03-15T15:00:00Z"],
        ["fall", "2027-11-05T15:00:00Z", "2027-11-08T16:00:00Z"],
      ]) {
        const attorney = tcAttorney(tc.J.T);
        const b = tcBooking(tc.J.T, attorney, half(5 * 60));
        B(
          `begin;
           update public.availability_rules set active = false where attorney_id = '${attorney.profile}' and active;
           insert into public.attorney_time_zones (attorney_id, timezone_name) values ('${attorney.profile}', 'America/Denver');
           insert into public.availability_rules (attorney_id, rule_kind, timezone_name, weekday, local_start_time, local_end_time, effective_from, active)
             select '${attorney.profile}', 'recurring', 'America/Denver', d, '08:00', '17:00', current_date - 7, true from generate_series(1, 7) as d;
           set local session_replication_role = replica;
           update public.bookings set starts_at = ${lit(from)}::timestamptz, ends_at = ${lit(from)}::timestamptz + interval '30 minutes' where id = '${b.booking}';
           set local session_replication_role = origin;
           insert into public.consultation_time_changes (consultation_id, current_booking_id, attorney_id, client_id, initiated_by, slot_start_at, slot_end_at, requested_at, respond_by, respond_by_basis, state)
             select c.id, '${b.booking}', c.attorney_id, c.client_id, 'client', ${lit(to)}::timestamptz, ${lit(to)}::timestamptz + interval '30 minutes', now(), now() + interval '1 hour', 'response_window', 'awaiting_attorney' from public.consultations as c where c.id = '${b.consultation}';
           commit;`,
        );
        const change = changesOf(b)[0];
        // The decision checks on the same local hours: 07:30 local is out.
        const problem = (start) =>
          B(
            `select coalesce(public.time_change_decision_problem(jsonb_populate_record(null::public.consultation_time_changes, (to_jsonb(t) || jsonb_build_object('slot_start_at', ${lit(start)}::timestamptz, 'slot_end_at', ${lit(start)}::timestamptz + interval '30 minutes'))), '${tc.J.T}'), 'ok') from public.consultation_time_changes as t where t.id = '${change.id}';`,
          );
        const local = (instant) =>
          B(
            `select to_char(${lit(instant)}::timestamptz at time zone 'America/Denver', 'Dy HH24:MI TZ');`,
          );
        detail[name] = {
          early: [problem(plus(to, -90)), problem(plus(from, -90))],
          edge: problem(plus(to, -60)),
          local: [
            B(
              `select to_char(${lit(from)}::timestamptz at time zone 'America/Denver', 'Dy HH24:MI') || ' -> ' || to_char(${lit(to)}::timestamptz at time zone 'America/Denver', 'Dy HH24:MI');`,
            ),
          ],
        };
        assert.deepEqual(detail[name].early, [
          "outside_availability",
          "outside_availability",
        ]);
        assert.equal(detail[name].edge, "ok");
        assert.equal(detail[name].local[0], "Fri 09:00 -> Mon 09:00");
        void local;
        const answer = decide(attorney, change.id, "accept");
        assert.equal(answer.outcome, "accepted", JSON.stringify(answer));
        const now = currentBooking(b);
        assert.equal(isoZ(now.starts_at), to);
        assert.equal(seconds(now.ends_at, now.starts_at), 1800);
        assert.equal(now.supersedes_booking_id, b.booking);
      }
      // The one-time windows on the transition days.
      const attorney = tcAttorney(tc.J.T);
      const windows = rolledBack(
        `update public.availability_rules set active = false where attorney_id = '${attorney.profile}' and active;
         insert into public.availability_rules (attorney_id, rule_kind, timezone_name, specific_date, local_start_time, local_end_time, active) values
           ('${attorney.profile}', 'one_time', 'America/Denver', '2027-03-14', '01:00', '04:00', true),
           ('${attorney.profile}', 'one_time', 'America/Denver', '2027-11-07', '01:00', '03:00', true);
         select '=' || string_agg(${utc("w.window_start")} || '/' || ${utc("w.window_end")}, ';' order by w.window_start)
           from (select * from public.scheduling_expand_availability('${attorney.profile}', '2027-03-13', '2027-03-15')
                 union all select * from public.scheduling_expand_availability('${attorney.profile}', '2027-11-06', '2027-11-08')) as w;`,
      );
      assert.deepEqual(windows, [
        "2027-03-14T08:00:00Z/2027-03-14T10:00:00Z;2027-11-07T07:00:00Z/2027-11-07T10:00:00Z",
      ]);
      detail.windows = windows[0];
      return detail;
    },
  );

  await check(
    "P3-16 the P4 carry-over (scheduling_weekly_spans, fixed dates): America/Los_Angeles on Sunday 2026-11-01 takes a repeated local boundary at its first occurrence (01:00-03:00 is 08:00Z-11:00Z, 00:00-01:30 is 07:00Z-08:30Z; both were dropped before), a nonexistent boundary on 2027-03-14 still drops the span (02:30-04:00), and America/Phoenix is unchanged (01:00-03:00 is 08:00Z-10:00Z)",
    () => {
      const spans = (schedule, zone, from, to) =>
        B(
          `select coalesce(string_agg(${utc("lower(r)")} || '/' || ${utc("upper(r)")}, ';' order by lower(r)), '') from unnest(public.scheduling_weekly_spans(${lit(schedule)}::jsonb, ${lit(zone)}, ${lit(from)}::timestamptz, ${lit(to)}::timestamptz)) as r;`,
        );
      const answers = {
        la_repeated: spans(
          { sun: [["01:00", "03:00"]] },
          "America/Los_Angeles",
          "2026-10-31T00:00:00Z",
          "2026-11-03T00:00:00Z",
        ),
        la_into_repeated: spans(
          { sun: [["00:00", "01:30"]] },
          "America/Los_Angeles",
          "2026-10-31T00:00:00Z",
          "2026-11-03T00:00:00Z",
        ),
        la_skipped: spans(
          { sun: [["02:30", "04:00"]] },
          "America/Los_Angeles",
          "2027-03-13T00:00:00Z",
          "2027-03-16T00:00:00Z",
        ),
        phoenix: spans(
          { sun: [["01:00", "03:00"]] },
          "America/Phoenix",
          "2026-10-31T00:00:00Z",
          "2026-11-03T00:00:00Z",
        ),
      };
      assert.deepEqual(answers, {
        la_repeated: "2026-11-01T08:00:00Z/2026-11-01T11:00:00Z",
        la_into_repeated: "2026-11-01T07:00:00Z/2026-11-01T08:30:00Z",
        la_skipped: "",
        phoenix: "2026-11-01T08:00:00Z/2026-11-01T10:00:00Z",
      });
      return answers;
    },
  );
}

// ---------------------------------------------------------------------------
// Races: two real sessions on committed rows, interleaved with explicit locks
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
    const mark = `__P3_${this.label}_${this.n}__`;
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

const answersOf = (rows) =>
  rows.filter((row) => row.startsWith("=")).map((row) => row.slice(1));

async function blockedBy(pid, blocker) {
  for (let i = 0; i < 400; i += 1) {
    if (B(`select ${blocker} = any (pg_blocking_pids(${pid}));`) === "t") {
      return true;
    }
    await pause(10);
  }
  throw new Error(`backend ${pid} never waited for backend ${blocker}`);
}

// The first statement in session one (left open), then the second in session
// two: it waits for session one (asserted) unless it never waits; session one
// commits, session two's answer is read; both commit.
async function interleave(first, second, { waits = true } = {}) {
  const one = await new Session("one").open();
  const two = await new Session("two").open();
  try {
    await one.ok("begin;");
    const firstAnswer = answersOf(await one.ok(first));
    await two.ok("begin;");
    const pending = two.send(second);
    let early = null;
    if (waits) {
      await blockedBy(two.pid, one.pid);
    } else {
      early = await pending;
    }
    await one.ok("commit;");
    const result = waits ? await pending : early;
    assert.equal(result.sqlstate, "00000", result.stderr);
    await two.ok("commit;");
    return { first: firstAnswer, second: answersOf(result.rows) };
  } finally {
    one.close();
    two.close();
  }
}

const asClientIn = (client, statement) =>
  `${clientSession(client)}\n${statement}\nreset role;`;
const asAttorneyIn = (attorney, statement) =>
  `${attorneySession(attorney)}\n${statement}\nreset role;`;
const proposeIn = (b, start) =>
  asClientIn(
    b.client,
    `select '=' || outcome || '|' || coalesce(problem, '') from public.client_request_time_change('${b.consultation}', ${lit(start)}::timestamptz);`,
  );
const decideIn = (attorney, id, decision) =>
  asAttorneyIn(
    attorney,
    `select '=' || outcome || '|' || coalesce(problem, '') from public.attorney_decide_time_change('${id}', '${decision}');`,
  );
const withdrawIn = (client, id) =>
  asClientIn(
    client,
    `select '=' || outcome || '|' || coalesce(problem, '') from public.client_withdraw_time_change('${id}');`,
  );
const cancelIn = (client, b) =>
  asClientIn(
    client,
    `select '=' || outcome || '|' || coalesce(problem, '') from public.consultation_cancel('${b.consultation}');`,
  );
const confirmedCount = (b) =>
  B(
    `select count(*) from public.bookings where consultation_id = '${b.consultation}' and status = 'confirmed';`,
  );

async function raceChecks() {
  await check(
    "P3-R1 two requests on one Consultation: the second waits for the first (the scheduling lock) and answers change_pending; one change",
    async () => {
      const attorney = tcAttorney(tc.J.R);
      const b = tcBooking(tc.J.R, attorney, half(5 * 60));
      const result = await interleave(
        proposeIn(b, plus(b.slot, 90)),
        proposeIn(b, plus(b.slot, 120)),
      );
      assert.deepEqual(result.first, ["requested|"]);
      assert.deepEqual(result.second, ["change_pending|"]);
      assert.equal(changesOf(b).length, 1);
      return result;
    },
  );

  await check(
    "P3-R2 a request against another client's request_create for the same time, both orders: exactly one holds it (the change first: request_create refused not_available; request_create first: the change refused not_feasible:hold_conflict)",
    async () => {
      const detail = {};
      for (const order of ["change_first", "request_first"]) {
        const attorney = tcAttorney(tc.J.R);
        const b = tcBooking(tc.J.R, attorney, half(5 * 60));
        const target = plus(b.slot, 90);
        const other = bookingClient(booking.area);
        const referral = tcReferral(other, attorney, tc.J.R);
        const create = asClientIn(other, requestCreateSql(referral, target));
        const result =
          order === "change_first"
            ? await interleave(proposeIn(b, target), create)
            : await interleave(create, proposeIn(b, target));
        const [changeAnswer, createAnswer] =
          order === "change_first"
            ? [result.first[0], result.second[0]]
            : [result.second[0], result.first[0]];
        if (order === "change_first") {
          assert.equal(changeAnswer, "requested|");
          assert.match(createAnswer, /^not_available\|/);
        } else {
          assert.match(createAnswer, /^created\|/);
          assert.equal(
            changeAnswer,
            "not_available|not_feasible:hold_conflict",
          );
        }
        detail[order] = result;
      }
      return detail;
    },
  );

  await check(
    "P3-R3 the attorney's accept against the client's cancellation, both orders: never two confirmed Bookings and never a confirmed Booking on a cancelled Consultation (accept first: the cancellation cancels the new Booking; cancel first: the change is closed and the accept answers already_decided)",
    async () => {
      const detail = {};
      for (const order of ["accept_first", "cancel_first"]) {
        const attorney = tcAttorney(tc.J.R);
        const b = tcBooking(tc.J.R, attorney, half(5 * 60));
        const asked = propose(b, plus(b.slot, 90));
        assert.equal(asked.outcome, "requested");
        const accept = decideIn(attorney, asked.time_change_id, "accept");
        const cancel = cancelIn(b.client, b);
        const result =
          order === "accept_first"
            ? await interleave(accept, cancel)
            : await interleave(cancel, accept);
        assert.equal(consultationState(b), "cancelled");
        assert.equal(confirmedCount(b), "0");
        if (order === "accept_first") {
          assert.deepEqual(result.first, ["accepted|"]);
          assert.deepEqual(result.second, ["cancelled|"]);
          assert.deepEqual(
            bookingsOf(b).map((x) => x.status),
            ["superseded", "cancelled"],
          );
        } else {
          assert.deepEqual(result.first, ["cancelled|"]);
          assert.deepEqual(result.second, ["already_decided|closed"]);
          assert.deepEqual(
            bookingsOf(b).map((x) => x.status),
            ["cancelled"],
          );
        }
        detail[order] = result;
      }
      return detail;
    },
  );

  await check(
    "P3-R4 the attorney's accept against the sweep at respond_by (W = 3 s): accepted first, the sweep after respond_by skips the busy attorney without waiting and the change ends accepted; swept first (lapsed), the accept waits and answers expired; exactly one terminal state each",
    async () => {
      const [x, y] = tc.lapseRace;
      const attorney = tc.lapseAttorney;
      const sweep = "select '=' || public.scheduling_expiry_sweep()::text;";
      // Accept first (inside the window), the sweep after respond_by.
      const ax = propose(x, plus(x.slot, 330));
      assert.equal(ax.outcome, "requested");
      const one = await new Session("one").open();
      const two = await new Session("two").open();
      let acceptFirst;
      try {
        await one.ok("begin;");
        const accepted = answersOf(
          await one.ok(decideIn(attorney, ax.time_change_id, "accept")),
        );
        await pause(3500);
        await two.ok("begin;");
        const swept = answersOf(await two.ok(sweep));
        await two.ok("commit;");
        await one.ok("commit;");
        acceptFirst = { accepted, swept: JSON.parse(swept[0]) };
      } finally {
        one.close();
        two.close();
      }
      assert.deepEqual(acceptFirst.accepted, ["accepted|"]);
      assert.ok(
        acceptFirst.swept.time_changes_busy >= 1,
        JSON.stringify(acceptFirst),
      );
      assert.equal(changeRow(ax.time_change_id).state, "accepted");
      // Swept first (after respond_by), the accept waits.
      const ay = propose(y, plus(x.slot, 360));
      assert.equal(ay.outcome, "requested");
      await pause(3500);
      const sweptFirst = await interleave(
        sweep,
        decideIn(attorney, ay.time_change_id, "accept"),
      );
      assert.ok(JSON.parse(sweptFirst.first[0]).time_changes_lapsed >= 1);
      assert.deepEqual(sweptFirst.second, ["expired|"]);
      assert.equal(changeRow(ay.time_change_id).state, "lapsed");
      assert.equal(confirmedCount(y), "1");
      assert.equal(bookingsOf(y).length, 1);
      return { acceptFirst, sweptFirst };
    },
  );

  await check(
    "P3-R5 the attorney's accept against the client's withdrawal, both orders: accepted first, the withdrawal answers already_decided accepted; withdrawn first, the accept answers already_decided closed; one terminal state",
    async () => {
      const detail = {};
      for (const order of ["accept_first", "withdraw_first"]) {
        const attorney = tcAttorney(tc.J.R);
        const b = tcBooking(tc.J.R, attorney, half(5 * 60));
        const asked = propose(b, plus(b.slot, 90));
        const accept = decideIn(attorney, asked.time_change_id, "accept");
        const take = withdrawIn(b.client, asked.time_change_id);
        const result =
          order === "accept_first"
            ? await interleave(accept, take)
            : await interleave(take, accept);
        if (order === "accept_first") {
          assert.deepEqual(result.first, ["accepted|"]);
          assert.deepEqual(result.second, ["already_decided|accepted"]);
          assert.equal(changeRow(asked.time_change_id).state, "accepted");
        } else {
          assert.deepEqual(result.first, ["withdrawn|"]);
          assert.deepEqual(result.second, ["already_decided|closed"]);
          assert.equal(changeRow(asked.time_change_id).state, "closed");
        }
        assert.equal(confirmedCount(b), "1");
        detail[order] = result;
      }
      return detail;
    },
  );

  await check(
    "P3-R6 the attorney's accept of the change against another client's request_create overlapping the new time: accepted first, request_create waits and is refused not_available; the other way the time is held by the change, so request_create is refused at once and the accept still succeeds",
    async () => {
      const detail = {};
      for (const order of ["accept_first", "request_first"]) {
        const attorney = tcAttorney(tc.J.R);
        const b = tcBooking(tc.J.R, attorney, half(5 * 60));
        const target = plus(b.slot, 90);
        const asked = propose(b, target);
        const other = bookingClient(booking.area);
        const referral = tcReferral(other, attorney, tc.J.R);
        const create = asClientIn(other, requestCreateSql(referral, target));
        const accept = decideIn(attorney, asked.time_change_id, "accept");
        const result =
          order === "accept_first"
            ? await interleave(accept, create)
            : await interleave(create, accept);
        const [acceptAnswer, createAnswer] =
          order === "accept_first"
            ? [result.first[0], result.second[0]]
            : [result.second[0], result.first[0]];
        assert.equal(acceptAnswer, "accepted|");
        assert.match(createAnswer, /^not_available\|/);
        assert.equal(confirmedCount(b), "1");
        detail[order] = result;
      }
      return detail;
    },
  );

  await check(
    "P3-R7 the change against another Request's acceptance at the same time (the other client's Hold first): the attorney's attorney_accept_request first, the change waits and is refused not_feasible:booking_conflict; the change first, it is refused not_feasible:hold_conflict and the acceptance succeeds",
    async () => {
      const detail = {};
      for (const order of ["accept_first", "change_first"]) {
        const attorney = tcAttorney(tc.J.R);
        const b = tcBooking(tc.J.R, attorney, half(5 * 60));
        const target = plus(b.slot, 90);
        const r = corrRequest(attorney, tc.J.R, "scheduled", { slot: target });
        corrAuthorize(r);
        const acceptRequest = asAttorneyIn(
          attorney,
          `select '=' || outcome || '|' || coalesce(problem, '') from public.attorney_accept_request('${r.id}');`,
        );
        const result =
          order === "accept_first"
            ? await interleave(acceptRequest, proposeIn(b, target))
            : await interleave(proposeIn(b, target), acceptRequest);
        const [acceptAnswer, changeAnswer] =
          order === "accept_first"
            ? [result.first[0], result.second[0]]
            : [result.second[0], result.first[0]];
        assert.equal(acceptAnswer, "accepted|");
        assert.equal(
          changeAnswer,
          order === "accept_first"
            ? "not_available|not_feasible:booking_conflict"
            : "not_available|not_feasible:hold_conflict",
        );
        assert.equal(changesOf(b).length, 0);
        detail[order] = result;
      }
      return detail;
    },
  );

  await check(
    "P3-R8 the room opening (consultation_ready_if_due, the start planted inside the join window after the change was requested) against the attorney's accept, both orders: the Consultation becomes ready, the change is closed (consultation_ready) and no Booking is superseded",
    async () => {
      const detail = {};
      for (const order of ["ready_first", "accept_first"]) {
        const attorney = tcAttorney(tc.J.R);
        const b = tcBooking(tc.J.R, attorney, half(5 * 60));
        const asked = propose(b, plus(b.slot, 90));
        assert.equal(asked.outcome, "requested");
        B(
          `begin; set local session_replication_role = replica;
           update public.bookings set starts_at = date_trunc('minute', now()) + interval '6 minutes', ends_at = date_trunc('minute', now()) + interval '36 minutes' where id = '${b.booking}';
           commit;`,
        );
        const ready = `select '=' || public.consultation_ready_if_due('${b.consultation}', false);`;
        const accept = decideIn(attorney, asked.time_change_id, "accept");
        const result =
          order === "ready_first"
            ? await interleave(ready, accept)
            : await interleave(accept, ready);
        // The accept opens the room itself when it is due (its lock order
        // starts with consultation_ready_if_due), then finds the change closed.
        assert.deepEqual(
          order === "ready_first"
            ? [result.first, result.second]
            : [result.second, result.first],
          [["ready"], ["already_decided|closed"]],
        );
        assert.equal(consultationState(b), "ready");
        const row = changeRow(asked.time_change_id);
        assert.equal(row.state, "closed");
        assert.equal(row.closed_reason, "consultation_ready");
        assert.deepEqual(
          bookingsOf(b).map((x) => x.status),
          ["confirmed"],
        );
        detail[order] = result;
      }
      return detail;
    },
  );
}

// ---------------------------------------------------------------------------
// DEV-001 release 6 staging fixes (P3 limitations, 20261224050000): the
// attorney's reads for the reference displays
// ---------------------------------------------------------------------------

const rowsAs = (attorney, statement, aal = "aal2") =>
  json(asAttorney(attorney, statement, { aal, commit: false }));
const earningsOf = (attorney, aal = "aal2") =>
  rowsAs(
    attorney,
    "select coalesce(json_agg(row_to_json(x) order by x.payment_transaction_id), '[]')::text from public.attorney_payment_earnings() as x;",
    aal,
  );
const zonesOf = (attorney, ids, aal = "aal2") =>
  rowsAs(
    attorney,
    `select coalesce(json_agg(row_to_json(x) order by x.consultation_id), '[]')::text from public.attorney_consultation_client_zones(${ids === null ? "null" : `array[${ids.map((id) => `'${id}'`).join(",")}]`}::uuid[]) as x;`,
    aal,
  );
const releasedOf = (attorney, from, to, aal = "aal2") =>
  rowsAs(
    attorney,
    `select coalesce(json_agg(row_to_json(x) order by x.starts_at, x.entry_id), '[]')::text from public.attorney_released_times(${from === null ? "null" : lit(from)}::timestamptz, ${to === null ? "null" : lit(to)}::timestamptz) as x;`,
    aal,
  );

async function limitationChecks() {
  await check(
    "P3-30 the attorney's earnings lines carry the state of the Request's own Consultation (scheduled, then cancelled after a cancellation) with the ledger figures unchanged; at aal1, for another attorney and for a client nothing is answered",
    () => {
      const attorney = tcAttorney(tc.J.T);
      const b = tcBooking(tc.J.T, attorney, half(7 * 60));
      const before = earningsOf(attorney);
      assert.equal(before.length, 1, JSON.stringify(before));
      assert.equal(before[0].consultation_request_id, b.id);
      assert.equal(before[0].consultation_state, "scheduled");
      assert.equal(
        before[0].net_minor,
        before[0].attributed_minor - before[0].reversed_minor,
      );
      assert.equal(json(asClient(b.client, cancelSql(b))).outcome, "cancelled");
      const after = earningsOf(attorney);
      assert.equal(after.length, 1);
      assert.equal(after[0].consultation_state, "cancelled");
      assert.deepEqual(
        { ...after[0], consultation_state: null },
        { ...before[0], consultation_state: null },
      );
      assert.deepEqual(earningsOf(attorney, "aal1"), []);
      assert.deepEqual(earningsOf(tcAttorney(tc.J.T)), []);
      assert.equal(
        asClient(
          b.client,
          "select count(*) from public.attorney_payment_earnings();",
        ),
        "0",
      );
      return {
        before: before[0].consultation_state,
        after: after[0].consultation_state,
      };
    },
  );
  await check(
    "P3-31 the clients' zones of the attorney's own Consultations: the client's stored zone (null when none), one row per own Consultation named; another attorney's or an unknown id, a null or empty list, more than 100 ids, aal1 and a client answer nothing",
    () => {
      const attorney = tcAttorney(tc.J.T);
      const zoned = tcBooking(tc.J.T, attorney, half(8 * 60));
      const plain = tcBooking(tc.J.T, attorney, half(9 * 60));
      B(
        `insert into public.client_time_zones (client_id, timezone_name)
           select c.client_id, 'America/Chicago' from public.consultations as c where c.id = '${zoned.consultation}'
           on conflict (client_id) do update set timezone_name = excluded.timezone_name;
         delete from public.client_time_zones where client_id = (select client_id from public.consultations where id = '${plain.consultation}');`,
      );
      const rows = zonesOf(attorney, [
        zoned.consultation,
        plain.consultation,
        uid(),
      ]);
      const byId = Object.fromEntries(
        rows.map((row) => [row.consultation_id, row.timezone_name]),
      );
      assert.equal(rows.length, 2, JSON.stringify(rows));
      assert.equal(byId[zoned.consultation], "America/Chicago");
      assert.equal(byId[plain.consultation], null);
      assert.deepEqual(zonesOf(tcAttorney(tc.J.T), [zoned.consultation]), []);
      assert.deepEqual(zonesOf(attorney, [zoned.consultation], "aal1"), []);
      assert.deepEqual(zonesOf(attorney, null), []);
      assert.deepEqual(zonesOf(attorney, []), []);
      assert.deepEqual(
        zonesOf(attorney, [
          zoned.consultation,
          ...Array.from({ length: 100 }, () => uid()),
        ]),
        [],
      );
      assert.equal(
        asClient(
          zoned.client,
          `select count(*) from public.attorney_consultation_client_zones(array['${zoned.consultation}']::uuid[]);`,
        ),
        "0",
      );
      return byId;
    },
  );
  await check(
    "P3-32 the released times over the displayed range: the attorney's own cancelled (cancelled), superseded (moved) and completed (completed) Bookings meeting [from, to), with their own times, however many changes or consultations ended before; a confirmed Booking or a range they do not meet gives none; a range over 33 days, reversed, null, aal1, another attorney and a client answer nothing",
    () => {
      const attorney = tcAttorney(tc.J.T);
      // A cancelled Booking.
      const c = tcBooking(tc.J.T, attorney, half(10 * 60));
      assert.equal(json(asClient(c.client, cancelSql(c))).outcome, "cancelled");
      const cancelled = bookingsOf(c)[0];
      // A Booking moved later (its earlier time superseded).
      const m = tcBooking(tc.J.T, attorney, half(12 * 60));
      const asked = propose(m, plus(m.slot, 120));
      assert.equal(asked.outcome, "requested");
      assert.equal(
        decide(attorney, asked.time_change_id, "accept").outcome,
        "accepted",
      );
      const moved = bookingsOf(m).find((x) => x.status === "superseded");
      // A completed Booking (the S4 guard's confirmed -> completed, as the
      // completion path writes it).
      const d = tcBooking(tc.J.T, attorney, half(17 * 60));
      const done = currentBooking(d);
      B(
        `begin; set local session_replication_role = replica;
         update public.bookings set status = 'completed' where id = '${done.id}';
         commit;`,
      );
      // A confirmed Booking (not released).
      const live = tcBooking(tc.J.T, attorney, half(19 * 60));
      const from = new Date(Date.now() - 86400000).toISOString();
      const to = new Date(Date.now() + 9 * 86400000).toISOString();
      const rows = releasedOf(attorney, from, to);
      const kinds = Object.fromEntries(
        rows.map((row) => [row.entry_id, row.entry_kind]),
      );
      assert.equal(kinds[cancelled.id], "cancelled", JSON.stringify(rows));
      assert.equal(kinds[moved.id], "moved");
      assert.equal(kinds[done.id], "completed");
      assert.equal(kinds[currentBooking(live).id], undefined);
      assert.equal(kinds[currentBooking(m).id], undefined);
      const movedRow = rows.find((row) => row.entry_id === moved.id);
      assert.equal(Date.parse(movedRow.starts_at), Date.parse(m.slot));
      assert.equal(Date.parse(movedRow.ends_at), Date.parse(moved.ends_at));
      assert.deepEqual(Object.keys(rows[0]).sort(), [
        "ends_at",
        "entry_id",
        "entry_kind",
        "starts_at",
      ]);
      // A range the cancelled Booking alone meets.
      assert.deepEqual(
        releasedOf(attorney, cancelled.starts_at, cancelled.ends_at).map(
          (row) => row.entry_id,
        ),
        [cancelled.id],
      );
      // Its end is exclusive of the range's start and its start of the end.
      assert.deepEqual(
        releasedOf(
          attorney,
          cancelled.ends_at,
          plus(cancelled.ends_at, 1),
        ).filter((row) => row.entry_id === cancelled.id),
        [],
      );
      const day = 86400000;
      const at = (ms) => new Date(ms).toISOString();
      assert.equal(
        releasedOf(attorney, at(Date.now() - day), at(Date.now() + 32 * day))
          .length,
        rows.length,
      );
      for (const [a, z] of [
        [at(Date.now() - day), at(Date.now() + 33 * day + 1000)],
        [to, from],
        [null, to],
        [from, null],
      ]) {
        assert.deepEqual(releasedOf(attorney, a, z), [], `${a} ${z}`);
      }
      assert.deepEqual(releasedOf(attorney, from, to, "aal1"), []);
      assert.deepEqual(releasedOf(tcAttorney(tc.J.T), from, to), []);
      assert.equal(
        asClient(
          c.client,
          `select count(*) from public.attorney_released_times(${lit(from)}::timestamptz, ${lit(to)}::timestamptz);`,
        ),
        "0",
      );
      return kinds;
    },
  );
  await check(
    "P3-33 (final retest, migration 20261225010000) the public booking starts are not capped at 1000: an attorney available all day every day under a 15-minute grid and a 30-day horizon has more than 1000 public video-30 starts over 30 days; they are strictly increasing, each 30 minutes long and inside the range; the first 1000 are exactly booking_slot_starts' bound of 1000 and the rest continue after its last start; the read over a range under 1000 starts equals booking_slot_starts",
    () => {
      const attorney = tcAttorney(tc.J.Q);
      B(
        `begin;
         update public.availability_rules set active = false where attorney_id = '${attorney.profile}' and active;
         insert into public.availability_rules (attorney_id, rule_kind, timezone_name, weekday, local_start_time, local_end_time, effective_from, active)
           select '${attorney.profile}', 'recurring', 'UTC', d, '00:00', '23:45', current_date - 7, true from generate_series(1, 7) as d;
         commit;`,
      );
      const from = B(
        `select to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');`,
      );
      const to = plus(from, 30 * 24 * 60);
      const list = (sql) =>
        B(
          `select coalesce(string_agg(to_char(s.slot_start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') || '/' || extract(epoch from s.slot_end - s.slot_start)::integer, ',' order by s.slot_start), '') from ${sql} as s;`,
        )
          .split(",")
          .filter((x) => x !== "");
      const all = list(
        `public.public_attorney_booking_starts('${attorney.profile}', '${tc.J.Q}', 'synthetic_video', 30, ${lit(from)}::timestamptz, ${lit(to)}::timestamptz)`,
      );
      const page = list(
        `public.booking_slot_starts('${attorney.profile}', '${tc.J.Q}', 30, ${lit(from)}::timestamptz, ${lit(to)}::timestamptz, 1000)`,
      );
      assert.ok(all.length > 1000, String(all.length));
      assert.equal(page.length, 1000);
      assert.deepEqual(all.slice(0, 1000), page);
      const starts = all.map((x) => Date.parse(x.split("/")[0]));
      for (let i = 1; i < starts.length; i += 1) {
        assert.ok(starts[i] > starts[i - 1], all[i]);
      }
      assert.ok(all.every((x) => x.endsWith("/1800")));
      assert.ok(starts[0] >= Date.parse(from));
      assert.ok(starts[starts.length - 1] < Date.parse(to));
      // A range with fewer than 1000 starts: the read is booking_slot_starts.
      const dayTo = plus(from, 3 * 24 * 60);
      assert.deepEqual(
        list(
          `public.public_attorney_booking_starts('${attorney.profile}', '${tc.J.Q}', 'synthetic_video', 30, ${lit(from)}::timestamptz, ${lit(dayTo)}::timestamptz)`,
        ),
        list(
          `public.booking_slot_starts('${attorney.profile}', '${tc.J.Q}', 30, ${lit(from)}::timestamptz, ${lit(dayTo)}::timestamptz, 1000)`,
        ),
      );
      return { starts: all.length, last: all[all.length - 1] };
    },
  );
  await check(
    "P3-34 (final retest L5, migration 20261225010000) the expired Request's email details: for the running delivery job of each request_expired email, notification_request_expired_email answers offered false and authorized false for an unpaid Request that never reached the attorney, and offered true and authorized true for an authorized one that expired awaiting the attorney; another job (the in-app row's, or not running) answers nothing; executable by service_role only",
    () => {
      const unpaid = corrRequest(tcAttorney(tc.J.T), tc.J.T, "scheduled", {
        slot: half(30 * 60),
      });
      const waited = corrRequest(tcAttorney(tc.J.T), tc.J.T, "scheduled", {
        slot: half(31 * 60),
      });
      corrAuthorize(waited);
      const ids = `'${unpaid.id}', '${waited.id}'`;
      const [expired, details, others] = rolledBack(
        `set session_replication_role = replica;
         update public.consultation_requests set created_at = clock_timestamp() - interval '10 minutes', response_deadline_at = clock_timestamp() - interval '1 second' where id in (${ids});
         set session_replication_role = origin;
         select '=' || string_agg(public.request_expire_if_due(r.id, false), ',' order by r.id = '${unpaid.id}' desc) from public.consultation_requests as r where r.id in (${ids});
         set session_replication_role = replica;
         update public.operational_jobs as j set state = 'running', locked_at = now(), locked_by = 'synthetic-worker', attempt_count = 1
           from public.notifications as n where n.id = j.subject_id and n.source_event_id in (${ids}) and n.notification_type = 'request_expired' and n.channel = 'email';
         set session_replication_role = origin;
         select '=' || coalesce(json_object_agg(n.source_event_id, json_build_object('offered', e.offered, 'authorized', e.authorized))::text, '{}')
           from public.operational_jobs as j join public.notifications as n on n.id = j.subject_id, public.notification_request_expired_email(j.id) as e
           where n.source_event_id in (${ids});
         select '=' || count(*) from public.operational_jobs as j join public.notifications as n on n.id = j.subject_id, public.notification_request_expired_email(j.id) as e
           where n.source_event_id in (${ids}) and (n.channel <> 'email' or j.state <> 'running');`,
      );
      assert.equal(expired, "expired,expired");
      assert.deepEqual(JSON.parse(details), {
        [unpaid.id]: { offered: false, authorized: false },
        [waited.id]: { offered: true, authorized: true },
      });
      assert.equal(others, "0");
      assert.equal(
        B(
          `select coalesce(string_agg(r, ',' order by r), '') from unnest(array['anon','authenticated','service_role']) as r where has_function_privilege(r, 'public.notification_request_expired_email(uuid)', 'execute');`,
        ),
        "service_role",
      );
      return JSON.parse(details);
    },
  );

  await check(
    "P3-35 (final retest L13, migration 20261225010000) the attorney's Resolved list shows a moved Consultation at its current time: attorney_requests_resolved answers the accepted Request whose Booking a time change superseded with the new Booking's start and end (not the Hold's), and a Request never moved with its Hold's times; the caller's other rows, the order and the limit are unchanged; nothing at aal1",
    () => {
      const { attorney, b, old, now } = tc.moved;
      // A second accepted Request of the same attorney, never moved.
      const plain = tcBooking(tc.J.T, attorney, half(44 * 60));
      const rows = (aal = "aal2") =>
        json(
          asAttorney(
            attorney,
            `select coalesce(json_agg(row_to_json(x)), '[]')::text from public.attorney_requests_resolved() as x;`,
            { aal, commit: false },
          ),
        );
      const all = rows();
      assert.ok(all.length > 1 && all.length <= 26, String(all.length));
      const movedRow = all.find((x) => x.request_id === b.id);
      assert.ok(movedRow, "the moved Request is listed");
      assert.equal(movedRow.outcome, "accepted");
      assert.equal(
        Date.parse(movedRow.slot_start_at),
        Date.parse(now.starts_at),
      );
      assert.equal(Date.parse(movedRow.slot_end_at), Date.parse(now.ends_at));
      assert.notEqual(
        Date.parse(movedRow.slot_start_at),
        Date.parse(old.starts_at),
      );
      const hold = B(
        `select to_char(slot_start_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') from public.slot_holds where consultation_request_id = '${b.id}';`,
      );
      assert.equal(Date.parse(hold), Date.parse(old.starts_at));
      // Every other row: its latest Booking's times, else its Hold's.
      const expected = json(
        B(
          `select coalesce(json_agg(json_build_object('id', r.id, 's', coalesce((select lb.starts_at from public.consultations as k join public.bookings as lb on lb.consultation_id = k.id where k.consultation_request_id = r.id order by lb.created_at desc, lb.id desc limit 1), h.slot_start_at))), '[]')::text from public.consultation_requests as r left join public.slot_holds as h on h.consultation_request_id = r.id where r.id in (${all.map((x) => `'${x.request_id}'`).join(",")});`,
        ),
      );
      const byId = new Map(expected.map((x) => [x.id, x.s]));
      let unmoved = 0;
      for (const row of all) {
        assert.equal(
          row.slot_start_at === null ? null : Date.parse(row.slot_start_at),
          byId.get(row.request_id) === null
            ? null
            : Date.parse(byId.get(row.request_id)),
          row.request_id,
        );
        if (row.request_id !== b.id) {
          unmoved += 1;
        }
      }
      assert.ok(unmoved > 0);
      const plainRow = all.find((x) => x.request_id === plain.id);
      assert.ok(plainRow, "the unmoved Request is listed");
      assert.equal(Date.parse(plainRow.slot_start_at), Date.parse(plain.slot));
      const order = all.map((x) => Date.parse(x.created_at));
      assert.deepEqual(
        order,
        [...order].sort((x, y) => y - x),
      );
      assert.deepEqual(rows("aal1"), []);
      return { rows: all.length, moved: movedRow.slot_start_at };
    },
  );
}

async function main() {
  report.proof =
    "DEV-001 release 6 staging fixes, phase P3: rescheduling as a time change (request, accept, decline, withdrawal, lapse), cancellation with a pending or accepted change, notifications, daylight saving and races, disposable local PostgreSQL proof";
  let error = null;
  try {
    h.startCluster();
    h.migrate();
    seed();
    await registrationChecks();
    await postureChecks();
    await requestChecks();
    await decisionChecks();
    await cancellationChecks();
    await integrityChecks();
    await notificationChecks();
    await dstChecks();
    await raceChecks();
    await limitationChecks();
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
