// DEV-001 release 6 staging fixes: the UI corrections of the final local
// browser retest (L4, L6, L7, L8, L10, L12, L14, M4). Pure layers and source
// shape; every instant is fixed and every record is synthetic.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  checklistOf,
  RESPONSE_HOURS_HREF,
} from "../src/application/activation-checklist.ts";
import { responseHoursFactOf } from "../src/application/attorney-schedule.ts";
import {
  TIMING_COLUMNS,
  endFactsOf,
  presenceTick,
  readTimingView,
  remainingMinutes,
} from "../src/application/consultation-timing.ts";
import { clientTimeChangeStatusOf } from "../src/application/time-changes.ts";
import {
  ATTORNEY_JOIN_WAITING,
  joinMessage,
} from "../src/presentation/consultation-labels.ts";
import {
  FLAGGED_LINE,
  STAFF_REVIEW_LINE,
  richText,
  roomCopyOf,
  zoneTimeFormat,
} from "../src/presentation/consultation-timing-labels.ts";

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const flat = (source) => codeOf(source).replace(/\s+/g, " ");

const MIN = 60_000;
const S = Date.parse("2027-01-12T17:00:00.000Z");
const CONSULTATION = "0b6e2d1c-0000-4000-8000-0000000000c1";
const PROPOSAL = "0b6e2d1c-0000-4000-8000-0000000000d1";
const DENVER = zoneTimeFormat("America/Denver");
const plain = (text) => text.replace(/[  ]/g, " ");
const text = (rich) => plain(richText(rich, DENVER));
const ATTORNEY_CONTEXT = {
  names: Object.freeze({ attorney: null, client: "Sam Roe" }),
  modality: "video",
  paymentState: null,
};

// One raw consultation_timing_view row (instants as ISO strings).
function row(fields) {
  const raw = Object.fromEntries(TIMING_COLUMNS.map((c) => [c, null]));
  Object.assign(raw, {
    consultation_id: CONSULTATION,
    model: "reference_v1",
    request_path: "scheduled",
    server_now: new Date(S).toISOString(),
    state: "live",
    duration_minutes: 30,
    viewer_role: "attorney",
  });
  for (const [key, value] of Object.entries(fields)) {
    raw[key] =
      typeof value === "number" && key.endsWith("_at")
        ? new Date(value).toISOString()
        : value;
  }
  return raw;
}

function view(fields) {
  const parsed = readTimingView(row(fields));
  assert.ok(parsed !== null, JSON.stringify(fields));
  return parsed;
}

// ---------------------------------------------------------------------------
// L4: one end control while the other party's proposal is open
// ---------------------------------------------------------------------------

test("RT-L4. while the other party's end-by-agreement proposal is open, only its Continue / End consultation answer is offered; the main End and Propose buttons are not drawn beside it", () => {
  const source = flat(read("src/presentation/timing-controls.tsx"));
  assert.ok(
    source.includes("const received = proposal !== null && !proposal.mine;"),
  );
  // The main End button (and Propose) sit only inside the not-received
  // branch.
  assert.match(
    source,
    /\{received \? null : \( <div className="row rz-cluster"> <Button variant="primary" disabled=\{pending\} onClick=\{\(\) => setDialog\("end"\)\} > \{END_CONSULTATION_LABEL\} <\/Button>/,
  );
  assert.equal(source.match(/setDialog\("end"\)/g).length, 1);
  // The received proposal's own answer keeps its End consultation button.
  assert.match(
    source,
    /fields=\{\{ proposal: proposal\.id, accept: "yes" \}\} \/> <SubmitButton variant="secondary" disabled=\{pending\}> \{END_CONSULTATION_LABEL\} <\/SubmitButton>/,
  );
});

// ---------------------------------------------------------------------------
// L6: the room refreshes once the consultation has started
// ---------------------------------------------------------------------------

function sources({ tick, rows }) {
  const calls = [];
  return {
    calls,
    sources: {
      admit: async () => "granted",
      bound: async () => true,
      timing: async () => ({
        view: async () => ({ kind: "rows", rows }),
        views: async () => ({ kind: "rows", rows }),
        call: async (command, args) => {
          calls.push([command, args]);
          return tick;
        },
        staffTiming: async () => ({ kind: "rows", rows: [] }),
        staffNote: async () => ({ kind: "rows", rows: [] }),
      }),
    },
  };
}

test("RT-L6. the presence tick answers changed once the consultation has started (the join's own auto start, the other party's start or the sweep) and the page still draws it as not started; otherwise unchanged; a malformed known start changes nothing", async () => {
  const quiet = { kind: "answer", outcome: "ok", changed: false };
  const started = [
    row({
      paid_start_at: S,
      start_kind: "auto_late",
      fixed_end_at: S + 30 * MIN,
      client_first_joined_at: S,
    }),
  ];
  const waiting = [row({ state: "ready" })];
  const a = sources({ tick: quiet, rows: started });
  assert.deepEqual(await presenceTick(a.sources, CONSULTATION, null, false), {
    status: "changed",
  });
  assert.equal(a.calls.length, 1);
  assert.equal(a.calls[0][0], "tick");
  const b = sources({ tick: quiet, rows: started });
  assert.deepEqual(await presenceTick(b.sources, CONSULTATION, null, true), {
    status: "unchanged",
  });
  const c = sources({ tick: quiet, rows: waiting });
  assert.deepEqual(await presenceTick(c.sources, CONSULTATION, null, false), {
    status: "unchanged",
  });
  // A proposal change still answers changed, whatever the start.
  const d = sources({
    tick: quiet,
    rows: [
      row({
        paid_start_at: S,
        fixed_end_at: S + 30 * MIN,
        proposal_id: PROPOSAL,
        proposed_by: "client",
        proposed_at: S + 5 * MIN,
        proposed_by_me: false,
      }),
    ],
  });
  assert.deepEqual(await presenceTick(d.sources, CONSULTATION, null, true), {
    status: "changed",
  });
  // The known start must be a boolean: nothing is sent otherwise.
  const e = sources({ tick: quiet, rows: started });
  assert.deepEqual(await presenceTick(e.sources, CONSULTATION, null, "false"), {
    status: "unchanged",
  });
  assert.equal(e.calls.length, 0);
  // Both pages pass the start they drew; both actions and the presence
  // component carry it through.
  for (const page of [
    "app/client/consultations/[consultation]/page.tsx",
    "app/attorney/consultations/[consultation]/page.tsx",
  ]) {
    assert.ok(
      flat(read(page)).includes("knownStarted: timing.paid_start_at !== null,"),
      page,
    );
  }
  for (const forms of [
    "app/client/consultations/[consultation]/forms.tsx",
    "app/attorney/consultations/[consultation]/forms.tsx",
  ]) {
    assert.ok(
      flat(read(forms)).includes("knownStarted={reference.knownStarted}"),
      forms,
    );
  }
  assert.match(
    flat(read("app/client/consultations/actions.ts")),
    /presenceTick\( CLIENT_TIMING_SOURCES, consultationId, knownProposal, knownStarted, \)/,
  );
  assert.match(
    flat(read("app/attorney/consultations/actions.ts")),
    /presenceTick\( ATTORNEY_TIMING_SOURCES, consultationId, knownProposal, knownStarted, \)/,
  );
  assert.ok(
    flat(read("src/presentation/consultation-presence.tsx")).includes(
      "await tick(consultationId, knownProposal, knownStarted)",
    ),
  );
});

// ---------------------------------------------------------------------------
// L7: the attorney sees a session that ended before the client's first join
// ---------------------------------------------------------------------------

test("RT-L7. a session over before the client's first join (the Consultation still live for staff) reads ended to the attorney: their own End says so with no 'Completed on time'; the fixed end says the client didn't join; both say staff review what happens next; the page's state and ended panel follow the session", () => {
  const base = {
    request_path: "instant",
    paid_start_at: S,
    start_kind: "talk_now_wait_end",
    fixed_end_at: S + 30 * MIN,
    first_join_cutoff_at: S + 10 * MIN,
    flagged_for_review: true,
  };
  const ownEnd = view({
    ...base,
    session_ended_at: S + 12 * MIN,
    ended_by: "attorney",
    end_mode: "unilateral",
    before_first_join: true,
    reason_code: "other",
  });
  const own = roomCopyOf(ownEnd, S + 13 * MIN, ATTORNEY_CONTEXT);
  assert.equal(own.phase, "ended");
  assert.equal(
    text(own.endedLine),
    "You ended the consultation at 10:12 AM MST.",
  );
  assert.equal(own.endChip, "Ended early");
  assert.ok(own.endNote.endsWith(` ${STAFF_REVIEW_LINE}`), own.endNote);
  const fixed = view({
    ...base,
    session_ended_at: S + 30 * MIN,
    ended_by: "system",
    end_mode: "fixed_end",
  });
  const late = roomCopyOf(fixed, S + 31 * MIN, ATTORNEY_CONTEXT);
  assert.equal(late.phase, "ended");
  assert.equal(
    text(late.endedLine),
    `Sam Roe didn’t join in time. ${FLAGGED_LINE}`,
  );
  assert.equal(late.endChip, "");
  assert.equal(late.endNote, STAFF_REVIEW_LINE);
  // A session the client joined keeps its usual words.
  const joined = roomCopyOf(
    view({
      ...base,
      flagged_for_review: false,
      client_first_joined_at: S + 2 * MIN,
      session_ended_at: S + 30 * MIN,
      ended_by: "system",
      end_mode: "fixed_end",
    }),
    S + 31 * MIN,
    ATTORNEY_CONTEXT,
  );
  assert.equal(joined.endChip, "Completed on time");
  assert.equal(joined.endNote, "");
  // The attorney page: the ended state follows the session, and the ended
  // panel and the "Completed" state are shown while the record stays live.
  const page = flat(read("app/attorney/consultations/[consultation]/page.tsx"));
  assert.ok(
    page.includes(
      'const recordEnded = [ "completed", "cancelled", "no_show", "technical_failure", ].includes(record.state);',
    ),
  );
  assert.ok(
    page.includes(
      'const ended = recordEnded || (copy !== null && copy.phase === "ended");',
    ),
  );
  assert.ok(
    page.includes(
      'ATTORNEY_STATE_LABELS[ recordEnded || !ended ? view.displayState : "completed" ]',
    ),
  );
  // No empty chip is drawn.
  assert.ok(
    flat(read("src/presentation/reference-stage.tsx")).includes(
      '{copy.endChip === "" ? null : (',
    ),
  );
});

// ---------------------------------------------------------------------------
// L8: the End dialog's minutes and the record's agree
// ---------------------------------------------------------------------------

test("RT-L8. the minutes remaining are whole minutes rounded down, in the End dialog (on the server-anchored clock) and in the recorded end facts (the record's remaining_seconds)", () => {
  const end = S + 30 * MIN;
  // 28 min 15 s left: the record keeps 1695 s, i.e. 28 minutes.
  const at = end - (28 * MIN + 15_000);
  assert.equal(remainingMinutes(end, at), 28);
  assert.equal(remainingMinutes(end, end - 59_999), 0);
  assert.equal(remainingMinutes(end, end + MIN), 0);
  const facts = endFactsOf(
    view({
      paid_start_at: S,
      fixed_end_at: end,
      client_first_joined_at: S,
      session_ended_at: at,
      ended_at: at,
      ended_by: "attorney",
      end_mode: "unilateral",
      used_seconds: 105,
      remaining_seconds: 1695,
      reason_code: "technical",
    }),
    at,
  );
  assert.equal(facts.remainingMinutes, 28);
  // Without remaining_seconds, the same rounding from the instants.
  const derived = endFactsOf(
    view({
      paid_start_at: S,
      fixed_end_at: end,
      client_first_joined_at: S,
      session_ended_at: at,
      ended_at: at,
      ended_by: "attorney",
      end_mode: "unilateral",
    }),
    at,
  );
  assert.equal(derived.remainingMinutes, 28);
  const controls = flat(read("src/presentation/timing-controls.tsx"));
  assert.ok(controls.includes("const now = useServerNow(serverNow);"));
  assert.ok(
    controls.includes(
      "const minutes = remainingMinutes(fixedEnd, now ?? serverNow);",
    ),
  );
  for (const page of [
    "app/client/consultations/[consultation]/page.tsx",
    "app/attorney/consultations/[consultation]/page.tsx",
  ]) {
    const source = flat(read(page));
    assert.ok(source.includes("fixedEnd={timing.fixed_end_at}"), page);
    assert.ok(source.includes("serverNow={timing.server_now}"), page);
    assert.doesNotMatch(source, /minutesLeft\(/, page);
  }
});

// ---------------------------------------------------------------------------
// L10: the "couldn't move" banner stops once the join window opens
// ---------------------------------------------------------------------------

test("RT-L10. the client's time-change status: pending and moved always; couldn't-move and withdrawn only until the join window opens; nothing without a change", () => {
  const NOW = S - 60 * MIN;
  const change = (state, fields = {}) => ({
    state,
    respond_by: new Date(S - 90 * MIN).toISOString(),
    closedReason: null,
    ...fields,
  });
  const pending = change("awaiting_attorney", {
    respond_by: new Date(S - 30 * MIN).toISOString(),
  });
  for (const joinOpen of [false, true]) {
    assert.equal(clientTimeChangeStatusOf(pending, NOW, joinOpen), "pending");
    assert.equal(
      clientTimeChangeStatusOf(change("accepted"), NOW, joinOpen),
      "moved",
    );
    assert.equal(clientTimeChangeStatusOf(change(null), NOW, joinOpen), "none");
  }
  for (const state of ["declined", "lapsed"]) {
    assert.equal(
      clientTimeChangeStatusOf(change(state), NOW, false),
      "not_moved",
    );
    assert.equal(clientTimeChangeStatusOf(change(state), NOW, true), "none");
  }
  // A pending change due by the server's clock reads lapsed.
  assert.equal(
    clientTimeChangeStatusOf(pending, S - 30 * MIN, false),
    "not_moved",
  );
  assert.equal(clientTimeChangeStatusOf(pending, S - 30 * MIN, true), "none");
  const withdrawn = change("closed", { closedReason: "client_withdrawal" });
  assert.equal(clientTimeChangeStatusOf(withdrawn, NOW, false), "withdrawn");
  assert.equal(clientTimeChangeStatusOf(withdrawn, NOW, true), "none");
  // The component decides through the helper; the page passes the window.
  const status = flat(read("src/presentation/time-change-status.tsx"));
  assert.ok(
    status.includes(
      "const state = clientTimeChangeStatusOf(view, view.serverNow, joinOpen);",
    ),
  );
  assert.ok(
    flat(read("app/client/consultations/[consultation]/page.tsx")).includes(
      'joinOpen={view.displayState !== "scheduled"}',
    ),
  );
});

// ---------------------------------------------------------------------------
// L12: the attorney's waiting copy
// ---------------------------------------------------------------------------

test("RT-L12. a Join answered 'waiting' tells the attorney they are ready and the client is awaited; the client keeps their own words", () => {
  const waiting = { status: "outcome", outcome: "waiting" };
  assert.equal(joinMessage(waiting, "attorney"), ATTORNEY_JOIN_WAITING);
  assert.equal(
    ATTORNEY_JOIN_WAITING.title,
    "You’re ready. Waiting for the client.",
  );
  assert.doesNotMatch(ATTORNEY_JOIN_WAITING.body, /once the attorney starts/);
  assert.match(joinMessage(waiting).body, /once the attorney starts/);
  assert.equal(joinMessage(waiting, "client"), joinMessage(waiting));
  assert.ok(
    flat(read("app/attorney/consultations/[consultation]/forms.tsx")).includes(
      '<Message message={joinMessage(state, "attorney")} />',
    ),
  );
  assert.doesNotMatch(
    codeOf(read("app/attorney/consultations/[consultation]/forms.tsx")),
    /joinMessage\(state\)/,
  );
});

// ---------------------------------------------------------------------------
// L14: Resolve on a payment exception is confirmed
// ---------------------------------------------------------------------------

test("RT-L14. Resolve on a staff payment exception announces 'Recorded' like the other staff list actions, and the exceptions page shows the notice", () => {
  const forms = flat(read("app/staff/finance/forms.tsx"));
  assert.match(
    forms,
    /const announcedResolve = announcing\( resolveExceptionAction, \(state: FinanceActionState\) => state\.status === "recorded", \);/,
  );
  assert.match(
    forms,
    /useActionState\( announcedResolve, INITIAL_FINANCE_STATE, \)/,
  );
  const page = flat(read("app/staff/finance/exceptions/page.tsx"));
  assert.ok(
    page.includes(
      'import { RecordedNotice } from "../../../../src/presentation/recorded-notice.tsx";',
    ),
  );
  assert.match(
    page,
    /<RecordedNotice \/> <TabLinks label="Exceptions by status"/,
  );
});

// ---------------------------------------------------------------------------
// M4: the response hours on the readiness list
// ---------------------------------------------------------------------------

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const facts = (overrides = {}) => ({
  stage: "approved",
  informationItems: [],
  profileHref: "/attorney/professional#profile-studio",
  photoHref: "/attorney/professional?tab=photo#profile-studio",
  profile: { name: true, headline: true, bio: true },
  photo: "published",
  fees: "set",
  hours: true,
  twoStep: "on",
  configuredPending: 0,
  verification: {
    waiting: [],
    yours: [],
    insuranceRequired: false,
    licenceVerified: true,
  },
  practiceAreas: { pending: 0, approved: 1, retired: [] },
  activation: {
    status: "ready",
    listingState: "live",
    changedAt: null,
    profileState: "approved",
    twoStepEnrolled: true,
    namePresentable: true,
    listable: [ID(1)],
    listed: [ID(1)],
    currentOffers: 1,
    weeklyRules: 2,
    ready: true,
  },
  jurisdictionName: () => "Synthetic State A",
  ...overrides,
});

test("RT-M4. unconfirmed response hours are a linked to-do and the booking line never says clients can book; confirmed hours are done; where no response hours apply nothing changes; the fact comes from the schedule's own settings read", () => {
  const unconfirmed = checklistOf(facts({ responseHours: "unconfirmed" }));
  const todo = unconfirmed.items.find(
    (entry) => entry.key === "response-hours",
  );
  assert.equal(todo.group, "you");
  assert.equal(todo.title, "Confirm your response hours");
  assert.equal(
    todo.detail,
    "Confirm your response hours to start receiving scheduled requests.",
  );
  assert.equal(todo.href, RESPONSE_HOURS_HREF);
  assert.equal(RESPONSE_HOURS_HREF, "/attorney/schedule?section=response");
  assert.equal(todo.required, false);
  assert.equal(unconfirmed.booking.ok, false);
  assert.equal(
    unconfirmed.booking.text,
    "Not bookable yet: confirm your response hours.",
  );
  assert.doesNotMatch(unconfirmed.booking.text, /Clients can book/);
  const unknown = checklistOf(facts({ responseHours: null }));
  assert.equal(
    unknown.items.find((entry) => entry.key === "response-hours").detail,
    "Can't be checked right now.",
  );
  assert.equal(unknown.booking.ok, false);
  const confirmed = checklistOf(facts({ responseHours: "confirmed" }));
  const done = confirmed.items.find((entry) => entry.key === "response-hours");
  assert.equal(done.group, "done");
  assert.equal(confirmed.booking.ok, true);
  assert.equal(
    confirmed.booking.text,
    "Clients can book you: fees and weekly hours are set.",
  );
  for (const responseHours of ["not-applicable", undefined]) {
    const none = checklistOf(facts({ responseHours }));
    assert.equal(
      none.items.find((entry) => entry.key === "response-hours"),
      undefined,
    );
    assert.equal(none.booking.ok, true);
  }
  // The fact from the schedule's settings read.
  const page = (confirmedAt, jurisdictions) => ({
    status: "ready",
    settings: { confirmedAt },
    jurisdictions,
  });
  const j = (selected, hoursApply, receiving) => ({
    selected,
    hoursApply,
    receiving,
  });
  assert.equal(responseHoursFactOf(null), null);
  assert.equal(responseHoursFactOf({ status: "unavailable" }), null);
  assert.equal(
    responseHoursFactOf(
      page(null, [j(true, false, null), j(false, true, null)]),
    ),
    "not-applicable",
  );
  assert.equal(
    responseHoursFactOf(page(null, [j(true, true, false)])),
    "unconfirmed",
  );
  assert.equal(
    responseHoursFactOf(
      page("2027-01-10T12:00:00.000Z", [j(true, true, false)]),
    ),
    "unconfirmed",
  );
  assert.equal(
    responseHoursFactOf(
      page("2027-01-10T12:00:00.000Z", [j(true, true, true)]),
    ),
    "confirmed",
  );
  // The Overview passes it.
  const dashboard = flat(read("app/attorney/dashboard/page.tsx"));
  assert.ok(
    dashboard.includes(
      "responseHours: responseHoursFactOf(schedulingSettings),",
    ),
  );
});
