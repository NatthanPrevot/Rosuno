// DEV-001 release 6 staging fixes: the application side of the UI/UX
// reconciliation's corrections (CORRECTIONS-SPEC items 1 to 18, 21 and 22;
// fixture-only checks with synthetic data). The database side is proven by
// tests/dev-001-release6-staging-fixes-db-proof.mjs (MIG-11 to END-1).
// - Item 14: before the scheduled end the attorney's End is an early end
//   (consultation_end_early, with the early-end dialog); consultation_end
//   answers early there and the answer is worded.
// - Item 15: a scheduled Consultation is not offered for cancellation from
//   its booked start; start_passed is worded; the instant path is unchanged.
// - Item 17: a normal completion reads "Completed on time"; an early end
//   shows the time that remained (display only).
// - Item 18: the reference rescheduling gate text.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  CANCEL_OUTCOMES,
  cancellable,
  timeRemainingAtEndOf,
} from "../src/application/consultation-outcomes.ts";
import { END_OUTCOMES } from "../src/application/consultations.ts";
import {
  CANCEL_MESSAGES,
  OUTCOME_LABELS,
} from "../src/presentation/completion-labels.ts";
import {
  COMMAND_OUTCOME_MESSAGES,
  COMPLETION_LABELS,
  remainingText,
  RESCHEDULE_GATE,
  RESCHEDULE_PLACEHOLDER,
} from "../src/presentation/consultation-labels.ts";

const read = (file) =>
  readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

const START = "2027-03-01T15:00:00.000Z";
const END = "2027-03-01T15:30:00.000Z";

test("CORR-14. the attorney's End before the scheduled end submits the early end with the early-end dialog; consultation_end's early answer is worded and changes nothing", () => {
  assert.ok(END_OUTCOMES.includes("early"));
  const early = COMMAND_OUTCOME_MESSAGES.early;
  assert.equal(early.title, "Before the scheduled end");
  assert.match(early.body, /End early by agreement/);
  assert.match(early.body, /Nothing was changed\.$/);
  const forms = read("app/attorney/consultations/[consultation]/forms.tsx");
  assert.match(
    forms,
    /onClick=\{\(\) => setConfirming\(left === null \? "end" : "early"\)\}/,
  );
  assert.match(forms, /\(early \? earlyAction : action\)\(formData\)/);
  assert.match(
    forms,
    /title=\{early \? END_EARLY_DIALOG_TITLE : END_CONFIRM_TITLE\}/,
  );
  assert.match(
    forms,
    /useActionState<\s*EndEarlyActionState,\s*FormData\s*>\(endEarlyAction, INITIAL_END_EARLY_STATE\)/,
  );
  assert.match(forms, /earlyAction=\{earlyEndAction\}/);
});

test("CORR-15. a scheduled Consultation is cancellable only before its booked start; the instant path ignores it; start_passed is a mapped, worded outcome", () => {
  const scheduled = {
    state: "scheduled",
    path: "scheduled",
    bookingStart: START,
  };
  const start = Date.parse(START);
  assert.equal(cancellable(scheduled, start - 1), true);
  assert.equal(cancellable(scheduled, start), false);
  assert.equal(
    cancellable({ ...scheduled, state: "ready" }, start + 60_000),
    false,
  );
  assert.equal(
    cancellable({ ...scheduled, bookingStart: "not a time" }, start - 1),
    false,
  );
  assert.equal(cancellable({ ...scheduled, bookingStart: null }, start), true);
  const instant = { state: "ready", path: "instant", bookingStart: null };
  assert.equal(cancellable(instant, start), true);
  for (const state of [
    "live",
    "completed",
    "cancelled",
    "no_show",
    "technical_failure",
  ]) {
    assert.equal(cancellable({ ...scheduled, state }, start - 1), false, state);
    assert.equal(cancellable({ ...instant, state }, start - 1), false, state);
  }
  assert.ok(CANCEL_OUTCOMES.includes("start_passed"));
  assert.equal(
    CANCEL_MESSAGES.start_passed.title,
    "The booked start has passed",
  );
  assert.match(CANCEL_MESSAGES.start_passed.body, /report a problem/);
  for (const page of [
    "app/client/consultations/[consultation]/page.tsx",
    "app/attorney/consultations/[consultation]/page.tsx",
  ]) {
    assert.doesNotMatch(read(page), /cancellable\(record\.state\)/, page);
    assert.match(read(page), /cancellable\(record, view\.serverNow\)/, page);
  }
});

test("CORR-17. a normal completion reads Completed on time; an early end shows the time that remained before the nominal end, and nothing else does", () => {
  assert.equal(COMPLETION_LABELS.normal, "Completed on time");
  assert.equal(OUTCOME_LABELS.normal, "Completed on time");
  const scheduled = {
    path: "scheduled",
    bookingEnd: END,
    startedAt: START,
    durationMinutes: 30,
    endedAt: "2027-03-01T15:18:30.000Z",
    outcomeCode: "early_by_agreement",
  };
  assert.equal(timeRemainingAtEndOf(scheduled), 11.5 * 60_000);
  assert.equal(remainingText(11.5 * 60_000), "11 minutes");
  assert.equal(remainingText(60_000), "1 minute");
  assert.equal(remainingText(59_000), "Less than a minute");
  assert.equal(
    timeRemainingAtEndOf({ ...scheduled, outcomeCode: "normal" }),
    null,
  );
  assert.equal(timeRemainingAtEndOf({ ...scheduled, endedAt: null }), null);
  assert.equal(timeRemainingAtEndOf({ ...scheduled, endedAt: END }), null);
  assert.equal(timeRemainingAtEndOf({ ...scheduled, bookingEnd: null }), null);
  const instant = {
    ...scheduled,
    path: "instant",
    bookingEnd: null,
    startedAt: START,
    durationMinutes: 20,
    endedAt: "2027-03-01T15:05:00.000Z",
  };
  assert.equal(timeRemainingAtEndOf(instant), 15 * 60_000);
  for (const page of [
    "app/client/consultations/[consultation]/page.tsx",
    "app/attorney/consultations/[consultation]/page.tsx",
  ]) {
    assert.match(
      read(page),
      /const remaining = timeRemainingAtEndOf\(record\);/,
      page,
    );
    assert.match(read(page), /TIME_REMAINING_TERM/, page);
  }
});

test("CORR-18. the rescheduling gate says what the reference says and decides nothing", () => {
  assert.equal(
    RESCHEDULE_GATE,
    "Rescheduling keeps the same consultation with a new time. Who can reschedule or cancel, how late, and what happens to fees haven’t been decided, so nothing changes here.",
  );
  assert.equal(
    RESCHEDULE_PLACEHOLDER,
    "[Rescheduling and cancellation rules — open item #20]",
  );
});
