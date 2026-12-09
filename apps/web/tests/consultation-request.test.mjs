// MVP-001 S6: the consultation request review, creation, withdrawal and the
// client's request reads, driven through fake ports that answer exactly as
// the trusted sources and the database's own functions do; the adapter's
// strict answer readers; and the fixed-wording, banned-claims and route
// checks over every S6 string and page. Every attorney, client, Intake,
// Referral, option code, currency and amount is synthetic test data (XTS is
// the ISO 4217 testing code).

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { test } from "node:test";

import {
  createConsultationRequest,
  INITIAL_REQUEST_STATE,
  INITIAL_WITHDRAW_STATE,
  INTAKE_REQUEST_COLUMNS,
  optionValueOf,
  PREVIEW_COLUMNS,
  REQUEST_COLUMNS,
  REQUEST_STATES,
  requestPathFor,
  requestReviewPathFor,
  requestReviewQueryOf,
  resolveConsultationRequest,
  resolveIntakeRequests,
  resolveRequestReview,
  resolveReviewMatter,
  REVIEW_COLUMNS,
  messageLength,
  MESSAGE_CEILING,
  submittedMessage,
  withdrawConsultationRequest,
} from "../src/application/consultation-request.ts";
import {
  createAnswerOf,
  createRequestWrites,
  withdrawAnswerOf,
} from "../src/infrastructure/requests/consultation-request-adapter.ts";
import * as labels from "../src/presentation/request-labels.ts";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
function filesIn(directory) {
  return readdirSync(new URL(directory, appRoot), { recursive: true })
    .map((file) => `${directory}${file.replaceAll("\\", "/")}`)
    .filter((file) => statSync(new URL(file, appRoot)).isFile())
    .sort();
}
const importsOf = (source) =>
  [
    ...source.matchAll(
      /^\s*import\s+(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/gm,
    ),
  ].map((m) => m[1]);

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ACCOUNT = id(101);
const USER = id(201);
const CLIENT = id(301);
const INTAKE = id(401);
const REFERRAL = id(801);
const OTHER_REFERRAL = id(802);
const REQUEST = id(901);
// DEV-001 release 6 (pass 17b): the Referral's attorney and jurisdiction.
const ATTORNEY = id(501);
const JURISDICTION = id(601);
// An instant as the Review checks it (ISO 8601, UTC).
const ISO = (timestamp) => new Date(timestamp).toISOString();
const T = (hour, minute = 0) =>
  `2026-11-20T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00+00:00`;

const rows = (list) => ({ kind: "rows", rows: list });
const UNREADABLE = Object.freeze({ kind: "unreadable" });

const BANNED =
  /best match|recommended attorney|perfect attorney|ai-selected|ai selected|right lawyer for you|best attorney|rosuno recommends|top rated|top-rated|(?<!which )law (definitely )?applies|is the governing law|approved by the|licensed by the|live in your state|guarantee/i;

function reviewRow(overrides = {}) {
  return {
    referral_id: REFERRAL,
    attorney_display_name: "Synthetic Attorney",
    request_path: "scheduled",
    request_id: null,
    requestable: true,
    // MVP-001 S6 PS-A3: the message maximum (none by default).
    message_maximum_characters: null,
    ...overrides,
  };
}

const OPTIONS = [
  { modality: "synthetic_audio", duration_minutes: 30 },
  { modality: "synthetic_video", duration_minutes: 30 },
  { modality: "synthetic_video", duration_minutes: 60 },
];

// DEV-001 release 6 (pass 17b) re-pin: the attorney's public start times
// (public_attorney_booking_starts), which the fake answers for the range
// asked; the Review checks exactly the chosen start against them.
const STARTS = [
  { slot_start: T(10), slot_end: T(10, 30) },
  { slot_start: T(10, 30), slot_end: T(11) },
];

function bookingRow(overrides = {}) {
  return {
    referral_id: REFERRAL,
    attorney_id: ATTORNEY,
    jurisdiction_id: JURISDICTION,
    request_path: "scheduled",
    requestable: true,
    ...overrides,
  };
}

function previewRow(overrides = {}) {
  return {
    outcome: "priced",
    attorney_listed_price_minor: 5000,
    client_fee_minor: 175,
    tax_or_other_required_fee_minor: 0,
    total_client_amount_minor: 5175,
    currency_code: "XTS",
    quote_validity_seconds: 900,
    ...overrides,
  };
}

const REFUSED_PREVIEW = (outcome) =>
  previewRow({
    outcome,
    attorney_listed_price_minor: null,
    client_fee_minor: null,
    tax_or_other_required_fee_minor: null,
    total_client_amount_minor: null,
    currency_code: null,
    quote_validity_seconds: null,
  });

function requestRow(overrides = {}) {
  return {
    request_id: REQUEST,
    state: "slot_held",
    expired_due: false,
    request_path: "scheduled",
    attorney_display_name: "Synthetic Attorney",
    requested_modality: "synthetic_video",
    duration_minutes: 30,
    slot_start_at: T(10),
    slot_end_at: T(10, 30),
    response_deadline_at: T(9),
    created_at: T(8),
    attorney_listed_price_minor: 5000,
    client_fee_minor: 175,
    tax_or_other_required_fee_minor: 0,
    total_client_amount_minor: 5175,
    currency_code: "XTS",
    quote_valid_until: T(8, 15),
    // MVP-001 S6 PS-A3: the client's own message (none by default).
    client_message: null,
    ...overrides,
  };
}

function harness(overrides = {}) {
  const calls = [];
  const state = {
    subject: ACCOUNT,
    contexts: ["client"],
    users: [{ id: USER, auth_user_id: ACCOUNT, account_state: "active" }],
    profiles: [{ id: CLIENT, user_id: USER }],
    intakes: [
      {
        id: INTAKE,
        client_id: CLIENT,
        state: "submitted",
        created_at: T(5),
        closed_at: null,
      },
    ],
    review: [reviewRow()],
    options: OPTIONS,
    booking: [bookingRow()],
    starts: STARTS,
    preview: [previewRow()],
    request: [requestRow()],
    intakeRequests: [],
    environment: [{ environment_class: "development", project_ref: null }],
    configuredClass: "development",
    createAnswer: {
      kind: "answer",
      outcome: "created",
      requestId: REQUEST,
      problem: null,
    },
    withdrawAnswer: { kind: "answer", outcome: "withdrawn" },
    ...overrides,
  };
  const clientIntake = {
    session: { currentSubject: async () => state.subject },
    contexts: { contextsOf: async () => state.contexts },
    account: {
      currentAccount: async () => ({
        kind: "user",
        id: state.subject,
        emailConfirmedAt: "2026-11-01T00:00:00Z",
      }),
    },
    reads: async () => ({
      usersOf: async (a) =>
        rows(state.users.filter((u) => u.auth_user_id === a)),
      clientProfilesOf: async (u) =>
        rows(state.profiles.filter((p) => p.user_id === u)),
      intakesOf: async () => rows(state.intakes),
      intakeOf: async (c, intake) =>
        rows(state.intakes.filter((i) => i.client_id === c && i.id === intake)),
      latestRevisionSummaryOf: async () => rows([]),
      latestRevisionOf: async () => rows([]),
      questionSets: async () => rows([]),
      assessmentsOf: async () => rows([]),
      practiceAreas: async () => rows([]),
      jurisdictions: async () => rows([]),
      suggestionsOf: async () => rows([]),
    }),
    writes: async () => ({}),
  };
  const sources = {
    session: { currentSubject: async () => state.subject },
    clientIntake,
    reads: async () => ({
      review: async (referral) => {
        calls.push(["review", referral]);
        return state.review === null ? UNREADABLE : rows(state.review);
      },
      options: async (referral) => {
        calls.push(["options", referral]);
        return rows(state.options);
      },
      // DEV-001 release 6 (pass 17b) re-pin: no request_slot_starts; the
      // Referral's attorney and jurisdiction, and the public start times of
      // the range asked (the end the start plus 30 minutes, as STARTS).
      booking: async (referral) => {
        calls.push(["booking", referral]);
        return state.booking === null ? UNREADABLE : rows(state.booking);
      },
      bookingStarts: async (input) => {
        calls.push(["bookingStarts", input]);
        return state.starts === null
          ? UNREADABLE
          : rows(
              state.starts.filter(
                (start) =>
                  Date.parse(start.slot_start) >= Date.parse(input.from) &&
                  Date.parse(start.slot_start) < Date.parse(input.to),
              ),
            );
      },
      preview: async (input) => {
        calls.push(["preview", input]);
        return rows(state.preview);
      },
      request: async (request) => {
        calls.push(["request", request]);
        return rows(state.request);
      },
      intakeRequests: async (intake) => {
        calls.push(["intakeRequests", intake]);
        return rows(state.intakeRequests);
      },
      environmentIdentity: async () => {
        calls.push(["environmentIdentity"]);
        return rows(state.environment);
      },
    }),
    writes: async () => ({
      createRequest: async (input) => {
        calls.push(["createRequest", input]);
        return state.createAnswer;
      },
      withdrawRequest: async (request) => {
        calls.push(["withdrawRequest", request]);
        return state.withdrawAnswer;
      },
    }),
    environment: () => ({
      configuredClass: state.configuredClass,
      expectedProjectRef: null,
    }),
  };
  return { sources, calls, state };
}

function form(fields) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    for (const entry of Array.isArray(value) ? value : [value]) {
      data.append(name, entry);
    }
  }
  return data;
}

const query = (values) => requestReviewQueryOf(values);

// ---------------------------------------------------------------------------
// The review page
// ---------------------------------------------------------------------------

// DEV-001 release 6 (pass 17b) re-pin: and the listed price shown with the
// choice; the start may also be the panel's UTC minute ("YYYYMMDDHHMM").
test("S6-1. the review query reads only its four values: the Referral is required, and a present but malformed option, start time or price is reported as invalid, never broadened", () => {
  assert.deepEqual(query({ referral: REFERRAL }), {
    referralId: REFERRAL,
    option: null,
    slotStart: null,
    price: null,
  });
  assert.deepEqual(
    query({ referral: REFERRAL, option: "synthetic_video-30", slot: T(10) }),
    {
      referralId: REFERRAL,
      option: { modality: "synthetic_video", durationMinutes: 30 },
      slotStart: T(10),
      price: null,
    },
  );
  assert.deepEqual(
    query({
      referral: REFERRAL,
      option: "synthetic_video-30",
      slot: "202611201030",
      price: "5000-xts",
    }),
    {
      referralId: REFERRAL,
      option: { modality: "synthetic_video", durationMinutes: 30 },
      slotStart: "2026-11-20T10:30:00.000Z",
      price: { minor: 5000, currency: "XTS" },
    },
  );
  for (const price of [
    "5000",
    "5000-XTS",
    "0-xts",
    "05000-xts",
    "5000-xt",
    "1000000000001-xts",
    ["5000-xts", "5000-xts"],
  ]) {
    assert.equal(
      query({ referral: REFERRAL, price }).price,
      "invalid",
      String(price),
    );
  }
  for (const slot of ["202611201060", "202611311000", "20261120103"]) {
    assert.equal(
      query({ referral: REFERRAL, slot }).slotStart,
      "invalid",
      slot,
    );
  }
  for (const referral of [
    undefined,
    "x",
    [REFERRAL, REFERRAL],
    "ABCDEF01-2345-4678-9ABC-DEF012345678",
  ]) {
    assert.equal(query({ referral }).referralId, null, String(referral));
  }
  for (const option of [
    "synthetic video-30",
    "Synthetic_video-30",
    "synthetic_video-0",
    "synthetic_video-1441",
    "synthetic_video-30.5",
    "synthetic_video",
    "-30",
    ["synthetic_video-30", "synthetic_video-60"],
  ]) {
    assert.equal(
      query({ referral: REFERRAL, option }).option,
      "invalid",
      String(option),
    );
  }
  for (const slot of ["tomorrow", "2026-11-20 10:00", [T(10), T(11)]]) {
    assert.equal(
      query({ referral: REFERRAL, slot }).slotStart,
      "invalid",
      String(slot),
    );
  }
  assert.equal(
    optionValueOf({ modality: "synthetic_audio", durationMinutes: 60 }),
    "synthetic_audio-60",
  );
  assert.equal(
    requestReviewPathFor(REFERRAL),
    `/client/requests/new?referral=${REFERRAL}`,
  );
  assert.equal(requestPathFor(REQUEST), `/client/requests/${REQUEST}`);
});

test("S6-2. the review answers not-found for a malformed, unknown or foreign Referral (the database answers no row alike), sign-in for an anonymous visitor, denied for a non-client, the existing Request when one was made, not-requestable when the database says so, and unavailable for any unexpected row", async () => {
  assert.deepEqual(
    await resolveRequestReview(harness().sources, query({ referral: "x" })),
    { status: "not-found" },
  );
  const unknown = harness({ review: [] });
  assert.deepEqual(
    await resolveRequestReview(
      unknown.sources,
      query({ referral: OTHER_REFERRAL }),
    ),
    { status: "not-found" },
  );
  assert.deepEqual(unknown.calls, [["review", OTHER_REFERRAL]]);
  assert.deepEqual(
    await resolveRequestReview(
      harness({ subject: null }).sources,
      query({ referral: REFERRAL }),
    ),
    { status: "sign-in-required" },
  );
  assert.deepEqual(
    await resolveRequestReview(
      harness({ contexts: ["attorney"] }).sources,
      query({ referral: REFERRAL }),
    ),
    { status: "denied" },
  );
  assert.deepEqual(
    await resolveRequestReview(
      harness({
        review: [reviewRow({ request_id: REQUEST, requestable: false })],
      }).sources,
      query({ referral: REFERRAL }),
    ),
    { status: "requested", requestHref: `/client/requests/${REQUEST}` },
  );
  assert.deepEqual(
    await resolveRequestReview(
      harness({ review: [reviewRow({ requestable: false })] }).sources,
      query({ referral: REFERRAL }),
    ),
    { status: "not-requestable" },
  );
  for (const review of [
    null,
    [reviewRow(), reviewRow()],
    [{ ...reviewRow(), extra: 1 }],
    [reviewRow({ referral_id: OTHER_REFERRAL })],
    [reviewRow({ request_path: "soon" })],
    [reviewRow({ requestable: "yes" })],
    [reviewRow({ request_id: REQUEST, requestable: true })],
    [reviewRow({ request_path: null, requestable: true })],
    // MVP-001 S6 PS-A3: a message maximum is null or an integer 1..20000.
    [reviewRow({ message_maximum_characters: 0 })],
    [reviewRow({ message_maximum_characters: 20001 })],
    [reviewRow({ message_maximum_characters: "100" })],
    [reviewRow({ message_maximum_characters: 10.5 })],
    [(({ message_maximum_characters: _m, ...rest }) => rest)(reviewRow())],
  ]) {
    assert.deepEqual(
      await resolveRequestReview(
        harness({ review }).sources,
        query({ referral: REFERRAL }),
      ),
      { status: "unavailable" },
      JSON.stringify(review),
    );
  }
  assert.deepEqual(REVIEW_COLUMNS, [
    "referral_id",
    "attorney_display_name",
    "request_path",
    "request_id",
    "requestable",
    "message_maximum_characters",
  ]);
});

test("S6-3. with no priced option (the shipped price-source seam) the review is ready with no options and asks for nothing else; options are read strictly", async () => {
  const { sources, calls } = harness({ options: [] });
  const view = await resolveRequestReview(
    sources,
    query({ referral: REFERRAL }),
  );
  assert.equal(view.status, "ready");
  assert.deepEqual(view.options, []);
  // DEV-001 release 6 (pass 17b) re-pin: nothing chosen is said, never
  // chosen for the client; the Referral's attorney and jurisdiction are read.
  assert.deepEqual(view.notice, { kind: "incomplete" });
  assert.equal(view.quote, null);
  assert.deepEqual(view.booking, {
    attorneyId: ATTORNEY,
    jurisdictionId: JURISDICTION,
  });
  assert.deepEqual(calls, [
    ["review", REFERRAL],
    ["options", REFERRAL],
    ["booking", REFERRAL],
  ]);
  for (const options of [
    [{ modality: "Synthetic", duration_minutes: 30 }],
    [{ modality: "synthetic_video", duration_minutes: 0 }],
    [{ modality: "synthetic_video", duration_minutes: "30" }],
    [{ ...OPTIONS[0], price: 1 }],
  ]) {
    assert.deepEqual(
      await resolveRequestReview(
        harness({ options }).sources,
        query({ referral: REFERRAL }),
      ),
      { status: "unavailable" },
      JSON.stringify(options),
    );
  }
});

// DEV-001 release 6 (pass 17b) re-pin (decision register row 39; hosted E2E
// r119 D1): the Review lists no start times; it checks exactly the start
// chosen (the public start times of the Referral's attorney for that option
// over the minute that starts there) and the price shown with the choice,
// and says what changed instead of choosing for the client.
test("S6-4. a choice must be one of the options offered and, scheduled, exactly a start still bookable; only a complete, current choice asks for the database's quote, with exactly the checked values; a changed time or price is a notice, never a substitute; the quote's refusals become fixed views and a malformed quote is unavailable", async () => {
  // Scheduled without its start: nothing more is read.
  const offered = harness();
  const optionOnly = await resolveRequestReview(
    offered.sources,
    query({ referral: REFERRAL, option: "synthetic_video-30" }),
  );
  assert.deepEqual(optionOnly.notice, { kind: "incomplete" });
  assert.deepEqual(optionOnly.option, {
    modality: "synthetic_video",
    durationMinutes: 30,
  });
  assert.equal(optionOnly.quote, null);
  assert.equal("slotStarts" in optionOnly, false);
  assert.deepEqual(offered.calls.at(-1), ["booking", REFERRAL]);
  const complete = harness();
  const view = await resolveRequestReview(
    complete.sources,
    query({
      referral: REFERRAL,
      option: "synthetic_video-30",
      slot: T(10, 30),
    }),
  );
  assert.equal(view.notice, null);
  assert.equal(view.slotStart, ISO(T(10, 30)));
  assert.deepEqual(view.price, { minor: 5000, currency: "XTS" });
  assert.deepEqual(view.quote, {
    status: "priced",
    validitySeconds: 900,
    listedPriceMinor: 5000,
    clientFeeMinor: 175,
    otherFeeMinor: 0,
    totalMinor: 5175,
    currency: "XTS",
  });
  assert.deepEqual(complete.calls.slice(-2), [
    [
      "bookingStarts",
      {
        attorneyId: ATTORNEY,
        jurisdictionId: JURISDICTION,
        modality: "synthetic_video",
        durationMinutes: 30,
        from: ISO(T(10, 30)),
        to: ISO(T(10, 31)),
      },
    ],
    [
      "preview",
      {
        referralId: REFERRAL,
        path: "scheduled",
        modality: "synthetic_video",
        durationMinutes: 30,
        slotStart: ISO(T(10, 30)),
      },
    ],
  ]);
  // The price shown with the choice: the same price is no notice; another
  // is said (from the price shown to the price now), with nothing chosen
  // for the client.
  const same = await resolveRequestReview(
    harness().sources,
    query({
      referral: REFERRAL,
      option: "synthetic_video-30",
      slot: "202611201030",
      price: "5000-xts",
    }),
  );
  assert.equal(same.notice, null);
  const changed = await resolveRequestReview(
    harness().sources,
    query({
      referral: REFERRAL,
      option: "synthetic_video-30",
      slot: T(10, 30),
      price: "4500-xts",
    }),
  );
  assert.deepEqual(changed.notice, {
    kind: "price-changed",
    from: { minor: 4500, currency: "XTS" },
    to: { minor: 5000, currency: "XTS" },
  });
  assert.deepEqual(changed.price, { minor: 4500, currency: "XTS" });
  assert.equal(changed.slotStart, ISO(T(10, 30)));
  // Not offered: the option, or exactly that start; no quote is asked for
  // and nothing else is chosen.
  for (const [values, kind] of [
    [{ option: "synthetic_video-90" }, "option-unavailable"],
    [{ option: "synthetic_text-30" }, "option-unavailable"],
    [{ option: "bad option" }, "invalid"],
    [{ option: "synthetic_video-30", slot: T(12) }, "slot-unavailable"],
    [{ option: "synthetic_video-30", slot: T(10, 15) }, "slot-unavailable"],
    [{ option: "synthetic_video-30", slot: "noon" }, "invalid"],
    [{ option: "synthetic_video-30", price: "50" }, "invalid"],
    [{ slot: T(10) }, "incomplete"],
  ]) {
    const refused = harness();
    const answer = await resolveRequestReview(
      refused.sources,
      query({ referral: REFERRAL, ...values }),
    );
    assert.deepEqual(answer.notice, { kind }, JSON.stringify(values));
    assert.equal(answer.quote, null);
    assert.equal(
      refused.calls.some((c) => c[0] === "preview"),
      false,
    );
    if (kind === "slot-unavailable") {
      assert.equal(answer.slotStart, ISO(values.slot));
    }
  }
  // A start that cannot be checked now (the starts or the Referral's
  // attorney unreadable) is said, never assumed.
  for (const overrides of [{ starts: null }, { booking: null }]) {
    const unverified = await resolveRequestReview(
      harness(overrides).sources,
      query({
        referral: REFERRAL,
        option: "synthetic_video-30",
        slot: T(10),
      }),
    );
    assert.deepEqual(
      unverified.notice,
      { kind: "unverified" },
      JSON.stringify(overrides),
    );
    assert.equal(unverified.quote, null);
  }
  // Instant: no start time is read; a start time is invalid.
  const instantHarness = harness({
    review: [reviewRow({ request_path: "instant" })],
  });
  const instantView = await resolveRequestReview(
    instantHarness.sources,
    query({ referral: REFERRAL, option: "synthetic_audio-30" }),
  );
  assert.equal(instantView.notice, null);
  assert.equal(
    instantHarness.calls.some((c) => c[0] === "bookingStarts"),
    false,
  );
  assert.equal(instantHarness.calls.at(-1)[1].slotStart, null);
  assert.deepEqual(
    (
      await resolveRequestReview(
        harness({ review: [reviewRow({ request_path: "instant" })] }).sources,
        query({
          referral: REFERRAL,
          option: "synthetic_audio-30",
          slot: T(10),
        }),
      )
    ).notice,
    { kind: "invalid" },
  );
  // Refusals and malformed quotes.
  for (const [outcome, status] of [
    ["price_unavailable", "pricing-unavailable"],
    ["price_not_permitted", "option-unavailable"],
    ["duration_not_permitted", "option-unavailable"],
    ["modality_not_permitted", "option-unavailable"],
    ["policy_unavailable", "configuration-unavailable"],
    ["not_available", "not-available"],
    ["invalid", "unavailable"],
    ["not_found", "unavailable"],
    ["already_requested", "unavailable"],
  ]) {
    const answer = await resolveRequestReview(
      harness({
        review: [reviewRow({ request_path: "instant" })],
        preview: [REFUSED_PREVIEW(outcome)],
      }).sources,
      query({ referral: REFERRAL, option: "synthetic_audio-30" }),
    );
    assert.deepEqual(answer.quote, { status }, outcome);
  }
  for (const preview of [
    [],
    [previewRow(), previewRow()],
    [previewRow({ outcome: "quoted" })],
    [previewRow({ attorney_listed_price_minor: 0 })],
    [previewRow({ attorney_listed_price_minor: -5 })],
    [previewRow({ total_client_amount_minor: 10 })],
    [previewRow({ currency_code: "xts" })],
    [previewRow({ quote_validity_seconds: 30 })],
    [{ ...previewRow(), platform_fee_minor: 500 }],
    [{ ...REFUSED_PREVIEW("price_unavailable"), currency_code: "XTS" }],
  ]) {
    const answer = await resolveRequestReview(
      harness({ review: [reviewRow({ request_path: "instant" })], preview })
        .sources,
      query({ referral: REFERRAL, option: "synthetic_audio-30" }),
    );
    assert.deepEqual(
      answer.quote,
      { status: "unavailable" },
      JSON.stringify(preview),
    );
  }
  assert.deepEqual(PREVIEW_COLUMNS, [
    "outcome",
    "attorney_listed_price_minor",
    "client_fee_minor",
    "tax_or_other_required_fee_minor",
    "total_client_amount_minor",
    "currency_code",
    "quote_validity_seconds",
  ]);
});

// ---------------------------------------------------------------------------
// Creation
// ---------------------------------------------------------------------------

// DEV-001 release 6 (pass 17b) re-pin (decision register row 39): the form
// also sends the listed price and the total the Review showed; before the
// write, exactly the start chosen must still be bookable and the database's
// quote must still be that price and total, or nothing is sent.
test("S6-5. confirming a request checks every field once, the verified client, exactly the start chosen, the price and total shown and the environment binding, sends exactly the checked values, and reports only the database's fixed outcome", async () => {
  const valid = {
    referral: REFERRAL,
    path: "scheduled",
    modality: "synthetic_video",
    duration: "30",
    slot: T(10),
    price: "5000-xts",
    total: "5175-xts",
  };
  const { sources, calls } = harness();
  assert.deepEqual(await createConsultationRequest(sources, form(valid)), {
    status: "created",
    requestId: REQUEST,
  });
  assert.deepEqual(calls.at(-1), [
    "createRequest",
    {
      referralId: REFERRAL,
      path: "scheduled",
      modality: "synthetic_video",
      durationMinutes: 30,
      slotStart: T(10),
      // MVP-001 S6 PS-A3: no message was given.
      message: null,
    },
  ]);
  // The checks before the write: exactly the start, then the quote.
  assert.deepEqual(
    calls.filter((c) => c[0] === "bookingStarts" || c[0] === "preview"),
    [
      [
        "bookingStarts",
        {
          attorneyId: ATTORNEY,
          jurisdictionId: JURISDICTION,
          modality: "synthetic_video",
          durationMinutes: 30,
          from: ISO(T(10)),
          to: ISO(T(10, 1)),
        },
      ],
      [
        "preview",
        {
          referralId: REFERRAL,
          path: "scheduled",
          modality: "synthetic_video",
          durationMinutes: 30,
          slotStart: T(10),
        },
      ],
    ],
  );
  // A start no longer bookable, or a price or total no longer the quote's:
  // nothing is sent, and the client is told.
  for (const [overrides, fields, status] of [
    [{ starts: [STARTS[1]] }, valid, "slot-unavailable"],
    [{}, { ...valid, slot: T(12) }, "slot-unavailable"],
    [{ starts: null }, valid, "unavailable"],
    [{ booking: null }, valid, "unavailable"],
    [{}, { ...valid, price: "4500-xts" }, "price-changed"],
    [{}, { ...valid, total: "5100-xts" }, "price-changed"],
    [
      { preview: [previewRow({ attorney_listed_price_minor: 5100 })] },
      valid,
      "price-changed",
    ],
    [
      { preview: [previewRow({ currency_code: "XXX" })] },
      { ...valid, price: "5000-xts", total: "5175-xts" },
      "price-changed",
    ],
    [
      { preview: [REFUSED_PREVIEW("price_unavailable")] },
      valid,
      "pricing-unavailable",
    ],
    [
      { preview: [REFUSED_PREVIEW("duration_not_permitted")] },
      valid,
      "option-unavailable",
    ],
    [{ preview: [] }, valid, "unavailable"],
  ]) {
    const stopped = harness(overrides);
    assert.deepEqual(
      await createConsultationRequest(stopped.sources, form(fields)),
      { status },
      JSON.stringify([overrides, fields]),
    );
    assert.equal(
      stopped.calls.some((c) => c[0] === "createRequest"),
      false,
    );
  }
  const answer = (outcome, problem = null) => ({
    kind: "answer",
    outcome,
    requestId: null,
    problem,
  });
  for (const [createAnswer, status] of [
    [answer("invalid"), "invalid"],
    [answer("not_found"), "not-found"],
    [answer("intake_not_ready"), "intake-not-ready"],
    [answer("already_requested"), "already-requested"],
    [answer("not_available", "hold_conflict"), "slot-unavailable"],
    [answer("not_available", "notice"), "slot-unavailable"],
    [answer("not_available", "blackout"), "slot-unavailable"],
    [answer("not_available", "intent_off"), "not-available"],
    [answer("not_available", "not_eligible"), "not-available"],
    // DEV-001 release 6 staging fixes (D-B).
    [answer("not_available", "practice_area_mismatch"), "matter-mismatch"],
    [answer("not_available"), "not-available"],
    [answer("too_late"), "slot-unavailable"],
    [answer("price_unavailable"), "pricing-unavailable"],
    [answer("price_not_permitted"), "option-unavailable"],
    [answer("duration_not_permitted"), "option-unavailable"],
    [answer("modality_not_permitted"), "option-unavailable"],
    [answer("policy_unavailable"), "configuration-unavailable"],
    [answer("cap_reached"), "cap-reached"],
    // DEV-001 release 6 staging fixes (CORRECTIONS-SPEC items 3, 4, 11 and
    // 12): the client's own overlap, the attorney's Talk Now covering the
    // time, and the refusals naming the client's own Request (an unnamed or
    // malformed one is unknown).
    [answer("not_available", "client_overlap"), "client-overlap"],
    [answer("not_available", "consultation_conflict"), "slot-unavailable"],
    [answer("payment_pending"), "outcome-unknown"],
    [{ ...answer("payment_pending"), requestId: "x" }, "outcome-unknown"],
    [answer("talk_now_open"), "outcome-unknown"],
    [answer("created"), "outcome-unknown"],
    [{ ...answer("created"), requestId: "x" }, "outcome-unknown"],
    [answer("priced"), "outcome-unknown"],
    [UNREADABLE, "outcome-unknown"],
    [{ kind: "rejected" }, "unavailable"],
  ]) {
    assert.deepEqual(
      await createConsultationRequest(
        harness({ createAnswer }).sources,
        form(valid),
      ),
      { status },
      JSON.stringify(createAnswer),
    );
  }
  for (const [outcome, status] of [
    ["payment_pending", "payment-pending"],
    ["talk_now_open", "talk-now-open"],
  ]) {
    const named = harness({
      createAnswer: { ...answer(outcome), requestId: OTHER_REFERRAL },
    });
    assert.deepEqual(
      await createConsultationRequest(named.sources, form(valid)),
      { status, requestId: OTHER_REFERRAL },
    );
  }
  // Malformed or repeated fields are refused before anything is read.
  for (const fields of [
    { ...valid, path: "soon" },
    { ...valid, modality: "Synthetic Video" },
    { ...valid, duration: "0" },
    { ...valid, duration: "1441" },
    { ...valid, duration: "30.5" },
    { ...valid, duration: "030" },
    { ...valid, slot: "noon" },
    { ...valid, referral: "x" },
    { ...valid, referral: [REFERRAL, OTHER_REFERRAL] },
    (({ slot: _s, ...rest }) => rest)(valid),
    { ...valid, path: "instant" },
    (({ modality: _m, ...rest }) => rest)(valid),
    // DEV-001 release 6 (pass 17b): the price and total shown, each once,
    // each a price with its currency, in one currency.
    (({ price: _p, ...rest }) => rest)(valid),
    (({ total: _t, ...rest }) => rest)(valid),
    { ...valid, price: "5000" },
    { ...valid, total: "5175-XTS" },
    { ...valid, price: ["5000-xts", "5000-xts"] },
    { ...valid, total: "5175-usd" },
  ]) {
    const fresh = harness();
    assert.deepEqual(
      await createConsultationRequest(fresh.sources, form(fields)),
      {
        status: "invalid",
      },
    );
    assert.deepEqual(fresh.calls, []);
  }
  // Instant: no start time is sent.
  const instant = harness();
  assert.equal(
    (
      await createConsultationRequest(
        instant.sources,
        form(
          (({ slot: _s, ...rest }) => ({ ...rest, path: "instant" }))(valid),
        ),
      )
    ).status,
    "created",
  );
  assert.equal(instant.calls.at(-1)[1].slotStart, null);
  // An unrecorded or mismatched environment refuses before the write.
  for (const overrides of [
    { environment: [{ environment_class: "unrecorded", project_ref: null }] },
    { configuredClass: "staging" },
    { environment: [] },
  ]) {
    const refused = harness(overrides);
    assert.deepEqual(
      await createConsultationRequest(refused.sources, form(valid)),
      {
        status: "unavailable",
      },
    );
    assert.equal(
      refused.calls.some((c) => c[0] === "createRequest"),
      false,
    );
  }
  assert.deepEqual(
    await createConsultationRequest(
      harness({ subject: null }).sources,
      form(valid),
    ),
    { status: "sign-in-required" },
  );
  assert.deepEqual(
    await createConsultationRequest(
      harness({ contexts: ["attorney"] }).sources,
      form(valid),
    ),
    { status: "denied" },
  );
  assert.deepEqual(await createConsultationRequest(sources, null), {
    status: "unavailable",
  });
  assert.deepEqual(INITIAL_REQUEST_STATE, { status: "idle" });
});

// ---------------------------------------------------------------------------
// One Request and withdrawal
// ---------------------------------------------------------------------------

test("S6-6. a Request shows exactly the database's fields; an undecided Request past its server deadline is shown expired from the database's own flag and is not withdrawable; another client's or an unknown Request is not found; an unexpected row is unavailable", async () => {
  const { sources, calls } = harness();
  const view = await resolveConsultationRequest(sources, REQUEST);
  assert.equal(view.status, "ready");
  assert.equal(view.displayState, "slot_held");
  assert.equal(view.withdrawable, true);
  assert.deepEqual(view.request.amounts, {
    listedPriceMinor: 5000,
    clientFeeMinor: 175,
    otherFeeMinor: 0,
    totalMinor: 5175,
    currency: "XTS",
  });
  assert.equal(view.request.durationMinutes, 30);
  assert.deepEqual(calls, [["request", REQUEST]]);
  const due = await resolveConsultationRequest(
    harness({ request: [requestRow({ expired_due: true })] }).sources,
    REQUEST,
  );
  assert.deepEqual([due.displayState, due.withdrawable], ["expired", false]);
  for (const state of ["accepted", "declined", "expired", "cancelled"]) {
    const ended = await resolveConsultationRequest(
      harness({ request: [requestRow({ state })] }).sources,
      REQUEST,
    );
    assert.deepEqual([ended.displayState, ended.withdrawable], [state, false]);
  }
  const instant = await resolveConsultationRequest(
    harness({
      request: [
        requestRow({
          state: "created",
          request_path: "instant",
          slot_start_at: null,
          slot_end_at: null,
        }),
      ],
    }).sources,
    REQUEST,
  );
  assert.equal(instant.withdrawable, true);
  const notFound = harness({ request: [] });
  assert.deepEqual(
    await resolveConsultationRequest(notFound.sources, id(999)),
    {
      status: "not-found",
    },
  );
  const malformedId = harness();
  assert.deepEqual(await resolveConsultationRequest(malformedId.sources, "x"), {
    status: "not-found",
  });
  assert.deepEqual(malformedId.calls, []);
  for (const request of [
    [requestRow(), requestRow()],
    [{ ...requestRow(), platform_fee_minor: 500 }],
    [requestRow({ request_id: id(998) })],
    [requestRow({ state: "pending" })],
    [requestRow({ state: "accepted", expired_due: true })],
    [requestRow({ request_path: "instant" })],
    [requestRow({ slot_end_at: null })],
    [requestRow({ requested_modality: "Video Call" })],
    [requestRow({ currency_code: null })],
    [requestRow({ attorney_listed_price_minor: 0 })],
    [requestRow({ response_deadline_at: "soon" })],
    // MVP-001 S6 PS-A3: a message is null or non-blank text within the
    // ceiling.
    [requestRow({ client_message: "   " })],
    [requestRow({ client_message: "" })],
    [requestRow({ client_message: 42 })],
    [requestRow({ client_message: "m".repeat(20001) })],
    [(({ client_message: _m, ...rest }) => rest)(requestRow())],
  ]) {
    assert.deepEqual(
      await resolveConsultationRequest(harness({ request }).sources, REQUEST),
      { status: "unavailable" },
      JSON.stringify(request),
    );
  }
  assert.deepEqual(
    await resolveConsultationRequest(
      harness({ subject: null }).sources,
      REQUEST,
    ),
    { status: "sign-in-required" },
  );
  // MVP-001 S6 PS-A3: and the client's own message, last.
  assert.deepEqual(REQUEST_COLUMNS.length, 18);
  assert.equal(REQUEST_COLUMNS.at(-1), "client_message");
  assert.deepEqual(REQUEST_STATES, [
    "created",
    "payment_authorized",
    "slot_held",
    "awaiting_attorney",
    "accepted",
    "declined",
    "expired",
    "cancelled",
  ]);
});

test("S6-7. withdrawal checks its one field, the verified client and the environment binding, sends exactly the Request id, and reports only the database's fixed outcome", async () => {
  const { sources, calls } = harness();
  assert.deepEqual(
    await withdrawConsultationRequest(sources, form({ request: REQUEST })),
    { status: "withdrawn" },
  );
  assert.deepEqual(calls.at(-1), ["withdrawRequest", REQUEST]);
  for (const [withdrawAnswer, status] of [
    [{ kind: "answer", outcome: "expired" }, "expired"],
    [{ kind: "answer", outcome: "not_withdrawable" }, "not-withdrawable"],
    [{ kind: "answer", outcome: "not_found" }, "not-found"],
    [{ kind: "answer", outcome: "invalid" }, "invalid"],
    [{ kind: "answer", outcome: "cancelled" }, "outcome-unknown"],
    [UNREADABLE, "outcome-unknown"],
    [{ kind: "rejected" }, "unavailable"],
  ]) {
    assert.deepEqual(
      await withdrawConsultationRequest(
        harness({ withdrawAnswer }).sources,
        form({ request: REQUEST }),
      ),
      { status },
    );
  }
  for (const fields of [
    {},
    { request: "x" },
    { request: [REQUEST, REQUEST] },
  ]) {
    const fresh = harness();
    assert.deepEqual(
      await withdrawConsultationRequest(fresh.sources, form(fields)),
      {
        status: "invalid",
      },
    );
    assert.deepEqual(fresh.calls, []);
  }
  const mismatch = harness({ configuredClass: "staging" });
  assert.deepEqual(
    await withdrawConsultationRequest(
      mismatch.sources,
      form({ request: REQUEST }),
    ),
    { status: "unavailable" },
  );
  assert.equal(
    mismatch.calls.some((c) => c[0] === "withdrawRequest"),
    false,
  );
  assert.deepEqual(
    await withdrawConsultationRequest(
      harness({ contexts: ["attorney"] }).sources,
      form({ request: REQUEST }),
    ),
    { status: "denied" },
  );
  assert.deepEqual(INITIAL_WITHDRAW_STATE, { status: "idle" });
});

test("S6-8. the Intake's attempts carry each Request's state (expired when the database reports it due), its link, or whether a Request can still be made; the list is read strictly and in order", async () => {
  const attempt = (n, overrides = {}) => ({
    attempt_ordinal: n,
    referral_id: id(800 + n),
    request_id: null,
    state: null,
    expired_due: null,
    requestable: false,
    ...overrides,
  });
  const { sources, calls } = harness({
    intakeRequests: [
      attempt(1, {
        request_id: id(901),
        state: "slot_held",
        expired_due: true,
      }),
      attempt(2, {
        request_id: id(902),
        state: "cancelled",
        expired_due: false,
      }),
      attempt(3, { requestable: true }),
      attempt(4),
    ],
  });
  const view = await resolveIntakeRequests(sources, INTAKE);
  assert.deepEqual(view, {
    status: "ready",
    attempts: [
      {
        ordinal: 1,
        referralId: id(801),
        requestId: id(901),
        displayState: "expired",
        requestable: false,
      },
      {
        ordinal: 2,
        referralId: id(802),
        requestId: id(902),
        displayState: "cancelled",
        requestable: false,
      },
      {
        ordinal: 3,
        referralId: id(803),
        requestId: null,
        displayState: null,
        requestable: true,
      },
      {
        ordinal: 4,
        referralId: id(804),
        requestId: null,
        displayState: null,
        requestable: false,
      },
    ],
  });
  assert.deepEqual(calls, [["intakeRequests", INTAKE]]);
  assert.deepEqual(await resolveIntakeRequests(harness().sources, id(499)), {
    status: "not-found",
  });
  for (const intakeRequests of [
    [attempt(2)],
    [attempt(1), attempt(1)],
    [attempt(1, { state: "created" })],
    [attempt(1, { request_id: id(901), state: "pending", expired_due: false })],
    [
      attempt(1, {
        request_id: id(901),
        state: "created",
        expired_due: false,
        requestable: true,
      }),
    ],
    [{ ...attempt(1), outcome_code: null }],
  ]) {
    assert.deepEqual(
      await resolveIntakeRequests(harness({ intakeRequests }).sources, INTAKE),
      { status: "unavailable" },
      JSON.stringify(intakeRequests),
    );
  }
  assert.deepEqual(INTAKE_REQUEST_COLUMNS, [
    "attempt_ordinal",
    "referral_id",
    "request_id",
    "state",
    "expired_due",
    "requestable",
  ]);
});

test("S6-9. the adapter reads each write answer strictly: exactly one row of the function's own columns with a known outcome; a database error is rejected, anything else unreadable", () => {
  assert.deepEqual(
    createAnswerOf({
      data: [{ outcome: "created", request_id: REQUEST, problem: null }],
      error: null,
    }),
    { kind: "answer", outcome: "created", requestId: REQUEST, problem: null },
  );
  assert.deepEqual(
    createAnswerOf({
      data: [
        {
          outcome: "not_available",
          request_id: null,
          problem: "hold_conflict",
        },
      ],
      error: null,
    }),
    {
      kind: "answer",
      outcome: "not_available",
      requestId: null,
      problem: "hold_conflict",
    },
  );
  for (const result of [
    { data: [], error: null },
    { data: [{ outcome: "created", request_id: REQUEST }], error: null },
    {
      data: [{ outcome: "created", request_id: REQUEST, problem: null, x: 1 }],
      error: null,
    },
    {
      data: [{ outcome: "booked", request_id: null, problem: null }],
      error: null,
    },
    {
      data: [{ outcome: "created", request_id: 1, problem: null }],
      error: null,
    },
    { data: null, error: null },
    { data: null, error: { code: "08006" }, status: 503 },
    { data: null, error: { message: "x" }, status: 500 },
  ]) {
    assert.deepEqual(createAnswerOf(result), { kind: "unreadable" });
  }
  assert.deepEqual(
    createAnswerOf({ data: null, error: { code: "42501" }, status: 403 }),
    { kind: "rejected" },
  );
  assert.deepEqual(
    withdrawAnswerOf({ data: [{ outcome: "withdrawn" }], error: null }),
    { kind: "answer", outcome: "withdrawn" },
  );
  for (const result of [
    { data: [{ outcome: "cancelled" }], error: null },
    { data: [{ outcome: "withdrawn", extra: 1 }], error: null },
    { data: [], error: null },
  ]) {
    assert.deepEqual(withdrawAnswerOf(result), { kind: "unreadable" });
  }
  assert.deepEqual(
    withdrawAnswerOf({ data: null, error: { code: "55P03" }, status: 500 }),
    { kind: "rejected" },
  );
});

// ---------------------------------------------------------------------------
// Wording and routes
// ---------------------------------------------------------------------------

test("S6-10. wording: no S6 label, message or page text recommends, ranks or matches an attorney, claims a live or approved status, writes legal text or describes a payment step; the shipped seam's sentence is fixed; modality codes are shown as words, never through a fixed list; amounts carry their currency code", () => {
  const texts = [];
  for (const value of Object.values(labels)) {
    if (typeof value === "string") {
      texts.push(value);
    } else if (typeof value === "object" && value !== null) {
      for (const entry of Object.values(value)) {
        texts.push(typeof entry === "string" ? entry : entry.label);
      }
    }
  }
  for (const status of [
    "created",
    "invalid",
    "not-found",
    "intake-not-ready",
    "already-requested",
    "slot-unavailable",
    // DEV-001 release 6 (pass 17b) re-pin: the price shown changed.
    "price-changed",
    "not-available",
    "option-unavailable",
    "pricing-unavailable",
    "configuration-unavailable",
    "cap-reached",
    "outcome-unknown",
    "sign-in-required",
    "denied",
    "unavailable",
  ]) {
    const message = labels.requestMessage(
      status === "created" ? { status, requestId: REQUEST } : { status },
    );
    assert.ok(message !== null, status);
    texts.push(message.title, message.body);
  }
  for (const status of [
    "withdrawn",
    "expired",
    "not-withdrawable",
    "not-found",
    "invalid",
    "outcome-unknown",
    "sign-in-required",
    "denied",
    "unavailable",
  ]) {
    const message = labels.withdrawMessage({ status });
    assert.ok(message !== null, status);
    texts.push(message.title, message.body);
  }
  for (const status of [
    "pricing-unavailable",
    "option-unavailable",
    "configuration-unavailable",
    "not-available",
    "unavailable",
  ]) {
    texts.push(labels.quoteStatusText(status));
  }
  // DEV-001 release 6 (pass 17b) re-pin: the Review's notices, in the
  // reference's words ("This time is no longer available", "The price for
  // this consultation changed from $X to $Y"), never a substitute.
  for (const notice of [
    { kind: "incomplete" },
    { kind: "invalid" },
    { kind: "option-unavailable" },
    { kind: "slot-unavailable" },
    { kind: "unverified" },
    {
      kind: "price-changed",
      from: { minor: 9000, currency: "USD" },
      to: { minor: 9500, currency: "USD" },
    },
  ]) {
    const text = labels.noticeText(notice);
    assert.match(text, /Nothing (?:has been|was) sent|not one of the options/);
    texts.push(text);
  }
  assert.ok(
    labels
      .noticeText({ kind: "slot-unavailable" })
      .startsWith("This time is no longer available."),
  );
  assert.ok(
    labels
      .noticeText({
        kind: "price-changed",
        from: { minor: 9000, currency: "USD" },
        to: { minor: 9500, currency: "USD" },
      })
      .startsWith("The price for this consultation changed from $90 to $95."),
  );
  assert.equal(labels.listPriceText(9000, "USD"), "$90");
  assert.equal(labels.listPriceText(9250, "USD"), "$92.50");
  assert.equal(
    labels.lengthPriceText([
      { minor: 9000, currency: "USD" },
      { minor: 7500, currency: "USD" },
    ]),
    "from $75",
  );
  assert.equal(labels.requestMessage({ status: "idle" }), null);
  assert.equal(labels.withdrawMessage({ status: "idle" }), null);
  const pageFiles = [
    "app/client/requests/new/page.tsx",
    "app/client/requests/new/forms.tsx",
    "app/client/requests/[request]/page.tsx",
    "app/client/requests/[request]/forms.tsx",
    "src/presentation/request-labels.ts",
    "src/application/consultation-request.ts",
  ];
  for (const file of pageFiles) {
    texts.push(codeOf(read(file)));
  }
  for (const text of texts) {
    assert.doesNotMatch(text, BANNED, text.slice(0, 120));
    assert.doesNotMatch(
      text,
      /legal advice|disclaim|liabilit|warrant|terms of (?:use|service)|privacy policy|cookie policy|refund|charged|card|payment authori[sz]ed|pay now/i,
      text.slice(0, 120),
    );
  }
  assert.equal(
    labels.PRICING_NOT_AVAILABLE,
    "This attorney's consultation pricing is not yet available, so a request cannot be made.",
  );
  assert.equal(
    labels.modalityText("synthetic_video_call"),
    "Synthetic video call",
  );
  assert.equal(labels.durationText(90), "90 minutes");
  assert.match(labels.moneyText(5175, "XTS"), /^XTS\s?51\.75$/);
  assert.match(labels.moneyText(5175, "JPY"), /^JPY\s?5,175$/);
  assert.equal(labels.utcText(T(10, 30)), "2026-11-20 10:30 UTC");
  assert.equal(labels.validityText(900), "15 minutes");
  assert.equal(labels.validityText(7200), "2 hours");
  // Modalities and durations are configuration: no S6 module fixes a
  // modality vocabulary, a duration list, a price or a currency.
  for (const file of [
    ...pageFiles,
    "src/infrastructure/requests/consultation-request-adapter.ts",
    "app/client/requests/actions.ts",
  ]) {
    const code = codeOf(read(file));
    assert.doesNotMatch(
      code,
      /["'](?:video|audio|phone|in_person|telephone)["']/i,
      file,
    );
    assert.doesNotMatch(code, /["'](?:USD|EUR|GBP|XTS)["']/, file);
    assert.doesNotMatch(code, /california|\$\d/i, file);
  }
});

test("S6-11. the request routes are exactly the review page, the request page, their forms and the request actions; each reads only its own request values, decides on the server for every request, and reaches the database only through the consultation request use cases and production sources", () => {
  assert.deepEqual(filesIn("app/client/requests/"), [
    "app/client/requests/[request]/forms.tsx",
    "app/client/requests/[request]/page.tsx",
    "app/client/requests/actions.ts",
    "app/client/requests/new/forms.tsx",
    // DEV-001 (booking materials): the review's documents.
    "app/client/requests/new/materials-actions.ts",
    "app/client/requests/new/materials-forms.tsx",
    "app/client/requests/new/page.tsx",
    "app/client/requests/new/saved-methods-note.tsx",
  ]);
  const review = codeOf(read("app/client/requests/new/page.tsx"));
  assert.match(review, /await connection\(\);/);
  // DEV-001 (journey fixes): without a Referral or a selection the page
  // sends the client to the guided start (Legal matters). DEV-001 release 6
  // (pass 17b) re-pin: with the selection's own values (the booking
  // continuation's), the Review of that choice before its legal matter is
  // chosen; a malformed Referral is not found (every address fixed or
  // rebuilt from checked values).
  assert.ok(
    review.includes(
      "const query = requestReviewQueryOf(values);\n  if (query.referralId === null) {\n    if (values.referral !== undefined) {\n      notFound();\n    }",
    ),
  );
  // DEV-001 release 6 (pass 18b) re-pin (the owner's direction: the booking
  // is one flow, never a detour to the legal-matter dashboard): without a
  // selection the page sends the client to the attorney search, the start
  // of the booking, instead of Legal matters; the same fixed address check.
  assert.ok(
    review.includes(
      '    if (values.attorney === undefined) {\n      redirect("/find-an-attorney");\n    }\n    return <ChoiceReview session={shell.session} values={values} />;\n  }\n  const view = await resolveRequestReview(REQUEST_SOURCES, query);\n  if (view.status === "not-found") {\n    notFound();\n  }',
    ), // DEV-001
  );
  assert.ok(
    review.includes(
      "const view = await resolveBookingReview(DISCOVERY_SOURCES, selection, choice);",
    ),
  );
  assert.deepEqual(
    [...review.matchAll(/\bredirect\(([^)]*)\)/g)].map((m) => m[1]),
    ['"/find-an-attorney"', "view.signInHref"], // DEV-001 (pass 18b)
  );
  // DEV-001 release 6 (pass 17b) re-pin (decision register row 39): the
  // Review chooses nothing (no choice form, no calendar, no start list); it
  // shows exactly the choice made, and its chooser after a notice or "Edit"
  // is the profile's own booking panel, whose Continue opens this page for
  // the same Referral with the new choice. The only form fields are the
  // message (the confirmation form's, by its form attribute) and the
  // confirmation's own.
  assert.doesNotMatch(
    review,
    /<ChoiceForm\b|<SlotCalendar\b|slotStarts|<form\b|\bname="/,
  );
  assert.equal(review.match(/<BookingPanel\b/g)?.length, 1);
  assert.ok(
    review.includes('continuation={{ kind: "review", referralId, path }}'),
  );
  assert.ok(review.includes("syncAddress={false}"));
  assert.match(
    review,
    /\{view\.options\.length === 0\n\s+\? PRICING_NOT_AVAILABLE/,
  );
  assert.ok(review.includes("{noticeText(notice)}"));
  const detail = codeOf(read("app/client/requests/[request]/page.tsx"));
  assert.match(detail, /await connection\(\);/);
  assert.match(
    detail,
    /const \{ request \} = await params;\n {2}const view = await resolveConsultationRequest\(REQUEST_SOURCES, request\);\n {2}if \(view\.status === "not-found"\) \{\n {4}notFound\(\);\n {2}\}/,
  );
  // DEV-001 pass 3 (N-C4): the withdrawal (now with the attorney's first
  // name for its confirmation) is still offered only while the page reports
  // the Request withdrawable.
  assert.match(detail, /\{view\.withdrawable \? \(\s*<WithdrawRequestForm\b/);
  const actions = read("app/client/requests/actions.ts");
  assert.match(actions, /^"use server";\n/);
  // MVP-001 S7: exactly one more action, the payment authorization, which
  // reaches the database only through the client payment use case and its
  // production sources and redirects only to the address that use case
  // answers (the provider's hosted page the server read itself).
  // DEV-001 release 6 (pass 18b) re-pin: and exactly one more, the legal
  // matter inside the booking Review, which reaches the database only
  // through its use case (the existing intake and referral use cases) and
  // the production discovery sources, and redirects nowhere.
  assert.equal(codeOf(actions).match(/export async function \w+\(/g).length, 4); // DEV-001
  for (const call of [
    "const state = await submitBookingMatter(DISCOVERY_SOURCES, formData);", // DEV-001
    // DEV-001 release 6 staging fixes (M3) re-pin: the creation's production
    // sources are the booking's (the same sources, its jobs run right after
    // the response instead of before the payment step).
    "const state = await createConsultationRequest(\n    BOOKING_REQUEST_SOURCES,\n    formData,\n  );",
    "const state = await withdrawConsultationRequest(REQUEST_SOURCES, formData);",
    "const state = await authorizeRequestPayment(CLIENT_PAYMENT_SOURCES, formData);",
    'if (state.status === "redirect") {\n    redirect(state.url);\n  }',
    // DEV-001 pass 3 (N-C1): a created Request starts its payment step with
    // exactly its own id through the same use case and production sources,
    // and redirects only to the address that use case answers.
    'payment.set("request", state.requestId);\n    const next = await authorizeRequestPayment(CLIENT_PAYMENT_SOURCES, payment);',
    // DEV-001 release 6 (pass 17a) re-pin: otherwise the created state is
    // returned with the Request's own page as its destination (the form
    // opens it with the App Router) instead of a redirect to it; the
    // provider's hosted page (another origin) stays a redirect.
    // DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item 9) re-pin:
    // between the two, payments that could not open withdraw the new
    // Request through the client's own withdrawal (its id only) and answer
    // payments-unavailable.
    'if (next.status === "redirect") {\n      redirect(next.url);\n    }',
    'withdrawal.set("request", state.requestId);\n      const withdrawn = await withdrawConsultationRequest(\n        REQUEST_SOURCES,\n        withdrawal,\n      );',
    'return Object.freeze({ status: "payments-unavailable" });',
    "return Object.freeze({\n      ...state,\n      destination: requestPathFor(state.requestId),\n    });",
  ]) {
    assert.ok(codeOf(actions).includes(call), call);
  }
  // DEV-001 pass 3 (N-C1): one more redirect, to the provider's hosted page
  // the payment use case answers after a creation. DEV-001 release 6 (pass
  // 17a): the two left are both the provider's hosted page.
  assert.equal(codeOf(actions).match(/\bredirect\(/g).length, 2);
  assert.deepEqual(
    [...codeOf(actions).matchAll(/\bredirect\(([^)]*)\)/g)].map((m) => m[1]),
    ["next.url", "state.url"],
  );
  const confirm = read("app/client/requests/new/forms.tsx");
  assert.match(confirm, /^"use client";\n/);
  // MVP-001 S6 PS-A3: and the optional message (DEV-001 release 6, pass
  // 17b re-pin: in the page's left column, the same form's field by its form
  // attribute; and the listed price and the total shown).
  // DEV-001 release 6 (pass 18b) re-pin: and the legal matter's own fields
  // inside the Review (the draft resumed, its revision and the description;
  // the selection, the choice and the questions by their checked names).
  assert.deepEqual(
    [...codeOf(confirm).matchAll(/\bname="([^"]+)"/g)].map((m) => m[1]),
    [
      "message",
      "referral",
      "path",
      "modality",
      "duration",
      "slot",
      "price",
      "total",
      "intake",
      "expected_revision",
      "description",
    ], // DEV-001
  );
  assert.ok(codeOf(confirm).includes("form={FORM_ID}"));
  assert.ok(codeOf(confirm).includes("<form action={action} id={FORM_ID}>"));
  const withdraw = read("app/client/requests/[request]/forms.tsx");
  assert.match(withdraw, /^"use client";\n/);
  // MVP-001 S7: the payment authorization form posts exactly the Request id
  // too, and nothing else.
  assert.deepEqual(
    [...codeOf(withdraw).matchAll(/\bname="([^"]+)"/g)].map((m) => m[1]),
    ["request", "request"],
  );
  for (const file of [
    "app/client/requests/new/page.tsx",
    "app/client/requests/new/forms.tsx",
    "app/client/requests/[request]/page.tsx",
    "app/client/requests/[request]/forms.tsx",
    "app/client/requests/actions.ts",
    "src/application/consultation-request.ts",
    "src/presentation/request-labels.ts",
    "src/infrastructure/requests/consultation-request-adapter.ts",
    // DEV-001 release 6 (pass 17b) re-pin: the Review of a choice before its
    // legal matter (the slot calendar is gone).
    "src/application/booking-review.ts",
  ]) {
    const code = codeOf(read(file));
    assert.doesNotMatch(
      code,
      /createClient\b|ADMIN_KEY|service_role|SERVICE_ROLE|sb_secret|registration-provisioning|\.from\(|cookies\(|headers\(|dangerouslySetInnerHTML|process\.env|setTimeout|setInterval|Date\.now\(/,
      file,
    );
    for (const specifier of importsOf(read(file))) {
      assert.doesNotMatch(
        specifier,
        /supabase-js$|@supabase\/ssr/,
        `${file}: ${specifier}`,
      );
    }
  }
  // The Intake page lists each attempt's Request through the use case.
  const intake = codeOf(read("app/client/intakes/[intake]/page.tsx"));
  assert.ok(
    intake.includes(
      "const requests = await resolveIntakeRequests(REQUEST_SOURCES, intake);",
    ),
  );
});

// ---------------------------------------------------------------------------
// MVP-001 S6 PS-A3: the request duration and the optional message
// ---------------------------------------------------------------------------

test("S6-12. PS-A3: an optional message is read as the client typed it (CRLF as LF, blank as none), counted in code points, checked by the server action against the maximum the database reports before anything is written (none: not permitted; over: too long; over the 20,000 ceiling: too long before anything is read), sent as given, and the database's own message refusals are reported", async () => {
  // DEV-001 release 6 (pass 17b) re-pin: with the price and total shown.
  const valid = {
    referral: REFERRAL,
    path: "instant",
    modality: "synthetic_video",
    duration: "30",
    price: "5000-xts",
    total: "5175-xts",
  };
  // A blank entry is no message: no review read, nothing sent as a message.
  const blank = harness();
  assert.equal(
    (
      await createConsultationRequest(
        blank.sources,
        form({ ...valid, message: "  \r\n " }),
      )
    ).status,
    "created",
  );
  assert.equal(
    blank.calls.some((c) => c[0] === "review"),
    false,
  );
  assert.equal(blank.calls.at(-1)[1].message, null);
  // Within the maximum: the review is read first, then (DEV-001 release 6,
  // pass 17b re-pin) the quote checked against the price shown, then the
  // binding, then the write with the message as typed.
  const fits = harness({
    review: [reviewRow({ message_maximum_characters: 12 })],
  });
  assert.deepEqual(
    await createConsultationRequest(
      fits.sources,
      form({ ...valid, message: "Hello\r\nthere" }),
    ),
    { status: "created", requestId: REQUEST },
  );
  assert.deepEqual(
    fits.calls.map((c) => c[0]),
    ["review", "preview", "environmentIdentity", "createRequest"],
  );
  assert.equal(fits.calls.at(-1)[1].message, "Hello\nthere");
  // Code points, as the database counts characters.
  assert.equal(messageLength("\u{1F600}".repeat(12)), 12);
  for (const [message, expected] of [
    ["\u{1F600}".repeat(12), "created"],
    ["\u{1F600}".repeat(13), "message-too-long"],
    ["x".repeat(13), "message-too-long"],
  ]) {
    const fresh = harness({
      review: [reviewRow({ message_maximum_characters: 12 })],
    });
    assert.equal(
      (
        await createConsultationRequest(
          fresh.sources,
          form({ ...valid, message }),
        )
      ).status,
      expected,
    );
    assert.equal(
      fresh.calls.some((c) => c[0] === "createRequest"),
      expected === "created",
    );
  }
  // No maximum: a message cannot be added; nothing is written.
  const none = harness();
  assert.deepEqual(
    await createConsultationRequest(
      none.sources,
      form({ ...valid, message: "Hi" }),
    ),
    { status: "message-not-permitted" },
  );
  assert.equal(
    none.calls.some((c) => c[0] === "createRequest"),
    false,
  );
  // Over the ceiling: refused before anything is read.
  const huge = harness({
    review: [reviewRow({ message_maximum_characters: MESSAGE_CEILING })],
  });
  assert.deepEqual(
    await createConsultationRequest(
      huge.sources,
      form({ ...valid, message: "m".repeat(MESSAGE_CEILING + 1) }),
    ),
    { status: "message-too-long" },
  );
  assert.deepEqual(huge.calls, []);
  // The review gone or unreadable; a repeated message field.
  assert.deepEqual(
    await createConsultationRequest(
      harness({ review: [] }).sources,
      form({ ...valid, message: "Hi" }),
    ),
    { status: "not-found" },
  );
  assert.deepEqual(
    await createConsultationRequest(
      harness({ review: null }).sources,
      form({ ...valid, message: "Hi" }),
    ),
    { status: "unavailable" },
  );
  const repeated = harness();
  assert.deepEqual(
    await createConsultationRequest(
      repeated.sources,
      form({ ...valid, message: ["a", "b"] }),
    ),
    { status: "invalid" },
  );
  assert.deepEqual(repeated.calls, []);
  // The database decides again.
  for (const [outcome, status] of [
    ["message_not_permitted", "message-not-permitted"],
    ["message_too_long", "message-too-long"],
  ]) {
    assert.deepEqual(
      await createConsultationRequest(
        harness({
          review: [reviewRow({ message_maximum_characters: 100 })],
          createAnswer: {
            kind: "answer",
            outcome,
            requestId: null,
            problem: null,
          },
        }).sources,
        form({ ...valid, message: "Hi" }),
      ),
      { status },
    );
  }
  assert.equal(submittedMessage(undefined), null);
  assert.equal(submittedMessage(" a\r\nb "), " a\nb ");
});

test("S6-13. PS-A3: the review carries the database's message maximum, a Request carries its recorded duration and the client's own message exactly, and the pages show the maximum with a live count (over the maximum the form cannot be sent), a fixed sentence when none is set, and the message as plain text", async () => {
  const limited = await resolveRequestReview(
    harness({ review: [reviewRow({ message_maximum_characters: 500 })] })
      .sources,
    query({ referral: REFERRAL }),
  );
  assert.equal(limited.messageMaximum, 500);
  const unlimited = await resolveRequestReview(
    harness().sources,
    query({ referral: REFERRAL }),
  );
  assert.equal(unlimited.messageMaximum, null);
  const message = "Line one\n<b>two</b> & 'three'";
  const view = await resolveConsultationRequest(
    harness({
      request: [requestRow({ client_message: message, duration_minutes: 60 })],
    }).sources,
    REQUEST,
  );
  assert.equal(view.request.message, message);
  assert.equal(view.request.durationMinutes, 60);
  assert.equal(labels.messageCount(3, 10), "3 of 10 characters");
  assert.equal(
    labels.messageOverBy(1),
    "Your message is 1 character too long. Shorten it to continue.",
  );
  assert.equal(labels.NO_MESSAGE, "A message cannot be added to this request.");
  for (const status of ["message-not-permitted", "message-too-long"]) {
    const shown = labels.requestMessage({ status });
    assert.equal(shown.tone, "warning");
    assert.match(shown.body, /Nothing was requested/);
  }
  // DEV-001 release 6 (pass 17b) re-pin: the reference's message field
  // ("Anything the attorney should know?", its count "n / max") shares the
  // draft with the Send button, which cannot send over the maximum.
  const confirm = codeOf(read("app/client/requests/new/forms.tsx"));
  for (const fragment of [
    "const used = messageLength(draft);",
    'const used = messageLength(shared?.draft ?? "");',
    // DEV-001 release 6 staging fixes (final retest M2) re-pin: also not
    // sendable again once the Request was withdrawn (payments unavailable).
    "disabled={pending || over > 0 || withdrawn}",
    'const withdrawn = state.status === "payments-unavailable";',
    'if (messageMaximum === null) {\n    return <p className="sm muted">{NO_MESSAGE}</p>;\n  }',
    "{`${used} / ${messageMaximum}`}",
    "? messageOverBy(over)",
    "aria-invalid={over > 0 ? true : undefined}",
  ]) {
    assert.ok(confirm.includes(fragment), fragment);
  }
  const review = codeOf(read("app/client/requests/new/page.tsx"));
  assert.ok(review.includes("messageMaximum={view.messageMaximum}"));
  const detail = codeOf(read("app/client/requests/[request]/page.tsx"));
  assert.ok(
    detail.includes('{record.message.split("\\n").map((line, index) => ('),
  );
  assert.doesNotMatch(detail, /dangerouslySetInnerHTML|innerHTML/);
});

test("S6-14. PS-A3: the adapter sends the message as p_client_message and refuses a blank or over-ceiling message before anything is sent", async () => {
  const calls = [];
  const client = {
    rpc: async (name, args) => {
      calls.push([name, args]);
      return {
        data: [{ outcome: "created", request_id: REQUEST, problem: null }],
        error: null,
        status: 200,
      };
    },
  };
  const writes = await createRequestWrites(async () => client, 1000)();
  const input = {
    referralId: REFERRAL,
    path: "instant",
    modality: "synthetic_video",
    durationMinutes: 30,
    slotStart: null,
  };
  assert.deepEqual(
    await writes.createRequest({ ...input, message: "Hi\nthere" }),
    {
      kind: "answer",
      outcome: "created",
      requestId: REQUEST,
      problem: null,
    },
  );
  assert.deepEqual(calls, [
    [
      "request_create",
      {
        p_referral_id: REFERRAL,
        p_path: "instant",
        p_modality: "synthetic_video",
        p_duration_minutes: 30,
        p_slot_start: null,
        p_client_message: "Hi\nthere",
      },
    ],
  ]);
  await writes.createRequest({ ...input, message: null });
  assert.equal(calls.at(-1)[1].p_client_message, null);
  for (const message of ["   ", "", "m".repeat(MESSAGE_CEILING + 1), 7]) {
    const before = calls.length;
    assert.deepEqual(await writes.createRequest({ ...input, message }), {
      kind: "rejected",
    });
    assert.equal(calls.length, before);
  }
});

// DEV-001 pass 3 (C-REQ-3): the client's own legal matter for the review.
test("DEV-001-P3-1. the review's legal matter is read for the verified client's own Referral only, strictly (exactly the three columns, the same Referral, a valid Intake id, a short area name or null) and is null whenever it cannot be read; nothing else is read", async () => {
  const matter = (rowsAnswer) => {
    const h = harness();
    const reads = h.sources.reads;
    h.sources.reads = async () => ({
      ...(await reads()),
      matter: async (referral) => {
        h.calls.push(["matter", referral]);
        return rowsAnswer;
      },
    });
    return h;
  };
  const row = (fields = {}) => ({
    referral_id: REFERRAL,
    intake_id: INTAKE,
    practice_area_name: "Synthetic area",
    ...fields,
  });
  const ok = matter(rows([row()]));
  assert.deepEqual(await resolveReviewMatter(ok.sources, REFERRAL), {
    intakeId: INTAKE,
    practiceArea: "Synthetic area",
  });
  assert.deepEqual(ok.calls, [["matter", REFERRAL]]);
  const none = matter(rows([row({ practice_area_name: null })]));
  assert.deepEqual(await resolveReviewMatter(none.sources, REFERRAL), {
    intakeId: INTAKE,
    practiceArea: null,
  });
  for (const answer of [
    rows([]),
    rows([row(), row()]),
    rows([row({ referral_id: INTAKE })]),
    rows([row({ intake_id: "not-an-id" })]),
    rows([row({ practice_area_name: " " })]),
    rows([{ ...row(), extra: 1 }]),
    UNREADABLE,
  ]) {
    assert.equal(
      await resolveReviewMatter(matter(answer).sources, REFERRAL),
      null,
    );
  }
  // A malformed id reads nothing; a signed-out visitor or a session without
  // the read reads nothing either.
  const bad = matter(rows([row()]));
  assert.equal(await resolveReviewMatter(bad.sources, "x"), null);
  assert.deepEqual(bad.calls, []);
  const signedOut = matter(rows([row()]));
  signedOut.state.subject = null;
  assert.equal(await resolveReviewMatter(signedOut.sources, REFERRAL), null);
  assert.deepEqual(signedOut.calls, []);
  assert.equal(await resolveReviewMatter(harness().sources, REFERRAL), null);
});
