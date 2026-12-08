// DEV-001 release 6 staging fixes, phase P2: the consultation timing's pure
// application and presentation layers (P2 spec section 6.2).
//
// The one deadline window (joinWindowOf, the reference's joinWin), the room
// stage (roomStageOf, the reference's rv), the deadline panel's exact words
// (deadlinePanelOf, the reference's jwFor) in named zones with their
// abbreviations, the End facts, every command outcome's message, the five
// policy values and their rules, and the pages' reference and legacy
// branches. Every instant is fixed: nothing here reads the wall clock.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  TIMING_COLUMNS,
  TIMING_COMMAND_OUTCOMES,
  endFactsOf,
  joinWindowOf,
  minutesLeft,
  readTimingView,
  roomStageOf,
  settleTiming,
  timingArgumentsOf,
} from "../src/application/consultation-timing.ts";
import {
  CLIENT_PARTY_COLUMNS,
  resolveClientConsultationParties,
} from "../src/application/consultation-outcomes.ts";
import { DEVELOPMENT_TEST_DEFINITIONS } from "../src/application/development-test-configuration.ts";
import {
  CONSULTATION_TIMING_KEYS,
  parameterProblems,
  parametersApprovable,
} from "../src/application/policy-parameter-schemas.ts";
import {
  consultationOfLink,
  notificationLabelFor,
} from "../src/presentation/communication-labels.ts";
import {
  JOIN_WARNING_30,
  JOIN_WARNING_60,
  deadlinePanelOf,
  joinWarning,
  richText,
  roomCopyOf,
  timingMessage,
  timingStatusOf,
  zoneTimeFormat,
} from "../src/presentation/consultation-timing-labels.ts";

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const MIN = 60_000;
const SEC = 1000;
// 10:00 AM MST in Denver (winter), 10:00 AM MST in Phoenix.
const WINTER = Date.parse("2027-01-12T17:00:00.000Z");
// 10:00 AM MDT in Denver (summer), 9:00 AM MST in Phoenix.
const SUMMER = Date.parse("2027-07-13T16:00:00.000Z");
const DENVER = zoneTimeFormat("America/Denver");
const PHOENIX = zoneTimeFormat("America/Phoenix");
const NAMES_CLIENT = Object.freeze({ attorney: "Jane Doe", client: null });
const NAMES_ATTORNEY = Object.freeze({ attorney: null, client: null });
const ID = "0b6e2d1c-0000-4000-8000-0000000000c1";
const PROPOSAL = "0b6e2d1c-0000-4000-8000-0000000000d1";

// Normalises the narrow no-break space some ICU versions put before AM/PM.
const plain = (text) => text.replace(/[  ]/g, " ");
const text = (rich, format = DENVER) => plain(richText(rich, format));

// One timing view row as the database answers it (every column; instants as
// timestamps), read back through the strict reader.
function view(fields) {
  const row = Object.fromEntries(TIMING_COLUMNS.map((c) => [c, null]));
  Object.assign(row, {
    consultation_id: ID,
    model: "reference_v1",
    request_path: "scheduled",
    server_now: new Date(WINTER).toISOString(),
    state: "ready",
    duration_minutes: 30,
    viewer_role: "client",
  });
  for (const [key, value] of Object.entries(fields)) {
    row[key] =
      typeof value === "number" && key.endsWith("_at")
        ? new Date(value).toISOString()
        : value;
  }
  const parsed = readTimingView(row);
  assert.ok(parsed !== null, JSON.stringify(fields));
  return parsed;
}

// The scheduled path: S = WINTER, L = 30, joining opens 10 minutes before,
// automatic start 10 minutes, report from 5, the next commitment leaves a
// full start possible until S + 40 (R), the first-join cut-off 15 minutes
// and the absence recorded at 10 minutes after the paid start.
const S = WINTER;
const scheduled = (fields = {}) =>
  view({
    scheduled_start_at: S,
    opens_at: S - 10 * MIN,
    latest_full_start_at: S + 40 * MIN,
    auto_start_until_at: S + 10 * MIN,
    report_from_at: S + 5 * MIN,
    review_at: S + 40 * MIN,
    client_presence: "confirmed",
    attorney_presence: "absent",
    attorney_ever_present: false,
    ...fields,
  });

// Talk Now: J0 = WINTER, G = J0 + 2 min, AD = J0 + 10 min.
const J0 = WINTER;
const instant = (fields = {}) =>
  view({
    request_path: "instant",
    joinable_at: J0,
    opens_at: J0,
    grace_end_at: J0 + 2 * MIN,
    arrival_deadline_at: J0 + 10 * MIN,
    client_presence: "absent",
    attorney_presence: "absent",
    attorney_ever_present: false,
    ...fields,
  });

test("T-1. the timing view is read strictly: every column, known values only, instants as milliseconds; anything else is unreadable", () => {
  const v = scheduled();
  assert.equal(v.scheduled_start_at, S);
  assert.equal(v.model, "reference_v1");
  assert.equal(TIMING_COLUMNS.length, 52);
  const row = Object.fromEntries(TIMING_COLUMNS.map((c) => [c, null]));
  Object.assign(row, {
    consultation_id: ID,
    model: "reference_v1",
    request_path: "scheduled",
    server_now: new Date(S).toISOString(),
    viewer_role: "client",
  });
  assert.ok(readTimingView(row) !== null);
  assert.equal(readTimingView({ ...row, extra: 1 }), null);
  const missing = { ...row };
  delete missing.review_at;
  assert.equal(readTimingView(missing), null);
  assert.equal(readTimingView({ ...row, model: "reference_v2" }), null);
  assert.equal(readTimingView({ ...row, viewer_role: "staff" }), null);
  assert.equal(readTimingView({ ...row, review_at: "tomorrow" }), null);
  assert.equal(readTimingView({ ...row, reason_code: "bored" }), null);
  assert.equal(readTimingView({ ...row, used_seconds: -1 }), null);
  assert.equal(readTimingView({ ...row, consultation_id: "x" }), null);
});

test("T-2. scheduled path (CR-02/CR-03 S-00 to S-08): not open, waiting before S, the attorney late until the automatic start, a full start until R, the attorney's start offer, the client late after the paid start and the cut-off", () => {
  // S-00: before joining opens.
  let v = scheduled({ client_presence: "absent" });
  assert.equal(joinWindowOf(v, S - 15 * MIN), null);
  assert.equal(roomStageOf(v, S - 15 * MIN).phase, "not_open");
  // S-01: joined before S: waiting, no deadline yet.
  v = scheduled();
  assert.equal(joinWindowOf(v, S - 5 * MIN), null);
  assert.equal(roomStageOf(v, S - 5 * MIN).phase, "waiting");
  // S-02: the room open, not joined: the check stage, joinable.
  v = scheduled({ client_presence: "absent" });
  const check = roomStageOf(v, S - 5 * MIN);
  assert.equal(check.phase, "check");
  assert.equal(check.joinable, true);
  // S-03: after S, the attorney absent: att_late until min(S+AUTO, R).
  v = scheduled();
  let w = joinWindowOf(v, S + 3 * MIN);
  assert.equal(w.kind, "att_late");
  assert.equal(w.scheduled, true);
  assert.equal(w.from, S);
  assert.equal(w.until, S + 10 * MIN);
  assert.equal(w.caseAt, S + 40 * MIN);
  assert.equal(w.reportAt, S + 5 * MIN);
  // S-04: R before S + AUTO: the window ends at R; the case at S + AUTO.
  const early = scheduled({
    latest_full_start_at: S + 6 * MIN,
    auto_start_until_at: S + 6 * MIN,
    review_at: S + 10 * MIN,
  });
  w = joinWindowOf(early, S + 3 * MIN);
  assert.equal(w.kind, "att_late");
  assert.equal(w.until, S + 6 * MIN);
  assert.equal(w.caseAt, S + 10 * MIN);
  // S-05: after S + AUTO, the attorney absent: a full start until R.
  w = joinWindowOf(v, S + 12 * MIN);
  assert.equal(w.kind, "att_late_full");
  assert.equal(w.from, S + 10 * MIN);
  assert.equal(w.until, S + 40 * MIN);
  // S-06: the attorney here after S + AUTO: the client's start offer.
  const here = scheduled({
    attorney_presence: "confirmed",
    attorney_ever_present: true,
    attorney_arrived_at: S + 11 * MIN,
  });
  w = joinWindowOf(here, S + 12 * MIN);
  assert.equal(w.kind, "start_now");
  assert.equal(w.until, S + 40 * MIN);
  // The attorney present before S + AUTO: no window (the automatic start).
  assert.equal(joinWindowOf(here, S + 5 * MIN), null);
  // S-07: live, the client not joined: client_late until the cut-off.
  const P = S + 2 * MIN;
  const live = scheduled({
    state: "live",
    client_presence: "absent",
    attorney_presence: "confirmed",
    attorney_ever_present: true,
    paid_start_at: P,
    start_kind: "auto_late",
    fixed_end_at: P + 30 * MIN,
    first_join_cutoff_at: P + 15 * MIN,
    client_absence_recorded_at: P + 10 * MIN,
  });
  w = joinWindowOf(live, S + 13 * MIN);
  assert.equal(w.kind, "client_late");
  assert.equal(w.from, P);
  assert.equal(w.until, P + 15 * MIN);
  assert.equal(w.recAt, P + 10 * MIN);
  assert.equal(roomStageOf(live, S + 13 * MIN).phase, "check");
  // S-08: past the cut-off: no window; the client's stage is the cut-off,
  // the attorney's is not.
  assert.equal(joinWindowOf(live, P + 15 * MIN), null);
  assert.equal(roomStageOf(live, P + 15 * MIN).phase, "cutoff");
  const attorneyLive = scheduled({
    ...{
      state: "live",
      client_presence: "absent",
      attorney_presence: "confirmed",
      attorney_ever_present: true,
      paid_start_at: P,
      fixed_end_at: P + 30 * MIN,
      first_join_cutoff_at: P + 15 * MIN,
    },
    viewer_role: "attorney",
  });
  const stage = roomStageOf(attorneyLive, P + 16 * MIN);
  assert.equal(stage.phase, "live");
  assert.equal(stage.canEnd, true);
  // The opportunity ended: recovery for the client, released for the
  // attorney.
  const ended = scheduled({
    opportunity_ended_at: S + 40 * MIN,
    opportunity_end_reason: "no_full_fit",
    flagged_for_review: true,
  });
  assert.equal(roomStageOf(ended, S + 41 * MIN).phase, "recovery");
  assert.equal(
    roomStageOf({ ...ended, viewer_role: "attorney" }, S + 41 * MIN).phase,
    "released",
  );
  assert.equal(joinWindowOf(ended, S + 41 * MIN), null);
});

test("T-3. Talk Now (TN-S1, CR-04 L-01 to L-10): confirming, the attorney's joining window to G, late until AD, the client's grace and second opportunity (short below 2 minutes), the client late after the start with the cut-off, and can't go ahead", () => {
  // L-01: before J0.
  let v = instant({ joinable_at: null, opens_at: null });
  assert.equal(joinWindowOf(v, J0 - MIN).kind, "confirming");
  // L-02: J0 to G: join, until G, late arrival until AD.
  v = instant();
  let w = joinWindowOf(v, J0 + MIN);
  assert.equal(w.kind, "join");
  assert.equal(w.from, J0);
  assert.equal(w.until, J0 + 2 * MIN);
  assert.equal(w.lateUntil, J0 + 10 * MIN);
  // L-03: G to AD without readiness: att_late until AD.
  w = joinWindowOf(v, J0 + 5 * MIN);
  assert.equal(w.kind, "att_late");
  assert.equal(w.scheduled, false);
  assert.equal(w.from, J0 + 2 * MIN);
  assert.equal(w.until, J0 + 10 * MIN);
  // L-04: readiness before G, the client absent: the grace wait to G.
  const R1 = J0 + MIN;
  v = instant({
    attorney_presence: "confirmed",
    attorney_ever_present: true,
    readiness_at: R1,
    wait_kind: "grace",
    wait_until_at: J0 + 2 * MIN,
  });
  w = joinWindowOf(v, R1 + 10 * SEC);
  assert.equal(w.kind, "client_join");
  assert.equal(w.second, false);
  assert.equal(w.from, J0);
  assert.equal(w.until, J0 + 2 * MIN);
  assert.equal(w.joinBy, R1 + 10 * MIN);
  // L-05: readiness after G: the second opportunity of 2 minutes (not short).
  const R2 = J0 + 3 * MIN;
  v = instant({
    attorney_presence: "confirmed",
    attorney_ever_present: true,
    readiness_at: R2,
    wait_kind: "second",
    wait_until_at: R2 + 2 * MIN,
    second_opportunity_end_at: R2 + 2 * MIN,
  });
  w = joinWindowOf(v, R2 + 10 * SEC);
  assert.equal(w.kind, "client_join");
  assert.equal(w.second, true);
  assert.equal(w.short, false);
  assert.equal(w.from, R2);
  // L-06: the second opportunity bounded by ready_by: shorter than 2 min.
  const shortView = instant({
    attorney_presence: "confirmed",
    attorney_ever_present: true,
    readiness_at: R2,
    ready_by_at: R2 + 70 * SEC,
    wait_kind: "second",
    wait_until_at: R2 + 70 * SEC,
    second_opportunity_end_at: R2 + 70 * SEC,
  });
  assert.equal(joinWindowOf(shortView, R2 + 10 * SEC).short, true);
  // L-07: live, the client not joined: client_late until readiness + 10 min.
  const live = instant({
    state: "live",
    attorney_presence: "confirmed",
    attorney_ever_present: true,
    readiness_at: R2,
    paid_start_at: R2 + 2 * MIN,
    start_kind: "talk_now_wait_end",
    fixed_end_at: R2 + 32 * MIN,
    first_join_cutoff_at: R2 + 10 * MIN,
  });
  w = joinWindowOf(live, R2 + 4 * MIN);
  assert.equal(w.kind, "client_late");
  assert.equal(w.until, R2 + 10 * MIN);
  // L-08: the client joined: no window; live.
  const joined = instant({
    state: "live",
    attorney_presence: "confirmed",
    client_presence: "confirmed",
    attorney_ever_present: true,
    readiness_at: R2,
    paid_start_at: R2,
    fixed_end_at: R2 + 30 * MIN,
    first_join_cutoff_at: R2 + 10 * MIN,
    client_first_joined_at: R2,
  });
  assert.equal(joinWindowOf(joined, R2 + MIN), null);
  assert.equal(roomStageOf(joined, R2 + MIN).phase, "live");
  // L-09: away after joining: the away stage with Rejoin.
  const away = instant({
    state: "live",
    attorney_presence: "confirmed",
    client_presence: "absent",
    attorney_ever_present: true,
    readiness_at: R2,
    paid_start_at: R2,
    fixed_end_at: R2 + 30 * MIN,
    first_join_cutoff_at: R2 + 10 * MIN,
    client_first_joined_at: R2,
  });
  assert.equal(roomStageOf(away, R2 + 5 * MIN).phase, "away");
  // L-10: AD passed without readiness: can't go ahead, for both.
  const cant = instant({
    opportunity_ended_at: J0 + 10 * MIN,
    opportunity_end_reason: "arrival_deadline",
    flagged_for_review: true,
  });
  assert.equal(joinWindowOf(cant, J0 + 11 * MIN), null);
  assert.equal(roomStageOf(cant, J0 + 11 * MIN).phase, "cant");
  assert.equal(
    roomStageOf({ ...cant, viewer_role: "attorney" }, J0 + 11 * MIN).phase,
    "cant",
  );
});

test("T-4. one deadline per window: at four instants inside each window, for both roles, the window and the panel name the same single deadline, and a refresh with the same facts never restarts it", () => {
  const cases = [
    [scheduled(), S + 30 * SEC, S + 9 * MIN],
    [scheduled(), S + 10 * MIN, S + 39 * MIN],
    [instant(), J0, J0 + 110 * SEC],
    [instant(), J0 + 2 * MIN, J0 + 9 * MIN],
  ];
  for (const [base, from, to] of cases) {
    for (const role of ["client", "attorney"]) {
      const v = { ...base, viewer_role: role };
      const names = role === "client" ? NAMES_CLIENT : NAMES_ATTORNEY;
      const instants = [0, 1, 2, 3].map((i) => from + ((to - from) * i) / 3);
      const untils = new Set();
      for (const now of instants) {
        const w = joinWindowOf(v, now);
        assert.ok(w !== null, `${role} ${now}`);
        const panel = deadlinePanelOf(w, v, now, names);
        assert.equal(panel.until, w.until);
        untils.add(w.until);
        // A refresh 7 seconds later with the same facts: the same deadline
        // (the countdown only moves; nothing restarts).
        const again = joinWindowOf(v, now + 7 * SEC);
        if (again !== null && again.kind === w.kind) {
          assert.equal(again.until, w.until);
        }
      }
      assert.equal(untils.size, 1, `${role} ${from}`);
    }
  }
  // The countdown is the time left to that one deadline.
  const v = scheduled();
  const panel = deadlinePanelOf(
    joinWindowOf(v, S + 3 * MIN),
    v,
    S + 3 * MIN,
    NAMES_CLIENT,
  );
  assert.equal(panel.left, 7 * 60);
});

test("T-5. the deadline panel's exact words (section 4.3), scheduled path, both roles, in Denver winter (MST)", () => {
  const v = scheduled();
  const now = S + 3 * MIN;
  const w = joinWindowOf(v, now);
  const client = deadlinePanelOf(w, v, now, NAMES_CLIENT);
  assert.equal(text(client.title), "Jane Doe is running late");
  assert.equal(client.countdownLabel, "Time remaining to join");
  assert.equal(
    text(client.sub),
    "If Jane Doe joins by 10:10 AM MST, your full 30 minutes start automatically. You can continue waiting or view your available options.",
  );
  assert.equal(
    text(client.flag),
    "If the consultation hasn’t started by 10:40 AM MST, Rosuno will flag it for review automatically.",
  );
  assert.deepEqual(
    client.acts.map((a) => a.label),
    ["Keep waiting", "View options"],
  );
  assert.deepEqual(
    client.opts.map((o) => [text(o.h), text(o.d)]),
    [
      [
        "Keep waiting",
        "If Jane Doe joins by 10:10 AM MST, your full 30 minutes start automatically.",
      ],
      [
        "If Jane Doe joins later",
        "You choose whether to start your full 30 minutes, until 10:40 AM MST.",
      ],
      [
        "If the consultation hasn’t started by 10:40 AM MST",
        "Rosuno flags it for review automatically and shows your options: pick a new time, find another attorney or request a refund review.",
      ],
    ],
  );
  const attorneyView = { ...v, viewer_role: "attorney" };
  const attorney = deadlinePanelOf(w, attorneyView, now, NAMES_ATTORNEY);
  assert.equal(text(attorney.title), "Your client is waiting");
  assert.equal(attorney.countdownLabel, "Time remaining");
  assert.equal(
    text(attorney.sub),
    "Please join before 10:10 AM MST to start the full 30 minutes automatically.",
  );
  assert.equal(
    text(attorney.flag),
    "After that, the client decides whether to start late. If the consultation hasn’t started by 10:40 AM MST, Rosuno will flag it for review automatically.",
  );
  // The client not connected: the attorney is told they are late.
  const alone = { ...attorneyView, client_presence: "absent" };
  assert.equal(
    text(deadlinePanelOf(w, alone, now, NAMES_ATTORNEY).title),
    "You’re running late",
  );
  // att_late_full.
  const full = deadlinePanelOf(
    joinWindowOf(v, S + 12 * MIN),
    v,
    S + 12 * MIN,
    NAMES_CLIENT,
  );
  assert.equal(text(full.title), "Jane Doe hasn’t joined");
  assert.equal(full.countdownLabel, "Time remaining for a full start");
  assert.equal(
    text(full.sub),
    "You don’t need to keep waiting. A full start is still possible until 10:40 AM MST.",
  );
  assert.deepEqual(
    full.optActs.map((a) => a.label),
    ["Stop waiting and see options"],
  );
  // start_now: the client's offer, with the full end.
  const here = scheduled({
    attorney_presence: "confirmed",
    attorney_ever_present: true,
    attorney_arrived_at: S + 11 * MIN,
  });
  const offer = deadlinePanelOf(
    joinWindowOf(here, S + 12 * MIN),
    here,
    S + 12 * MIN,
    NAMES_CLIENT,
  );
  assert.equal(text(offer.title), "Jane Doe has joined, 11 min late");
  assert.equal(offer.countdownLabel, "Time remaining to start");
  assert.equal(
    text(offer.sub),
    "Start your full 30 minutes now (ends 10:42 AM MST)?",
  );
  const waiting = deadlinePanelOf(
    joinWindowOf(here, S + 12 * MIN),
    { ...here, viewer_role: "attorney" },
    S + 12 * MIN,
    NAMES_ATTORNEY,
  );
  assert.equal(text(waiting.title), "Waiting for the client");
  assert.equal(text(waiting.sub), "The client can choose to start now.");
  // client_late, both roles; the attorney's line after the recorded absence.
  const P = S + 2 * MIN;
  const live = scheduled({
    state: "live",
    client_presence: "absent",
    attorney_presence: "confirmed",
    attorney_ever_present: true,
    paid_start_at: P,
    fixed_end_at: P + 30 * MIN,
    first_join_cutoff_at: P + 15 * MIN,
    client_absence_recorded_at: P + 10 * MIN,
  });
  const late = deadlinePanelOf(
    joinWindowOf(live, S + 13 * MIN),
    live,
    S + 13 * MIN,
    NAMES_CLIENT,
  );
  assert.equal(text(late.title), "Your consultation has started");
  assert.equal(
    text(late.sub),
    "Your consultation started at 10:02 AM MST. Join now — your time is running. 19 minutes of your consultation left.",
  );
  assert.equal(
    text(late.flag),
    "If you don’t join by 10:17 AM MST, you won’t be able to join and Rosuno will flag this consultation for review.",
  );
  const liveAttorney = { ...live, viewer_role: "attorney" };
  const before = deadlinePanelOf(
    joinWindowOf(liveAttorney, S + 5 * MIN),
    liveAttorney,
    S + 5 * MIN,
    NAMES_ATTORNEY,
  );
  assert.equal(text(before.title), "The client hasn’t joined yet");
  assert.equal(text(before.sub), "Please stay until 10:17 AM MST.");
  const recorded = deadlinePanelOf(
    joinWindowOf(liveAttorney, S + 13 * MIN),
    liveAttorney,
    S + 13 * MIN,
    NAMES_ATTORNEY,
  );
  assert.equal(
    text(recorded.sub),
    "The client hasn’t joined — recorded. Please stay until 10:17 AM MST.",
  );
  assert.equal(
    text(recorded.flag),
    "If the client doesn’t join by 10:17 AM MST, Rosuno will flag this consultation for review automatically and you won’t need to stay.",
  );
});

test("T-6. the deadline panel's exact words, Talk Now, both roles, in Denver summer (MDT) and Phoenix (MST, no daylight saving)", () => {
  const J = SUMMER;
  const v = instant({
    joinable_at: J,
    opens_at: J,
    grace_end_at: J + 2 * MIN,
    arrival_deadline_at: J + 10 * MIN,
    server_now: new Date(J).toISOString(),
  });
  const join = deadlinePanelOf(
    joinWindowOf(v, J + MIN),
    v,
    J + MIN,
    NAMES_CLIENT,
  );
  assert.equal(text(join.title), "Join your consultation");
  assert.equal(join.countdownLabel, "Time remaining to join");
  assert.equal(
    text(join.sub),
    "Join by 10:02 AM MDT so your consultation can begin as soon as both participants are ready.",
  );
  assert.equal(
    text(join.sub, PHOENIX),
    "Join by 9:02 AM MST so your consultation can begin as soon as both participants are ready.",
  );
  const ready = { ...v, client_presence: "confirmed" };
  const waitingFor = deadlinePanelOf(
    joinWindowOf(ready, J + MIN),
    ready,
    J + MIN,
    NAMES_CLIENT,
  );
  assert.equal(text(waitingFor.title), "You’re ready. Waiting for Jane Doe.");
  assert.equal(waitingFor.countdownLabel, "Joining window");
  assert.equal(
    text(waitingFor.sub),
    "Your 30 minutes start when Jane Doe joins.",
  );
  assert.equal(
    text(waitingFor.flag),
    "Jane Doe can still join after that, until 10:10 AM MDT.",
  );
  const attorneyJoin = deadlinePanelOf(
    joinWindowOf(v, J + MIN),
    { ...v, viewer_role: "attorney" },
    J + MIN,
    NAMES_ATTORNEY,
  );
  assert.equal(text(attorneyJoin.title), "Join your consultation");
  assert.equal(
    text(attorneyJoin.sub),
    "Please join before 10:02 AM MDT to start your consultation.",
  );
  assert.equal(
    text(attorneyJoin.flag, PHOENIX),
    "Late arrival is possible until 9:10 AM MST. After that, this consultation can’t go ahead and Rosuno flags it for review automatically.",
  );
  const late = deadlinePanelOf(
    joinWindowOf(v, J + 5 * MIN),
    v,
    J + 5 * MIN,
    NAMES_CLIENT,
  );
  assert.equal(text(late.title), "Jane Doe is running late");
  assert.equal(
    text(late.sub),
    "You can continue waiting until 10:10 AM MDT or view your available options.",
  );
  assert.equal(
    text(late.flag),
    "If Jane Doe doesn’t join by 10:10 AM MDT, this consultation won’t go ahead and Rosuno will flag it for review automatically.",
  );
  assert.deepEqual(
    late.opts.map((o) => text(o.h)),
    ["Keep waiting", "Leave and come back", "If Jane Doe doesn’t join in time"],
  );
  const lateAttorney = deadlinePanelOf(
    joinWindowOf(v, J + 5 * MIN),
    { ...v, viewer_role: "attorney" },
    J + 5 * MIN,
    NAMES_ATTORNEY,
  );
  assert.equal(text(lateAttorney.title), "You’re running late");
  assert.equal(
    text(lateAttorney.flag),
    "If you don’t join by 10:10 AM MDT, this consultation won’t go ahead and Rosuno will flag it for review automatically.",
  );
  // The second opportunity: normal, then shorter.
  const R = J + 3 * MIN;
  const second = instant({
    joinable_at: J,
    opens_at: J,
    grace_end_at: J + 2 * MIN,
    arrival_deadline_at: J + 10 * MIN,
    attorney_presence: "confirmed",
    attorney_ever_present: true,
    readiness_at: R,
    wait_kind: "second",
    wait_until_at: R + 70 * SEC,
    second_opportunity_end_at: R + 70 * SEC,
    ready_by_at: R + 70 * SEC,
  });
  const clientSecond = deadlinePanelOf(
    joinWindowOf(second, R),
    second,
    R,
    NAMES_CLIENT,
  );
  assert.equal(text(clientSecond.title), "Jane Doe has joined");
  assert.equal(
    text(clientSecond.sub),
    "Join by 10:04 AM MDT so your consultation can begin as soon as both participants are ready. The time is shorter so your consultation can still finish on time.",
  );
  assert.equal(
    text(clientSecond.flag),
    "At 10:04 AM MDT your 30 minutes start, even if you haven’t joined. You can still join until 10:13 AM MDT.",
  );
  const attorneySecond = deadlinePanelOf(
    joinWindowOf(second, R),
    { ...second, viewer_role: "attorney" },
    R,
    NAMES_ATTORNEY,
  );
  assert.equal(
    text(attorneySecond.title),
    "You’re ready. Waiting for the client.",
  );
  assert.equal(
    text(attorneySecond.sub),
    "Shorter than usual so the full 30 minutes still fit before your next commitment.",
  );
  assert.equal(
    text(attorneySecond.flag),
    "If the client hasn’t joined by then, your 30 minutes start at 10:04 AM MDT and the client can still join until 10:13 AM MDT.",
  );
  // The confirming lines.
  const confirming = instant({ joinable_at: null, opens_at: null });
  const c = deadlinePanelOf(
    joinWindowOf(confirming, J0),
    confirming,
    J0,
    NAMES_CLIENT,
  );
  assert.equal(text(c.t), "Accepted — confirming your consultation…");
  const a = deadlinePanelOf(
    joinWindowOf(confirming, J0),
    { ...confirming, viewer_role: "attorney" },
    J0,
    NAMES_ATTORNEY,
  );
  assert.equal(text(a.t), "Accepted — confirming the client’s payment");
  assert.equal(
    text(a.s),
    "Your 2-minute joining window starts as soon as the room is ready.",
  );
});

test("T-7. the join warnings appear only when the window began above 60 or 30 seconds", () => {
  assert.equal(joinWarning(50, 120), JOIN_WARNING_60);
  assert.equal(joinWarning(25, 120), JOIN_WARNING_30);
  assert.equal(joinWarning(61, 120), "");
  assert.equal(joinWarning(50, 55), "");
  assert.equal(joinWarning(25, 55), JOIN_WARNING_30);
  assert.equal(joinWarning(25, 30), "");
  assert.equal(joinWarning(null, 120), "");
  assert.equal(JOIN_WARNING_60, "1 minute left to join.");
  assert.equal(JOIN_WARNING_30, "30 seconds left to join — join now.");
  // In the panel: the Talk Now joining window (2 minutes) warns; a 50-second
  // second opportunity warns only at 30 seconds.
  const v = instant();
  assert.equal(
    deadlinePanelOf(
      joinWindowOf(v, J0 + 70 * SEC),
      v,
      J0 + 70 * SEC,
      NAMES_CLIENT,
    ).warn,
    JOIN_WARNING_60,
  );
  assert.equal(
    deadlinePanelOf(
      joinWindowOf(v, J0 + 30 * SEC),
      v,
      J0 + 30 * SEC,
      NAMES_CLIENT,
    ).warn,
    "",
  );
  const R = J0 + 3 * MIN;
  const short = instant({
    attorney_presence: "confirmed",
    attorney_ever_present: true,
    readiness_at: R,
    wait_kind: "second",
    wait_until_at: R + 50 * SEC,
    second_opportunity_end_at: R + 50 * SEC,
    ready_by_at: R + 50 * SEC,
  });
  assert.equal(
    deadlinePanelOf(
      joinWindowOf(short, R + 5 * SEC),
      short,
      R + 5 * SEC,
      NAMES_CLIENT,
    ).warn,
    "",
  );
  assert.equal(
    deadlinePanelOf(
      joinWindowOf(short, R + 25 * SEC),
      short,
      R + 25 * SEC,
      NAMES_CLIENT,
    ).warn,
    JOIN_WARNING_30,
  );
});

test("T-8. the End facts: Time remaining only for an early end, the reason only for the attorney (their own), Scheduled end for a fixed end", () => {
  const P = S;
  const ended = (fields) =>
    scheduled({
      state: "completed",
      attorney_presence: "absent",
      client_presence: "absent",
      attorney_ever_present: true,
      paid_start_at: P,
      fixed_end_at: P + 30 * MIN,
      first_join_cutoff_at: P + 15 * MIN,
      client_first_joined_at: P,
      ...fields,
    });
  const early = ended({
    ended_at: P + 20 * MIN,
    ended_by: "attorney",
    end_mode: "unilateral",
    used_seconds: 1200,
    remaining_seconds: 600,
    reason_code: "answered",
  });
  const context = (names) => ({ names, modality: "video", paymentState: null });
  const facts = (v, names) =>
    Object.fromEntries(
      roomCopyOf(v, P + 40 * MIN, context(names)).endFacts.map((f) => [
        f.term,
        text(f.value),
      ]),
    );
  const attorney = roomCopyOf(
    { ...early, viewer_role: "attorney" },
    P + 40 * MIN,
    context(NAMES_ATTORNEY),
  );
  assert.equal(attorney.phase, "ended");
  assert.equal(attorney.endChip, "Ended early");
  assert.equal(
    text(attorney.endedLine),
    "You ended the consultation at 10:20 AM MST.",
  );
  assert.deepEqual(
    facts({ ...early, viewer_role: "attorney" }, NAMES_ATTORNEY),
    {
      Type: "Video",
      Booked: "30 min",
      Started: "10:00 AM MST",
      "Time remaining": "10 minutes",
      "Ended by": "You",
      Reason: "Client’s questions answered",
    },
  );
  assert.equal(
    attorney.endNote,
    "Who ended it, the reason, the time used and the time remaining are kept with this consultation for Rosuno staff.",
  );
  const client = roomCopyOf(early, P + 40 * MIN, context(NAMES_CLIENT));
  assert.equal(
    text(client.endedLine),
    "Consultation ended at 10:20 AM MST · 20 of 30 minutes used.",
  );
  assert.deepEqual(facts(early, NAMES_CLIENT), {
    Type: "Video",
    Booked: "30 min",
    Started: "10:00 AM MST",
    "Time remaining": "10 minutes",
    "Ended by": "Jane Doe",
  });
  assert.equal(client.endNote, "");
  // A fixed end: no Time remaining, Scheduled end, Completed on time.
  const fixed = ended({
    ended_at: P + 30 * MIN,
    ended_by: "system",
    end_mode: "fixed_end",
    used_seconds: 1800,
    remaining_seconds: 0,
  });
  const fixedCopy = roomCopyOf(fixed, P + 40 * MIN, context(NAMES_CLIENT));
  assert.equal(fixedCopy.endChip, "Completed on time");
  assert.deepEqual(facts(fixed, NAMES_CLIENT), {
    Type: "Video",
    Booked: "30 min",
    Started: "10:00 AM MST",
    "Ended by": "Scheduled end",
  });
  assert.equal(endFactsOf(fixed, P + 40 * MIN).remainingMinutes, null);
  // The client's End seen by the attorney; an agreed end seen by both.
  const byClient = ended({
    ended_at: P + 22 * MIN,
    ended_by: "client",
    end_mode: "unilateral",
    used_seconds: 1320,
    remaining_seconds: 480,
    viewer_role: "attorney",
  });
  assert.equal(
    text(roomCopyOf(byClient, P + 40 * MIN, context(NAMES_ATTORNEY)).endedLine),
    "Ended by the client at 10:22 AM MST.",
  );
  assert.equal(facts(byClient, NAMES_ATTORNEY).Reason, undefined);
  const agreed = ended({
    ended_at: P + 25 * MIN,
    ended_by: "both",
    end_mode: "agreed",
    used_seconds: 1500,
    remaining_seconds: 300,
  });
  assert.equal(facts(agreed, NAMES_CLIENT)["Ended by"], "You and Jane Doe");
  assert.equal(minutesLeft(P + 30 * MIN, P + 20 * MIN + 1), 10);
  assert.equal(minutesLeft(P, P + MIN), 0);
});

test("T-9. every command outcome maps to its own message; an unknown outcome is unconfirmed; a rejection is unavailable; denied and invalid are refusals", () => {
  const unconfirmed = timingMessage({ status: "unconfirmed" });
  assert.equal(unconfirmed.title, "We couldn’t confirm that");
  const proceed = ["present", "waiting", "started", "live", "legacy"];
  for (const [command, outcomes] of Object.entries(TIMING_COMMAND_OUTCOMES)) {
    for (const outcome of outcomes) {
      const state = settleTiming(command, {
        kind: "answer",
        outcome,
        changed: outcome === "ok",
      });
      assert.equal(state.status, "outcome", `${command} ${outcome}`);
      assert.equal(state.outcome, outcome);
      const message = timingMessage(state);
      if (
        command === "tick" ||
        (command === "join" && proceed.includes(outcome))
      ) {
        assert.equal(message, null, `${command} ${outcome}`);
      } else {
        assert.ok(message !== null, `${command} ${outcome}`);
        assert.notEqual(message, unconfirmed, `${command} ${outcome}`);
        assert.ok(
          ["information", "success", "warning", "error"].includes(message.tone),
        );
      }
    }
    assert.deepEqual(
      settleTiming(command, {
        kind: "answer",
        outcome: "surprise",
        changed: false,
      }),
      { status: "unconfirmed" },
    );
    assert.deepEqual(settleTiming(command, { kind: "rejected" }), {
      status: "unavailable",
    });
    assert.deepEqual(settleTiming(command, { kind: "unreadable" }), {
      status: "unconfirmed",
    });
    assert.deepEqual(
      settleTiming(command, {
        kind: "answer",
        outcome: "denied",
        changed: false,
      }),
      {
        status: "denied",
      },
    );
    assert.deepEqual(
      settleTiming(command, {
        kind: "answer",
        outcome: "invalid",
        changed: false,
      }),
      {
        status: "invalid",
      },
    );
    assert.deepEqual(settleTiming(command, null), { status: "unconfirmed" });
  }
  // The specified command messages (section 4.3).
  const message = (command, outcome) =>
    timingMessage(
      settleTiming(command, { kind: "answer", outcome, changed: false }),
    );
  assert.equal(message("client_start", "too_early").title, "Not yet");
  assert.equal(
    message("client_start", "attorney_not_present").body,
    "You can start once your attorney has joined. Nothing was changed.",
  );
  assert.equal(
    message("client_start", "no_full_fit").title,
    "Can’t start in full",
  );
  assert.equal(
    message("join", "join_closed").title,
    "The time to join has passed.",
  );
  assert.equal(
    message("end_early", "reason_required").title,
    "Something was wrong with the form",
  );
  assert.equal(
    message("client_end", "confirmation_required").title,
    "Something was wrong with the form",
  );
  for (const status of [
    "invalid",
    "unavailable",
    "sign-in-required",
    "denied",
    "step-up-required",
  ]) {
    assert.ok(timingMessage({ status }) !== null, status);
  }
  assert.equal(timingMessage({ status: "idle" }), null);
});

test("T-10. the commands' form fields are read strictly: one consultation or proposal id, a known reason (a note only with Other), a known recovery choice, an explicit confirmation and answer", () => {
  const form = (fields) => {
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) {
      data.append(key, value);
    }
    return data;
  };
  assert.deepEqual(timingArgumentsOf("join", form({ consultation: ID })), {
    consultationId: ID,
  });
  assert.equal(timingArgumentsOf("join", form({ consultation: "x" })), null);
  const twice = new FormData();
  twice.append("consultation", ID);
  twice.append("consultation", ID);
  assert.equal(timingArgumentsOf("join", twice), null);
  // The attorney's Other needs its description; another reason drops any.
  assert.equal(
    timingArgumentsOf("end_early", form({ consultation: ID, reason: "other" })),
    null,
  );
  assert.deepEqual(
    timingArgumentsOf(
      "end_early",
      form({
        consultation: ID,
        reason: "other",
        note: " Ran out of questions ",
      }),
    ),
    {
      consultationId: ID,
      reasonCode: "other",
      reasonNote: "Ran out of questions",
    },
  );
  assert.deepEqual(
    timingArgumentsOf(
      "end_early",
      form({ consultation: ID, reason: "technical", note: "ignored" }),
    ),
    { consultationId: ID, reasonCode: "technical", reasonNote: null },
  );
  assert.deepEqual(
    timingArgumentsOf("client_end", form({ consultation: ID })),
    { consultationId: ID, confirmed: false },
  );
  assert.equal(
    timingArgumentsOf("end_early", form({ consultation: ID, reason: "bored" })),
    null,
  );
  assert.ok(
    timingArgumentsOf(
      "end_early",
      form({ consultation: ID, reason: "answered" }),
    ) !== null,
  );
  assert.equal(
    timingArgumentsOf(
      "recovery_choice",
      form({ consultation: ID, choice: "cash" }),
    ),
    null,
  );
  assert.ok(
    timingArgumentsOf(
      "answer_proposal",
      form({ proposal: PROPOSAL, accept: "yes" }),
    ) !== null,
  );
  assert.equal(
    timingArgumentsOf(
      "answer_proposal",
      form({ proposal: PROPOSAL, accept: "maybe" }),
    ),
    null,
  );
});

test("T-11. the policy schema: the five consultation timing values, all or none, the report not after the automatic start, the absence evidence not after the cut-off; the development values are pinned", () => {
  assert.deepEqual(
    [...CONSULTATION_TIMING_KEYS],
    [
      "consultation_auto_start_seconds",
      "consultation_absence_report_seconds",
      "consultation_client_absence_evidence_seconds",
      "consultation_first_join_cutoff_seconds",
      "consultation_waiting_tolerance_seconds",
    ],
  );
  const scheduling = () =>
    JSON.parse(
      JSON.stringify(
        DEVELOPMENT_TEST_DEFINITIONS.find((d) => d.key === "scheduling")
          .parameters,
      ),
    );
  const p = scheduling();
  assert.deepEqual(
    Object.fromEntries(CONSULTATION_TIMING_KEYS.map((k) => [k, p[k]])),
    {
      consultation_auto_start_seconds: 600,
      consultation_absence_report_seconds: 300,
      consultation_client_absence_evidence_seconds: 600,
      consultation_first_join_cutoff_seconds: 900,
      consultation_waiting_tolerance_seconds: 120,
    },
  );
  assert.equal(p.consultation_overrun_seconds, 0);
  assert.equal(parametersApprovable("scheduling", true, p), true);
  // None: today's timing, still approvable.
  const none = scheduling();
  for (const key of CONSULTATION_TIMING_KEYS) {
    delete none[key];
  }
  assert.equal(parametersApprovable("scheduling", true, none), true);
  // Any one missing: refused (all or none).
  for (const key of CONSULTATION_TIMING_KEYS) {
    const q = scheduling();
    delete q[key];
    assert.ok(
      parameterProblems("scheduling", true, q).some((x) =>
        /all together or not at all/.test(x.message),
      ),
      key,
    );
  }
  // The ordering rules.
  const order = scheduling();
  order.consultation_absence_report_seconds = 601;
  assert.ok(
    parameterProblems("scheduling", true, order).some((x) =>
      /later than the automatic full start limit/.test(x.message),
    ),
  );
  const evidence = scheduling();
  evidence.consultation_client_absence_evidence_seconds = 901;
  assert.ok(
    parameterProblems("scheduling", true, evidence).some((x) =>
      /later than the first-join cut-off/.test(x.message),
    ),
  );
  // Bounds: the automatic start and the cut-off at least 1 second; the rest
  // may be 0; never above a day; whole seconds only.
  for (const [key, bad] of [
    ["consultation_auto_start_seconds", 0],
    ["consultation_first_join_cutoff_seconds", 0],
    ["consultation_waiting_tolerance_seconds", 86401],
    ["consultation_absence_report_seconds", 1.5],
    ["consultation_client_absence_evidence_seconds", -1],
  ]) {
    const q = scheduling();
    q[key] = bad;
    assert.equal(parametersApprovable("scheduling", true, q), false, key);
  }
  const zero = scheduling();
  zero.consultation_absence_report_seconds = 0;
  zero.consultation_client_absence_evidence_seconds = 0;
  zero.consultation_waiting_tolerance_seconds = 0;
  assert.equal(parametersApprovable("scheduling", true, zero), true);
});

test("T-12. the list and card status: the window's short lines with a late pill, the flagged pill once the review case exists, Live with the minutes left", () => {
  const v = scheduled();
  const late = timingStatusOf(v, S + 3 * MIN, NAMES_CLIENT);
  assert.equal(late.pill, "Attorney running late");
  assert.equal(
    text(late.line),
    "Jane Doe is running late. · If Jane Doe joins by 10:10 AM MST, your full 30 minutes start automatically.",
  );
  const flagged = scheduled({
    opportunity_ended_at: S + 40 * MIN,
    opportunity_end_reason: "no_full_fit",
    flagged_for_review: true,
  });
  assert.equal(
    timingStatusOf(flagged, S + 41 * MIN, NAMES_CLIENT).pill,
    "Flagged for review",
  );
  const live = scheduled({
    state: "live",
    attorney_presence: "confirmed",
    attorney_ever_present: true,
    paid_start_at: S,
    fixed_end_at: S + 30 * MIN,
    first_join_cutoff_at: S + 15 * MIN,
    client_first_joined_at: S,
  });
  const status = timingStatusOf(live, S + 10 * MIN, NAMES_CLIENT);
  assert.equal(status.pill, "Live");
  assert.equal(text(status.line), "20 minutes left.");
});

test("T-13. the pages: the reference model renders the room stage (no Start, the reference join label, no client cancellation on reference Talk Now) and the legacy model keeps its own blocks unchanged", () => {
  const clientPage = read("app/client/consultations/[consultation]/page.tsx");
  const attorneyPage = read(
    "app/attorney/consultations/[consultation]/page.tsx",
  );
  const attorneyForms = read(
    "app/attorney/consultations/[consultation]/forms.tsx",
  );
  for (const page of [clientPage, attorneyPage]) {
    // The model comes from the timing read; no row is the legacy model.
    assert.match(page, /const legacy = timingRead\.status === "legacy";/);
    assert.match(page, /<ReferenceStage\b/);
    // The legacy blocks render only for the legacy model.
    assert.match(page, /\{legacy \? \(/);
  }
  // No Start for the reference model; its join is "Join the consultation room".
  assert.match(
    attorneyPage,
    /startable=\{copy === null \? view\.startable : false\}/,
  );
  assert.match(attorneyForms, /REFERENCE_JOIN_LABEL/);
  // The client's cancellation is not drawn on the Talk Now reference path,
  // and is drawn exactly as before otherwise.
  assert.match(
    clientPage,
    /const cancelDrawn = timing === null \|\| timing\.request_path === "scheduled";/,
  );
  // DEV-001 release 6 staging fixes (P3) re-pin: the disclosure also
  // carries the rescheduling choice and the panel whether a time change is
  // pending (its modal's extra line); the cancellation is drawn as before.
  assert.match(
    clientPage,
    /\{cancelDrawn \? \(\s*<RescheduleOrCancel\s+available=\{cancellable\(record, view\.serverNow\)\}\s+reschedule=\{reschedule\}\s*>\s*<CancelPanel\s+consultationId=\{record\.id\}\s+cancellable=\{cancellable\(record, view\.serverNow\)\}\s+changePending=\{changePending\}\s+\/>/,
  );
  // The presence tick is mounted after Join (the room), for both roles.
  assert.match(
    read("app/client/consultations/[consultation]/forms.tsx"),
    /<ConsultationPresence\b/,
  );
  assert.match(attorneyForms, /<ConsultationPresence\b/);
});

// The client's parties read (client_consultation_parties) with the selected
// attorney's profile id, behind the house client admission.
const P_SUBJECT = "6f1c2d3e-4a5b-4c6d-8e7f-901234567890";
const P_USER = "11111111-1111-4111-8111-111111111111";
const P_CLIENT = "22222222-2222-4222-8222-222222222222";
const pRows = (list) => ({ kind: "rows", rows: list });
const P_ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
function partiesWorld(answer) {
  const clientIntake = {
    session: { currentSubject: async () => P_SUBJECT },
    contexts: { contextsOf: async () => ["client"] },
    account: {
      currentAccount: async () => ({
        kind: "user",
        id: P_SUBJECT,
        emailConfirmedAt: "2026-11-01T00:00:00Z",
      }),
    },
    reads: async () => ({
      usersOf: async (a) =>
        pRows(
          a === P_SUBJECT
            ? [{ id: P_USER, auth_user_id: P_SUBJECT, account_state: "active" }]
            : [],
        ),
      clientProfilesOf: async (u) =>
        pRows(u === P_USER ? [{ id: P_CLIENT, user_id: P_USER }] : []),
    }),
    writes: async () => ({}),
  };
  return {
    clientIntake,
    reads: async () => ({ clientParties: async () => answer }),
  };
}
const partyRow = (overrides = {}) => ({
  consultation_id: P_ID(1),
  consultation_request_id: P_ID(2),
  intake_id: P_ID(3),
  attorney_display_name: "Jane Doe",
  practice_area_name: "Synthetic area",
  attorney_profile_id: P_ID(4),
  ...overrides,
});

test("T-14. the client's parties read answers the selected attorney's profile id (exactly six columns; a missing or malformed id is unavailable), and the client page's Pick a new time opens that attorney's public profile on its Schedule tab while Find another attorney opens the directory", async () => {
  assert.deepEqual(Object.keys(partyRow()), [...CLIENT_PARTY_COLUMNS]);
  const ready = await resolveClientConsultationParties(
    partiesWorld(pRows([partyRow()])),
  );
  assert.equal(ready.status, "ready");
  assert.deepEqual(ready.parties.get(P_ID(1)), {
    consultationId: P_ID(1),
    requestId: P_ID(2),
    intakeId: P_ID(3),
    attorneyName: "Jane Doe",
    practiceArea: "Synthetic area",
    attorneyProfileId: P_ID(4),
  });
  for (const row of [
    partyRow({ attorney_profile_id: null }),
    partyRow({ attorney_profile_id: "not-a-uuid" }),
    (() => {
      const { attorney_profile_id: _omitted, ...rest } = partyRow();
      return rest;
    })(),
    { ...partyRow(), extra: true },
  ]) {
    assert.equal(
      (await resolveClientConsultationParties(partiesWorld(pRows([row]))))
        .status,
      "unavailable",
      JSON.stringify(row),
    );
  }
  const clientPage = read("app/client/consultations/[consultation]/page.tsx");
  assert.match(
    clientPage,
    /pick:\s*party === null\s*\?\s*"\/find-an-attorney"\s*:\s*`\/attorneys\/\$\{party\.attorneyProfileId\}\?book=scheduled`,\s*find: "\/find-an-attorney",/,
  );
  // The migration answers it from the Request's selected attorney.
  const migration = readFileSync(
    new URL(
      "../../../supabase/migrations/20261222060000_dev_001_p2_consultation_timing_corrections.sql",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(migration, /attorney_profile_id uuid\n\)/);
  assert.match(
    migration,
    /\n {4}r\.selected_attorney_id\n {2}from public\.users as u/,
  );
});

test("T-15. the client's joining notice names the attorney where the client's parties read names them (\"{attorney} accepted — join now.\"), neutral otherwise; the attorney's line never names the client (no attorney read exposes the client's name); a notice's Consultation is read only from its own client consultation link", () => {
  assert.equal(
    notificationLabelFor("consultation_joinable", "client", "Jane"),
    "Jane accepted — join now.",
  );
  assert.equal(
    notificationLabelFor("consultation_joinable", "client"),
    "Your attorney accepted — join now.",
  );
  assert.equal(
    notificationLabelFor("consultation_joinable", "attorney", "Jane"),
    "Your 2-minute joining window has started.",
  );
  assert.equal(
    notificationLabelFor("consultation_flagged", "client", "Jane"),
    "Rosuno has flagged this consultation for review.",
  );
  assert.equal(consultationOfLink(`/client/consultations/${P_ID(1)}`), P_ID(1));
  for (const link of [
    null,
    `/attorney/consultations/${P_ID(1)}`,
    `/client/consultations/${P_ID(1)}/x`,
    "/client/consultations/not-an-id",
    "/client/payments",
  ]) {
    assert.equal(consultationOfLink(link), null, String(link));
  }
  for (const page of [
    "app/client/notifications/page.tsx",
    "app/client/page.tsx",
  ]) {
    const source = read(page);
    assert.match(source, /consultationOfLink\(/, page);
    assert.match(source, /entry\.type === "consultation_joinable"/, page);
  }
});

test("T-16. when the timing read is unavailable, both pages say so and still offer Join (through the reference join, the database deciding the model) while the Consultation is ready or live; neither hides the room silently", () => {
  for (const page of [
    "app/client/consultations/[consultation]/page.tsx",
    "app/attorney/consultations/[consultation]/page.tsx",
  ]) {
    const source = read(page);
    assert.match(
      source,
      /The consultation’s timing can’t be shown right now\. You can still\s+join below; please refresh the page in a moment for the latest\./,
      page,
    );
    assert.match(
      source,
      /timingRead\.status === "unavailable" \? \([\s\S]*?joinable=\{record\.state === "ready" \|\| record\.state === "live"\}[\s\S]*?reference=\{\{\s*knownProposal: null,\s*knownStarted: false,\s*endControl: null,?\s*\}\}/,
      page,
    );
    assert.doesNotMatch(
      source,
      /timingRead\.status === "unavailable" \? null : \(/,
      page,
    );
  }
});

test("T-6. PS-A7: the Talk Now client cutoff is the frozen term the view answers (600 s when the database does not answer it), and anything else is unreadable", () => {
  const R1 = J0 + MIN;
  const fields = {
    attorney_presence: "confirmed",
    attorney_ever_present: true,
    readiness_at: R1,
    wait_kind: "grace",
    wait_until_at: J0 + 2 * MIN,
  };
  // Frozen at 300 s: the client may first join until readiness + 300 s.
  let v = instant({ ...fields, client_cutoff_seconds: 300 });
  assert.equal(v.client_cutoff_seconds, 300);
  assert.equal(joinWindowOf(v, R1 + 10 * SEC).joinBy, R1 + 5 * MIN);
  // Not answered (a database before the configuration) or answered null (a
  // row frozen before it): the earlier fixed ten minutes.
  v = instant(fields);
  assert.equal(v.client_cutoff_seconds, 600);
  assert.equal(joinWindowOf(v, R1 + 10 * SEC).joinBy, R1 + 10 * MIN);
  v = instant({ ...fields, client_cutoff_seconds: null });
  assert.equal(v.client_cutoff_seconds, 600);
  // Out of range or not whole: unreadable.
  for (const bad of [0, -1, 86401, 1.5, "300"]) {
    const row = Object.fromEntries(TIMING_COLUMNS.map((c) => [c, null]));
    Object.assign(row, {
      consultation_id: ID,
      model: "reference_v1",
      request_path: "instant",
      server_now: new Date(WINTER).toISOString(),
      viewer_role: "client",
      client_cutoff_seconds: bad,
    });
    assert.equal(readTimingView(row), null, String(bad));
  }
});
