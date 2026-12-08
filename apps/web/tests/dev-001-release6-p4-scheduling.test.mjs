// DEV-001 release 6 staging fixes, phase P4 (the complete scheduling model):
// pure unit tests. Every value is synthetic test data; nothing here is a
// product, legal or payment value (the policy values are configuration,
// unset by default).

import assert from "node:assert/strict";
import { test } from "node:test";

import { DEVELOPMENT_TEST_DEFINITIONS } from "../src/application/development-test-configuration.ts";
import {
  MODEL_S_KEYS,
  parameterProblems,
  parametersApprovable,
  QUARTER_HOURS,
  schedulingPolicyWarnings,
  spansOf,
  WEEKDAY_KEYS,
  weeklySpansValid,
  weeklyWithDay,
} from "../src/application/policy-parameter-schemas.ts";
import {
  parameterDiff,
  parameterSummary,
  weeklySpansText,
} from "../src/presentation/policy-parameter-summary.ts";

const scheduling = () =>
  JSON.parse(
    JSON.stringify(
      DEVELOPMENT_TEST_DEFINITIONS.find((d) => d.key === "scheduling")
        .parameters,
    ),
  );

test("P4-1. the scheduling schema accepts every P4 key and refuses malformed values; unset is not 0", () => {
  const p = scheduling();
  assert.equal(parametersApprovable("scheduling", true, p), true);
  for (const [key, bad] of [
    ["preparation_buffer_seconds", 3601],
    ["recovery_buffer_seconds", -1],
    ["start_grid_minutes", 20],
    ["start_grid_minutes", 45],
    ["capture_verification_seconds", 59],
    ["model_s_target_share_percent", 0],
    ["model_s_overnight_floor_seconds", 86401],
    ["model_s_overnight_working_cap_seconds", 59],
    ["attorney_preparation_buffer_options_seconds", []],
    ["attorney_recovery_buffer_options_seconds", [600, 600]],
    ["scheduled_response_hours", { mon: [["09:00", "08:00"]] }],
  ]) {
    const q = scheduling();
    q[key] = bad;
    assert.equal(parametersApprovable("scheduling", true, q), false, key);
  }
  for (const grid of [15, 30, 60]) {
    const q = scheduling();
    q.start_grid_minutes = grid;
    assert.equal(parametersApprovable("scheduling", true, q), true, grid);
  }
  // Every P4 key removed: today's version, still approvable.
  const bare = scheduling();
  for (const key of Object.keys(bare)) {
    if (
      /^(preparation|recovery|start_grid|capture|scheduled_response_hours|model_s|attorney_)/.test(
        key,
      )
    ) {
      delete bare[key];
    }
  }
  assert.equal(parametersApprovable("scheduling", true, bare), true);
});

test("P4-2. the order rule (kept time no longer than the notice) and the Model S all-or-nothing rule", () => {
  const p = scheduling();
  p.hold_pre_slot_interval_seconds = p.minimum_notice_seconds + 1;
  assert.deepEqual(
    parameterProblems("scheduling", true, p).map((x) => x.message),
    [
      "The time kept before a held time can't be longer than the minimum notice.",
    ],
  );
  for (const key of [...MODEL_S_KEYS, "scheduled_minimum_response_seconds"]) {
    const q = scheduling();
    delete q[key];
    const messages = parameterProblems("scheduling", true, q).map(
      (x) => x.message,
    );
    assert.ok(
      messages.includes("Response hours need every Model S value."),
      key,
    );
  }
  // Without the group, the minimum response time alone is fine (CS 2).
  const q = scheduling();
  for (const key of MODEL_S_KEYS) delete q[key];
  assert.equal(parametersApprovable("scheduling", true, q), true);
});

test("P4-3. the weekly schedule shape matches the database's check", () => {
  assert.equal(weeklySpansValid({ mon: [["08:00", "20:00"]] }), true);
  assert.equal(weeklySpansValid({ sun: [] }), true);
  assert.equal(
    weeklySpansValid({
      tue: [
        ["00:00", "01:00"],
        ["01:00", "24:00"],
      ],
    }),
    true,
  );
  for (const bad of [
    {},
    [],
    null,
    { mon: [["08:00", "08:00"]] },
    { mon: [["8:00", "20:00"]] },
    { mon: [["08:00", "24:01"]] },
    { mon: [["24:00", "24:00"]] },
    {
      mon: [
        ["10:00", "12:00"],
        ["09:00", "09:30"],
      ],
    },
    { mon: [["08:00", "20:00", "21:00"]] },
    { mon: "08:00-20:00" },
    { holiday: [] },
    {
      fri: [
        ["01:00", "02:00"],
        ["03:00", "04:00"],
        ["05:00", "06:00"],
        ["07:00", "08:00"],
        ["09:00", "10:00"],
      ],
    },
  ]) {
    assert.equal(weeklySpansValid(bad), false, JSON.stringify(bad));
  }
});

test("P4-4. the weekly-spans editor round-trips: a day set, replaced and cleared, in weekday order; no day left is Not set", () => {
  assert.equal(QUARTER_HOURS.length, 97);
  assert.equal(QUARTER_HOURS[1], "00:15");
  assert.equal(QUARTER_HOURS[96], "24:00");
  let v = weeklyWithDay(null, "fri", [["08:00", "20:00"]]);
  v = weeklyWithDay(v, "mon", [
    ["08:00", "12:00"],
    ["13:00", "17:00"],
  ]);
  assert.deepEqual(Object.keys(v), ["mon", "fri"]);
  assert.deepEqual(spansOf(v, "mon"), [
    ["08:00", "12:00"],
    ["13:00", "17:00"],
  ]);
  assert.equal(weeklySpansValid(v), true);
  assert.deepEqual(JSON.parse(JSON.stringify(v)), v);
  v = weeklyWithDay(v, "fri", []);
  assert.deepEqual(Object.keys(v), ["mon"]);
  assert.equal(weeklyWithDay(v, "mon", []), null);
  assert.deepEqual(WEEKDAY_KEYS, [
    "mon",
    "tue",
    "wed",
    "thu",
    "fri",
    "sat",
    "sun",
  ]);
});

test("P4-5. the summary and the diff show the response hours as one setting in words", () => {
  const p = scheduling();
  assert.equal(
    weeklySpansText(p.scheduled_response_hours),
    "Mon 08:00 to 20:00; Tue 08:00 to 20:00; Wed 08:00 to 20:00; Thu 08:00 to 20:00; Fri 08:00 to 20:00; Sat Unavailable; Sun Unavailable",
  );
  const summary = parameterSummary("scheduling", true, p);
  const row = (label) => summary.rows.find((r) => r.label === label)?.value;
  assert.match(row("Response hours"), /^Mon 08:00 to 20:00;/);
  assert.equal(row("Start times every"), "15 minutes");
  assert.equal(row("Preparation before each consultation"), "5 minutes");
  assert.equal(
    row("Preparation an attorney may choose"),
    "0 seconds, 5 minutes and 10 minutes",
  );
  const q = scheduling();
  q.scheduled_response_hours = {
    ...q.scheduled_response_hours,
    sat: [["10:00", "14:00"]],
  };
  const diff = parameterDiff("scheduling", true, p, q);
  assert.equal(diff.length, 1);
  assert.equal(diff[0].label, "Response hours");
  assert.match(diff[0].after, /Sat 10:00 to 14:00/);
  const notification = parameterSummary(
    "notification",
    false,
    DEVELOPMENT_TEST_DEFINITIONS.find((d) => d.key === "notification")
      .parameters,
  );
  assert.equal(
    notification.rows.find(
      (r) => r.label === "Reminders before a scheduled consultation",
    )?.value,
    "1 day and 15 minutes",
  );
});

test("P4-6. the non-blocking warnings (RA C6)", () => {
  assert.deepEqual(schedulingPolicyWarnings(scheduling(), 87300), []);
  const short = schedulingPolicyWarnings(scheduling(), 3600);
  assert.equal(short.length, 1);
  assert.match(short[0], /quote stays valid for less/);
  const join = scheduling();
  join.consultation_join_window_seconds = 1200;
  assert.match(schedulingPolicyWarnings(join)[0], /Joining opens earlier/);
  const notice = scheduling();
  notice.minimum_notice_seconds = 1800;
  assert.match(
    schedulingPolicyWarnings(notice)[0],
    /near-term start times will be hidden/,
  );
  assert.deepEqual(schedulingPolicyWarnings({}), []);
  assert.deepEqual(schedulingPolicyWarnings(null), []);
});

// ---------------------------------------------------------------------------
// The attorney's own booking settings and response hours, the client's time
// zone and the notification preferences (P4-M8, no longer gated): the strict
// readers and the fixed outcomes. Synthetic rows only.
// ---------------------------------------------------------------------------

const JURISDICTION = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000a2";
const rowsOf = (rows) => ({ kind: "rows", rows });
const settingsRow = (overrides = {}) => ({
  preparation_buffer_seconds: null,
  recovery_buffer_seconds: null,
  minimum_notice_seconds: null,
  response_hours_confirmed_at: null,
  response_hours: {},
  timezone_name: "America/New_York",
  ...overrides,
});
const policyRow = (overrides = {}) => ({
  jurisdiction_id: JURISDICTION,
  jurisdiction_name: "Synthetic State",
  outcome: "selected",
  preparation_buffer_seconds: 300,
  recovery_buffer_seconds: 300,
  minimum_notice_seconds: 2700,
  policy_preparation_buffer_seconds: 300,
  policy_recovery_buffer_seconds: 300,
  policy_minimum_notice_seconds: 2700,
  preparation_options: [0, 300, 600],
  recovery_options: [300, 600],
  notice_options: [1800, 3600, 7200],
  booking_horizon_days: 14,
  start_grid_minutes: 15,
  suggested_response_hours: { mon: [["08:00", "20:00"]] },
  response_hours_apply: true,
  receiving: false,
  ...overrides,
});
const scheduleSources = (settings, policy) => ({
  reads: async () => ({
    schedulingSettings: async () => settings,
    schedulingPolicy: async () => policy,
  }),
});

test("P4-7. the attorney's settings page is read strictly; each setting offers only the choices every selected jurisdiction offers (notice never below Rosuno's)", async () => {
  const { resolveSchedulingSettings, settingChoiceOf, weeklySpansOf } =
    await import("../src/application/attorney-schedule.ts");
  const page = await resolveSchedulingSettings(
    scheduleSources(rowsOf([settingsRow()]), rowsOf([policyRow()])),
  );
  assert.equal(page.status, "ready");
  assert.equal(page.settings.confirmedAt, null);
  assert.deepEqual(page.jurisdictions[0].suggestedHours, {
    mon: [["08:00", "20:00"]],
  });
  assert.deepEqual(settingChoiceOf(page, "preparation"), {
    current: null,
    policyValues: [300],
    options: [0, 300, 600],
  });
  // The notice choices below Rosuno's minimum notice are not offered.
  assert.deepEqual(settingChoiceOf(page, "notice").options, [3600, 7200]);
  // Two selected jurisdictions: only the shared choices; one without a
  // choice makes the setting Rosuno's (read only).
  const two = await resolveSchedulingSettings(
    scheduleSources(
      rowsOf([settingsRow({ preparation_buffer_seconds: 600 })]),
      rowsOf([
        policyRow(),
        policyRow({
          jurisdiction_id: OTHER,
          preparation_options: [300, 600, 900],
          recovery_options: null,
        }),
      ]),
    ),
  );
  assert.deepEqual(settingChoiceOf(two, "preparation"), {
    current: 600,
    policyValues: [300],
    options: [300, 600],
  });
  assert.equal(settingChoiceOf(two, "recovery").options, null);
  // A jurisdiction not selected offers nothing and decides nothing.
  const unselected = await resolveSchedulingSettings(
    scheduleSources(
      rowsOf([settingsRow()]),
      rowsOf([policyRow({ outcome: "not_configured" })]),
    ),
  );
  assert.equal(settingChoiceOf(unselected, "preparation").options, null);
  // Anything that does not add up is unavailable.
  for (const [settings, policy] of [
    [rowsOf([]), rowsOf([policyRow()])],
    [rowsOf([settingsRow(), settingsRow()]), rowsOf([policyRow()])],
    [rowsOf([settingsRow({ recovery_buffer_seconds: -1 })]), rowsOf([])],
    [rowsOf([settingsRow({ response_hours: [] })]), rowsOf([])],
    [
      rowsOf([settingsRow()]),
      rowsOf([policyRow({ preparation_options: "x" })]),
    ],
    [rowsOf([settingsRow()]), rowsOf([policyRow({ extra: 1 })])],
    [{ kind: "unreadable" }, rowsOf([])],
  ]) {
    assert.equal(
      (await resolveSchedulingSettings(scheduleSources(settings, policy)))
        .status,
      "unavailable",
    );
  }
  // The weekly shape matches the database's check.
  assert.deepEqual(weeklySpansOf({}), {});
  assert.equal(weeklySpansOf({ mon: [["09:00", "08:00"]] }), null);
  assert.equal(weeklySpansOf({ holiday: [] }), null);
  assert.deepEqual(weeklySpansOf({ fri: [["20:00", "24:00"]] }), {
    fri: [["20:00", "24:00"]],
  });
});

const preferencePort = (overrides = {}) => {
  const calls = [];
  return {
    calls,
    sources: {
      port: async () => ({
        clientZone: async () => rowsOf([{ timezone_name: null }]),
        setClientZone: async (zone, onlyIfUnset) => {
          calls.push(["zone", zone, onlyIfUnset]);
          return "applied";
        },
        notificationPreferences: async () =>
          rowsOf([
            { preference_code: "consultation_reminders", enabled: true },
            { preference_code: "attorney_email", enabled: true },
          ]),
        setNotificationPreference: async (code, enabled) => {
          calls.push(["preference", code, enabled]);
          return "applied";
        },
        ...overrides,
      }),
    },
  };
};

test("P4-8. the client's time zone: none recorded, recorded, or unknown; the browser's zone is sent once with the automatic flag; an unknown zone is never sent", async () => {
  const { resolveClientZone, chooseClientZone } =
    await import("../src/application/preferences.ts");
  assert.deepEqual(await resolveClientZone(preferencePort().sources), {
    status: "none",
  });
  assert.deepEqual(
    await resolveClientZone(
      preferencePort({
        clientZone: async () => rowsOf([{ timezone_name: "Europe/Paris" }]),
      }).sources,
    ),
    { status: "set", zone: "Europe/Paris" },
  );
  for (const answer of [
    rowsOf([]),
    rowsOf([{ timezone_name: "Not/AZone" }]),
    rowsOf([{ timezone_name: null, extra: 1 }]),
    { kind: "unreadable" },
  ]) {
    assert.deepEqual(
      await resolveClientZone(
        preferencePort({ clientZone: async () => answer }).sources,
      ),
      { status: "unknown" },
    );
  }
  const form = (entries) => {
    const f = new FormData();
    for (const [k, v] of entries) f.append(k, v);
    return f;
  };
  const port = preferencePort();
  assert.deepEqual(
    await chooseClientZone(
      port.sources,
      form([
        ["timezone", "America/Chicago"],
        ["automatic", "on"],
      ]),
    ),
    { status: "saved" },
  );
  assert.deepEqual(
    await chooseClientZone(port.sources, form([["timezone", "Asia/Tokyo"]])),
    { status: "saved" },
  );
  for (const bad of [
    form([["timezone", "Not/AZone"]]),
    form([]),
    form([
      ["timezone", "UTC"],
      ["timezone", "UTC"],
    ]),
  ]) {
    assert.deepEqual(await chooseClientZone(port.sources, bad), {
      status: "invalid",
    });
  }
  assert.deepEqual(port.calls, [
    ["zone", "America/Chicago", true],
    ["zone", "Asia/Tokyo", false],
  ]);
  for (const [answer, status] of [
    ["unchanged", "unchanged"],
    ["denied", "denied"],
    ["invalid", "invalid"],
    ["surprise", "unavailable"],
    [undefined, "unavailable"],
  ]) {
    assert.deepEqual(
      await chooseClientZone(
        preferencePort({ setClientZone: async () => answer }).sources,
        form([["timezone", "UTC"]]),
      ),
      { status },
    );
  }
});

// DEV-001 release 6 staging fixes re-pin (P4 completion; addendum 6): two
// codes, the client's Reminders and the attorney's email switch "New
// requests and consultation reminders".
test("P4-9. notification preferences: reminders and the attorney's email switch on unless turned off, read strictly; each switch sends only on or off for its own code", async () => {
  const {
    resolveNotificationPreferences,
    setAttorneyEmailPreference,
    setReminderPreference,
  } = await import("../src/application/preferences.ts");
  assert.deepEqual(
    await resolveNotificationPreferences(preferencePort().sources),
    { status: "ready", reminders: true, attorneyEmail: true },
  );
  assert.deepEqual(
    await resolveNotificationPreferences(
      preferencePort({
        notificationPreferences: async () =>
          rowsOf([
            { preference_code: "attorney_email", enabled: false },
            { preference_code: "consultation_reminders", enabled: false },
          ]),
      }).sources,
    ),
    { status: "ready", reminders: false, attorneyEmail: false },
  );
  for (const answer of [
    rowsOf([]),
    rowsOf([{ preference_code: "consultation_reminders", enabled: true }]),
    rowsOf([
      { preference_code: "consultation_reminders", enabled: true },
      { preference_code: "consultation_reminders", enabled: true },
    ]),
    rowsOf([{ preference_code: "news", enabled: true }]),
    rowsOf([{ preference_code: "consultation_reminders", enabled: "yes" }]),
    { kind: "unreadable" },
  ]) {
    assert.deepEqual(
      await resolveNotificationPreferences(
        preferencePort({ notificationPreferences: async () => answer }).sources,
      ),
      { status: "unavailable" },
    );
  }
  const port = preferencePort();
  const form = (value) => {
    const f = new FormData();
    if (value !== null) f.set("enabled", value);
    return f;
  };
  assert.deepEqual(await setReminderPreference(port.sources, form("off")), {
    status: "saved",
  });
  assert.deepEqual(await setReminderPreference(port.sources, form("on")), {
    status: "saved",
  });
  assert.deepEqual(await setReminderPreference(port.sources, form("yes")), {
    status: "invalid",
  });
  assert.deepEqual(await setReminderPreference(port.sources, form(null)), {
    status: "invalid",
  });
  assert.deepEqual(
    await setAttorneyEmailPreference(port.sources, form("off")),
    { status: "saved" },
  );
  assert.deepEqual(
    await setAttorneyEmailPreference(port.sources, form("maybe")),
    { status: "invalid" },
  );
  assert.deepEqual(port.calls, [
    ["preference", "consultation_reminders", false],
    ["preference", "consultation_reminders", true],
    ["preference", "attorney_email", false],
  ]);
  const fs = await import("node:fs");
  const page = fs.readFileSync(
    new URL("../app/attorney/notifications/page.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(page.includes('title="New requests and consultation reminders"'));
  assert.ok(page.includes("enabled={preferences.attorneyEmail}"));
});

test("P4-10. the calendar reads a Talk Now consultation and the preparation and recovery bands; bands are shown, never counted as booked; 15-minute time choices; the new slot problems use the existing copy", async () => {
  const { readCalendarEntry, ENTRY_KINDS } =
    await import("../src/application/attorney-schedule.ts");
  const { dayPlanOf } =
    await import("../src/presentation/availability-plan.ts");
  const { weekGridOf } = await import("../src/presentation/week-grid.ts");
  const { ENTRY_LABELS, TIME_STEPS } =
    await import("../src/presentation/schedule-labels.ts");
  const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const row = (kind, n, s, e, state) => ({
    entry_kind: kind,
    entry_id: id(n),
    starts_at: s,
    ends_at: e,
    timezone_name: null,
    local_date: null,
    entry_state: state,
    reason_code: null,
  });
  for (const kind of ["consultation", "preparation", "recovery"]) {
    assert.ok(ENTRY_KINDS.includes(kind));
    assert.equal(typeof ENTRY_LABELS[kind], "string");
  }
  const rows = [
    row(
      "preparation",
      1,
      "2026-12-10T09:55:00Z",
      "2026-12-10T10:00:00Z",
      "buffer",
    ),
    row(
      "booking",
      1,
      "2026-12-10T10:00:00Z",
      "2026-12-10T10:30:00Z",
      "confirmed",
    ),
    row(
      "recovery",
      1,
      "2026-12-10T10:30:00Z",
      "2026-12-10T10:40:00Z",
      "buffer",
    ),
    row(
      "consultation",
      2,
      "2026-12-10T12:00:00Z",
      "2026-12-10T12:30:00Z",
      "talk_now",
    ),
  ];
  const entries = rows.map(readCalendarEntry);
  assert.ok(entries.every((entry) => entry !== null));
  // An empty or reversed band is never read.
  assert.equal(
    readCalendarEntry(
      row(
        "recovery",
        3,
        "2026-12-10T10:40:00Z",
        "2026-12-10T10:40:00Z",
        "buffer",
      ),
    ),
    null,
  );
  const plan = dayPlanOf("2026-12-10", "UTC", entries, new Set());
  assert.deepEqual(
    plan.busy.map((b) => [b.kind, b.from, b.until]),
    [
      ["booking", 600, 630],
      ["consultation", 720, 750],
    ],
  );
  assert.deepEqual(
    plan.bands.map((b) => [b.kind, b.from, b.until]),
    [
      ["preparation", 595, 600],
      ["recovery", 630, 640],
    ],
  );
  const grid = weekGridOf(["2026-12-10"], entries, "UTC");
  assert.deepEqual(grid[0].blocks.map((b) => b.kind).sort(), [
    "booking",
    "consultation",
    "preparation",
    "recovery",
  ]);
  // Each block's key is unique although a band shares its commitment's id.
  assert.equal(new Set(grid[0].blocks.map((b) => b.key)).size, 4);
  assert.equal(TIME_STEPS.length, 97);
  assert.equal(TIME_STEPS[1], "00:15");
  const fs = await import("node:fs");
  const source = fs.readFileSync(
    new URL("../src/application/consultation-request.ts", import.meta.url),
    "utf8",
  );
  const list = source.slice(
    source.indexOf("const SLOT_PROBLEMS"),
    source.indexOf("]);", source.indexOf("const SLOT_PROBLEMS")),
  );
  for (const code of ["not_on_grid", "not_offered", "not_receiving"]) {
    assert.ok(list.includes(`"${code}"`), code);
  }
});

test("P4-11. the Talk Now switch says why it is paused (ATT CD-C1…C3) and the status labels; the booking panel's hold period comes from the policy, with an honest per-policy line", async () => {
  const { talkNowPausedText, TALK_NOW_STATE_LABELS } =
    await import("../src/presentation/schedule-labels.ts");
  const { TALK_NOW_STATES } =
    await import("../src/application/attorney-schedule.ts");
  const clock = (at) => `<${at}>`;
  assert.equal(
    talkNowPausedText("no_fit", null, "2026-12-10T10:00:00Z", clock),
    "Paused · no time for a full consultation before your <2026-12-10T10:00:00Z> appointment",
  );
  assert.equal(
    talkNowPausedText("recovery", "2026-12-10T10:40:00Z", null, clock),
    "Paused · recovery time until <2026-12-10T10:40:00Z>",
  );
  assert.equal(
    talkNowPausedText("busy", null, null, clock),
    // DEV-001 release 6 staging fixes (final retest L11) re-pin: busy is a
    // started Consultation or an open Talk Now request, so both are named.
    "Paused · busy with a consultation or a Talk Now request",
  );
  assert.equal(
    talkNowPausedText("away", null, null, clock),
    "Paused · connection lost — clients can’t see you as available",
  );
  for (const state of ["available_now", "instant_off", "offline", null]) {
    assert.equal(talkNowPausedText(state, null, null, clock), null);
  }
  assert.deepEqual(Object.keys(TALK_NOW_STATE_LABELS), [...TALK_NOW_STATES]);
  const fs = await import("node:fs");
  const panel = fs.readFileSync(
    new URL("../src/presentation/booking-panel.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(!panel.includes("[Hold period — per policy]"));
  assert.ok(
    panel.includes(
      "How long the time is held is set by Rosuno’s policy for this jurisdiction.",
    ),
  );
  assert.ok(panel.includes("then ${respond}."));
});

test("P4-12. a Talk Now length that no longer fits is refused in the reference's words (PROF); nothing was sent", async () => {
  const { requestMessage } =
    await import("../src/presentation/request-labels.ts");
  assert.deepEqual(
    requestMessage({ status: "length-unavailable", durationMinutes: 30 }),
    {
      tone: "warning",
      title: "30 minutes is no longer available",
      body: "30 minutes is no longer available. Nothing was sent.",
    },
  );
  const fs = await import("node:fs");
  const source = fs.readFileSync(
    new URL("../src/application/consultation-request.ts", import.meta.url),
    "utf8",
  );
  assert.ok(source.includes('const LENGTH_FIT_PROBLEM = "no_length_fits";'));
  assert.ok(
    source.includes(
      'if (answer.problem === LENGTH_FIT_PROBLEM && path === "instant") {',
    ),
  );
});

test("P4-13. a consultation reminder email states its lead time and links only the recipient's own consultation; the payment review notice is the fixed form; the worker read is strict (no row: the reminder is stale)", async () => {
  const {
    emailMessageOf,
    EMAIL_TEMPLATES,
    reminderEmailDetailsOf,
    reminderLeadOf,
  } = await import("../src/application/notifications.ts");
  const { NOTIFICATION_LABELS } =
    await import("../src/presentation/communication-labels.ts");
  const consultation = "00000000-0000-4000-8000-0000000000c1";
  const details = reminderEmailDetailsOf([
    {
      lead_seconds: 86400,
      consultation_path: `/client/consultations/${consultation}`,
    },
  ]);
  assert.deepEqual(details, {
    leadSeconds: 86400,
    consultationPath: `/client/consultations/${consultation}`,
  });
  assert.equal(reminderLeadOf(86400), "1 day");
  assert.equal(reminderLeadOf(172800), "2 days");
  assert.equal(reminderLeadOf(3600), "1 hour");
  assert.equal(reminderLeadOf(900), "15 minutes");
  assert.equal(reminderLeadOf(60), "1 minute");
  const url = `https://rosuno.example/client/consultations/${consultation}`;
  const email = emailMessageOf(
    "consultation_reminder",
    "client@example.invalid",
    "https://rosuno.example/client/notifications",
    null,
    { details, url },
  );
  assert.equal(email.subject, "Your consultation is coming up");
  assert.ok(
    email.text.startsWith("Your consultation starts in about 1 day.\n"),
  );
  assert.ok(email.text.includes(url));
  assert.equal(email.text.includes("/client/notifications"), false);
  assert.deepEqual(
    [...email.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]),
    [url],
  );
  // Without the details (no reader): the fixed line and the center link.
  const fixed = emailMessageOf(
    "consultation_reminder",
    "client@example.invalid",
    "https://rosuno.example/client/notifications",
  );
  assert.ok(
    fixed.text.startsWith(`${EMAIL_TEMPLATES.consultation_reminder.line}\n`),
  );
  const review = emailMessageOf(
    "payment_review_opened",
    "client@example.invalid",
    "https://rosuno.example/client/notifications",
  );
  assert.equal(review.subject, "Payment review opened");
  assert.ok(
    review.text.startsWith("We'll review your payment and let you know.\n"),
  );
  assert.equal(
    NOTIFICATION_LABELS.consultation_reminder,
    "Your consultation is coming up",
  );
  assert.equal(
    NOTIFICATION_LABELS.payment_review_opened,
    "We're reviewing your payment",
  );
  assert.equal(reminderEmailDetailsOf([]), "stale");
  assert.equal(reminderEmailDetailsOf(null), null);
  for (const row of [
    {
      lead_seconds: 30,
      consultation_path: `/client/consultations/${consultation}`,
    },
    {
      lead_seconds: 900.5,
      consultation_path: `/client/consultations/${consultation}`,
    },
    { lead_seconds: 900, consultation_path: "https://elsewhere.invalid/x" },
    {
      lead_seconds: 900,
      consultation_path: `/staff/consultations/${consultation}`,
    },
    {
      lead_seconds: 900,
      consultation_path: `/client/consultations/${consultation}`,
      extra: 1,
    },
  ]) {
    assert.equal(reminderEmailDetailsOf([row]), null, JSON.stringify(row));
  }
});

test("P4-14. the delivery job sends a reminder with its lead time to the consultation page, records a stale reminder as not sent (invalid_request) without calling the provider, and retries when the details are unreadable", async () => {
  const { createNotificationJobHandlers } =
    await import("../src/application/notifications.ts");
  const { JOB_DONE } = await import("../src/application/job-worker.ts");
  const consultation = "00000000-0000-4000-8000-0000000000c2";
  const job = {
    jobId: "00000000-0000-4000-8000-0000000000c3",
    jobType: "notification.deliver",
    subjectType: "notification",
    subjectId: "00000000-0000-4000-8000-0000000000c4",
    attempt: 1,
    maxAttempts: 8,
    idempotencyKey: "rosuno-job-00000000-0000-4000-8000-0000000000c3",
    signal: new AbortController().signal,
  };
  const run = async (reminderRows) => {
    const sent = [];
    const attempts = [];
    const handler = createNotificationJobHandlers({
      providerCode: "synthetic_mail",
      provider: async () => ({
        providerCode: "synthetic_mail",
        send: async (message) => {
          sent.push(message);
          return { kind: "accepted", reference: "synthetic-reference-1" };
        },
      }),
      recorder: async () => ({
        jobContext: async () => [
          {
            outcome: "act",
            notification_id: job.subjectId,
            notification_type: "consultation_reminder",
            center_path: "/attorney/notifications",
            recipient_address: "synthetic.person@synthetic.invalid",
          },
        ],
        reminderEmail: async () => reminderRows,
        recordAttempt: async (_job, _provider, attempt) => {
          attempts.push(attempt);
          return "sent";
        },
        recordEvent: async () => "invalid",
      }),
      origin: () => "http://127.0.0.1:3000",
    }).get("notification.deliver");
    let done;
    try {
      done = await handler(job);
    } catch (error) {
      done = error?.name ?? "error";
    }
    return { done, sent, attempts };
  };
  const ok = await run([
    {
      lead_seconds: 3600,
      consultation_path: `/attorney/consultations/${consultation}`,
    },
  ]);
  assert.equal(ok.done, JOB_DONE);
  assert.equal(ok.sent.length, 1);
  assert.ok(
    ok.sent[0].text.startsWith("Your consultation starts in about 1 hour.\n"),
  );
  assert.ok(
    ok.sent[0].text.includes(
      `http://127.0.0.1:3000/attorney/consultations/${consultation}`,
    ),
  );
  const stale = await run([]);
  assert.equal(stale.done, JOB_DONE);
  assert.deepEqual(stale.sent, []);
  assert.deepEqual(stale.attempts, [
    { result: "not_sent", failureCode: "invalid_request" },
  ]);
  const unreadable = await run(null);
  assert.equal(unreadable.done, "NotificationJobRetry");
  assert.deepEqual(unreadable.sent, []);
  assert.deepEqual(unreadable.attempts, []);
});

// --- P4 step 7: the availability publish set (F12) ---------------------------

const P4_ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const P4_SUBJECT = "6f1c2d3e-4a5b-4c6d-8e7f-901234567890";
const P4_NOW = Date.parse("2026-12-02T15:15:00Z");

function p4World({ publish = null, impacts = null } = {}) {
  const calls = [];
  const rule = {
    id: P4_ID(701),
    rule_kind: "recurring",
    timezone_name: "America/New_York",
    weekday: 3,
    specific_date: null,
    local_start_time: "09:00:00",
    local_end_time: "17:00:00",
    effective_from: "2026-11-01",
    effective_until: null,
    created_at: "2026-11-01T00:00:00Z",
  };
  const sources = Object.freeze({
    session: { currentSubject: async () => P4_SUBJECT },
    attorney: {
      contextsOf: async () => ["attorney"],
      principalOf: async () => ({ contexts: ["attorney"], stage: "approved" }),
    },
    reads: async () => ({
      calendar: async () => ({ kind: "rows", rows: [] }),
      activeRules: async () => ({ kind: "rows", rows: [rule] }),
      blackoutsEndingAfter: async () => ({ kind: "rows", rows: [] }),
      instantStatus: async () => ({ kind: "rows", rows: [] }),
      ...(impacts === null
        ? {}
        : {
            availabilityImpacts: async (operations) => {
              calls.push(["impacts", operations]);
              return { kind: "rows", rows: impacts };
            },
          }),
    }),
    writes: async () => ({
      createRule: async (input) => {
        calls.push(["createRule", input]);
        return { kind: "answer", outcome: "created", value: P4_ID(999) };
      },
      deactivateRule: async (id) => {
        calls.push(["deactivateRule", id]);
        return { kind: "answer", outcome: "deactivated", value: null };
      },
      createBlackout: async (input) => {
        calls.push(["createBlackout", input]);
        return { kind: "answer", outcome: "created", value: P4_ID(998) };
      },
      removeBlackout: async () => ({
        kind: "answer",
        outcome: "removed",
        value: null,
      }),
      setInstant: async () => ({ kind: "unreadable" }),
      touchSession: async () => ({ kind: "unreadable" }),
      ...(publish === null
        ? {}
        : {
            publishSet: async (operations) => {
              calls.push(["publishSet", operations]);
              return publish;
            },
          }),
    }),
    clock: () => P4_NOW,
  });
  return { sources, calls };
}

const p4Form = (entries) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    data.append(key, value);
  }
  return data;
};

test("P4-15. a composed change is one set when the port offers it (all or nothing: a refusal is the refused change's own answer, never 'partly_saved'); as a draft it is computed and returned, nothing sent", async () => {
  const { replaceWeeklyHours } =
    await import("../src/application/attorney-schedule.ts");
  const fields = {
    rule: P4_ID(701),
    weekday: "3",
    timezone: "America/New_York",
    start_time: "10:00",
    end_time: "14:30",
  };
  const applied = p4World({
    publish: { kind: "answer", outcome: "applied", value: null },
  });
  assert.deepEqual(await replaceWeeklyHours(applied.sources, p4Form(fields)), {
    status: "outcome",
    outcome: "hours_saved",
  });
  assert.deepEqual(
    applied.calls.map(([name]) => name),
    ["publishSet"],
  );
  assert.deepEqual(applied.calls[0][1], [
    {
      op: "add_rule",
      rule_kind: "recurring",
      timezone_name: "America/New_York",
      weekday: 3,
      specific_date: null,
      local_start_time: "10:00",
      local_end_time: "14:30",
      effective_from: "2026-12-02",
      effective_until: null,
    },
    { op: "end_rule", rule_id: P4_ID(701) },
  ]);
  const refused = p4World({
    publish: { kind: "answer", outcome: "refused", value: "1:not_found" },
  });
  assert.deepEqual(await replaceWeeklyHours(refused.sources, p4Form(fields)), {
    status: "outcome",
    outcome: "not_found",
  });
  const limited = p4World({
    publish: { kind: "answer", outcome: "refused", value: "0:rate_limited" },
  });
  assert.deepEqual(await replaceWeeklyHours(limited.sources, p4Form(fields)), {
    status: "outcome",
    outcome: "rate_limited",
  });
  const garbled = p4World({
    publish: { kind: "answer", outcome: "refused", value: "9:not_found" },
  });
  assert.equal(
    (await replaceWeeklyHours(garbled.sources, p4Form(fields))).status,
    "unconfirmed",
  );
  const draft = p4World({
    publish: { kind: "answer", outcome: "applied", value: null },
  });
  const kept = await replaceWeeklyHours(
    draft.sources,
    p4Form({ ...fields, draft: "on" }),
  );
  assert.equal(kept.status, "draft");
  assert.equal(kept.outcome, "hours_saved");
  assert.equal(kept.operations.length, 2);
  assert.deepEqual(
    draft.calls.filter(([name]) => name !== "activeRules"),
    [],
  );
});

test("P4-16. the submitted draft is read strictly (exact keys and shapes, 1 to 100 operations) before one publish call; the preview reads the overlaps strictly with no client name; the dialog's words are the reference's", async () => {
  const {
    previewAvailabilityImpacts,
    publishAvailability,
    publishOperationsOf,
  } = await import("../src/application/attorney-schedule.ts");
  const {
    DRAFT_CHANGE_LABELS,
    impactLineText,
    PUBLISH_DIALOG_TITLE,
    PUBLISH_NEVER_MOVED,
    unpublishedBadgeText,
  } = await import("../src/presentation/schedule-labels.ts");
  const good = [
    { op: "end_rule", rule_id: P4_ID(701) },
    {
      op: "add_blackout",
      starts_at: "2026-12-10T10:00:00.000Z",
      ends_at: "2026-12-10T12:00:00.000Z",
      reason_code: null,
    },
    { op: "remove_blackout", blackout_id: P4_ID(702) },
    { op: "set_zone", timezone_name: "Europe/Paris" },
  ];
  const ops = (value) =>
    publishOperationsOf(p4Form({ operations: JSON.stringify(value) }));
  assert.deepEqual(ops(good), good);
  for (const bad of [
    [],
    [{ op: "end_rule", rule_id: "x" }],
    [{ op: "end_rule", rule_id: P4_ID(1), extra: 1 }],
    [{ op: "drop_table" }],
    [{ ...good[1], reason_code: "x" }],
    [{ ...good[1], starts_at: "tomorrow" }],
    [{ op: "set_zone", timezone_name: "Not/AZone" }],
    Array.from({ length: 101 }, () => good[0]),
    { op: "end_rule", rule_id: P4_ID(1) },
  ]) {
    assert.equal(ops(bad), null, JSON.stringify(bad).slice(0, 80));
  }
  assert.equal(publishOperationsOf(p4Form({ operations: "{" })), null);
  const world = p4World({
    publish: { kind: "answer", outcome: "applied", value: null },
    impacts: [
      {
        kind: "booking",
        starts_at: "2026-12-09T15:00:00+00:00",
        client_first_name: null,
      },
    ],
  });
  const body = p4Form({ operations: JSON.stringify(good) });
  assert.deepEqual(await publishAvailability(world.sources, body), {
    status: "outcome",
    outcome: "changes_published",
  });
  assert.deepEqual(
    world.calls.filter(([name]) => name === "publishSet"),
    [["publishSet", good]],
  );
  assert.deepEqual(await previewAvailabilityImpacts(world.sources, body), {
    status: "impacts",
    impacts: [{ kind: "booking", startsAt: "2026-12-09T15:00:00+00:00" }],
  });
  const named = p4World({
    impacts: [
      {
        kind: "booking",
        starts_at: "2026-12-09T15:00:00+00:00",
        client_first_name: "Synthetic",
      },
    ],
  });
  assert.equal(
    (await previewAvailabilityImpacts(named.sources, body)).status,
    "unavailable",
  );
  assert.equal(
    (await publishAvailability(world.sources, p4Form({ operations: "[]" })))
      .status,
    "invalid",
  );
  assert.equal(unpublishedBadgeText(1), "1 unpublished change");
  assert.equal(unpublishedBadgeText(3), "3 unpublished changes");
  assert.equal(
    PUBLISH_DIALOG_TITLE,
    "Publish availability changes? They apply to new requests.",
  );
  assert.equal(
    PUBLISH_NEVER_MOVED,
    "Existing consultations and held requests are never cancelled or moved by these changes.",
  );
  assert.equal(
    impactLineText("booking", "Wed, Dec 9, 10:00 AM"),
    "A client · Wed, Dec 9, 10:00 AM falls outside the new hours — it stays booked.",
  );
  assert.equal(
    impactLineText("held_request", "Wed, Dec 9, 10:00 AM"),
    "A client · Wed, Dec 9, 10:00 AM is a request waiting for your answer — you won’t be able to accept it.",
  );
  assert.equal(DRAFT_CHANGE_LABELS.hours_saved, "Change weekly hours");
});

test("P4-17. the dual-zone line: the viewer's time '(your time)', then the other person's time 'for {first}' only when its label differs, with their weekday when their date differs; the server and first render show the UTC text alone", async () => {
  const { readFileSync, mkdtempSync, writeFileSync, rmSync } =
    await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const ts = (await import("typescript")).default;
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-p4-dual-"));
  try {
    const transpiled = (source, name, targets) => {
      const output = ts.transpileModule(
        readFileSync(new URL(`../${source}`, import.meta.url), "utf8"),
        {
          fileName: `${name}.tsx`,
          reportDiagnostics: true,
          compilerOptions: {
            jsx: ts.JsxEmit.ReactJSX,
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
            verbatimModuleSyntax: true,
          },
        },
      );
      assert.equal(output.diagnostics?.length ?? 0, 0, source);
      const code = output.outputText.replace(
        /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
        (_m, keyword, specifier) => {
          assert.ok(Object.hasOwn(targets, specifier), specifier);
          return `${keyword}"${targets[specifier]}"`;
        },
      );
      const file = join(directory, `${name}.mjs`);
      writeFileSync(file, code);
      return pathToFileURL(file).href;
    };
    const react = import.meta.resolve("react");
    const jsxRuntime = import.meta.resolve("react/jsx-runtime");
    const localTimeUrl = transpiled(
      "src/presentation/local-time.tsx",
      "local-time",
      { react, "react/jsx-runtime": jsxRuntime },
    );
    const dual = await import(
      transpiled("src/presentation/dual-zone.tsx", "dual-zone", {
        react,
        "react/jsx-runtime": jsxRuntime,
        "./local-time.tsx": localTimeUrl,
      })
    );
    const { counterpartPartText, dualZoneText, DualZoneTime, CounterpartTime } =
      dual;
    const at = "2026-12-04T17:30:00Z";
    // Same label: no second part.
    assert.equal(
      counterpartPartText(at, "America/New_York", "America/New_York", "Maya"),
      null,
    );
    assert.equal(
      counterpartPartText(at, "America/New_York", "America/Toronto", "Maya"),
      null,
    );
    assert.equal(
      dualZoneText(at, "slot", "America/New_York", "America/New_York", "Maya"),
      "Fri, Dec 4 · 12:30 PM EST (your time)",
    );
    // A different label.
    assert.equal(
      counterpartPartText(
        at,
        "America/New_York",
        "America/Los_Angeles",
        "Maya",
      ),
      "9:30 AM for Maya",
    );
    assert.equal(
      dualZoneText(
        at,
        "slot",
        "America/New_York",
        "America/Los_Angeles",
        "Maya",
      ),
      "Fri, Dec 4 · 12:30 PM EST (your time) · 9:30 AM for Maya",
    );
    // A different date: the other person's short weekday first.
    assert.equal(
      counterpartPartText(
        "2026-12-04T00:15:00Z",
        "America/Los_Angeles",
        "Asia/Tokyo",
        "Maya",
      ),
      "Fri 9:15 AM for Maya",
    );
    // America/Phoenix (no daylight time) and America/Denver across the US
    // change on 2027-03-14: the same label before, an hour apart after.
    assert.equal(
      counterpartPartText(
        "2027-03-13T19:00:00Z",
        "America/Denver",
        "America/Phoenix",
        "Maya",
      ),
      null,
    );
    assert.equal(
      counterpartPartText(
        "2027-03-15T19:00:00Z",
        "America/Denver",
        "America/Phoenix",
        "Maya",
      ),
      "12:00 PM for Maya",
    );
    // No zone, a zone that cannot be used, or no instant: no second part.
    assert.equal(counterpartPartText(at, "UTC", null, "Maya"), null);
    assert.equal(counterpartPartText(at, "UTC", "Not/AZone", "Maya"), null);
    assert.equal(
      counterpartPartText("later", "UTC", "Asia/Tokyo", "Maya"),
      null,
    );
    // The server's (and the first) render: the UTC text alone.
    const ssr = renderToStaticMarkup(
      createElement(DualZoneTime, {
        at,
        otherZone: "America/Los_Angeles",
        otherName: "Maya",
        style: "slot",
      }),
    );
    assert.equal(ssr, `<time dateTime="${at}">Fri, Dec 4 · 5:30 PM UTC</time>`);
    assert.equal(
      renderToStaticMarkup(
        createElement(CounterpartTime, {
          at,
          otherZone: "America/Los_Angeles",
          otherName: "the client",
        }),
      ),
      "",
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// DEV-001 release 6 staging fixes (P4 completion, F12): nothing in the
// editor applies at once: "Add hours", "Add extra hours" and the single
// removals are draft changes too (computed, returned, nothing sent), and the
// calendar shows the draft laid over the schedule in the publish set's order
// until it is published once or discarded.
test("P4-18. the single changes are draft operations (nothing sent); the draft overlay ends and adds rules and time off in order, in each rule's own zone, and marks draft items", async () => {
  const {
    createAvailabilityRule,
    deactivateAvailabilityRule,
    removeBlackout,
    operationOf,
  } = await import("../src/application/attorney-schedule.ts");
  const world = p4World({
    publish: { kind: "answer", outcome: "applied", value: null },
  });
  const added = await createAvailabilityRule(
    world.sources,
    p4Form({
      kind: "one_time",
      date: "2026-12-09",
      timezone: "America/New_York",
      start_time: "18:00",
      end_time: "20:00",
      draft: "on",
    }),
  );
  assert.equal(added.status, "draft");
  assert.equal(added.outcome, "rule_created");
  assert.deepEqual(added.operations, [
    {
      op: "add_rule",
      rule_kind: "one_time",
      timezone_name: "America/New_York",
      weekday: null,
      specific_date: "2026-12-09",
      local_start_time: "18:00",
      local_end_time: "20:00",
      effective_from: null,
      effective_until: null,
    },
  ]);
  const ended = await deactivateAvailabilityRule(
    world.sources,
    p4Form({ rule: P4_ID(701), draft: "on" }),
  );
  assert.deepEqual(
    { ...ended, operations: [...ended.operations] },
    {
      status: "draft",
      outcome: "rule_deactivated",
      operations: [{ op: "end_rule", rule_id: P4_ID(701) }],
    },
  );
  const removed = await removeBlackout(
    world.sources,
    p4Form({ blackout: P4_ID(702), draft: "on" }),
  );
  assert.deepEqual(
    { ...removed, operations: [...removed.operations] },
    {
      status: "draft",
      outcome: "blackout_removed",
      operations: [{ op: "remove_blackout", blackout_id: P4_ID(702) }],
    },
  );
  // A malformed removal is not_found, draft or not; nothing was sent.
  assert.deepEqual(
    await removeBlackout(world.sources, p4Form({ blackout: "x", draft: "on" })),
    { status: "outcome", outcome: "not_found" },
  );
  assert.deepEqual(world.calls, []);
  assert.deepEqual(
    operationOf({ kind: "remove-blackout", blackoutId: P4_ID(703) }),
    { op: "remove_blackout", blackout_id: P4_ID(703) },
  );
  const { DRAFT_CHANGE_LABELS } =
    await import("../src/presentation/schedule-labels.ts");
  assert.equal(DRAFT_CHANGE_LABELS.rule_created, "Add hours");
  assert.equal(DRAFT_CHANGE_LABELS.rule_deactivated, "Remove hours");
  assert.equal(DRAFT_CHANGE_LABELS.blackout_removed, "Remove time off");

  const { draftedScheduleOf, isDraftId, zonedInstantOf } =
    await import("../src/presentation/availability-draft.ts");
  // 9 AM in New York on a December date is 14:00 UTC; a local time in a
  // daylight-saving gap or overlap has no instant (the database's reading).
  assert.equal(
    new Date(
      zonedInstantOf("2026-12-09", 540, "America/New_York"),
    ).toISOString(),
    "2026-12-09T14:00:00.000Z",
  );
  assert.equal(zonedInstantOf("2027-03-14", 150, "America/New_York"), null);
  assert.equal(zonedInstantOf("2026-11-01", 90, "America/New_York"), null);
  assert.equal(
    new Date(zonedInstantOf("2026-12-09", 1440, "UTC")).toISOString(),
    "2026-12-10T00:00:00.000Z",
  );
  const rule = {
    id: P4_ID(701),
    kind: "recurring",
    timezone: "America/New_York",
    weekday: 3,
    date: null,
    startTime: "09:00:00",
    endTime: "17:00:00",
    effectiveFrom: "2026-11-01",
    effectiveUntil: null,
  };
  const blackout = {
    id: P4_ID(702),
    startsAt: "2026-12-16T14:00:00.000Z",
    endsAt: "2026-12-16T16:00:00.000Z",
    removable: true,
  };
  const entries = [
    {
      kind: "window",
      id: P4_ID(701),
      startsAt: "2026-12-09T14:00:00.000Z",
      endsAt: "2026-12-09T22:00:00.000Z",
      timezone: "America/New_York",
      localDate: "2026-12-09",
      state: "available",
    },
    {
      kind: "blackout",
      id: P4_ID(702),
      startsAt: blackout.startsAt,
      endsAt: blackout.endsAt,
      timezone: null,
      localDate: null,
      state: "removable",
    },
    {
      kind: "booking",
      id: P4_ID(704),
      startsAt: "2026-12-09T15:00:00.000Z",
      endsAt: "2026-12-09T15:30:00.000Z",
      timezone: null,
      localDate: null,
      state: "confirmed",
    },
  ];
  const base = { rules: [rule], blackouts: [blackout], entries };
  const dates = ["2026-12-09", "2026-12-10"];
  const same = draftedScheduleOf(base, [], dates);
  assert.equal(same.drafted, false);
  assert.deepEqual(same.entries, entries);
  const drafted = draftedScheduleOf(
    base,
    [
      { op: "end_rule", rule_id: P4_ID(701) },
      ...added.operations,
      {
        op: "add_blackout",
        starts_at: "2026-12-10T15:00:00Z",
        ends_at: "2026-12-10T17:00:00Z",
        reason_code: null,
      },
      { op: "remove_blackout", blackout_id: P4_ID(702) },
    ],
    dates,
  );
  assert.equal(drafted.drafted, true);
  assert.deepEqual(
    drafted.rules.map((r) => [isDraftId(r.id), r.kind, r.date]),
    [[true, "one_time", "2026-12-09"]],
  );
  assert.ok(drafted.oneTime.has(drafted.rules[0].id));
  assert.deepEqual(
    drafted.blackouts.map((b) => [isDraftId(b.id), b.removable, b.startsAt]),
    [[true, false, "2026-12-10T15:00:00.000Z"]],
  );
  // The booking stays; the ended rule's window and the removed time off go;
  // the date's own hours (6 to 8 PM in New York) and the new time off come.
  assert.deepEqual(
    drafted.entries.map((e) => [e.kind, isDraftId(e.id), e.startsAt, e.endsAt]),
    [
      [
        "booking",
        false,
        "2026-12-09T15:00:00.000Z",
        "2026-12-09T15:30:00.000Z",
      ],
      ["window", true, "2026-12-09T23:00:00.000Z", "2026-12-10T01:00:00.000Z"],
      [
        "blackout",
        true,
        "2026-12-10T15:00:00.000Z",
        "2026-12-10T17:00:00.000Z",
      ],
    ],
  );
  // A weekly rule from the draft expands on its weekday from its first date.
  const weekly = draftedScheduleOf(
    { rules: [], blackouts: [], entries: [] },
    [
      {
        op: "add_rule",
        rule_kind: "recurring",
        timezone_name: "UTC",
        weekday: 4,
        specific_date: null,
        local_start_time: "10:00",
        local_end_time: "24:00",
        effective_from: "2026-12-10",
        effective_until: null,
      },
    ],
    ["2026-12-03", "2026-12-10", "2026-12-17"],
  );
  assert.deepEqual(
    weekly.entries.map((e) => [e.startsAt, e.endsAt]),
    [
      ["2026-12-10T10:00:00.000Z", "2026-12-11T00:00:00.000Z"],
      ["2026-12-17T10:00:00.000Z", "2026-12-18T00:00:00.000Z"],
    ],
  );
  // With the calendar unread, the rules and time off still follow the draft.
  assert.equal(
    draftedScheduleOf({ ...base, entries: null }, added.operations, dates)
      .entries,
    null,
  );
  // The editor's forms post every change as a draft; the page shows the
  // drafted schedule (hours.tsx) and publishes once.
  const fs = await import("node:fs");
  const forms = fs.readFileSync(
    new URL("../app/attorney/schedule/forms.tsx", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(
    forms,
    /useForm\((?:addAvailabilityRule|endAvailabilityRule|deleteBlackout|replaceWeeklyRule|copyToWeekdays|turnOffWeekday|setHoursOnDate|addTimeOff|moveToZone)\)/,
  );
  assert.equal(forms.match(/useDraftForm\(addAvailabilityRule\)/g).length, 2);
  assert.equal(forms.match(/useDraftForm\(endAvailabilityRule\)/g).length, 2);
  assert.equal(forms.match(/useDraftForm\(deleteBlackout\)/g).length, 1);
  assert.equal(forms.match(/useForm\(publishChanges\)/g).length, 1);
  const hours = fs.readFileSync(
    new URL("../app/attorney/schedule/hours.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(hours.includes("const operations = useDraftOperations();"));
  assert.ok(
    hours.includes(
      "draftedScheduleOf({ rules, blackouts, entries }, operations, grid)",
    ),
  );
});

// DEV-001 release 6 staging fixes (P4 completion, 4.9): the Talk Now switch
// says why it is paused on the dashboard and in the sidebar line, and a
// hidden tab's title says so while it lasts.
test("P4-19. the Talk Now status: the label map and the paused text on the dashboard and the sidebar line; the paused title alert follows the derived state", async () => {
  const alerts = await import("../src/presentation/talk-now-alerts.ts");
  assert.equal(alerts.PAUSED_TITLE_PREFIX, "Talk Now paused — ");
  assert.equal(
    alerts.alertTitle("paused", "Talk Now is off — Dashboard"),
    "Talk Now paused — Dashboard",
  );
  assert.equal(alerts.baseTitleOf("Talk Now paused — Dashboard"), "Dashboard");
  for (const state of ["no_fit", "recovery", "busy", "away"]) {
    assert.equal(alerts.talkNowPaused(true, state), true, state);
    assert.equal(alerts.talkNowPaused(false, state), false, state);
  }
  for (const state of [
    "available_now",
    "instant_off",
    "offline",
    "scheduled_only",
    null,
  ]) {
    assert.equal(alerts.talkNowPaused(true, state), false, String(state));
  }
  const fs = await import("node:fs");
  const read = (path) =>
    fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const status = read("src/presentation/talk-now-status.tsx");
  assert.ok(status.includes("label: TALK_NOW_STATE_LABELS[state],"));
  assert.match(
    status,
    /paused: on\s*\? talkNowPausedText\(state, stateUntil, nextProtectedStart, clock\)\s*: null,/,
  );
  const dashboard = read("app/attorney/dashboard/page.tsx").replace(
    /\s+/g,
    " ",
  );
  assert.ok(
    dashboard.includes(
      "<TalkNowStatus on={availability.instantOn} state={availability.talkNowState} stateUntil={availability.stateUntil} nextProtectedStart={availability.nextProtectedStart} />",
    ),
  );
  const presence = read("app/attorney/presence.tsx").replace(/\s+/g, " ");
  assert.ok(
    presence.includes(
      'const paused = talkNowPaused(on, heartbeat.instant?.state ?? null); if (paused && !previous.paused) { showTitleAlert("paused"); } else if (!paused && previous.paused) { clearTitleAlert("paused"); }',
    ),
  );
});
