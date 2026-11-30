// DEV-001 pass 7: the application and withdrawal notifications
// (20261205010000_dev_001_application_notifications). The application keeps
// the S10 fixed minimal email for the four new types (one update line, no
// outcome, no reason, no name, one link to the notification center), labels
// each in the notification centers, and reads each one only with the
// database's own links: an application type only to the attorney's
// application status page or Overview, a withdrawn Request only to the
// attorney's own Request page. Every other link and type pairing is
// unavailable.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { JOB_DONE } from "../src/application/job-worker.ts";
import { resolveAttorneyNotifications } from "../src/application/notification-center.ts";
import {
  createNotificationJobHandlers,
  EMAIL_TEMPLATES,
  emailMessageOf,
  NOTIFICATION_TYPES,
} from "../src/application/notifications.ts";
import { NOTIFICATION_LABELS } from "../src/presentation/communication-labels.ts";

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SUBJECT = "6f1c2d3e-4a5b-4c6d-8e7f-901234567890";
const T = "2026-11-29T10:00:00+00:00";
const rows = (list) => ({ kind: "rows", rows: list });

const APPLICATION_TYPES = Object.freeze([
  "application_submitted",
  "application_information_requested",
  "application_status_changed",
]);
const NEW_TYPES = Object.freeze(["request_withdrawn", ...APPLICATION_TYPES]);

const appRoot = new URL("../", import.meta.url);
const migration = readFileSync(
  new URL(
    "../../supabase/migrations/20261205010000_dev_001_application_notifications.sql",
    appRoot,
  ),
  "utf8",
);

test("AN-1 the four types sit before the practice-area types, in the database's order, each with its one source event in the migration's type check", () => {
  const at = NOTIFICATION_TYPES.indexOf("complaint_received");
  assert.deepEqual(NOTIFICATION_TYPES.slice(at + 1, at + 5), [...NEW_TYPES]);
  assert.equal(
    NOTIFICATION_TYPES[at + 5],
    "practice_area_information_requested",
  );
  for (const [type, source] of [
    ["request_withdrawn", "consultation_request.withdrawn"],
    ["application_submitted", "attorney_profile.application_submitted"],
    [
      "application_information_requested",
      "attorney_profile.information_requested",
    ],
    ["application_status_changed", "attorney_profile.stage_changed"],
  ]) {
    assert.ok(
      migration.includes(
        `(notification_type = '${type}' and source_event_type = '${source}')`,
      ),
      type,
    );
  }
});

test("AN-2 the four emails keep the S10 fixed minimal form: the application types say only that there is an update on the application, the withdrawal only that a request was withdrawn; no outcome, reason, name or address, and one link only, to the recipient's notification center; the center labels are fixed and name no outcome", () => {
  const to = "synthetic.person@synthetic.invalid";
  const center = "http://127.0.0.1:3000/attorney/notifications";
  for (const type of APPLICATION_TYPES) {
    assert.deepEqual(
      { ...EMAIL_TEMPLATES[type] },
      {
        subject: "There is an update on your application",
        line: "There is an update on your application.",
      },
      type,
    );
  }
  assert.deepEqual(
    { ...EMAIL_TEMPLATES.request_withdrawn },
    {
      subject: "A consultation request was withdrawn",
      line: "A consultation request sent to you was withdrawn.",
    },
  );
  for (const type of NEW_TYPES) {
    const built = emailMessageOf(type, to, center);
    assert.equal(built.subject, EMAIL_TEMPLATES[type].subject, type);
    assert.ok(built.text.startsWith(`${EMAIL_TEMPLATES[type].line}\n`), type);
    assert.equal(built.html.match(/href=/g).length, 1, type);
    assert.ok(built.html.includes(`href="${center}"`), type);
    assert.equal(built.text.includes(to), false, type);
    assert.equal(built.html.includes(to), false, type);
    for (const text of [
      EMAIL_TEMPLATES[type].subject,
      EMAIL_TEMPLATES[type].line,
      NOTIFICATION_LABELS[type],
    ]) {
      assert.doesNotMatch(
        text,
        /approv|suspend|remov|reinstat|denied|deny|refus|reject|reason|client [A-Z]|attorney [A-Z]|refund|charge|amount|fee|\$|entitle|guarantee|liab|legal/i,
        `${type}: ${text}`,
      );
    }
  }
  assert.deepEqual(
    NEW_TYPES.map((type) => NOTIFICATION_LABELS[type]),
    [
      "A consultation request was withdrawn",
      "We received your application",
      "More information is requested for your application",
      "There is a decision on your application",
    ],
  );
});

const centerRow = (n, type, link) => ({
  notification_id: ID(n),
  notification_type: type,
  state: "delivered",
  critical: false,
  ack_required: false,
  created_at: T,
  link_path: link,
  email_state: "pending",
});

function attorneyCenter(list, stage = "applicant") {
  return resolveAttorneyNotifications({
    session: { currentSubject: async () => SUBJECT },
    attorney: {
      contextsOf: async () => ["attorney"],
      principalOf: async () => ({ contexts: ["attorney"], stage }),
    },
    reads: async () => ({ center: async () => rows(list) }),
  });
}

test("AN-3 the attorney's center reads the four types with the database's own links (the application status page or the Overview for an application type, the attorney's own Request page for a withdrawal), and any other pairing of link and type is unavailable", async () => {
  const request = ID(90);
  const good = [
    centerRow(1, "application_submitted", "/attorney/application"),
    centerRow(2, "application_information_requested", "/attorney/application"),
    centerRow(3, "application_status_changed", "/attorney/dashboard"),
    centerRow(4, "application_status_changed", "/attorney/application"),
    centerRow(5, "request_withdrawn", `/attorney/requests/${request}`),
    centerRow(6, "application_submitted", null),
  ];
  const view = await attorneyCenter(good);
  assert.equal(view.status, "ready");
  assert.deepEqual(
    view.entries.map((e) => [e.type, e.linkPath]),
    good.map((r) => [r.notification_type, r.link_path]),
  );
  for (const bad of [
    // An application type elsewhere.
    centerRow(7, "application_submitted", `/attorney/requests/${request}`),
    centerRow(8, "application_status_changed", "/attorney/practice-areas"),
    centerRow(9, "application_information_requested", "/attorney/complaints"),
    centerRow(10, "application_submitted", "/attorney/professional"),
    centerRow(11, "application_submitted", "/client/application"),
    // Another type to an application page.
    centerRow(12, "request_accepted", "/attorney/application"),
    centerRow(13, "practice_area_status_changed", "/attorney/dashboard"),
    // A withdrawal anywhere but the attorney's own Request page.
    centerRow(14, "request_withdrawn", `/client/requests/${request}`),
    centerRow(15, "request_withdrawn", `/attorney/consultations/${request}`),
    centerRow(16, "request_withdrawn", "/attorney/application"),
    // Shapes the pattern never admits.
    centerRow(17, "application_submitted", "/attorney/application/x"),
    centerRow(18, "application_submitted", "/attorney/dashboard?x=1"),
    centerRow(19, "application_submitted", "//attorney/application"),
  ]) {
    const refused = await attorneyCenter([bad]);
    assert.equal(refused.status, "unavailable", JSON.stringify(bad));
  }
});

test("AN-4 the delivery job sends the fixed email of each new type once, to the attorney's notification center", async () => {
  for (const type of NEW_TYPES) {
    const sent = [];
    const handler = createNotificationJobHandlers({
      providerCode: "synthetic_mail",
      provider: async () => ({
        providerCode: "synthetic_mail",
        send: async (message, key) => {
          sent.push([message, key]);
          return { kind: "accepted", reference: "synthetic-reference-1" };
        },
      }),
      recorder: async () => ({
        jobContext: async () => [
          {
            outcome: "act",
            notification_id: ID(70),
            notification_type: type,
            center_path: "/attorney/notifications",
            recipient_address: "synthetic.person@synthetic.invalid",
          },
        ],
        recordAttempt: async () => "sent",
        recordEvent: async () => "invalid",
      }),
      origin: () => "http://127.0.0.1:3000",
    }).get("notification.deliver");
    const done = await handler({
      jobId: ID(71),
      jobType: "notification.deliver",
      subjectType: "notification",
      subjectId: ID(70),
      attempt: 1,
      maxAttempts: 8,
      idempotencyKey: `rosuno-job-${ID(71)}`,
      signal: new AbortController().signal,
    });
    assert.equal(done, JOB_DONE, type);
    assert.equal(sent.length, 1, type);
    assert.equal(sent[0][0].subject, EMAIL_TEMPLATES[type].subject, type);
    assert.ok(
      sent[0][0].text.includes("http://127.0.0.1:3000/attorney/notifications"),
      type,
    );
  }
});
