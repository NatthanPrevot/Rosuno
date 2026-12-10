// DEV-001 release 6, pass 18d (the owner's direction of 2026-12-06 and owner
// decision #52, DEC-20261206-AUTHENTICATOR-RECOVERY-CHECKS).
//
// Fixture-only checks (synthetic data) of:
// - the step-up gate's reset cutoff: a verified attorney session the
//   database says predates the account's latest authenticator reset is sent
//   to confirm a code again; anything else passes as before;
// - the identity check's form (both independently sourced checks are
//   recorded one at a time, each with its evidence) and the reset's form;
// - the finance refund readers and the refund lifecycle in words;
// - the attorney's consultation payment reader;
// - the staff notifications (the work waiting in the caller's scope);
// - the open marketplace choices' wording when nothing is open;
// - the new pages' sources: server-rendered per request, gated, unindexed,
//   no inline style or raw markup, plain words, "Not decided" for the
//   undecided refund and cancellation policies.
// The database rules are proven on a disposable database by
// tests/dev-001-release6-pass18d-db-proof.mjs.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { resolveStepUpGate } from "../src/application/session-assurance.ts";
import {
  ALTERNATIVE_RECOVERY_UNAVAILABLE,
  RECORD_CHECK_OUTCOMES,
  RECOVERY_CHECK_KINDS,
  recordAuthenticatorRecoveryCheck,
  RESET_AUTHENTICATOR_OUTCOMES,
} from "../src/application/staff-catalogs.ts";
import {
  readRefundRequestLine,
  readRefundRow,
  REFUND_REQUEST_OUTCOMES,
  resolveFinanceRefunds,
  resolvePaymentRefundRequests,
} from "../src/application/finance-workspace.ts";
import {
  CONSULTATION_PAYMENT_COLUMNS,
  readConsultationPayment,
  resolveAttorneyConsultationPayment,
} from "../src/application/client-payments.ts";
import { JURISDICTION_NOT_OFFERED } from "../src/application/client-intake.ts";
import {
  moneySummaryOf,
  REFUND_OUTCOME_LABELS,
  refundStepsOf,
} from "../src/presentation/payment-labels.ts";
import {
  filteredStaffNotifications,
  STAFF_NOTIFICATION_AREAS,
  staffNotificationFilterOf,
  staffNotificationsOf,
  staffPopoverEntriesOf,
} from "../src/presentation/staff-notifications-view.ts";
import {
  addStaff,
  configurationSources,
  createWorld as createConfigurationWorld,
  form,
  grant,
} from "./configuration-fixtures.mjs";
import {
  addAccount,
  createWorld as createStepUpWorld,
  sourcesFor,
} from "./step-up-fixtures.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*\n/gm, "");
const flat = (source) => codeOf(source).replace(/\s+/g, " ");

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AT = "2026-12-05T10:00:00.000000+00:00";
const LATER = "2026-12-05T11:00:00.000000+00:00";
const rows = (list) => Object.freeze({ kind: "rows", rows: list });
const UNREADABLE = Object.freeze({ kind: "unreadable" });

// ---------------------------------------------------------------------------
// The step-up gate's reset cutoff
// ---------------------------------------------------------------------------

function steppedUpAttorney(cutoff) {
  const world = createStepUpWorld();
  const account = addAccount(world, 1, {
    attorney: "approved",
    factors: [{}],
    level: "aal2",
  });
  const asked = [];
  const extra =
    cutoff === undefined
      ? {}
      : {
          resetCutoff: async () =>
            cutoff === null
              ? null
              : {
                  met: async () => {
                    asked.push("met");
                    return typeof cutoff === "function" ? cutoff() : cutoff;
                  },
                },
        };
  return {
    asked,
    sources: sourcesFor(world, account.authId, { sources: extra }),
  };
}

test("P18D-1. a verified attorney session the database says predates the latest authenticator reset is sent to confirm a code again; met, absent, unreadable or thrown answers pass as before", async () => {
  {
    const { sources, asked } = steppedUpAttorney(false);
    assert.deepEqual(await resolveStepUpGate(sources, "attorney"), {
      status: "step-up-required",
    });
    assert.deepEqual(asked, ["met"]);
  }
  for (const [name, cutoff] of [
    ["met", true],
    ["no port", undefined],
    ["no reader", null],
    ["a non-boolean answer", "false"],
    ["null", null],
    [
      "a throw",
      () => {
        throw new Error("synthetic");
      },
    ],
  ]) {
    const { sources } = steppedUpAttorney(cutoff);
    assert.deepEqual(
      await resolveStepUpGate(sources, "attorney"),
      { status: "pass" },
      name,
    );
  }
  // The staff gate never asks it.
  {
    const world = createStepUpWorld();
    const account = addAccount(world, 2, {
      staff: "active",
      factors: [{}],
      level: "aal2",
    });
    const asked = [];
    const sources = sourcesFor(world, account.authId, {
      sources: {
        resetCutoff: async () => ({
          met: async () => {
            asked.push("met");
            return false;
          },
        }),
      },
    });
    assert.deepEqual(await resolveStepUpGate(sources, "staff"), {
      status: "pass",
    });
    assert.deepEqual(asked, []);
  }
  // The production wiring hands the gate the database's own answer.
  const provider = flat(
    read("src/infrastructure/identity/authenticator-provider.ts"),
  );
  assert.ok(provider.includes("resetCutoff: createResetCutoffReader()"));
  const reader = flat(
    read("src/infrastructure/identity/reset-cutoff-source.ts"),
  );
  assert.ok(
    reader.includes('client.rpc( "account_session_reset_cutoff_met", )'),
  );
  assert.equal(reader.match(/\.rpc\(/g).length, 1);
});

// ---------------------------------------------------------------------------
// Owner decision #52: the identity checks and the reset's forms
// ---------------------------------------------------------------------------

function checkWorld() {
  const w = createConfigurationWorld();
  const holder = addStaff(w, 1);
  grant(w, holder.userId, "reset_attorney_authenticator");
  const scoped = addStaff(w, 2);
  grant(w, scoped.userId, "reset_attorney_authenticator", {
    jurisdiction_id: ID(9),
  });
  const plain = addStaff(w, 3);
  return { w, holder, scoped, plain };
}

function checkSources(w, who, outcome = "created") {
  const calls = [];
  return {
    calls,
    sources: {
      staff: configurationSources(w, who.authId),
      reads: async () => ({}),
      writes: async () => ({
        recordRecoveryCheck: async (...args) => {
          calls.push(args);
          return { kind: "answer", outcome, value: ID(50) };
        },
      }),
    },
  };
}

// DEV-001 release 6 (pass 18e): a check is recorded only within the last 24
// hours (migration 20261218010000), so the time that has passed is an hour
// ago, and one 25 hours ago is refused below; as strict. // DEV-001
const utcMinute = (ms) => new Date(ms).toISOString().slice(0, 16);
const PAST = utcMinute(Date.now() - 60 * 60 * 1000);
const STALE = utcMinute(Date.now() - 25 * 60 * 60 * 1000);
const completeCheck = {
  attorney: ID(3),
  check_kind: "bar_record_phone_callback",
  contact_source: "  Synthetic state bar record (placeholder)  ",
  contact_used: "+1 555 0100 (synthetic)",
  performed_at: PAST,
  outcome: "succeeded",
  notes: "Synthetic notes.",
};

test("P18D-2. an identity check is recorded one at a time with its evidence: the two independently sourced kinds only, the official record consulted, the contact used, a time that has passed, succeeded or failed, and notes; nothing is sent for an invalid form", async () => {
  assert.deepEqual(RECOVERY_CHECK_KINDS, [
    "bar_record_phone_callback",
    "bar_record_email_confirmation",
  ]);
  for (const outcome of [
    "checks_required",
    "check_failed",
    "check_already_used",
  ]) {
    assert.ok(RESET_AUTHENTICATOR_OUTCOMES.includes(outcome), outcome);
  }
  assert.ok(RECORD_CHECK_OUTCOMES.includes("created"));
  assert.match(
    ALTERNATIVE_RECOVERY_UNAVAILABLE,
    /Requires an approved alternative-recovery security policy/,
  );
  const { w, holder } = checkWorld();
  {
    const { sources, calls } = checkSources(w, holder);
    const state = await recordAuthenticatorRecoveryCheck(
      sources,
      form(completeCheck),
    );
    assert.equal(state.status, "recorded");
    assert.equal(calls.length, 1);
    const [attorney, kind, source, contact, at, outcome, notes] = calls[0];
    assert.deepEqual(
      [attorney, kind, source, contact, outcome, notes],
      [
        ID(3),
        "bar_record_phone_callback",
        "Synthetic state bar record (placeholder)",
        "+1 555 0100 (synthetic)",
        "succeeded",
        "Synthetic notes.",
      ],
    );
    assert.ok(Number.isFinite(Date.parse(at)));
  }
  for (const [field, value] of [
    ["check_kind", "alternative"],
    ["check_kind", ""],
    ["contact_source", "   "],
    ["contact_source", "x".repeat(501)],
    ["contact_used", ""],
    ["contact_used", "x".repeat(321)],
    ["performed_at", "2999-01-01T00:00"],
    ["performed_at", "yesterday"],
    // DEV-001 release 6 (pass 18e): older than 24 hours.
    ["performed_at", STALE],
    ["outcome", "maybe"],
    ["notes", ""],
    ["notes", "x".repeat(2001)],
  ]) {
    const { sources, calls } = checkSources(w, holder);
    const state = await recordAuthenticatorRecoveryCheck(
      sources,
      form({ ...completeCheck, [field]: value }),
    );
    assert.equal(state.status, "invalid", `${field}=${value.slice(0, 12)}`);
    assert.ok(Object.hasOwn(state.fieldErrors ?? {}, field), field);
    assert.deepEqual(calls, [], field);
  }
});

test("P18D-3. only a holder of the global reset_attorney_authenticator grant records a check; the database's refusals come back as fixed outcomes", async () => {
  const { w, holder, scoped, plain } = checkWorld();
  for (const who of [scoped, plain]) {
    const { sources, calls } = checkSources(w, who);
    const state = await recordAuthenticatorRecoveryCheck(
      sources,
      form(completeCheck),
    );
    assert.notEqual(state.status, "recorded");
    assert.deepEqual(calls, []);
  }
  for (const outcome of RECORD_CHECK_OUTCOMES.filter((o) => o !== "created")) {
    const { sources } = checkSources(w, holder, outcome);
    const state = await recordAuthenticatorRecoveryCheck(
      sources,
      form(completeCheck),
    );
    assert.notEqual(state.status, "recorded", outcome);
  }
  // The reset page: both checks, the alternative path disabled with its
  // reason, the reset disabled until a succeeded, unused check of each kind
  // exists; never a weaker bypass.
  const page = flat(
    read("app/staff/attorneys/[attorney]/authenticator/page.tsx"),
  );
  assert.ok(page.includes("ALTERNATIVE_RECOVERY_UNAVAILABLE"));
  assert.doesNotMatch(page, /style=\{|dangerouslySetInnerHTML/);
  const forms = flat(read("app/staff/catalog-forms.tsx"));
  assert.ok(forms.includes('name="phone_check"'));
  assert.ok(forms.includes('name="email_check"'));
  // The reset form itself asks for the two checks, a policy reference, a
  // reason and a confirmation: no method choice and no free-text bypass.
  const resetForm = forms.slice(
    forms.indexOf("export function ResetAuthenticatorForm"),
  );
  assert.ok(resetForm.length < forms.length);
  assert.doesNotMatch(
    resetForm,
    /name="method"|name="notes"|name="alternative/,
  );
  assert.doesNotMatch(forms, /name="method"/);
});

// ---------------------------------------------------------------------------
// The refund lifecycle
// ---------------------------------------------------------------------------

const refundLine = (overrides = {}) => ({
  refund_request_id: ID(20),
  requested_at: AT,
  amount_minor: 3000,
  attorney_share_minor: 2900,
  platform_fee_minor: 100,
  client_fee_minor: 0,
  other_required_fee_minor: 0,
  currency_code: "USD",
  reason: "Synthetic reason",
  outcome: "confirmed",
  decided_at: LATER,
  ...overrides,
});

const refundRow = (overrides = {}) => ({
  refund_request_id: ID(20),
  payment_transaction_id: ID(21),
  requested_at: AT,
  currency_code: "USD",
  amount_minor: 3000,
  outcome: "pending",
  decided_at: null,
  ...overrides,
});

function financeSources(capability, reads) {
  const w = createConfigurationWorld();
  const staff = addStaff(w, 7);
  if (capability === "global") {
    grant(w, staff.userId, "manage_financial_operations");
  } else if (capability === "scoped") {
    grant(w, staff.userId, "manage_financial_operations", {
      jurisdiction_id: ID(9),
    });
  }
  return {
    staff: configurationSources(w, staff.authId),
    reads: async () => reads,
    writes: async () => null,
    environment: () => null,
  };
}

test("P18D-4. a refund request is read strictly: an outcome from the fixed list, decided_at only for confirmed or refused, its components and currency; anything else is unreadable", () => {
  assert.deepEqual(REFUND_REQUEST_OUTCOMES, [
    "pending",
    "confirmed",
    "refused",
    "unresolved",
  ]);
  const line = readRefundRequestLine(refundLine());
  assert.equal(line.outcome, "confirmed");
  assert.deepEqual(line.components, {
    attorney_share: 2900,
    platform_fee: 100,
    client_fee: 0,
    other_required_fee: 0,
  });
  assert.ok(Object.isFrozen(line));
  for (const bad of [
    { outcome: "approved" },
    { outcome: "pending", decided_at: LATER },
    { outcome: "refused", decided_at: null },
    { amount_minor: -1 },
    { currency_code: "usd" },
    { refund_request_id: "x" },
    { reason: "x".repeat(2001) },
  ]) {
    assert.equal(readRefundRequestLine(refundLine(bad)), null, bad);
  }
  assert.equal(readRefundRequestLine({ ...refundLine(), extra: 1 }), null);
  assert.equal(readRefundRow(refundRow()).outcome, "pending");
  assert.equal(readRefundRow(refundRow({ decided_at: LATER })), null);
  assert.equal(
    readRefundRow(refundRow({ outcome: "confirmed", decided_at: LATER }))
      .decidedAt,
    LATER,
  );
});

test("P18D-5. the refund reads answer only a holder of the global finance grant, for an id or a page the server checks; an unreadable answer is unavailable, never an empty list", async () => {
  const asked = [];
  const reads = {
    refundRequests: async (id) => {
      asked.push(["requests", id]);
      return rows([
        refundLine(),
        refundLine({ refund_request_id: ID(22), outcome: "refused" }),
      ]);
    },
    refunds: async (offset) => {
      asked.push(["refunds", offset]);
      return rows(
        Array.from({ length: 26 }, (_, n) =>
          refundRow({ refund_request_id: ID(100 + n) }),
        ),
      );
    },
  };
  const global = financeSources("global", reads);
  const lines = await resolvePaymentRefundRequests(global, ID(21));
  assert.equal(lines.length, 2);
  assert.equal(await resolvePaymentRefundRequests(global, "x"), null);
  const page = await resolveFinanceRefunds(global, "2");
  assert.equal(page.status, "ready");
  assert.equal(page.refunds.length, 25);
  assert.deepEqual(page.pager, { page: 2, hasNext: true });
  assert.deepEqual(asked, [
    ["requests", ID(21)],
    ["refunds", 25],
  ]);
  for (const who of ["scoped", "none"]) {
    const calls = [];
    const sources = financeSources(who, {
      refundRequests: async () => {
        calls.push("requests");
        return rows([]);
      },
      refunds: async () => {
        calls.push("refunds");
        return rows([]);
      },
    });
    assert.equal(await resolvePaymentRefundRequests(sources, ID(21)), null);
    assert.notEqual(
      (await resolveFinanceRefunds(sources, "1")).status,
      "ready",
    );
    assert.deepEqual(calls, [], who);
  }
  const broken = financeSources("global", {
    refundRequests: async () => UNREADABLE,
    refunds: async () => rows([refundRow({ outcome: "lost" })]),
  });
  assert.equal(await resolvePaymentRefundRequests(broken, ID(21)), null);
  assert.equal(
    (await resolveFinanceRefunds(broken, "1")).status,
    "unavailable",
  );
  // A port without the reads (an older wiring) reads nothing.
  const older = financeSources("global", {});
  assert.equal(await resolvePaymentRefundRequests(older, ID(21)), null);
  assert.equal((await resolveFinanceRefunds(older, "1")).status, "unavailable");
});

test("P18D-6. the refund lifecycle and the payment's money in plain words, from recorded state only", () => {
  assert.deepEqual(
    refundStepsOf("pending").map((s) => s.state),
    ["done", "cur", "todo"],
  );
  assert.deepEqual(
    refundStepsOf("confirmed").map((s) => [s.label, s.state]),
    [
      ["Requested", "done"],
      ["Waiting for the payment provider", "done"],
      ["Confirmed", "done"],
    ],
  );
  assert.deepEqual(refundStepsOf("refused").at(-1), {
    label: "Refused by the payment provider",
    state: "blocked",
  });
  assert.equal(refundStepsOf("unresolved").at(-1).label, "No outcome recorded");
  assert.equal(
    REFUND_OUTCOME_LABELS.pending,
    "Waiting for the payment provider",
  );
  // Currency formatting separates the code with a no-break space.
  const plain = (lines) => lines.map((line) => line.replace(/\u00a0/g, " "));
  assert.deepEqual(
    plain(
      moneySummaryOf({
        state: "partially_refunded",
        currency: "USD",
        totalMinor: 10000,
        authorizedMinor: 10000,
        capturedMinor: 10000,
        refundedMinor: 3000,
      }),
    ),
    [
      "The client was charged USD 100.00.",
      "USD 30.00 has been refunded so far.",
      "USD 70.00 of the charge remains after refunds.",
    ],
  );
  assert.deepEqual(
    plain(
      moneySummaryOf({
        state: "authorized",
        currency: "USD",
        totalMinor: 5000,
        authorizedMinor: 5000,
        capturedMinor: null,
        refundedMinor: 0,
      }),
    ),
    ["USD 50.00 is held on the client's card; nothing has been charged yet."],
  );
  // No line states an entitlement or a policy outcome.
  const labels = read("src/presentation/payment-labels.ts");
  assert.doesNotMatch(
    labels.slice(labels.indexOf("REFUND_OUTCOME_LABELS")),
    /entitled|eligible for a refund|will be refunded/i,
  );
});

// ---------------------------------------------------------------------------
// The attorney's consultation payment
// ---------------------------------------------------------------------------

const consultationPayment = (overrides = {}) => ({
  payment_transaction_id: ID(30),
  consultation_request_id: ID(31),
  payment_state: "captured",
  captured_at: AT,
  currency_code: "USD",
  attributed_minor: 9000,
  reversed_minor: 1500,
  net_minor: 7500,
  ...overrides,
});

function earningsSources(stage, read) {
  return {
    session: { currentSubject: async () => ID(101) },
    attorney: {
      contextsOf: async () => (stage === null ? [] : ["attorney"]),
      principalOf: async () =>
        stage === null
          ? { contexts: [], stage: null }
          : { contexts: ["attorney"], stage },
    },
    reads: async () => ({
      earnings: async () => rows([]),
      ...(read === undefined ? {} : { consultationPayment: read }),
    }),
  };
}

test("P18D-7. the attorney's consultation payment is read strictly (state, share credits, debits and net that add up) for an id only; none is null, not a refusal", async () => {
  assert.deepEqual(CONSULTATION_PAYMENT_COLUMNS, [
    "payment_transaction_id",
    "consultation_request_id",
    "payment_state",
    "captured_at",
    "currency_code",
    "attributed_minor",
    "reversed_minor",
    "net_minor",
  ]);
  assert.equal(readConsultationPayment(consultationPayment()).netMinor, 7500);
  for (const bad of [
    { net_minor: 7000 },
    { payment_state: "paid" },
    { attributed_minor: -1 },
    { currency_code: "US" },
    { captured_at: "soon" },
  ]) {
    assert.equal(readConsultationPayment(consultationPayment(bad)), null, bad);
  }
  const asked = [];
  const one = earningsSources("approved", async (id) => {
    asked.push(id);
    return rows([consultationPayment()]);
  });
  const view = await resolveAttorneyConsultationPayment(one, ID(40));
  assert.equal(view.status, "ready");
  assert.equal(view.payment.paymentId, ID(30));
  assert.deepEqual(asked, [ID(40)]);
  assert.equal(
    (await resolveAttorneyConsultationPayment(one, "not-an-id")).status,
    "unavailable",
  );
  assert.deepEqual(asked, [ID(40)]);
  const none = await resolveAttorneyConsultationPayment(
    earningsSources("approved", async () => rows([])),
    ID(40),
  );
  assert.deepEqual(none, { status: "ready", payment: null });
  for (const answer of [
    UNREADABLE,
    rows([consultationPayment(), consultationPayment()]),
    rows([consultationPayment({ net_minor: 1 })]),
  ]) {
    assert.equal(
      (
        await resolveAttorneyConsultationPayment(
          earningsSources("approved", async () => answer),
          ID(40),
        )
      ).status,
      "unavailable",
    );
  }
  assert.equal(
    (
      await resolveAttorneyConsultationPayment(
        earningsSources("approved", undefined),
        ID(40),
      )
    ).status,
    "unavailable",
  );
  assert.equal(
    (
      await resolveAttorneyConsultationPayment(
        earningsSources(null, async () => rows([consultationPayment()])),
        ID(40),
      )
    ).status,
    "denied",
  );
  // The pages: the client's from its own payment read for the Consultation's
  // Request (as the request page), the attorney's from this read; each
  // states only what is recorded, and links to the receipt or the earnings.
  const client = flat(read("app/client/consultations/[consultation]/page.tsx"));
  assert.ok(
    client.includes(
      "await resolveRequestPayment(CLIENT_PAYMENT_SOURCES, party.requestId)",
    ),
  );
  assert.ok(client.includes("View payment receipt"));
  const attorney = flat(
    read("app/attorney/consultations/[consultation]/page.tsx"),
  );
  assert.ok(
    attorney.includes(
      "view={await resolveAttorneyConsultationPayment( EARNINGS_SOURCES, record.id, )}",
    ),
  );
  assert.ok(attorney.includes('href="/attorney/earnings"'));
  for (const code of [client, attorney]) {
    assert.doesNotMatch(
      code,
      /style=\{|dangerouslySetInnerHTML|payout|balance/i,
    );
  }
  const adapter = flat(read("src/infrastructure/payments/payment-adapter.ts"));
  assert.ok(
    adapter.includes(
      'client.rpc("attorney_consultation_payment", { p_consultation_id: consultationId, })',
    ),
  );
});

// ---------------------------------------------------------------------------
// The staff notifications
// ---------------------------------------------------------------------------

const task = (id, count) => ({
  id,
  title: `Synthetic ${id}`,
  description: "Synthetic description",
  count,
  href: `/staff/${id}`,
});

test("P18D-8. the staff notifications are the work waiting in the caller's scope, grouped by area; open means work is waiting; the bell lists only the open ones and nothing is stored or marked read", () => {
  const entries = staffNotificationsOf([
    task("applications", 3),
    task("payment-exceptions", 0),
    task("complaints", 1),
    task("something-new", 2),
  ]);
  assert.deepEqual(
    entries.map((e) => [e.id, e.area, e.open]),
    [
      ["applications", "people", true],
      ["payment-exceptions", "money", false],
      ["complaints", "marketplace", true],
      ["something-new", "settings", true],
    ],
  );
  assert.deepEqual(STAFF_NOTIFICATION_AREAS, [
    "people",
    "marketplace",
    "money",
    "settings",
  ]);
  assert.deepEqual(staffNotificationFilterOf(["people"], "everything"), {
    area: "",
    show: "open",
  });
  assert.deepEqual(staffNotificationFilterOf("money", "all"), {
    area: "money",
    show: "all",
  });
  assert.deepEqual(
    filteredStaffNotifications(
      entries,
      staffNotificationFilterOf("money", "all"),
    ).map((e) => e.id),
    ["payment-exceptions"],
  );
  assert.deepEqual(
    filteredStaffNotifications(entries, staffNotificationFilterOf("", "")).map(
      (e) => e.id,
    ),
    ["applications", "complaints", "something-new"],
  );
  const popover = staffPopoverEntriesOf(entries, AT);
  assert.deepEqual(
    popover.map((p) => [p.id, p.title, p.href, p.unread, p.critical]),
    [
      [
        "applications",
        "Synthetic applications: 3",
        "/staff/applications",
        true,
        false,
      ],
      [
        "complaints",
        "Synthetic complaints: 1",
        "/staff/complaints",
        true,
        false,
      ],
      [
        "something-new",
        "Synthetic something-new: 2",
        "/staff/something-new",
        true,
        false,
      ],
    ],
  );
  const page = codeOf(read("app/staff/notifications/page.tsx"));
  assert.doesNotMatch(page, /markRead|MarkShownRead|\.rpc\(|style=\{/);
  const view = codeOf(read("src/presentation/staff-notifications-view.ts"));
  assert.doesNotMatch(
    view,
    /fetch\(|\.rpc\(|localStorage|import .*infrastructure/,
  );
});

// ---------------------------------------------------------------------------
// Open marketplace choices (6a) and the request heading (6c)
// ---------------------------------------------------------------------------

test("P18D-9. with no practice area listed the public filter says so; a saved matter jurisdiction no longer open is named plainly; the request heading says it was sent and by when the attorney responds", () => {
  // The directory filter's practice-area menu (a client module, read as
  // source): the hint only when no area is listed.
  const filters = flat(read("src/presentation/directory-filters.tsx"));
  assert.ok(
    filters.includes(
      'choices: [any, ...practiceAreas], required: false, hint: practiceAreas.length === 0 ? "No practice area has a listed attorney yet." : null,',
    ),
  );
  assert.equal(
    JURISDICTION_NOT_OFFERED,
    "A jurisdiction not open for booking now",
  );
  const intake = codeOf(read("src/application/client-intake.ts"));
  assert.doesNotMatch(
    intake,
    /jurisdictions\.find\([^)]*\)\??\.name \?\?\s*"Unknown"/,
  );
  const field = flat(read("src/presentation/intake-question-field.tsx"));
  assert.ok(
    field.includes(
      "No jurisdiction is open for booking yet. You can choose “Not sure” for now.",
    ),
  );
  const request = flat(read("app/client/requests/[request]/page.tsx"));
  assert.ok(
    request.includes(
      '{`Sent — ${record.attorneyName ?? "the attorney"} will respond by `}',
    ),
  );
  assert.ok(request.includes('"Your request"'));
});

// ---------------------------------------------------------------------------
// The new staff pages
// ---------------------------------------------------------------------------

const NEW_PAGES = Object.freeze({
  "app/staff/approvals/page.tsx": "/staff/approvals",
  "app/staff/finance/fees/page.tsx": "/staff/finance/fees",
  "app/staff/finance/refunds/page.tsx": "/staff/finance/refunds",
  "app/staff/notifications/page.tsx": "/staff/notifications",
});

test("P18D-10. the new staff pages render on the server per request, ask the step-up gate first, are unindexed, write nothing of their own, and draw no inline style or raw markup", () => {
  for (const [file, route] of Object.entries(NEW_PAGES)) {
    const source = read(file);
    const code = codeOf(source);
    assert.doesNotMatch(source, /["']use (?:client|server)["']/, file);
    assert.match(code, /robots: \{ index: false, follow: false \},/, file);
    const connection = code.indexOf("await connection();");
    // DEV-001 release 6 staging fixes (L5) re-pin: the gate also receives
    // the page's query values (pinned by tests/step-up-gate-pins.mjs) // DEV-001
    const gate = code.indexOf(
      `await requireSteppedUp("staff", "${route}", null, searchParams);`,
    );
    assert.ok(connection > 0 && gate > connection, file);
    assert.doesNotMatch(
      code,
      /style=\{|dangerouslySetInnerHTML|\.rpc\(|process\.env|cookies\(|headers\(|<img\b|action=\{/,
      file,
    );
  }
  // Payments & fees: the undecided refund and cancellation policies say "Not
  // decided"; nothing is assumed in their place, and nothing is written here.
  const fees = flat(read("app/staff/finance/fees/page.tsx"));
  assert.ok(fees.includes("Not decided"));
  const catalogs = flat(read("app/staff/catalogs.tsx"));
  assert.ok(catalogs.includes("export function JurisdictionPaymentsAndFees("));
  // The approvals center's four tabs.
  const approvals = flat(read("app/staff/approvals/page.tsx"));
  for (const tab of [
    "Pending decisions",
    "Configuration",
    "History",
    "Diagnostics",
  ]) {
    assert.ok(approvals.includes(tab), tab);
  }
  // Payment reviews use the existing release and refund writes on the
  // payment record, then resolve; no new money path.
  const reviews = codeOf(read("app/staff/finance/exceptions/page.tsx"));
  assert.ok(reviews.includes("#release"));
  assert.ok(reviews.includes("#refund"));
  assert.doesNotMatch(
    reviews,
    /staff_request_refund|staff_request_release|\.rpc\(/,
  );
  // The payment record: the money summary and the refunds first, the ledger
  // and the provider events collapsed under one summary.
  const payment = flat(read("app/staff/finance/[payment]/page.tsx"));
  assert.ok(payment.includes("moneySummaryOf(payment)"));
  assert.ok(
    payment.includes(
      '<details className="st-tech"> <summary>Payment record, ledger and provider events</summary>',
    ),
  );
  // The new CSS rules exist (no inline style anywhere).
  const css = read("app/styles/product-staff.css");
  for (const rule of [
    ".W.st .st-refund {",
    ".W.st .st-decide {",
    ".W.st .st-ntf-area {",
  ]) {
    assert.ok(css.includes(rule), rule);
  }
});
