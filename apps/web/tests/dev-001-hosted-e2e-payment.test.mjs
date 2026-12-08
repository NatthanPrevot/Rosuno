// DEV-001 hosted end-to-end defect D1 (Staging at owner main 0024362): a
// client who left Checkout unpaid saw "Checking your payment" for ever, the
// payment panel and its countdown never appeared, and the timeline said
// "Request sent" before the attorney could see the request. "Checking" now
// applies only right after a success return from Checkout while a
// confirmation is plausibly in flight; otherwise the payment panel ("Continue
// to payment") shows with the server-anchored time left. Every value is
// synthetic test data.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  PAYMENT_CHECK_WINDOW_MS,
  paymentCheckInFlight,
} from "../src/application/client-payments.ts";
import { CHECKOUT_RETURNED } from "../src/application/payments.ts";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const NOW = Date.parse("2026-11-29T20:40:00.000Z");
const minutes = (n) => new Date(NOW + n * 60_000).toISOString();
const pending = { state: "pending_authorization", createdAt: minutes(-2) };

test("E2E-D1-1. checking applies only after a success return, while the attempt waits, within its window and before the deadline", () => {
  assert.equal(CHECKOUT_RETURNED, "returned");
  assert.equal(paymentCheckInFlight(pending, true, minutes(3), NOW), true);
  assert.equal(paymentCheckInFlight(pending, true, null, NOW), true);
  // The client left Checkout (no success return): the payment panel shows.
  assert.equal(paymentCheckInFlight(pending, false, minutes(3), NOW), false);
  // Nothing to check.
  assert.equal(paymentCheckInFlight(null, true, minutes(3), NOW), false);
  for (const state of ["authorized", "failed", "cancelled", "captured"]) {
    assert.equal(
      paymentCheckInFlight({ ...pending, state }, true, minutes(3), NOW),
      false,
      state,
    );
  }
  // A stale return, or one after the payment's deadline, is not checking.
  const old = {
    ...pending,
    createdAt: new Date(NOW - PAYMENT_CHECK_WINDOW_MS - 1000).toISOString(),
  };
  assert.equal(paymentCheckInFlight(old, true, null, NOW), false);
  assert.equal(paymentCheckInFlight(pending, true, minutes(-1), NOW), false);
  assert.equal(
    paymentCheckInFlight({ ...pending, createdAt: "soon" }, true, null, NOW),
    false,
  );
});

test("E2E-D1-2. Checkout's success return marks itself; the page reads it strictly, shows the payment panel for an attempt left open, and never says sent before the payment is checked", () => {
  const provider = codeOf(
    read("src/infrastructure/payments/stripe-provider.ts"),
  );
  assert.match(
    provider,
    /success_url: `\$\{returnUrl\}\?checkout=\$\{CHECKOUT_RETURNED\}`,\n\s+cancel_url: returnUrl,/,
  );
  const page = codeOf(read("app/client/requests/[request]/page.tsx"));
  assert.match(
    page,
    /const checkingPayment = paymentCheckInFlight\(\n\s+latest,\n\s+checkout === CHECKOUT_RETURNED,\n\s+record\.responseDeadline,\n\s+serverNow,\n\s+\);/,
  );
  // The raw pending state no longer stands in for "checking".
  assert.doesNotMatch(
    page,
    /checkingPayment =\s+latest !== null && latest\.state === "pending_authorization"/,
  );
  // The panel continues an attempt left open.
  assert.match(
    page,
    /label=\{\n\s+latest\?\.state === "pending_authorization"\n\s+\? CONTINUE_LABEL\n\s+: "Complete payment"\n\s+\}/,
  );
  // The timeline: started, then sent once the payment is checked.
  assert.match(page, /\{ title: "Request started", at: record\.createdAt \}/);
  assert.match(
    page,
    /title: "Request sent to the attorney",\n\s+at: latest\?\.authorizedAt \?\? null,/,
  );
});

test("E2E-D9. the expiry notification's wording is true however the request expired", async () => {
  const notifications = codeOf(read("src/application/notifications.ts"));
  assert.match(
    notifications,
    // Final retest L5: the fixed form (used only without the send-time
    // details) is true however the request ended; the worded forms are in
    // dev-001-release6-final-retest.test.mjs.
    /request_expired: \{\n(?:\s+\/\/[^\n]*\n)*\s+subject: "Your consultation request didn’t go ahead",\n\s+line: "Your consultation request didn’t go ahead\.",/,
  );
  assert.doesNotMatch(notifications, /without a decision/);
});
