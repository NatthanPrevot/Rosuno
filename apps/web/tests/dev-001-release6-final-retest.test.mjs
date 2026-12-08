// DEV-001 release 6 staging fixes: the final integrated local retest's
// corrections (pure layers and source shape). Every instant is fixed.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  TIMING_COLUMNS,
  endFactsOf,
  readTimingView,
} from "../src/application/consultation-timing.ts";
import {
  proposalSentLine,
  richText,
  roomCopyOf,
  staffEndedHowText,
  zoneTimeFormat,
} from "../src/presentation/consultation-timing-labels.ts";
import { requestMessage } from "../src/presentation/request-labels.ts";

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const repo = (path) =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

const MIN = 60_000;
const S = Date.parse("2027-01-12T17:00:00.000Z");
const DENVER = zoneTimeFormat("America/Denver");
const plain = (text) => text.replace(/[  ]/g, " ");
const text = (rich) => plain(richText(rich, DENVER));
const NAMES_CLIENT = Object.freeze({ attorney: "Jane Doe", client: null });
const context = { names: NAMES_CLIENT, modality: "video", paymentState: null };

function view(fields) {
  const row = Object.fromEntries(TIMING_COLUMNS.map((c) => [c, null]));
  Object.assign(row, {
    consultation_id: "0b6e2d1c-0000-4000-8000-0000000000c1",
    model: "reference_v1",
    request_path: "scheduled",
    server_now: new Date(S).toISOString(),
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

const reportOffered = (copy) =>
  copy.acts.some(
    (a) => a.key === "report" && a.label === "Report that they haven’t joined",
  );

test("FR-M1. the client's absence report is offered from report_from_at whether or not the client has joined, then thanks once used; never before +5 or to the attorney", () => {
  for (const presence of ["absent", "confirmed"]) {
    const before = roomCopyOf(
      scheduled({ client_presence: presence }),
      S + 4 * MIN,
      context,
    );
    assert.equal(reportOffered(before), false, presence);
    const at = roomCopyOf(
      scheduled({ client_presence: presence }),
      S + 6 * MIN,
      context,
    );
    assert.equal(reportOffered(at), true, presence);
    const reported = roomCopyOf(
      scheduled({
        client_presence: presence,
        absence_reported_at: S + 6 * MIN,
      }),
      S + 7 * MIN,
      context,
    );
    assert.equal(reportOffered(reported), false, presence);
    assert.match(
      text(reported.note),
      /^Thanks — we’ve noted that Jane Doe hasn’t joined\. If Jane Doe joins before 10:10 AM MST and the full time still fits, your consultation starts automatically\.$/,
      presence,
    );
  }
  const attorney = roomCopyOf(
    scheduled({ viewer_role: "attorney" }),
    S + 6 * MIN,
    { ...context, names: { attorney: null, client: null } },
  );
  assert.equal(reportOffered(attorney), false);
  // Past the automatic start the report is no longer offered.
  assert.equal(
    reportOffered(roomCopyOf(scheduled(), S + 11 * MIN, context)),
    false,
  );
});

test("FR-M5. staff's How it ended names who ended a one-sided early end; agreed, before-first-join and on-time ends keep the outcome label", () => {
  const label = "Ended early by agreement, as recorded by the attorney";
  const end = (fields) => ({
    endedBy: "attorney",
    mode: "unilateral",
    reasonCode: "technical",
    beforeFirstJoin: false,
    early: true,
    ...fields,
  });
  assert.equal(
    staffEndedHowText(label, end({})),
    "Ended early by the attorney (reason: technical problem)",
  );
  assert.equal(
    staffEndedHowText(label, end({ endedBy: "client", reasonCode: null })),
    "Ended early by the client",
  );
  assert.equal(
    staffEndedHowText(label, end({ reasonCode: "other" })),
    "Ended early by the attorney (reason: other)",
  );
  assert.equal(
    staffEndedHowText(label, end({ endedBy: "both", mode: "agreed" })),
    label,
  );
  assert.equal(staffEndedHowText(label, end({ beforeFirstJoin: true })), label);
  assert.equal(staffEndedHowText(label, end({ early: false })), label);
  assert.equal(staffEndedHowText(label, null), label);
  assert.equal(staffEndedHowText(null, null), null);
});

test("FR-L2/L3. an agreed end shows the attorney their reason; the client never sees it; the generic proposer name is lower-case mid-sentence", () => {
  const P = S;
  const agreed = (role) =>
    scheduled({
      viewer_role: role,
      state: "completed",
      attorney_presence: "absent",
      client_presence: "absent",
      attorney_ever_present: true,
      paid_start_at: P,
      fixed_end_at: P + 30 * MIN,
      client_first_joined_at: P,
      ended_at: P + 6 * MIN,
      ended_by: "both",
      end_mode: "agreed",
      used_seconds: 360,
      remaining_seconds: 1440,
      reason_code: "answered",
    });
  assert.equal(endFactsOf(agreed("attorney"), P + 40 * MIN).reason, "answered");
  assert.equal(endFactsOf(agreed("client"), P + 40 * MIN).reason, null);
  assert.equal(
    proposalSentLine("The client"),
    "Waiting for the client to agree. The consultation continues meanwhile.",
  );
  assert.equal(
    proposalSentLine("Jane Doe"),
    "Waiting for Jane Doe to agree. The consultation continues meanwhile.",
  );
});

test("FR-M2. payments unavailable at Send: the answer is kept (no revalidation that redraws the Review as Already requested), Send is disabled and the copy says how to try again", () => {
  const actions = read("app/client/requests/actions.ts");
  const start = actions.indexOf("export async function createRequestAction");
  const end = actions.indexOf("export async function withdrawRequestAction");
  const body = actions.slice(start, end);
  const unpayable = body.slice(
    body.indexOf(
      'next.status === "payments-unavailable" ||\n      next.status === "configuration-unavailable"',
    ),
    body.indexOf('return Object.freeze({ status: "payments-unavailable" });'),
  );
  assert.ok(unpayable.length > 0);
  assert.doesNotMatch(unpayable, /revalidatePath\(/);
  // /client is revalidated only on the path that opens the Request's page.
  assert.match(
    body,
    /revalidatePath\("\/client"\);\n\s+return Object\.freeze\(\{\n\s+\.\.\.state,\n\s+destination: requestPathFor\(state\.requestId\),/,
  );
  assert.equal(body.match(/revalidatePath\(/g).length, 1);
  const forms = read("app/client/requests/new/forms.tsx");
  assert.ok(
    forms.includes(
      'const withdrawn = state.status === "payments-unavailable";',
    ),
  );
  assert.ok(forms.includes("disabled={pending || over > 0 || withdrawn}"));
  assert.deepEqual(requestMessage({ status: "payments-unavailable" }), {
    tone: "warning",
    title: "Payments are temporarily unavailable",
    body: "Try again shortly. Nothing was sent, so choose your time again from the attorney’s profile.",
  });
  // A withdrawn Request shows no deadline.
  assert.match(
    read("app/client/requests/[request]/page.tsx"),
    /record\.responseDeadline === null \|\|\n\s+decision\?\.endedReason === "withdrawn" \? null/,
  );
});

test("FR-L1. the booking-settings and time-zone selects are keyed on the saved value, so they show it after Save without a reload", () => {
  assert.match(
    read("app/attorney/schedule/forms.tsx"),
    /key=\{`\$\{row\.kind\}:\$\{choice\.current \?\? "policy"\}`\}/,
  );
  assert.match(
    read("src/presentation/preference-forms.tsx"),
    /key=\{current \?\? ""\}\n\s+name="timezone"/,
  );
});

test("FR-H1/M3. migration 20261225010000: the time-change flags are false without a change, and the public starts are paged past 1000", () => {
  const sql = repo(
    "supabase/migrations/20261225010000_dev_001_final_retest_corrections.sql",
  );
  assert.match(
    sql,
    /v_pending := coalesce\(v_state = 'awaiting_attorney', false\);/,
  );
  assert.doesNotMatch(sql, /v_pending := v_state = 'awaiting_attorney';/);
  assert.match(
    sql,
    /exit when v_count < 1000 or v_last is null or v_last >= p_to;/,
  );
  assert.match(sql, /v_cursor := v_last \+ interval '1 microsecond';/);
});

test("FR-L5. the expired Request's email: 'expired' only when it waited for the attorney; 'wasn't sent' when it never reached the attorney (unpaid: the payment wasn't completed); unreadable details are refused; the in-app label is true either way", async () => {
  const {
    requestExpiredEmailDetailsOf,
    requestExpiredEmailOf,
    emailMessageOf,
    EMAIL_TEMPLATES,
  } = await import("../src/application/notifications.ts");
  const { NOTIFICATION_LABELS } =
    await import("../src/presentation/communication-labels.ts");
  assert.deepEqual(
    requestExpiredEmailDetailsOf([{ offered: true, authorized: true }]),
    { offered: true, authorized: true },
  );
  for (const rows of [
    null,
    [],
    [{ offered: true }],
    [{ offered: "t", authorized: false }],
    [{ offered: true, authorized: true, extra: 1 }],
    [
      { offered: true, authorized: true },
      { offered: true, authorized: true },
    ],
  ]) {
    assert.equal(
      requestExpiredEmailDetailsOf(rows),
      null,
      JSON.stringify(rows),
    );
  }
  assert.deepEqual(requestExpiredEmailOf({ offered: true, authorized: true }), {
    subject: "Your consultation request expired",
    line: "Your consultation request expired because the attorney didn’t respond in time, so it won’t go ahead.",
  });
  assert.deepEqual(
    requestExpiredEmailOf({ offered: false, authorized: false }),
    {
      subject: "Your consultation request wasn’t sent",
      line: "Your consultation request wasn’t sent to the attorney because the payment wasn’t completed in time.",
    },
  );
  assert.deepEqual(
    requestExpiredEmailOf({ offered: false, authorized: true }),
    {
      subject: "Your consultation request wasn’t sent",
      line: "Your consultation request wasn’t sent to the attorney, so it won’t go ahead. Sign in to see what happens next.",
    },
  );
  const center = "https://example.test/client/notifications";
  const unpaid = emailMessageOf(
    "request_expired",
    "c@example.test",
    center,
    null,
    null,
    { offered: false, authorized: false },
  );
  assert.equal(unpaid.subject, "Your consultation request wasn’t sent");
  assert.match(
    unpaid.text,
    /^Your consultation request wasn’t sent to the attorney because the payment wasn’t completed in time\.\n/,
  );
  assert.doesNotMatch(unpaid.text + unpaid.html, /expired/);
  const plain = emailMessageOf("request_expired", "c@example.test", center);
  assert.equal(plain.subject, EMAIL_TEMPLATES.request_expired.subject);
  // Details are applied to request_expired only.
  assert.equal(
    emailMessageOf("request_declined", "c@example.test", center, null, null, {
      offered: true,
      authorized: true,
    }).subject,
    EMAIL_TEMPLATES.request_declined.subject,
  );
  assert.equal(
    NOTIFICATION_LABELS.request_expired,
    "Your consultation request didn’t go ahead",
  );
  // The worker reads the details at send time and retries when unreadable.
  const code = read("src/application/notifications.ts");
  assert.match(
    code,
    /if \(context\.type === "request_expired" && recorder\.requestExpiredEmail\) \{\n\s+expired = requestExpiredEmailDetailsOf\(\n\s+await recorder\.requestExpiredEmail\(job\.jobId\),\n\s+\);\n\s+if \(expired === null\) \{\n\s+return retry\(\);/,
  );
  assert.match(
    read("src/infrastructure/identity/registration-provisioning.ts"),
    /\.rpc\("notification_request_expired_email", \{ p_job_id: jobId \}\)/,
  );
});
