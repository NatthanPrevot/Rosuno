// DEV-001 release 6 staging fixes, phase P3: rescheduling as a time change
// and the cancellation experience (P3 spec section 6.2), fixture-only.
//
// The time-change use cases, readers and outcome mapping, the policy key and
// its development value, the notifications (types, emails, labels and the
// one new link), the exact copy of P3 spec section 4 (the CS 18 gate text is
// gone), the reference time-left format, the dual-zone display across
// daylight saving, the calendar's time_change entry and the gated attorney
// decision. Every value is synthetic test data; no database or network is
// used (the database behaviour is proved by
// dev-001-release6-time-change-db-proof.mjs).

import assert from "node:assert/strict";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

import {
  ENTRY_KINDS,
  readCalendarEntry,
} from "../src/application/attorney-schedule.ts";
import { DEVELOPMENT_TEST_DEFINITIONS } from "../src/application/development-test-configuration.ts";
import { resolveSuspendedAttorneyNotifications } from "../src/application/notification-center.ts";
import {
  EMAIL_TEMPLATES,
  NOTIFICATION_TYPES,
} from "../src/application/notifications.ts";
import {
  parameterProblems,
  parametersApprovable,
  schedulingPolicyWarnings,
} from "../src/application/policy-parameter-schemas.ts";
import {
  attorneyChangeGroups,
  canPickNewTime,
  effectiveState,
  MAX_RELEASED_DAYS,
  parseTimeChangeOutcome,
  pendingChange,
  readAttorneyTimeChange,
  readTimeChangeView,
  requestDestinationOf,
  resolveAttorneyClientZones,
  resolveReleasedTimes,
  resolveTimeChangeStarts,
  resolveTimeChangeView,
  runTimeChangeCommand,
  settleTimeChange,
  slotInstantOf,
  slotKeyOf,
  staffSummaryOf,
  STATE_COLUMNS,
  TIME_CHANGE_OUTCOMES,
  timeChangeArgumentsOf,
} from "../src/application/time-changes.ts";
import { NOTIFICATION_LABELS } from "../src/presentation/communication-labels.ts";
import * as consultationLabels from "../src/presentation/consultation-labels.ts";
import { withdrawMessage as requestWithdrawMessage } from "../src/presentation/request-labels.ts";
import { ENTRY_LABELS } from "../src/presentation/schedule-labels.ts";
import * as labels from "../src/presentation/time-change-labels.ts";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const flat = (source) => codeOf(source).replace(/\s+/g, " ");

function filesIn(directory) {
  return readdirSync(new URL(directory, appRoot), { recursive: true })
    .map((file) => `${directory}${file.replaceAll("\\", "/")}`)
    .filter((file) => statSync(new URL(file, appRoot)).isFile())
    .sort();
}

const CONSULTATION = "0b6e2d1c-0000-4000-8000-0000000000c1";
const CHANGE = "0b6e2d1c-0000-4000-8000-0000000000e1";
const NOW = Date.parse("2027-03-10T15:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
const MIN = 60_000;
const COMMANDS_MIGRATION =
  "../../supabase/migrations/20261224020000_dev_001_p3_time_change_commands_and_reads.sql";

function stateRow(fields = {}) {
  const row = Object.fromEntries(STATE_COLUMNS.map((c) => [c, null]));
  return Object.assign(
    row,
    {
      consultation_id: CONSULTATION,
      viewer_role: "client",
      server_now: iso(NOW),
      request_open: true,
      withdraw_open: false,
      decision_open: false,
      request_closes_at: iso(NOW + 120 * MIN),
    },
    fields,
  );
}

const pendingFields = (respondBy = NOW + 52 * MIN) => ({
  time_change_id: CHANGE,
  state: "awaiting_attorney",
  initiated_by: "client",
  from_start: iso(NOW + 300 * MIN),
  from_end: iso(NOW + 330 * MIN),
  to_start: iso(NOW + 360 * MIN),
  to_end: iso(NOW + 390 * MIN),
  requested_at: iso(NOW - 5 * MIN),
  respond_by: iso(respondBy),
  respond_by_basis: "response_window",
  request_open: false,
  request_unavailable: "change_pending",
  withdraw_open: true,
});

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

const TYPES = Object.freeze([
  "time_change_requested",
  "time_change_accepted",
  "time_change_not_accepted",
  "time_change_withdrawn",
]);

test("TC-1. the four time-change notification types close the vocabulary (equal to the latest notification_types(), checked by S11C-14), each with its fixed email and center label; no name or time is in any of them", () => {
  assert.deepEqual([...NOTIFICATION_TYPES].slice(-4), [...TYPES]);
  assert.deepEqual(EMAIL_TEMPLATES.time_change_requested, {
    subject: "A time change is waiting for your decision",
    line: "A client asked to move a consultation to a new time.",
  });
  assert.deepEqual(EMAIL_TEMPLATES.time_change_accepted, {
    subject: "Your consultation was rescheduled",
    line: "Your consultation was moved to a new time.",
  });
  assert.deepEqual(EMAIL_TEMPLATES.time_change_not_accepted, {
    subject: "Your consultation time wasn't changed",
    line: "Your original consultation time is unchanged.",
  });
  assert.deepEqual(EMAIL_TEMPLATES.time_change_withdrawn, {
    subject: "A time change request was withdrawn",
    line: "The client withdrew their request to move a consultation. The original time stays booked.",
  });
  assert.equal(
    NOTIFICATION_LABELS.time_change_requested,
    "A time change is waiting for your decision",
  );
  assert.equal(
    NOTIFICATION_LABELS.time_change_accepted,
    "Your consultation was moved to a new time",
  );
  assert.equal(
    NOTIFICATION_LABELS.time_change_not_accepted,
    "Your consultation time wasn't changed",
  );
  assert.equal(
    NOTIFICATION_LABELS.time_change_withdrawn,
    "A time change request was withdrawn",
  );
  for (const type of TYPES) {
    for (const text of [
      EMAIL_TEMPLATES[type].subject,
      EMAIL_TEMPLATES[type].line,
      NOTIFICATION_LABELS[type],
    ]) {
      assert.doesNotMatch(text, /\d|\{|AM|PM|@/, `${type}: ${text}`);
    }
  }
});

function centerWorld(row) {
  const SUBJECT = "00000000-0000-4000-8000-0000000000e9";
  const USER = "00000000-0000-4000-8000-0000000010e9";
  const rows = (list) => ({ kind: "rows", rows: list });
  return {
    standing: {
      session: { currentSubject: async () => SUBJECT },
      reads: async () => ({
        currentAccount: async () => ({
          kind: "user",
          id: SUBJECT,
          email: "synthetic@synthetic.invalid",
          emailConfirmedAt: "2026-11-20T00:00:00Z",
          registrationPath: undefined,
        }),
        usersOf: async () =>
          rows([
            {
              id: USER,
              auth_user_id: SUBJECT,
              display_name: "Synthetic Attorney",
              account_state: "active",
            },
          ]),
        staffProfilesOf: async () => rows([]),
        attorneyProfilesOf: async () =>
          rows([
            {
              id: "00000000-0000-4000-8000-0000000030e9",
              user_id: USER,
              profile_state: "suspended",
            },
          ]),
        clientProfilesOf: async () => rows([]),
      }),
    },
    reads: async () => ({
      center: async () => rows([row]),
      unreadCount: async () => rows([{ unread_count: 1 }]),
    }),
  };
}

test("TC-2. the center admits the attorney's pending item link (/attorney/requests#time-change-<id>) only for time_change_requested; the other notices link the recipient's Consultation", async () => {
  const row = (type, link) => ({
    notification_id: "00000000-0000-4000-8000-0000000040e9",
    notification_type: type,
    state: "delivered",
    critical: false,
    ack_required: false,
    created_at: "2027-03-10T15:00:00+00:00",
    link_path: link,
    email_state: "sent",
  });
  const anchor = `/attorney/requests#time-change-${CHANGE}`;
  const ok = await resolveSuspendedAttorneyNotifications(
    centerWorld(row("time_change_requested", anchor)),
  );
  assert.equal(ok.status, "ready");
  assert.equal(ok.entries[0].linkPath, anchor);
  for (const [type, link] of [
    ["time_change_withdrawn", anchor],
    ["request_awaiting_decision", anchor],
    ["time_change_requested", `/attorney/requests#time-change-x`],
    ["time_change_requested", `/attorney/requests#elsewhere`],
  ]) {
    const refused = await resolveSuspendedAttorneyNotifications(
      centerWorld(row(type, link)),
    );
    assert.equal(refused.status, "unavailable", `${type} ${link}`);
  }
  const consultation = await resolveSuspendedAttorneyNotifications(
    centerWorld(
      row("time_change_withdrawn", `/attorney/consultations/${CONSULTATION}`),
    ),
  );
  assert.equal(consultation.status, "ready");
});

// ---------------------------------------------------------------------------
// The policy key
// ---------------------------------------------------------------------------

test("TC-3. reschedule_minimum_response_seconds is one optional whole number 1..86400 in the scheduling schema (as the database validator), the development configuration value is 300 (never a code default) and its definition is approvable; the cross-field warnings name an unusable combination", () => {
  const base = DEVELOPMENT_TEST_DEFINITIONS.find(
    (definition) => definition.key === "scheduling",
  ).parameters;
  assert.equal(base.reschedule_minimum_response_seconds, 300);
  assert.equal(parametersApprovable("scheduling", true, base), true);
  const without = { ...base };
  delete without.reschedule_minimum_response_seconds;
  assert.equal(parametersApprovable("scheduling", true, without), true);
  for (const value of [1, 300, 86400]) {
    assert.equal(
      parametersApprovable("scheduling", true, {
        ...without,
        reschedule_minimum_response_seconds: value,
      }),
      true,
      String(value),
    );
  }
  for (const value of [0, 86401, 1.5, "300", null, -1]) {
    const problems = parameterProblems("scheduling", true, {
      ...without,
      reschedule_minimum_response_seconds: value,
    });
    assert.ok(problems.length > 0, String(value));
  }
  // The reference values warn about nothing for the new key.
  assert.equal(
    schedulingPolicyWarnings(base).some((w) => /time change/.test(w)),
    false,
  );
  // Set without the join window or the time kept before a held time.
  assert.ok(
    schedulingPolicyWarnings({ reschedule_minimum_response_seconds: 300 }).some(
      (w) => /rescheduling stays unavailable/.test(w),
    ),
  );
  // Longer than the scheduled response window or the hold window.
  assert.ok(
    schedulingPolicyWarnings({
      ...base,
      hold_response_window_seconds: 120,
    }).some((w) => /every time change will be refused/.test(w)),
  );
  // The code holds no value of its own for the key.
  for (const file of [
    "src/application/time-changes.ts",
    "src/infrastructure/consultations/time-change-adapter.ts",
    "src/presentation/time-change-labels.ts",
  ]) {
    assert.doesNotMatch(read(file), /\b300\b|reschedule_minimum/, file);
  }
});

// ---------------------------------------------------------------------------
// Outcomes and readers
// ---------------------------------------------------------------------------

function outcomesOf(sql, name) {
  const start = sql.indexOf(`create function public.${name}(`);
  const end = sql.indexOf("$function$;", start);
  return [
    ...new Set(
      [...sql.slice(start, end).matchAll(/select '([a-z_]+)'::text/g)].map(
        (m) => m[1],
      ),
    ),
  ].sort();
}

test("TC-4. parseTimeChangeOutcome covers every outcome each command answers (read from the migration's bodies) and nothing else; anything else is outcome-unknown", () => {
  const sql = read(COMMANDS_MIGRATION);
  for (const [command, name] of [
    ["request", "client_request_time_change"],
    ["decide", "attorney_decide_time_change"],
    ["withdraw", "client_withdraw_time_change"],
  ]) {
    const answered = outcomesOf(sql, name);
    assert.ok(answered.length >= 5, name);
    // Each outcome the body answers is a known one; every known outcome is
    // answered by the body.
    assert.deepEqual(
      answered,
      [...TIME_CHANGE_OUTCOMES[command]].sort(),
      command,
    );
    for (const outcome of answered) {
      assert.equal(parseTimeChangeOutcome(command, outcome), outcome);
    }
    for (const unknown of ["", "Requested", "moved", null, 1, undefined]) {
      assert.equal(
        parseTimeChangeOutcome(command, unknown),
        "outcome-unknown",
        String(unknown),
      );
    }
  }
  assert.equal(
    parseTimeChangeOutcome("withdraw", "accepted"),
    "outcome-unknown",
  );
});

test("TC-5. settleTimeChange maps one answer through the command's outcomes: denied and invalid are refusals, a rejected call is unavailable, an unknown or malformed answer is outcome-unknown; the request's destinations are the Consultation page or the picker again", () => {
  const answer = (outcome, problem = null, at = null) => ({
    kind: "answer",
    outcome,
    problem,
    at,
  });
  assert.deepEqual(
    settleTimeChange("request", answer("requested", null, iso(NOW))),
    {
      status: "outcome",
      command: "request",
      outcome: "requested",
      problem: null,
      at: iso(NOW),
      destination: null,
    },
  );
  assert.equal(
    settleTimeChange(
      "request",
      answer("not_available", "not_feasible:blackout"),
    ).problem,
    "not_feasible:blackout",
  );
  assert.deepEqual(settleTimeChange("decide", answer("denied")), {
    status: "denied",
  });
  assert.deepEqual(settleTimeChange("withdraw", answer("invalid")), {
    status: "invalid",
  });
  assert.deepEqual(settleTimeChange("decide", { kind: "rejected" }), {
    status: "unavailable",
  });
  for (const bad of [
    answer("teleported"),
    answer("requested", "Not A Code"),
    answer("requested", null, "yesterday"),
    { kind: "unreadable" },
    null,
    { kind: "answer", outcome: "requested" },
  ]) {
    assert.deepEqual(settleTimeChange("request", bad), {
      status: "outcome-unknown",
    });
  }
  const args = { consultationId: CONSULTATION, newStart: iso(NOW) };
  assert.equal(
    requestDestinationOf(args, "requested"),
    `/client/consultations/${CONSULTATION}`,
  );
  assert.equal(
    requestDestinationOf(args, "change_pending"),
    `/client/consultations/${CONSULTATION}`,
  );
  assert.equal(
    requestDestinationOf(args, "not_available"),
    `/client/consultations/${CONSULTATION}/reschedule?gone=1`,
  );
  assert.equal(requestDestinationOf(args, "too_late"), null);
});

test("TC-6. the forms are read strictly: a request is exactly one Consultation and one start on the whole UTC minute (the panel's YYYYMMDDHHMM key or an ISO minute); a withdrawal one change; a decision one change and accept or decline", () => {
  const form = (entries) => {
    const data = new FormData();
    for (const [key, value] of entries) {
      data.append(key, value);
    }
    return data;
  };
  assert.deepEqual(
    timeChangeArgumentsOf(
      "request",
      form([
        ["consultation", CONSULTATION],
        ["slot", "202703151500"],
      ]),
    ),
    { consultationId: CONSULTATION, newStart: "2027-03-15T15:00:00.000Z" },
  );
  for (const slot of [
    "2027-03-15T15:00Z",
    "2027-03-15T15:00:00Z",
    "2027-03-15T15:00:00.000Z",
  ]) {
    assert.equal(slotInstantOf(slot), "2027-03-15T15:00:00.000Z", slot);
  }
  for (const slot of [
    "202702301500",
    "2027-03-15T15:00:30Z",
    "2027-03-15T15:00:00+01:00",
    "20270315150",
    "",
  ]) {
    assert.equal(slotInstantOf(slot), null, slot);
  }
  assert.equal(slotKeyOf("2027-11-07T08:30:00.000Z"), "202711070830");
  assert.equal(
    timeChangeArgumentsOf(
      "request",
      form([
        ["consultation", CONSULTATION],
        ["slot", "202703151500"],
        ["slot", "202703151530"],
      ]),
    ),
    null,
  );
  assert.deepEqual(
    timeChangeArgumentsOf("withdraw", form([["time_change", CHANGE]])),
    { timeChangeId: CHANGE },
  );
  assert.deepEqual(
    timeChangeArgumentsOf(
      "decide",
      form([
        ["time_change", CHANGE],
        ["decision", "decline"],
      ]),
    ),
    { timeChangeId: CHANGE, decision: "decline" },
  );
  assert.equal(
    timeChangeArgumentsOf(
      "decide",
      form([
        ["time_change", CHANGE],
        ["decision", "maybe"],
      ]),
    ),
    null,
  );
  assert.equal(
    timeChangeArgumentsOf("withdraw", form([["time_change", "nope"]])),
    null,
  );
});

test("TC-7. effectiveState: a pending change reads lapsed at and after respond_by by the server's clock; canPickNewTime is false at request_closes_at, while pending, on the instant path and while the policy is unset", () => {
  const pending = readTimeChangeView(stateRow(pendingFields()));
  assert.ok(pending !== null);
  assert.equal(effectiveState(pending, NOW), "awaiting_attorney");
  assert.equal(
    effectiveState(pending, Date.parse(pending.respond_by)),
    "lapsed",
  );
  assert.equal(
    effectiveState(pending, Date.parse(pending.respond_by) + 1),
    "lapsed",
  );
  assert.equal(pendingChange(pending, NOW), true);
  assert.equal(canPickNewTime(pending, NOW), false);
  const open = readTimeChangeView(stateRow());
  assert.equal(effectiveState(open, NOW), null);
  assert.equal(canPickNewTime(open, NOW), true);
  assert.equal(canPickNewTime(open, Date.parse(open.request_closes_at)), false);
  assert.equal(
    canPickNewTime(open, Date.parse(open.request_closes_at) - 1),
    true,
  );
  for (const reason of [
    "not_reschedulable",
    "policy_unavailable",
    "payment_unsettled",
    "too_late",
    "ended",
  ]) {
    const closed = readTimeChangeView(
      stateRow({ request_open: false, request_unavailable: reason }),
    );
    assert.ok(closed !== null, reason);
    assert.equal(canPickNewTime(closed, NOW), false, reason);
  }
  assert.equal(
    canPickNewTime(
      readTimeChangeView(stateRow({ viewer_role: "attorney" })),
      NOW,
    ),
    false,
  );
  assert.equal(canPickNewTime(null, NOW), false);
});

test("TC-8. the readers are strict: an extra or missing column, an unknown state, a closed change without its reason, a change without its id or an open request with a reason is refused", () => {
  assert.ok(readTimeChangeView(stateRow()) !== null);
  const extra = { ...stateRow(), surprise: 1 };
  assert.equal(readTimeChangeView(extra), null);
  const missing = stateRow();
  delete missing.moved_at;
  assert.equal(readTimeChangeView(missing), null);
  assert.equal(
    readTimeChangeView(stateRow({ ...pendingFields(), state: "paused" })),
    null,
  );
  assert.equal(
    readTimeChangeView(stateRow({ ...pendingFields(), state: "closed" })),
    null,
  );
  assert.ok(
    readTimeChangeView(
      stateRow({
        ...pendingFields(),
        state: "closed",
        closed_reason: "client_withdrawal",
        withdraw_open: false,
      }),
    ) !== null,
  );
  assert.equal(
    readTimeChangeView(stateRow({ ...pendingFields(), time_change_id: null })),
    null,
  );
  assert.equal(
    readTimeChangeView(stateRow({ request_unavailable: "change_pending" })),
    null,
  );
  const change = (fields = {}) => ({
    time_change_id: CHANGE,
    consultation_id: CONSULTATION,
    from_start: iso(NOW + 300 * MIN),
    from_end: iso(NOW + 330 * MIN),
    to_start: iso(NOW + 360 * MIN),
    to_end: iso(NOW + 390 * MIN),
    requested_at: iso(NOW - MIN),
    respond_by: iso(NOW + 30 * MIN),
    state: "awaiting_attorney",
    closed_reason: null,
    decided_at: null,
    server_now: iso(NOW),
    ...fields,
  });
  const due = readAttorneyTimeChange(
    change({
      time_change_id: "0b6e2d1c-0000-4000-8000-0000000000e2",
      respond_by: iso(NOW),
      requested_at: iso(NOW - 10 * MIN),
    }),
  );
  const awaiting = readAttorneyTimeChange(change());
  const declined = readAttorneyTimeChange(
    change({
      time_change_id: "0b6e2d1c-0000-4000-8000-0000000000e3",
      state: "declined",
      decided_at: iso(NOW - 2 * MIN),
    }),
  );
  assert.ok(due && awaiting && declined);
  const groups = attorneyChangeGroups([declined, due, awaiting]);
  assert.deepEqual(
    groups.awaiting.map((c) => c.id),
    [CHANGE],
  );
  assert.deepEqual(
    groups.ended.map((c) => c.id),
    [due.id, declined.id],
  );
  assert.equal(readAttorneyTimeChange(change({ closed_reason: "x" })), null);
  assert.equal(readAttorneyTimeChange(change({ state: "closed" })), null);
});

test("TC-9. the staff summary: the latest change, the moves and where the current Booking was moved from (the Booking it supersedes)", () => {
  const first = "0b6e2d1c-0000-4000-8000-0000000000b1";
  const second = "0b6e2d1c-0000-4000-8000-0000000000b2";
  const summary = staffSummaryOf([
    {
      kind: "booking",
      id: second,
      startsAt: iso(NOW + 360 * MIN),
      endsAt: iso(NOW + 390 * MIN),
      state: "confirmed",
      supersedesBookingId: first,
      createdAt: iso(NOW),
    },
    {
      kind: "time_change",
      id: CHANGE,
      startsAt: iso(NOW + 360 * MIN),
      endsAt: iso(NOW + 390 * MIN),
      state: "accepted",
      closedReason: null,
      requestedAt: iso(NOW - 10 * MIN),
      respondBy: iso(NOW + 30 * MIN),
      decidedAt: iso(NOW),
      createdAt: iso(NOW - 10 * MIN),
    },
    {
      kind: "booking",
      id: first,
      startsAt: iso(NOW + 300 * MIN),
      endsAt: iso(NOW + 330 * MIN),
      state: "superseded",
      supersedesBookingId: null,
      createdAt: iso(NOW - 60 * MIN),
    },
  ]);
  assert.equal(summary.latest?.id, CHANGE);
  assert.equal(summary.moves, 1);
  assert.equal(summary.movedFrom, iso(NOW + 300 * MIN));
  assert.deepEqual(staffSummaryOf([]), {
    latest: null,
    movedFrom: null,
    moves: 0,
  });
});

test("TC-10. the use cases never throw and decide nothing: an unadmitted caller or an unbound environment sends nothing; a starts range over 32 days is invalid before anything is read", async () => {
  const calls = [];
  const port = {
    states: async () => {
      calls.push("states");
      return { kind: "rows", rows: [stateRow(pendingFields())] };
    },
    starts: async () => {
      calls.push("starts");
      return {
        kind: "rows",
        rows: [
          {
            slot_start: "2027-03-15T16:00:00+00:00",
            slot_end: "2027-03-15T16:30:00+00:00",
          },
          {
            slot_start: "2027-03-15T15:00:00+00:00",
            slot_end: "2027-03-15T15:30:00+00:00",
          },
        ],
      };
    },
    attorneyChanges: async () => ({ kind: "rows", rows: [] }),
    staffChanges: async () => ({ kind: "rows", rows: [] }),
    call: async (command) => {
      calls.push(command);
      return { kind: "answer", outcome: "withdrawn", problem: null, at: null };
    },
  };
  const sources = (admit = "granted", bound = true) => ({
    admit: async () => admit,
    bound: async () => bound,
    port: async () => port,
  });
  const view = await resolveTimeChangeView(sources(), CONSULTATION);
  assert.equal(view.status, "ready");
  assert.equal(view.view.timeChangeId, CHANGE);
  assert.deepEqual(
    await resolveTimeChangeStarts(
      sources(),
      CONSULTATION,
      "2027-03-01T00:00:00Z",
      "2027-04-02T00:00:01Z",
    ),
    { status: "invalid" },
  );
  assert.deepEqual(
    await resolveTimeChangeStarts(
      sources(),
      CONSULTATION,
      "2027-03-01T00:00:00Z",
      "2027-04-01T00:00:00Z",
    ),
    {
      status: "ready",
      starts: ["2027-03-15T15:00:00.000Z", "2027-03-15T16:00:00.000Z"],
    },
  );
  const withdraw = new FormData();
  withdraw.append("time_change", CHANGE);
  calls.length = 0;
  assert.deepEqual(
    await runTimeChangeCommand(
      sources({ status: "sign-in-required" }),
      "withdraw",
      withdraw,
    ),
    { status: "sign-in-required" },
  );
  assert.deepEqual(
    await runTimeChangeCommand(sources("granted", false), "withdraw", withdraw),
    { status: "unavailable" },
  );
  assert.deepEqual(calls, []);
  const done = await runTimeChangeCommand(sources(), "withdraw", withdraw);
  assert.equal(done.status, "outcome");
  assert.equal(done.outcome, "withdrawn");
  assert.deepEqual(calls, ["withdraw"]);
  const throwing = {
    admit: async () => {
      throw new Error("synthetic");
    },
    bound: async () => true,
    port: async () => port,
  };
  assert.deepEqual(await runTimeChangeCommand(throwing, "withdraw", withdraw), {
    status: "unavailable",
  });
  assert.deepEqual(await resolveTimeChangeView(throwing, CONSULTATION), {
    status: "unavailable",
  });
});

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

test("TC-11. the exact copy of P3 spec section 4 (one assertion per string), with the other party's first name or a neutral one; the CS 18 placeholder and the old gate sentence are gone from every source", () => {
  const exact = [
    [labels.RESCHEDULE_HEADING, "Reschedule"],
    [
      labels.rescheduleBody("Jane"),
      "Rescheduling keeps the same consultation with a new time. Your current time stays booked until Jane accepts. The fee doesn’t change.",
    ],
    [labels.PICK_NEW_TIME, "Pick a new time"],
    [
      labels.pendingOneAtATime("Jane"),
      "One time change at a time. Jane is reviewing your request.",
    ],
    [labels.RESCHEDULE_UNAVAILABLE, "Rescheduling isn’t available yet."],
    [labels.WITHDRAW_TIME_CHANGE, "Withdraw time change"],
    [labels.PILL_CONFIRMED, "Confirmed"],
    [labels.TAG_TIME_CHANGE_REQUESTED, "Time change requested"],
    [labels.PENDING_TITLE, "Time change requested"],
    [labels.ROW_CURRENT, "Current time · confirmed"],
    [labels.rowRequested("Jane"), "Requested time · waiting for Jane"],
    [labels.respondsBy("Jane"), "Jane responds by"],
    [
      labels.pendingSub("Jane"),
      "If Jane doesn’t accept by then, your current time stays booked.",
    ],
    [labels.TIMELINE_CONFIRMED, "Consultation confirmed"],
    [labels.timelineReviews("Jane"), "Jane reviews the change"],
    [labels.TIMELINE_NEW_TIME, "New time confirmed"],
    [labels.timelineIfAccepts("Jane"), "If Jane accepts"],
    [labels.MOVED_LEAD, "Moved — your consultation is now"],
    [labels.RESCHEDULED_FROM, "Rescheduled from"],
    [
      labels.notMovedLead("Jane"),
      "Jane couldn’t move your consultation. Your original time,",
    ],
    [labels.NOT_MOVED_TAIL, "is unchanged."],
    [labels.confirmedMovedLead("Jane"), "Confirmed by Jane. Rescheduled from"],
    [labels.REVIEW_LEAD, "Request to move your consultation to"],
    [
      labels.reviewNote("Jane"),
      "Your current time stays booked until Jane accepts. The fee doesn’t change.",
    ],
    [labels.SEND_REQUEST, "Send request"],
    [labels.VIEW_CONSULTATION, "View consultation"],
    [
      labels.TIME_GONE,
      "This time is no longer available. Nothing has been sent. Choose another time.",
    ],
    [
      labels.CANNOT_BE_MOVED,
      "This consultation can no longer be moved. Nothing was changed.",
    ],
    [
      labels.CANT_MOVE_NOW,
      "This consultation can’t be moved right now. Nothing was changed.",
    ],
    [labels.LIST_RESCHEDULED_FROM, "Rescheduled from"],
    [labels.REQUESTED_CHANGE_TERM, "Requested change"],
    [labels.waitingFor("Jane"), "waiting for Jane"],
    [
      labels.notWithdrawable("Jane"),
      "Jane has already accepted, so this request can’t be withdrawn. You can reschedule or cancel it from the consultation.",
    ],
    [labels.RESCHEDULE_OR_CANCEL_LINK, "Reschedule or cancel"],
    [labels.TIMELINE_MOVED, "Moved to a new time"],
    [labels.TIME_CHANGE_ITEM_LEAD, "Time change ·"],
    [labels.RESPOND_BY, "Respond by"],
    [labels.ACCEPT_LABEL, "Accept"],
    [labels.DECLINE_LABEL, "Decline"],
    [
      labels.DECLINE_CONFIRM,
      "Decline this request? They’re told, and the held time is released.",
    ],
    [labels.KEEP_LABEL, "Keep"],
    [labels.DECLINE_REQUEST_LABEL, "Decline request"],
    [
      labels.CALENDAR_DECLINE_CONFIRM,
      "Decline? The held time is released and the client is told.",
    ],
    [
      labels.NOT_AVAILABLE_LEAD,
      "This time no longer fits your schedule, so it can’t be accepted. The request stays open until",
    ],
    [
      labels.NOT_AVAILABLE_TAIL,
      "(your time). You can decline it, or free up the time and try again.",
    ],
    [labels.EXPIRED_LEAD, "This request expired at"],
    [labels.EXPIRED_TAIL, "and can no longer be accepted."],
    [labels.MOVED_TO_LEAD, "Moved to"],
    [labels.DECLINED_LINE, "Declined — the original time stays booked."],
    [labels.EXPIRED_LINE, "Expired"],
    [labels.TAG_MOVED, "Moved"],
    [labels.TAG_RESCHEDULED, "Rescheduled"],
    [labels.FILTER_RESCHEDULED, "Rescheduled"],
    [labels.RESCHEDULED_ON, "Rescheduled on"],
    [labels.WAS_TAIL, "— same consultation, one current time"],
    [labels.STAFF_TIME_CHANGE_TERM, "Time change"],
    [labels.STAFF_MOVED_FROM, "Moved from"],
    [labels.CLIENT_CANCELLED_RECORD, "This consultation was cancelled."],
    [labels.CANCELLED_PAYMENT_FACT, "Per cancellation policy"],
    [
      labels.CANCELLED_PAYMENT_NOTE,
      "We’ll review your payment and let you know.",
    ],
    [
      labels.CANCELLED_OUTCOME_PLACEHOLDER,
      "[cancellation outcome — per policy]",
    ],
    [labels.TIMELINE_CANCELLED, "Consultation cancelled"],
    [labels.CANCELLED_BY_CLIENT_ON, "Cancelled by the client on"],
    [labels.CANCELLED_BY_YOU_ON, "Cancelled by you on"],
    [
      labels.CANCELLED_DETAIL,
      "This time is open again · outcome per cancellation policy",
    ],
    [labels.EARNINGS_CANCELLED, "Per cancellation policy"],
    [
      labels.LEDGER_CANCELLED,
      "Cancelled — any fee outcome follows cancellation policy.",
    ],
    [
      labels.CANCELLED_PAYMENT_REVIEW_NOTE,
      "Rosuno staff review the payment before any outcome is confirmed.",
    ],
    [
      labels.CLIENT_CANCEL_CLOSES_CHANGE,
      "Your time change request will be closed too.",
    ],
    [
      labels.ATTORNEY_CANCEL_CLOSES_CHANGE,
      "The client’s time change request will be closed too.",
    ],
  ];
  for (const [actual, expected] of exact) {
    assert.equal(actual, expected);
  }
  // Without a first name, a neutral one.
  assert.equal(
    labels.pendingOneAtATime(null),
    "One time change at a time. Your attorney is reviewing your request.",
  );
  assert.equal(
    labels.rowRequested(null),
    "Requested time · waiting for your attorney",
  );
  // The staff tails (MAIN:3004).
  assert.equal(
    labels.staffStateTail("awaiting_attorney", null),
    "· waiting for the attorney (respond by",
  );
  assert.equal(labels.staffStateTail("accepted", null), "· accepted");
  assert.equal(
    labels.staffStateTail("declined", null),
    "· declined — current time kept",
  );
  assert.equal(
    labels.staffStateTail("lapsed", null),
    "· not answered in time — current time kept",
  );
  assert.equal(
    labels.staffStateTail("closed", "client_withdrawal"),
    "· withdrawn by the client — current time kept",
  );
  assert.equal(
    labels.attorneyEndedLine("closed", "client_withdrawal"),
    "Withdrawn by the client — the original time stays booked.",
  );
  // The fail-closed gate line is the same; the placeholder and the CS 18
  // sentence are gone everywhere.
  assert.equal(
    consultationLabels.RESCHEDULE_GATE,
    labels.RESCHEDULE_UNAVAILABLE,
  );
  assert.equal(
    Object.hasOwn(consultationLabels, "RESCHEDULE_PLACEHOLDER"),
    false,
  );
  for (const file of [...filesIn("app/"), ...filesIn("src/")]) {
    const source = read(file);
    assert.doesNotMatch(
      source,
      /haven’t been decided|haven't been decided/,
      file,
    );
    assert.doesNotMatch(source, /RESCHEDULE_PLACEHOLDER/, file);
  }
  // The request page's refusal after acceptance (REQ:299).
  assert.equal(
    requestWithdrawMessage({ status: "not-withdrawable" }, "Jane").body,
    labels.notWithdrawable("Jane"),
  );
});

test('TC-12. the time left in the reference format: "52 min left", "1 h 5 min left", "1 h left", and nothing at or after the deadline', () => {
  assert.equal(labels.timeLeftText(NOW + 52 * MIN, NOW), "52 min left");
  assert.equal(labels.timeLeftText(NOW + 65 * MIN, NOW), "1 h 5 min left");
  assert.equal(labels.timeLeftText(NOW + 60 * MIN, NOW), "1 h left");
  assert.equal(labels.timeLeftText(NOW + 30_000, NOW), "1 min left");
  assert.equal(labels.timeLeftText(NOW + 125 * MIN, NOW), "2 h 5 min left");
  assert.equal(labels.timeLeftText(NOW, NOW), "");
  assert.equal(labels.timeLeftText(NOW - MIN, NOW), "");
  assert.equal(labels.timeLeftText(Number.NaN, NOW), "");
});

test("TC-13. the outcome messages: each request, withdrawal and decision outcome has its fixed message; a withdrawal leaves the Booking booked and moves no money", () => {
  const outcome = (command, value, problem = null) => ({
    status: "outcome",
    command,
    outcome: value,
    problem,
    at: null,
    destination: null,
  });
  for (const value of TIME_CHANGE_OUTCOMES.request.filter(
    (o) => o !== "invalid",
  )) {
    assert.ok(labels.requestMessage(outcome("request", value)) !== null, value);
  }
  assert.equal(
    labels.requestMessage(outcome("request", "not_available")).body,
    labels.TIME_GONE,
  );
  for (const value of ["too_late", "ended", "not_reschedulable"]) {
    assert.equal(
      labels.requestMessage(outcome("request", value)).body,
      labels.CANNOT_BE_MOVED,
    );
  }
  assert.equal(
    labels.requestMessage(outcome("request", "payment_unsettled")).body,
    labels.CANT_MOVE_NOW,
  );
  assert.equal(
    labels.requestMessage(outcome("request", "policy_unavailable")).body,
    labels.RESCHEDULE_UNAVAILABLE,
  );
  const withdrawn = labels.withdrawMessage(outcome("withdraw", "withdrawn"));
  assert.equal(withdrawn.tone, "success");
  assert.match(withdrawn.body, /current time stays booked/);
  assert.doesNotMatch(withdrawn.body, /refund|charge|\$/i);
  for (const value of TIME_CHANGE_OUTCOMES.decide.filter(
    (o) => o !== "invalid" && o !== "denied",
  )) {
    assert.ok(labels.decideMessage(outcome("decide", value)) !== null, value);
  }
  assert.equal(labels.requestMessage({ status: "idle" }), null);
  assert.equal(
    labels.decideMessage({ status: "step-up-required" }).title,
    "Confirm your sign-in",
  );
});

// ---------------------------------------------------------------------------
// Daylight saving display
// ---------------------------------------------------------------------------

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-tc-"));
after(() => rmSync(directory, { recursive: true, force: true }));

function transpiled(source, name, targets) {
  const output = ts.transpileModule(read(source), {
    fileName: `${name}.tsx`,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  });
  assert.equal(output.diagnostics?.length ?? 0, 0, source);
  const code = output.outputText.replace(
    /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
    (_m, keyword, specifier) => {
      assert.ok(Object.hasOwn(targets, specifier), `${source}: ${specifier}`);
      return `${keyword}"${targets[specifier]}"`;
    },
  );
  const file = join(directory, `${name}.mjs`);
  writeFileSync(file, code);
  return pathToFileURL(file).href;
}

test("TC-14. the moved time across daylight saving: the new time is labelled in America/Denver on both sides of each transition (MST before, MDT after, and back), and a repeated local hour's two starts carry their offsets", async () => {
  const react = import.meta.resolve("react");
  const jsxRuntime = import.meta.resolve("react/jsx-runtime");
  const localTimeUrl = transpiled("src/presentation/local-time.tsx", "local", {
    react,
    "react/jsx-runtime": jsxRuntime,
  });
  const { dualZoneText } = await import(
    transpiled("src/presentation/dual-zone.tsx", "dual", {
      react,
      "react/jsx-runtime": jsxRuntime,
      "./local-time.tsx": localTimeUrl,
    })
  );
  const denver = (at) =>
    dualZoneText(at, "slot-plain", "America/Denver", "America/Denver", "Jane");
  // Fri 2027-03-12 09:00 MST (16:00Z) -> Mon 2027-03-15 09:00 MDT (15:00Z).
  assert.match(denver("2027-03-12T16:00:00Z"), /9:00\sAM.*\(your time\)/);
  assert.match(denver("2027-03-15T15:00:00Z"), /9:00\sAM.*\(your time\)/);
  assert.match(
    dualZoneText(
      "2027-03-12T16:00:00Z",
      "slot",
      "America/Denver",
      null,
      "Jane",
    ),
    /MST/,
  );
  assert.match(
    dualZoneText(
      "2027-03-15T15:00:00Z",
      "slot",
      "America/Denver",
      null,
      "Jane",
    ),
    /MDT/,
  );
  // Fri 2027-11-05 09:00 MDT (15:00Z) -> Mon 2027-11-08 09:00 MST (16:00Z).
  assert.match(
    dualZoneText(
      "2027-11-05T15:00:00Z",
      "slot",
      "America/Denver",
      null,
      "Jane",
    ),
    /9:00\sAM.*MDT/,
  );
  assert.match(
    dualZoneText(
      "2027-11-08T16:00:00Z",
      "slot",
      "America/Denver",
      null,
      "Jane",
    ),
    /9:00\sAM.*MST/,
  );
  // The client in Phoenix (no daylight saving) sees the attorney's Denver
  // time beside theirs only when the offsets differ.
  assert.match(
    dualZoneText(
      "2027-03-15T15:00:00Z",
      "slot-plain",
      "America/Phoenix",
      "America/Denver",
      "Jane",
    ),
    /8:00\sAM \(your time\) · 9:00\sAM for Jane/,
  );
  assert.equal(
    dualZoneText(
      "2027-03-12T16:00:00Z",
      "slot-plain",
      "America/Phoenix",
      "America/Denver",
      "Jane",
      "with-other",
    ).includes("for Jane"),
    false,
  );
  // The repeated hour (2027-11-07 01:30 Denver occurs twice): the panel's
  // open times label a repeated clock text with its offset, in time-change
  // mode as in booking (one shared slot list).
  const offsetOf = (at) =>
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Denver",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "shortOffset",
    }).format(new Date(at));
  assert.match(offsetOf("2027-11-07T07:30:00Z"), /1:30\sAM GMT-6/);
  assert.match(offsetOf("2027-11-07T08:30:00Z"), /1:30\sAM GMT-7/);
  const panel = codeOf(read("src/presentation/booking-panel.tsx"));
  assert.equal(panel.match(/clockTextsOf\(daySlots, zone\)/g).length, 1);
  assert.match(panel, /timeZoneName: "shortOffset" as const/);
});

// ---------------------------------------------------------------------------
// The calendar, the gated decision and the pages
// ---------------------------------------------------------------------------

test("TC-15. the attorney's calendar reads a time change's held new time (time_change, pending; no client detail) and draws it as a held request with its tag", () => {
  assert.ok(ENTRY_KINDS.includes("time_change"));
  const entry = readCalendarEntry({
    entry_kind: "time_change",
    entry_id: CHANGE,
    starts_at: "2027-03-15T15:00:00+00:00",
    ends_at: "2027-03-15T15:30:00+00:00",
    timezone_name: null,
    local_date: null,
    entry_state: "pending",
    reason_code: null,
  });
  assert.deepEqual(entry, {
    kind: "time_change",
    id: CHANGE,
    startsAt: "2027-03-15T15:00:00+00:00",
    endsAt: "2027-03-15T15:30:00+00:00",
    timezone: null,
    localDate: null,
    state: "pending",
  });
  assert.equal(ENTRY_LABELS.time_change, "Held request · not booked");
  const week = flat(read("app/attorney/schedule/week/page.tsx"));
  assert.match(week, /time_change: "w-ev sem-hold"/);
  assert.match(week, /confirmText=\{CALENDAR_DECLINE_CONFIRM\}/);
  assert.match(
    week,
    /block\.kind === "time_change" \? \( <span className="xs">\{TAG_TIME_CHANGE_REQUESTED\}<\/span> \)/,
  );
});

test("TC-16. the attorney's decision is the gated decideTimeChangeAction (step-up first, the time-change use case, the decided Consultation refreshed); the client's request and one-tap withdrawal are client actions that re-verify the client through the use case", () => {
  const attorney = codeOf(read("app/attorney/requests/actions.ts"));
  const decide = attorney.slice(
    attorney.indexOf("export async function decideTimeChangeAction("),
  );
  assert.ok(
    decide.startsWith(
      'export async function decideTimeChangeAction(\n  _previous: TimeChangeActionState,\n  formData: FormData,\n): Promise<TimeChangeActionState> {\n  return gated(() =>\n    runTimeChangeCommand(ATTORNEY_TIME_CHANGE_SOURCES, "decide", formData)',
    ),
  );
  const steps = read("tests/step-up-routes.test.mjs");
  assert.match(
    steps,
    /time change decision\n\s+\/\/ \(decideTimeChangeAction\)/,
  );
  const client = codeOf(read("app/client/consultations/actions.ts"));
  for (const [name, command] of [
    ["requestTimeChangeAction", '"request"'],
    ["withdrawTimeChangeAction", '"withdraw"'],
  ]) {
    const body = client.slice(client.indexOf(`export async function ${name}(`));
    assert.ok(
      body.includes(
        `const state = await runTimeChangeCommand(\n    CLIENT_TIME_CHANGE_SOURCES,\n    ${command},`,
      ),
      name,
    );
  }
  // The withdrawal form posts only the change (and the Consultation for the
  // refresh) to its own action; it is drawn only while the server reports it
  // open.
  const forms = codeOf(
    read("app/client/consultations/[consultation]/forms.tsx"),
  );
  const withdraw = forms.slice(
    forms.indexOf("export function WithdrawTimeChange("),
  );
  assert.deepEqual(
    [...withdraw.matchAll(/\bname="([^"]+)"/g)].map((m) => m[1]),
    ["consultation", "time_change"],
  );
  assert.match(withdraw, /withdrawTimeChangeAction/);
  const status = codeOf(read("src/presentation/time-change-status.tsx"));
  assert.match(status, /\{view\.withdrawOpen \? withdraw : null\}/);
});

test("TC-17. the pages: the client's consultation reads its time change (status block, the rescheduling choice, the cancellation modal's line); the reschedule page uses the booking panel in time-change mode over the client's own starts route and checks the chosen start again before the review; the attorney's pages and the staff page read their own time-change reads", () => {
  const client = flat(read("app/client/consultations/[consultation]/page.tsx"));
  assert.match(
    client,
    /await resolveTimeChangeView\(CLIENT_TIME_CHANGE_SOURCES, record\.id\)/,
  );
  assert.match(client, /<ClientTimeChangeStatus/);
  assert.match(client, /changePending=\{changePending\}/);
  const reschedule = flat(
    read("app/client/consultations/[consultation]/reschedule/page.tsx"),
  );
  assert.match(reschedule, /<BookingPanel mode="time-change"/);
  assert.match(
    reschedule,
    /continuation=\{\{ kind: "time-change", consultationId: record\.id \}\}/,
  );
  assert.match(
    reschedule,
    /await resolveTimeChangeStarts\( CLIENT_TIME_CHANGE_SOURCES, record\.id, chosen, new Date\(Date\.parse\(chosen\) \+ 60_000\)\.toISOString\(\), \)/,
  );
  const route = codeOf(
    read("app/client/consultations/[consultation]/reschedule/starts/route.ts"),
  );
  assert.match(route, /export async function GET\(/);
  assert.doesNotMatch(route, /export async function (?:POST|PUT|DELETE)/);
  const panel = flat(read("src/presentation/booking-panel.tsx"));
  assert.match(
    panel,
    /`\/client\/consultations\/\$\{timeChange\.consultationId\}\/reschedule\/starts\?/,
  );
  for (const [file, call] of [
    [
      "app/attorney/requests/page.tsx",
      "await resolveAttorneyTimeChanges( ATTORNEY_TIME_CHANGE_SOURCES, )",
    ],
    [
      "app/attorney/consultations/[consultation]/page.tsx",
      "await resolveTimeChangeView(ATTORNEY_TIME_CHANGE_SOURCES, record.id)",
    ],
    [
      "app/attorney/consultations/page.tsx",
      "await resolveTimeChangeViews( ATTORNEY_TIME_CHANGE_SOURCES,",
    ],
    [
      "app/attorney/dashboard/page.tsx",
      "await resolveAttorneyTimeChanges( ATTORNEY_TIME_CHANGE_SOURCES, )",
    ],
    [
      "app/staff/consultations/[consultation]/page.tsx",
      "await resolveStaffTimeChanges(STAFF_TIME_CHANGE_SOURCES, record.id)",
    ],
  ]) {
    assert.ok(flat(read(file)).includes(call), `${file}: ${call}`);
  }
  // The attorney's pending item is the notice's anchor.
  assert.match(
    read("app/attorney/requests/page.tsx"),
    /id=\{`time-change-\$\{change\.id\}`\}/,
  );
});

test('TC-18. the calendar draws the cancelled, moved and completed Bookings\' times read for the displayed days (sem-cxl, sem-moved, sem-done), never as booked (the day plans read only the calendar entries), with the legend "Completed" and "Cancelled / moved"', () => {
  assert.equal(labels.LEGEND_CANCELLED_MOVED, "Cancelled / moved");
  assert.equal(labels.FILTER_CANCELLED_MOVED, "Cancelled & moved");
  assert.equal(labels.CALENDAR_CANCELLED, "Cancelled");
  assert.equal(labels.CALENDAR_MOVED, "Moved");
  assert.equal(labels.CALENDAR_COMPLETED, "Completed");
  assert.equal(labels.LEGEND_COMPLETED, "Completed");
  const week = flat(read("app/attorney/schedule/week/page.tsx"));
  assert.match(
    week,
    /cancelled: "w-ev sem-cxl", moved: "w-ev sem-moved", completed: "w-ev sem-done",/,
  );
  assert.match(
    week,
    /cancelled: "w-tlb sem-cxl", moved: "w-tlb sem-moved", completed: "w-tlb sem-done",/,
  );
  // DEV-001 release 6 staging fixes (P3 limitations): read for the days
  // read themselves (a day either side for any zone), never the recent
  // history or a count of recent changes.
  assert.ok(
    week.includes(
      "await resolveReleasedTimes( ATTORNEY_TIME_CHANGE_SOURCES, `${addDays(view.days[0].date, -1)}T00:00:00Z`, `${addDays(view.days[view.days.length - 1].date, 2)}T00:00:00Z`, );",
    ),
  );
  assert.doesNotMatch(
    week,
    /resolveAttorneyHistory|workspace-adapter|change\.state === "accepted"|<details/,
  );
  assert.ok(
    week.includes(
      "const grid = weekGridOf( dates, [...entries.filter((entry) => shownUnder(hidden, entry.kind)), ...released], view.zone, );",
    ),
  );
  // The agenda lists them too, under the same toggles.
  assert.ok(week.includes("...releasedRowsOf(plan.date),"));
  assert.match(
    week,
    /<i className="lg sem-done" aria-hidden="true"><\/i> \{LEGEND_COMPLETED\}/,
  );
  assert.match(
    week,
    /<i className="lg sem-cxl" aria-hidden="true"><\/i> \{LEGEND_CANCELLED_MOVED\}/,
  );
  // No day plan ever counts them.
  for (const call of week.match(/dayPlanOf\([^)]*\)/g)) {
    assert.doesNotMatch(call, /released/, call);
  }
});

// ---------------------------------------------------------------------------
// DEV-001 release 6 staging fixes (P3 limitations)
// ---------------------------------------------------------------------------

const RELEASED_FROM = "2027-03-07T00:00:00Z";
const RELEASED_TO = "2027-03-17T00:00:00Z";
const BOOKING_A = "00000000-0000-4000-8000-0000000000a1";
const BOOKING_B = "00000000-0000-4000-8000-0000000000b2";
const CONSULTATION_B = "00000000-0000-4000-8000-0000000000c2";

function limitationSources(answers, admit = "granted") {
  const calls = [];
  const port = {
    states: async () => ({ kind: "rows", rows: [] }),
    starts: async () => ({ kind: "rows", rows: [] }),
    attorneyChanges: async () => ({ kind: "rows", rows: [] }),
    staffChanges: async () => ({ kind: "rows", rows: [] }),
    clientZones: async (ids) => {
      calls.push(["clientZones", ids]);
      return answers.clientZones(ids);
    },
    releasedTimes: async (from, to) => {
      calls.push(["releasedTimes", from, to]);
      return answers.releasedTimes(from, to);
    },
    call: async () => ({ kind: "rejected" }),
  };
  return {
    calls,
    sources: {
      admit: async () => admit,
      bound: async () => true,
      port: async () => port,
    },
  };
}

test("TC-19. the released times are read strictly for a range of at most 33 days (cancelled, moved and completed, each its own Booking id and times); a longer, reversed or malformed range reads nothing, and any unreadable row makes the read unavailable", async () => {
  const row = (overrides = {}) => ({
    entry_kind: "cancelled",
    entry_id: BOOKING_A,
    starts_at: "2027-03-09T15:00:00+00:00",
    ends_at: "2027-03-09T15:30:00+00:00",
    ...overrides,
  });
  const good = limitationSources({
    releasedTimes: async () => ({
      kind: "rows",
      rows: [
        row(),
        row({ entry_kind: "moved", entry_id: BOOKING_B }),
        row({ entry_kind: "completed", entry_id: CONSULTATION_B }),
      ],
    }),
  });
  const read = await resolveReleasedTimes(
    good.sources,
    RELEASED_FROM,
    RELEASED_TO,
  );
  assert.equal(read.status, "ready");
  assert.deepEqual(
    read.times.map((time) => time.kind),
    ["cancelled", "moved", "completed"],
  );
  assert.deepEqual(good.calls, [["releasedTimes", RELEASED_FROM, RELEASED_TO]]);
  assert.equal(MAX_RELEASED_DAYS, 33);
  for (const [from, to] of [
    [RELEASED_FROM, "2027-04-10T00:00:01Z"],
    [RELEASED_TO, RELEASED_FROM],
    ["2027-03-07", RELEASED_TO],
  ]) {
    const none = limitationSources({
      releasedTimes: async () => ({ kind: "rows", rows: [row()] }),
    });
    assert.deepEqual(await resolveReleasedTimes(none.sources, from, to), {
      status: "unavailable",
    });
    assert.deepEqual(none.calls, []);
  }
  for (const bad of [
    [row({ entry_kind: "superseded" })],
    [row({ ends_at: "2027-03-09T15:00:00+00:00" })],
    [{ ...row(), extra: 1 }],
    [row({ entry_id: "booking" })],
  ]) {
    const broken = limitationSources({
      releasedTimes: async () => ({ kind: "rows", rows: bad }),
    });
    assert.deepEqual(
      await resolveReleasedTimes(broken.sources, RELEASED_FROM, RELEASED_TO),
      { status: "unavailable" },
    );
  }
  const refused = limitationSources(
    { releasedTimes: async () => ({ kind: "rows", rows: [row()] }) },
    { status: "denied" },
  );
  assert.deepEqual(
    await resolveReleasedTimes(refused.sources, RELEASED_FROM, RELEASED_TO),
    { status: "unavailable" },
  );
  assert.deepEqual(refused.calls, []);
});

test("TC-20. the client's zone beside a proposed or new time: read for the attorney's own Consultations in batches of at most 100, a stored zone or null each; anything unreadable gives no zone (the attorney's time alone); the attorney's pending items, consultation card, dashboard and calendar detail show the time with DualZoneTime (\"for the client\" only when the zones differ) and the deadline stays the absolute instant", async () => {
  const zones = limitationSources({
    clientZones: async (ids) => ({
      kind: "rows",
      rows: ids.map((id, n) => ({
        consultation_id: id,
        timezone_name: n === 0 ? "America/Chicago" : null,
      })),
    }),
  });
  const ids = Array.from(
    { length: 150 },
    (_, n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  );
  const map = await resolveAttorneyClientZones(zones.sources, [
    ...ids,
    ids[0],
    "not-a-uuid",
  ]);
  assert.equal(map.size, 150);
  assert.equal(map.get(ids[0]), "America/Chicago");
  assert.equal(map.get(ids[1]), null);
  assert.deepEqual(
    zones.calls.map(([name, batch]) => [name, batch.length]),
    [
      ["clientZones", 100],
      ["clientZones", 50],
    ],
  );
  for (const rows of [
    [{ consultation_id: ids[0], timezone_name: "Not/AZone" }],
    [{ consultation_id: CONSULTATION_B, timezone_name: null }],
    [
      { consultation_id: ids[0], timezone_name: null },
      { consultation_id: ids[0], timezone_name: null },
    ],
  ]) {
    const broken = limitationSources({
      clientZones: async () => ({ kind: "rows", rows }),
    });
    assert.equal(
      (await resolveAttorneyClientZones(broken.sources, [ids[0]])).size,
      0,
    );
  }
  const dual = (name) => flat(read(name));
  const line =
    '<DualZoneTime at={change.toStart} style="day-time" otherZone={clientZone} otherName="the client" ownLabel="with-other" />';
  const requests = dual("app/attorney/requests/page.tsx");
  // The pending item, the ended item's new time and its "Moved to" line.
  assert.equal(requests.split(line).length - 1, 3);
  assert.ok(
    requests.includes(
      '<DualZoneTime at={change.toStart} style="day-time" otherZone={clientZone} otherName="the client" ownLabel="with-other" /> . </>',
    ),
  );
  assert.ok(
    requests.includes(
      "const clientZones = await resolveAttorneyClientZones( ATTORNEY_TIME_CHANGE_SOURCES, [...changes.awaiting, ...changes.ended].map( (change) => change.consultationId, ), );",
    ),
  );
  assert.ok(
    requests.includes(
      '{`${RESPOND_BY} `} <LocalTime at={change.respondBy} style="day-time" />',
    ),
  );
  const dashboard = dual("app/attorney/dashboard/page.tsx");
  assert.ok(dashboard.includes(line));
  assert.ok(
    dashboard.includes(
      "clientZone={ awaitingZones.get(change.consultationId) ?? null }",
    ),
  );
  const consultation = dual(
    "app/attorney/consultations/[consultation]/page.tsx",
  );
  assert.ok(
    consultation.includes(
      '<DualZoneTime at={view.to_start} style="day-time" otherZone={clientZone} otherName="the client" ownLabel="with-other" />',
    ),
  );
  assert.ok(
    consultation.includes(
      '<CounterpartTime at={record.bookingStart} otherZone={clientZone} otherName="the client" />',
    ),
  );
  assert.ok(
    consultation.includes(
      '{`${RESPOND_BY} `} <LocalTime at={view.respond_by} style="day-time" />',
    ),
  );
  const week = dual("app/attorney/schedule/week/page.tsx");
  assert.ok(
    week.includes(
      '<DualZoneTime at={change.toStart} otherZone={zones.get(change.consultationId) ?? null} otherName="the client" ownLabel="with-other" />',
    ),
  );
  // The in-app notices and emails name no time (the linked page shows it).
  for (const type of NOTIFICATION_TYPES.filter((t) =>
    t.startsWith("time_change_"),
  )) {
    assert.doesNotMatch(
      `${NOTIFICATION_LABELS[type]} ${EMAIL_TEMPLATES[type].line}`,
      /\d/,
      type,
    );
  }
});

test('TC-21. the calendar\'s "Show on calendar" toggles (ATT:305, 1930): Confirmed, Held requests, Completed, Cancelled & moved and Time off, each a link toggling its kinds in the query value hide (strictly read: known keys, each once; anything else hides nothing), kept by every calendar link; open hours, preparation and recovery are always shown; the month offers only the kinds it draws', () => {
  assert.equal(labels.SHOW_ON_CALENDAR, "Show on calendar");
  assert.equal(labels.FILTER_CONFIRMED, "Confirmed");
  assert.equal(labels.FILTER_HELD, "Held requests");
  assert.equal(labels.FILTER_COMPLETED, "Completed");
  assert.equal(labels.FILTER_TIME_OFF, "Time off");
  const week = flat(read("app/attorney/schedule/week/page.tsx"));
  for (const filter of [
    '{ key: "conf", label: FILTER_CONFIRMED, swatch: "sem-conf", kinds: ["booking", "consultation"], }',
    '{ key: "hold", label: FILTER_HELD, swatch: "sem-hold", kinds: ["hold", "time_change"], }',
    '{ key: "done", label: FILTER_COMPLETED, swatch: "sem-done", kinds: ["completed"], }',
    '{ key: "cxl", label: FILTER_CANCELLED_MOVED, swatch: "sem-cxl", kinds: ["cancelled", "moved"], }',
    '{ key: "off", label: FILTER_TIME_OFF, swatch: "sem-off", kinds: ["blackout"], }',
  ]) {
    assert.ok(week.includes(filter), filter);
  }
  // hiddenOf, run as written.
  const source = read("app/attorney/schedule/week/page.tsx");
  const fn = source.slice(
    source.indexOf("function hiddenOf("),
    source.indexOf("// Whether a kind of time is shown"),
  );
  const js = ts.transpileModule(
    `const FILTERS = [{key:"conf"},{key:"hold"},{key:"done"},{key:"cxl"},{key:"off"}]; const FILTER_KEYS = FILTERS.map((f) => f.key); ${fn.replace(": readonly FilterKey[]", "")} export { hiddenOf };`,
    {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
  const dir = mkdtempSync(join(tmpdir(), "tc21-"));
  try {
    const file = join(dir, "hidden.mjs");
    writeFileSync(file, js);
    return import(pathToFileURL(file).href)
      .then(({ hiddenOf }) => {
        assert.deepEqual(hiddenOf("cxl"), ["cxl"]);
        assert.deepEqual(hiddenOf("off,conf"), ["conf", "off"]);
        for (const bad of [
          "",
          "cxl,cxl",
          "cxl,nope",
          ["cxl"],
          undefined,
          "x".repeat(65),
        ]) {
          assert.deepEqual(hiddenOf(bad), [], String(bad));
        }
      })
      .finally(() => rmSync(dir, { recursive: true, force: true }));
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
});

test("TC-22. a time-change week link keeps the toggles, and every calendar link is built with them", () => {
  const week = flat(read("app/attorney/schedule/week/page.tsx"));
  assert.ok(
    week.includes('hidden.length === 0 ? null : `hide=${hidden.join(",")}`,'),
  );
  for (const link of [
    "calendarHref(mode, next, hidden)",
    "calendarHref(mode, null, hidden)",
    'calendarHref("day", day.date, hidden)',
    'calendarHref("day", plan.date, hidden)',
    "calendarHref( option, anchor === view.today ? null : shownDate, hidden, )",
  ]) {
    assert.ok(week.includes(link), link);
  }
  assert.equal(week.match(/calendarHref\(/g).length, 7);
  assert.ok(
    week.includes(
      '<nav className="row l-g8 aw-calfilters" aria-label={SHOW_ON_CALENDAR}>',
    ),
  );
  assert.ok(
    week.includes(
      '(mode === "month" ? FILTERS.filter( (filter) => filter.key !== "done" && filter.key !== "cxl", ) : FILTERS ).map((filter) => {',
    ),
  );
});

test('TC-23. the earnings ledger row of a cancelled Consultation (ATT:1511, 1827; AC-3): "Per cancellation policy" and "Cancelled — any fee outcome follows cancellation policy." with the payment-review note (no internal open-item marker), beside the ledger\'s own figures (nothing decided)', () => {
  const page = flat(read("app/attorney/earnings/page.tsx"));
  assert.ok(
    page.includes(
      '{line.consultationState === "cancelled" ? ( <span className="xs subtle aw-lnote"> <span className="tag">{EARNINGS_CANCELLED}</span>{" "} {`${LEDGER_CANCELLED} `} {CANCELLED_PAYMENT_REVIEW_NOTE} </span> ) : null}',
    ),
  );
  // L9: the internal marker never reaches an attorney screen; the cancelled
  // note on the Consultation detail carries the same payment-review line.
  for (const file of [
    "app/attorney/earnings/page.tsx",
    "app/attorney/consultations/[consultation]/page.tsx",
    "src/presentation/time-change-labels.ts",
  ]) {
    const source = read(file);
    assert.doesNotMatch(
      source,
      /OPEN_ITEM_PLACEHOLDER|\(open item #20\)/,
      file,
    );
  }
  assert.ok(
    flat(read("app/attorney/consultations/[consultation]/page.tsx")).includes(
      '{cancelled ? ( <p className="xs subtle"> {`${LEDGER_CANCELLED} `} {CANCELLED_PAYMENT_REVIEW_NOTE} </p> ) : null}',
    ),
  );
  // AC-3: the note decides nothing (no amount, refund or fee).
  assert.doesNotMatch(
    labels.CANCELLED_PAYMENT_REVIEW_NOTE,
    /\$|\d|refund|fee|charge/i,
  );
  assert.match(
    read("app/styles/product-attorney.css"),
    /\.aw \.aw-ledger \.aw-lnote \{\n {2}grid-column: 1 \/ -1;\n\}/,
  );
});
