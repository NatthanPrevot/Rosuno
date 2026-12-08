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
// - Items 3, 4, 9 and 12: the new refusals at Send are worded (the client's
//   own unpaid Request or open Talk Now linked; the overlap; payments
//   unavailable after the new Request was withdrawn).
// - Item 6: a Request that never reached the attorney is "not sent" (the
//   decision's not_sent), and the payment lines never claim a hold that was
//   not recorded.
// - Items 5, 7, 8 and 13: the two phases' copy, the attorney's ring from the
//   offer instant, "Respond by … · not booked until you accept" and the
//   booking period instead of a fixed 14 days.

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
  CREATE_OUTCOMES,
  ENDED_REASONS,
} from "../src/application/consultation-request.ts";
import {
  NO_AUTHORIZATION_LINE,
  paymentStatusLines,
  RELEASE_UNCONFIRMED_LINE,
  HOLD_RELEASING_LINE,
} from "../src/presentation/payment-labels.ts";
import {
  NOT_SENT_LABEL,
  NOT_SENT_PAID_NOTE,
  NOT_SENT_UNPAID_NOTE,
  requestMessage,
} from "../src/presentation/request-labels.ts";
import {
  AVAILABILITY_LABELS,
  NO_WINDOWS,
  WINDOWS_NOTE,
} from "../src/presentation/discovery-labels.ts";
import {
  CANCEL_MESSAGES,
  OUTCOME_LABELS,
} from "../src/presentation/completion-labels.ts";
import {
  COMMAND_OUTCOME_MESSAGES,
  COMPLETION_LABELS,
  remainingText,
  RESCHEDULE_GATE,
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

// DEV-001 release 6 staging fixes (P3, R10) re-pin: CS 18's gate text and
// its placeholder are superseded by the built rescheduling (the owner's
// direction of 2026-12-07; "…haven't been decided" must not ship): the gate
// is now only the fail-closed line while the rescheduling minimum is not
// configured, and the placeholder is gone.
test("CORR-18. the rescheduling gate is the fail-closed line only; the superseded gate text and placeholder are gone", async () => {
  assert.equal(RESCHEDULE_GATE, "Rescheduling isn’t available yet.");
  const labels = await import("../src/presentation/consultation-labels.ts");
  assert.equal(Object.hasOwn(labels, "RESCHEDULE_PLACEHOLDER"), false);
  for (const file of [
    "src/presentation/consultation-labels.ts",
    "app/client/consultations/[consultation]/forms.tsx",
  ]) {
    assert.doesNotMatch(read(file), /haven’t been decided|open item #20\]/, file);
  }
});

const REQUEST = "00000000-0000-4000-8000-000000000123";

test("CORR-3/4/9/12. the new refusals at Send are worded; the client's own unpaid Request or open Talk Now is linked", () => {
  assert.ok(CREATE_OUTCOMES.includes("payment_pending"));
  assert.ok(CREATE_OUTCOMES.includes("talk_now_open"));
  for (const status of ["payment-pending", "talk-now-open"]) {
    const message = requestMessage({ status, requestId: REQUEST });
    assert.equal(message.tone, "warning");
    assert.match(message.body, /Nothing was sent\.$/);
    assert.deepEqual(message.link, {
      href: `/client/requests/${REQUEST}`,
      label: "Open that request",
    });
  }
  const overlap = requestMessage({ status: "client-overlap" });
  assert.match(overlap.body, /Choose another time\.$/);
  assert.equal(overlap.link, undefined);
  const payments = requestMessage({ status: "payments-unavailable" });
  assert.equal(payments.title, "Payments are temporarily unavailable");
  assert.match(payments.body, /^Try again shortly\./);
  const forms = read("app/client/requests/new/forms.tsx");
  assert.match(
    forms,
    /<AppLink href=\{message\.link\.href\}>\{message\.link\.label\}<\/AppLink>/,
  );
});

test("CORR-6. not sent is its own ending; the payment lines never say a hold was released or approved when no authorization was recorded", () => {
  assert.ok(ENDED_REASONS.includes("not_sent"));
  assert.equal(NOT_SENT_LABEL.label, "Not sent");
  assert.equal(
    NOT_SENT_UNPAID_NOTE,
    "We couldn’t confirm your payment, so the request wasn’t sent. If a hold appears, we’ll release it and let you know.",
  );
  assert.match(NOT_SENT_PAID_NOTE, /wasn’t sent/);
  const base = {
    amountRefundedMinor: 0,
    currency: "usd",
    reviewOpen: false,
  };
  assert.deepEqual(
    paymentStatusLines({
      ...base,
      state: "release_pending",
      authorizedAt: null,
    }),
    [RELEASE_UNCONFIRMED_LINE],
  );
  assert.deepEqual(
    paymentStatusLines({
      ...base,
      state: "release_pending",
      authorizedAt: "2027-03-01T15:00:00Z",
    }),
    [HOLD_RELEASING_LINE],
  );
  assert.deepEqual(paymentStatusLines({ ...base, state: "release_pending" }), [
    HOLD_RELEASING_LINE,
  ]);
  assert.deepEqual(
    paymentStatusLines({ ...base, state: "cancelled", authorizedAt: null }),
    [NO_AUTHORIZATION_LINE],
  );
  assert.deepEqual(paymentStatusLines({ ...base, state: "cancelled" }), []);
  const page = read("app/client/requests/[request]/page.tsx");
  assert.match(page, /const notSent = decision\?\.endedReason === "not_sent";/);
  // The timeline of a Request not sent never says the attorney didn't
  // respond, and leaves out "Request sent to the attorney".
  assert.match(
    page,
    /notSent\s*\?\s*\{\s*title: "Your request wasn’t sent",\s*at: null,\s*note: authorized \? "Not sent" : "Payment not completed",\s*\}\s*: decision\?\.endedReason === "expired"/,
  );
  assert.match(page, /\.\.\.\(notSent\s*\?\s*\[\]/);
});

test("CORR-5/7/8/13. the two phases, the ring from the offer instant, the attorney's own deadline and the booking period", () => {
  const request = read("app/client/requests/[request]/page.tsx");
  assert.match(
    request,
    /const deadlineLabel = paymentPhase\n\s*\? "Complete payment by"\n\s*: unpaidEnded && paymentFirst\n\s*\? "Payment deadline"\n\s*: "Response deadline";/,
  );
  assert.match(request, /<Row label=\{deadlineLabel\}>/);
  assert.match(
    request,
    /latest\.state === "pending_authorization"\n\s*\? PAYMENT_NOT_COMPLETED/,
  );
  assert.doesNotMatch(request, /They must respond by/);
  for (const file of [
    "app/attorney/dashboard/page.tsx",
    "app/attorney/presence.tsx",
  ]) {
    assert.match(read(file), /Date\.parse\(entry\.offeredAt\)/, file);
    assert.doesNotMatch(read(file), /- Date\.parse\(entry\.createdAt\)/, file);
  }
  for (const file of [
    "app/attorney/dashboard/page.tsx",
    "app/attorney/requests/page.tsx",
    "app/attorney/requests/[request]/page.tsx",
  ]) {
    assert.match(read(file), /Respond by <LocalTime/, file);
    assert.match(read(file), /not\s+booked\s+until\s+you\s+accept/, file);
    assert.doesNotMatch(read(file), /Held until/, file);
  }
  for (const text of [
    AVAILABILITY_LABELS.scheduled,
    NO_WINDOWS,
    WINDOWS_NOTE,
  ]) {
    assert.match(text, /within the booking period/);
    assert.doesNotMatch(text, /14/);
  }
});
