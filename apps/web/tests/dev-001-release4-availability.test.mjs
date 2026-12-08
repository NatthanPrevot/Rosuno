// DEV-001 release 4, pass 14b: the attorney's Availability & pricing tool,
// the Calendar's views, the Offerings & fees form, and the approved
// attorney's records on Compliance & readiness.
//
// The owner's words: the attorney calendar was missing from Availability &
// pricing; attorneys need a functional, visually intuitive calendar
// integrated with availability, scheduling and pricing, not raw
// configuration forms. These tests drive the composed changes over fake
// ports (each a sequence of the existing schedule and offer writes, the
// database deciding each), the pure day plans the month calendar and the
// date editor show, and pin the pages' boundaries: the step-up gate first,
// only their own strictly read query values, no inline style, the design's
// placeholder for owner decision A19, and no client fee (A8).

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import {
  closeWeekday,
  copyWeeklyHours,
  createTimeOff,
  MAX_ZONE_MOVE,
  moveScheduleZone,
  replaceWeeklyHours,
  resolveScheduleCalendar,
  scheduleTodayOf,
  setDateHours,
} from "../src/application/attorney-schedule.ts";
import {
  planOfferings,
  publishConsultationOfferings,
} from "../src/application/consultation-offers.ts";
import {
  afterTaskOf,
  dayPlanOf,
  monthGridOf,
  shiftMonth,
  spansText,
  spanWithin,
  withoutSpans,
  zoneLabelOf,
} from "../src/presentation/availability-plan.ts";
import { feeInputOf, feeText } from "../src/presentation/offer-labels.ts";
import {
  clockLabelOf,
  rangeLabelOf,
  startLabelOf,
  TIME_STEPS,
} from "../src/presentation/schedule-labels.ts";
import { appLinkNavigation, writeAppLink } from "./app-link-fixture.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SUBJECT = "6f1c2d3e-4a5b-4c6d-8e7f-901234567890";
const NY = "America/New_York";
// Wednesday, December 2, 2026, 10:15 AM in New York.
const NOW = Date.parse("2026-12-02T15:15:00Z");
const rows = (list) => ({ kind: "rows", rows: list });
const answer = (outcome, value = null) => ({ kind: "answer", outcome, value });

function rule(n, overrides = {}) {
  return {
    id: ID(700 + n),
    rule_kind: "recurring",
    timezone_name: NY,
    weekday: 1,
    specific_date: null,
    local_start_time: "09:00:00",
    local_end_time: "17:00:00",
    effective_from: "2026-11-01",
    effective_until: null,
    created_at: "2026-11-01T00:00:00Z",
    ...overrides,
  };
}

const form = (entries) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    data.append(key, value);
  }
  return data;
};

// The fake schedule world: the attorney principal, the active rules, the
// calendar read, and every write with its configured answer.
function world({ rules = [], stage = "approved", answers = {} } = {}) {
  const calls = [];
  const sources = Object.freeze({
    session: { currentSubject: async () => (stage === null ? null : SUBJECT) },
    attorney: {
      contextsOf: async () => (stage === null ? [] : ["attorney"]),
      principalOf: async () =>
        stage === null
          ? { contexts: [], stage: null }
          : { contexts: ["attorney"], stage },
    },
    reads: async () => ({
      calendar: async (from, days) => {
        calls.push(["calendar", from, days]);
        return rows([]);
      },
      activeRules: async () => {
        calls.push(["activeRules"]);
        return rows(rules);
      },
      blackoutsEndingAfter: async () => rows([]),
      instantStatus: async () => rows([]),
    }),
    writes: async () =>
      Object.fromEntries(
        [
          "createRule",
          "deactivateRule",
          "createBlackout",
          "removeBlackout",
          "setInstant",
          "touchSession",
        ].map((name) => [
          name,
          async (input) => {
            calls.push([name, input]);
            const queue = answers[name];
            const next = Array.isArray(queue) ? queue.shift() : queue;
            return (
              next ??
              (name === "createRule"
                ? answer("created", ID(999))
                : name === "deactivateRule"
                  ? answer("deactivated")
                  : name === "createBlackout"
                    ? answer("created", ID(998))
                    : answer("removed"))
            );
          },
        ]),
      ),
    clock: () => NOW,
  });
  return { sources, calls };
}

const writesOf = (calls) =>
  calls.filter(([name]) => !["activeRules", "calendar"].includes(name));

test("R4-AV-1. editing a weekly chip creates the new rule first (the attorney's zone, the weekday, the chosen times, the old rule's dates when still ahead) and then ends the old one; nothing is sent for a rule that is not the attorney's own weekly rule; a refusal before anything went through is that write's own answer, after it 'partly_saved'", async () => {
  const old = rule(1, { weekday: 3, effective_until: "2027-06-30" });
  const fields = {
    rule: old.id,
    weekday: "3",
    timezone: NY,
    start_time: "10:00",
    end_time: "14:30",
  };
  const done = world({ rules: [old] });
  assert.deepEqual(await replaceWeeklyHours(done.sources, form(fields)), {
    status: "outcome",
    outcome: "hours_saved",
  });
  assert.deepEqual(writesOf(done.calls), [
    [
      "createRule",
      {
        kind: "recurring",
        timezone: NY,
        weekday: 3,
        date: null,
        startTime: "10:00",
        endTime: "14:30",
        effectiveFrom: "2026-12-02",
        effectiveUntil: "2027-06-30",
      },
    ],
    ["deactivateRule", old.id],
  ]);
  // Not the attorney's weekly rule of that weekday: nothing is sent.
  for (const changed of [
    { ...fields, weekday: "4" },
    { ...fields, rule: ID(1) },
    { ...fields, rule: "not-a-uuid" },
  ]) {
    const none = world({ rules: [old] });
    assert.deepEqual(await replaceWeeklyHours(none.sources, form(changed)), {
      status: "outcome",
      outcome: "not_found",
    });
    assert.deepEqual(writesOf(none.calls), []);
  }
  // An unknown zone or a malformed time: nothing is sent.
  for (const changed of [
    { ...fields, timezone: "Mars/Phobos" },
    { ...fields, end_time: "09:00" },
    { ...fields, start_time: "9am" },
  ]) {
    const invalid = world({ rules: [old] });
    assert.equal(
      (await replaceWeeklyHours(invalid.sources, form(changed))).status,
      "invalid",
    );
    assert.deepEqual(writesOf(invalid.calls), []);
  }
  // The new rule refused: nothing changed, the old rule is not ended.
  const refused = world({
    rules: [old],
    answers: { createRule: answer("rate_limited") },
  });
  assert.deepEqual(await replaceWeeklyHours(refused.sources, form(fields)), {
    status: "outcome",
    outcome: "rate_limited",
  });
  assert.deepEqual(
    writesOf(refused.calls).map(([name]) => name),
    ["createRule"],
  );
  // The old rule could not be ended: partly saved.
  const partly = world({
    rules: [old],
    answers: { deactivateRule: { kind: "unreadable" } },
  });
  assert.deepEqual(await replaceWeeklyHours(partly.sources, form(fields)), {
    status: "outcome",
    outcome: "partly_saved",
  });
  // Without the attorney principal nothing is read or sent.
  const signedOut = world({ rules: [old], stage: null });
  assert.deepEqual(await replaceWeeklyHours(signedOut.sources, form(fields)), {
    status: "sign-in-required",
  });
  assert.deepEqual(signedOut.calls, []);
});

test("R4-AV-2. turning a weekday off ends exactly that weekday's weekly rules; 'Copy to Mon–Fri' re-creates the weekday's hours on every other weekday whose hours differ (copies first, then that day's own rules end) and needs hours to copy", async () => {
  const rules = [
    rule(1, {
      weekday: 1,
      local_start_time: "09:00:00",
      local_end_time: "12:00:00",
    }),
    rule(2, {
      weekday: 1,
      local_start_time: "13:00:00",
      local_end_time: "17:00:00",
    }),
    rule(3, {
      weekday: 2,
      local_start_time: "09:00:00",
      local_end_time: "12:00:00",
    }),
    rule(4, {
      weekday: 2,
      local_start_time: "13:00:00",
      local_end_time: "17:00:00",
    }),
    rule(5, {
      weekday: 3,
      local_start_time: "10:00:00",
      local_end_time: "11:00:00",
    }),
    rule(6, {
      rule_kind: "one_time",
      weekday: null,
      specific_date: "2026-12-07",
      effective_from: null,
    }),
  ];
  const off = world({ rules });
  assert.deepEqual(await closeWeekday(off.sources, form({ weekday: "1" })), {
    status: "outcome",
    outcome: "day_closed",
  });
  assert.deepEqual(writesOf(off.calls), [
    ["deactivateRule", ID(701)],
    ["deactivateRule", ID(702)],
  ]);
  assert.equal(
    (await closeWeekday(world({ rules }).sources, form({ weekday: "8" })))
      .status,
    "invalid",
  );
  const copy = world({ rules });
  assert.deepEqual(
    await copyWeeklyHours(copy.sources, form({ weekday: "1", timezone: NY })),
    { status: "outcome", outcome: "hours_copied" },
  );
  const writes = writesOf(copy.calls);
  // Tuesday already has these hours; Wednesday, Thursday and Friday get both
  // ranges, and Wednesday's own rule ends after its copies.
  assert.deepEqual(
    writes.map(([name, input]) =>
      name === "createRule"
        ? `+${input.weekday} ${input.startTime}-${input.endTime}`
        : `-${input}`,
    ),
    [
      "+3 09:00-12:00",
      "+3 13:00-17:00",
      `-${ID(705)}`,
      "+4 09:00-12:00",
      "+4 13:00-17:00",
      "+5 09:00-12:00",
      "+5 13:00-17:00",
    ],
  );
  assert.ok(
    writes
      .filter(([name]) => name === "createRule")
      .every(
        ([, input]) => input.timezone === NY && input.kind === "recurring",
      ),
  );
  const nothing = world({ rules });
  assert.deepEqual(
    await copyWeeklyHours(
      nothing.sources,
      form({ weekday: "6", timezone: NY }),
    ),
    {
      status: "invalid",
      fieldErrors: { submit: ["Add hours to this day first."] },
    },
  );
  assert.deepEqual(writesOf(nothing.calls), []);
});

test("R4-AV-3. 'Set hours' on a date: the date's own hours (a one-time rule), then time off for each part of that date's weekly hours outside them (only what is still ahead, as UTC instants of the attorney's zone), then the date's earlier one-time rules end", async () => {
  const rules = [
    // Thursdays 9–12 and 1–5 in New York; an earlier extra hour that day.
    rule(1, {
      weekday: 4,
      local_start_time: "09:00:00",
      local_end_time: "12:00:00",
    }),
    rule(2, {
      weekday: 4,
      local_start_time: "13:00:00",
      local_end_time: "17:00:00",
    }),
    rule(3, {
      rule_kind: "one_time",
      weekday: null,
      specific_date: "2026-12-10",
      local_start_time: "18:00:00",
      local_end_time: "19:00:00",
      effective_from: null,
    }),
    rule(4, {
      weekday: 4,
      effective_from: "2027-01-01",
      local_start_time: "08:00:00",
    }),
  ];
  const set = world({ rules });
  assert.deepEqual(
    await setDateHours(
      set.sources,
      form({
        date: "2026-12-10",
        timezone: NY,
        start_time: "10:00",
        end_time: "14:30",
      }),
    ),
    { status: "outcome", outcome: "date_hours_set" },
  );
  assert.deepEqual(writesOf(set.calls), [
    [
      "createRule",
      {
        kind: "one_time",
        timezone: NY,
        weekday: null,
        date: "2026-12-10",
        startTime: "10:00",
        endTime: "14:30",
        effectiveFrom: null,
        effectiveUntil: null,
      },
    ],
    // 9–10 AM and 2:30–5 PM EST are taken away; the rule from January
    // does not apply yet.
    [
      "createBlackout",
      {
        startsAt: "2026-12-10T14:00:00.000Z",
        endsAt: "2026-12-10T15:00:00.000Z",
      },
    ],
    [
      "createBlackout",
      {
        startsAt: "2026-12-10T19:30:00.000Z",
        endsAt: "2026-12-10T22:00:00.000Z",
      },
    ],
    ["deactivateRule", ID(703)],
  ]);
  // Today (Wednesday Dec 2, 10:15 AM): the morning already past is not
  // taken away again; what is ahead starts now at the earliest.
  const today = world({
    rules: [
      rule(5, {
        weekday: 3,
        local_start_time: "08:00:00",
        local_end_time: "18:00:00",
      }),
    ],
  });
  await setDateHours(
    today.sources,
    form({
      date: "2026-12-02",
      timezone: NY,
      start_time: "12:00",
      end_time: "15:00",
    }),
  );
  assert.deepEqual(
    writesOf(today.calls).filter(([name]) => name === "createBlackout"),
    [
      [
        "createBlackout",
        {
          startsAt: new Date(NOW).toISOString(),
          endsAt: "2026-12-02T17:00:00.000Z",
        },
      ],
      [
        "createBlackout",
        {
          startsAt: "2026-12-02T20:00:00.000Z",
          endsAt: "2026-12-02T23:00:00.000Z",
        },
      ],
    ],
  );
  // A malformed or unordered entry sends nothing.
  const invalid = world({ rules });
  assert.equal(
    (
      await setDateHours(
        invalid.sources,
        form({
          date: "2026-12-10",
          timezone: NY,
          start_time: "15:00",
          end_time: "10:00",
        }),
      )
    ).status,
    "invalid",
  );
  assert.deepEqual(writesOf(invalid.calls), []);
});

test("R4-AV-4. 'Add time off' on a date is one Blackout through the existing parser: all day from the zone's local midnight to the midnight after the last day, or two times that day ('24:00' the next midnight); a last day before the date, or more than a year after it, sends nothing", async () => {
  const allDay = world();
  assert.deepEqual(
    await createTimeOff(
      allDay.sources,
      form({
        date: "2026-12-24",
        timezone: NY,
        all_day: "on",
        through: "2026-12-25",
      }),
    ),
    { status: "outcome", outcome: "time_off_added" },
  );
  assert.deepEqual(writesOf(allDay.calls), [
    [
      "createBlackout",
      {
        startsAt: "2026-12-24T05:00:00.000Z",
        endsAt: "2026-12-26T05:00:00.000Z",
      },
    ],
  ]);
  const evening = world();
  await createTimeOff(
    evening.sources,
    form({
      date: "2026-12-24",
      timezone: NY,
      start_time: "17:00",
      end_time: "24:00",
    }),
  );
  assert.deepEqual(writesOf(evening.calls), [
    [
      "createBlackout",
      {
        startsAt: "2026-12-24T22:00:00.000Z",
        endsAt: "2026-12-25T05:00:00.000Z",
      },
    ],
  ]);
  for (const fields of [
    { date: "2026-12-24", timezone: NY, all_day: "on", through: "2026-12-23" },
    { date: "2026-12-24", timezone: NY, all_day: "on", through: "2027-12-25" },
    {
      date: "2026-12-24",
      timezone: NY,
      start_time: "17:00",
      end_time: "17:00",
    },
    { date: "2026-12-24", timezone: "Nowhere/Else", all_day: "on" },
    { date: "24/12/2026", timezone: NY, all_day: "on" },
  ]) {
    const refused = world();
    assert.equal(
      (await createTimeOff(refused.sources, form(fields))).status,
      "invalid",
      JSON.stringify(fields),
    );
    assert.deepEqual(writesOf(refused.calls), []);
  }
});

test("R4-AV-5. moving the hours to the attorney's time zone re-creates every rule still ahead in that zone with the same local times, then ends the old one; past dates stay; more than the bound is refused before anything is sent", async () => {
  const rules = [
    rule(1, {
      timezone_name: "America/Chicago",
      weekday: 2,
      effective_from: "2027-02-01",
    }),
    rule(2, {
      timezone_name: "America/Chicago",
      rule_kind: "one_time",
      weekday: null,
      specific_date: "2026-12-20",
      effective_from: null,
    }),
    rule(3, {
      timezone_name: "America/Chicago",
      rule_kind: "one_time",
      weekday: null,
      specific_date: "2026-11-20",
      effective_from: null,
    }),
    rule(4, { timezone_name: NY, weekday: 4 }),
  ];
  const move = world({ rules });
  assert.deepEqual(
    await moveScheduleZone(move.sources, form({ timezone: NY })),
    {
      status: "outcome",
      outcome: "zone_changed",
    },
  );
  assert.deepEqual(
    writesOf(move.calls).map(([name, input]) =>
      name === "createRule"
        ? `+${input.kind} ${input.timezone} ${input.weekday ?? input.date} ${input.startTime}-${input.endTime} from ${input.effectiveFrom}`
        : `-${input}`,
    ),
    [
      `+recurring ${NY} 2 09:00-17:00 from 2027-02-01`,
      `-${ID(701)}`,
      `+one_time ${NY} 2026-12-20 09:00-17:00 from null`,
      `-${ID(702)}`,
    ],
  );
  const many = world({
    rules: Array.from({ length: MAX_ZONE_MOVE + 1 }, (_, n) =>
      rule(n, { timezone_name: "America/Chicago" }),
    ),
  });
  assert.deepEqual(
    await moveScheduleZone(many.sources, form({ timezone: NY })),
    {
      status: "outcome",
      outcome: "rate_limited",
    },
  );
  assert.deepEqual(writesOf(many.calls), []);
});

test("R4-AV-6. the month calendar's read: at most 62 local days as spans of at most 31 (the database's bound), each entry once, after the attorney principal is admitted; anything else reads nothing", async () => {
  const entry = {
    entry_kind: "blackout",
    entry_id: ID(730),
    starts_at: "2026-12-24T05:00:00+00:00",
    ends_at: "2026-12-26T05:00:00+00:00",
    timezone_name: null,
    local_date: null,
    entry_state: "removable",
    reason_code: null,
  };
  const calls = [];
  const sources = {
    ...world().sources,
    reads: async () => ({
      calendar: async (from, days) => {
        calls.push([from, days]);
        return rows([entry]);
      },
    }),
  };
  const read = await resolveScheduleCalendar(sources, "2026-11-30", 35);
  assert.deepEqual(calls, [
    ["2026-11-30", 31],
    ["2026-12-31", 4],
  ]);
  assert.equal(read.length, 1);
  assert.equal(read[0].kind, "blackout");
  calls.length = 0;
  for (const [from, days] of [
    ["2026-11-30", 63],
    ["2026-11-30", 0],
    ["30/11/2026", 10],
  ]) {
    assert.equal(await resolveScheduleCalendar(sources, from, days), null);
  }
  assert.deepEqual(calls, []);
  const signedOut = { ...world({ stage: null }).sources, reads: sources.reads };
  assert.equal(
    await resolveScheduleCalendar(signedOut, "2026-11-30", 35),
    null,
  );
  assert.deepEqual(calls, []);
  assert.equal(scheduleTodayOf(world().sources, NY), "2026-12-02");
  assert.equal(scheduleTodayOf(world().sources, "Asia/Tokyo"), "2026-12-03");
});

test("R4-AV-7. the day plans follow the database's own combination: a date's extra hours are added to its weekly hours and time off is taken from both; 'After this change' shows each task's result; the month grid runs Monday to Sunday", () => {
  const window = (id, start, end) => ({
    kind: "window",
    id,
    startsAt: start,
    endsAt: end,
    timezone: NY,
    localDate: "2026-12-10",
    state: "available",
  });
  const entries = [
    window(ID(1), "2026-12-10T14:00:00Z", "2026-12-10T17:00:00Z"),
    window(ID(2), "2026-12-10T18:00:00Z", "2026-12-10T22:00:00Z"),
    window(ID(3), "2026-12-10T23:00:00Z", "2026-12-11T00:00:00Z"),
    {
      kind: "blackout",
      id: ID(4),
      startsAt: "2026-12-10T19:00:00Z",
      endsAt: "2026-12-10T20:00:00Z",
      timezone: null,
      localDate: null,
      state: "removable",
    },
    {
      kind: "booking",
      id: ID(5),
      startsAt: "2026-12-10T14:30:00Z",
      endsAt: "2026-12-10T15:30:00Z",
      timezone: null,
      localDate: null,
      state: "confirmed",
    },
  ];
  const plan = dayPlanOf("2026-12-10", NY, entries, new Set([ID(3)]));
  assert.deepEqual(plan.weekly, [
    [540, 720],
    [780, 1020],
  ]);
  assert.deepEqual(plan.extra, [[1080, 1140]]);
  assert.deepEqual(plan.off, [[840, 900]]);
  assert.deepEqual(plan.open, [
    [540, 720],
    [780, 840],
    [900, 1020],
    [1080, 1140],
  ]);
  assert.equal(spansText(plan.open), "9 AM–12 PM, 1–2 PM, 3–5 PM, 6–7 PM");
  assert.equal(spansText(plan.open, true), "9–12, 1–2, 3–5, 6–7");
  assert.equal(plan.partOff, true);
  assert.equal(plan.allOff, false);
  assert.deepEqual(
    plan.busy.map((b) => [b.kind, b.from, b.until]),
    [["booking", 570, 630]],
  );
  // Set hours: exactly these, less the time off already there.
  assert.deepEqual(afterTaskOf(plan, "set", 600, 900, false), [[600, 840]]);
  assert.deepEqual(
    afterTaskOf(plan, "extra", 1200, 1260, false).at(-1),
    [1200, 1260],
  );
  assert.deepEqual(afterTaskOf(plan, "off", 0, 0, true), []);
  assert.deepEqual(afterTaskOf(plan, "off", 540, 720, false)[0], [780, 840]);
  // A whole day of time off.
  const off = dayPlanOf(
    "2026-12-24",
    NY,
    [
      {
        kind: "blackout",
        id: ID(6),
        startsAt: "2026-12-24T05:00:00Z",
        endsAt: "2026-12-26T05:00:00Z",
        timezone: null,
        localDate: null,
        state: "removable",
      },
    ],
    new Set(),
  );
  assert.equal(off.allOff, true);
  // The fall-back day in New York (25 hours) still maps to its own minutes.
  assert.deepEqual(
    spanWithin(
      "2026-11-01",
      NY,
      "2026-11-01T14:00:00Z",
      "2026-11-01T15:00:00Z",
    ),
    [540, 600],
  );
  assert.deepEqual(
    withoutSpans(
      [[0, 600]],
      [
        [100, 200],
        [300, 400],
      ],
    ),
    [
      [0, 100],
      [200, 300],
      [400, 600],
    ],
  );
  const grid = monthGridOf("2026-11");
  assert.equal(grid[0], "2026-10-26");
  assert.equal(grid.at(-1), "2026-12-06");
  assert.equal(grid.length, 42);
  assert.equal(monthGridOf("2027-02").length, 28);
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(zoneLabelOf(NY), "Eastern Time · New York");
  // The design's words for times.
  assert.equal(rangeLabelOf(540, 720), "9 AM–12 PM");
  assert.equal(rangeLabelOf(780, 870), "1–2:30 PM");
  assert.equal(rangeLabelOf(630, 660), "10:30–11 AM");
  assert.equal(clockLabelOf(1440), "12:00 AM");
  assert.equal(startLabelOf(810), "1:30 PM");
  assert.equal(TIME_STEPS.length, 97);
  assert.equal(TIME_STEPS[1], "00:15");
  assert.equal(TIME_STEPS[0], "00:00");
  assert.equal(TIME_STEPS.at(-1), "24:00");
});

// ---------------------------------------------------------------------------
// Offerings & fees
// ---------------------------------------------------------------------------

const OPTIONS = Object.freeze({
  configured: true,
  durations: [30, 60, 90],
  modalities: ["video", "audio"],
  currencies: ["USD", "EUR"],
});

function offer(
  n,
  modality,
  duration,
  price,
  currency = "USD",
  permitted = true,
) {
  return {
    id: ID(800 + n),
    modality,
    durationMinutes: duration,
    listedPriceMinor: price,
    currency,
    createdAt: "2026-11-25T18:00:00+00:00",
    withdrawnAt: null,
    permitted,
  };
}

test("R4-AV-8. 'Publish changes' plans the existing writes: every chosen length in every chosen type at that length's fee (only pairs that are new or priced differently), then the withdrawal of each current offer in that currency whose length or type was switched off; other currencies and prices no longer permitted are not touched; a bad fee or an option the platform does not permit sends nothing", () => {
  const current = [
    offer(1, "video", 30, 9000),
    offer(2, "audio", 30, 9000),
    offer(3, "video", 60, 16000),
    offer(4, "audio", 60, 16000),
    offer(5, "video", 30, 8000, "EUR"),
    offer(6, "video", 15, 5000, "USD", false),
  ];
  const plan = planOfferings(
    form({
      currency: "USD",
      length: "30",
      price_30: "95",
      type: "video",
    }),
    OPTIONS,
    current,
  );
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.plan.sets, [
    {
      modality: "video",
      durationMinutes: 30,
      listedPriceMinor: 9500,
      currency: "USD",
    },
  ]);
  assert.deepEqual(plan.plan.withdrawals, [ID(802), ID(803), ID(804)]);
  // Unchanged pairs send nothing.
  const same = planOfferings(
    (() => {
      const data = form({ currency: "USD", price_30: "90", price_60: "160" });
      for (const value of ["30", "60"]) data.append("length", value);
      for (const value of ["video", "audio"]) data.append("type", value);
      return data;
    })(),
    OPTIONS,
    current,
  );
  assert.deepEqual(same.plan, { sets: [], withdrawals: [] });
  // A new length in both types; the price field of a length switched off is
  // ignored.
  const more = planOfferings(
    (() => {
      const data = form({
        currency: "USD",
        price_30: "90",
        price_60: "160",
        price_90: "200.50",
      });
      for (const value of ["30", "60", "90"]) data.append("length", value);
      for (const value of ["video", "audio"]) data.append("type", value);
      return data;
    })(),
    OPTIONS,
    current,
  );
  assert.deepEqual(
    more.plan.sets.map(
      (s) => `${s.modality}-${s.durationMinutes}-${s.listedPriceMinor}`,
    ),
    ["video-90-20050", "audio-90-20050"],
  );
  assert.deepEqual(
    planOfferings(
      form({ currency: "USD", length: "30", price_30: "", type: "video" }),
      OPTIONS,
      current,
    ).fieldErrors,
    {
      price_30: [
        "Enter a fee for 30 min: an amount above zero with at most 2 decimal places.",
      ],
    },
  );
  for (const fields of [
    { currency: "GBP", length: "30", price_30: "90", type: "video" },
    { currency: "USD", length: "45", price_45: "90", type: "video" },
    { currency: "USD", length: "30", price_30: "90", type: "phone" },
  ]) {
    assert.equal(
      planOfferings(form(fields), OPTIONS, current).status,
      "invalid",
      JSON.stringify(fields),
    );
  }
});

function offerSources({ current = [], answers = {} } = {}) {
  const calls = [];
  const toRow = (o) => ({
    offer_id: o.id,
    modality: o.modality,
    duration_minutes: o.durationMinutes,
    listed_price_minor: o.listedPriceMinor,
    currency_code: o.currency,
    created_at: o.createdAt,
    withdrawn_at: o.withdrawnAt,
    permitted: o.permitted,
  });
  return {
    calls,
    sources: {
      session: { currentSubject: async () => SUBJECT },
      attorney: {
        contextsOf: async () => ["attorney"],
        principalOf: async () => ({
          contexts: ["attorney"],
          stage: "approved",
        }),
      },
      reads: async () => ({
        options: async () =>
          rows([
            {
              options_configured: true,
              permitted_durations_minutes: OPTIONS.durations,
              permitted_modalities: OPTIONS.modalities,
              allowed_currencies: OPTIONS.currencies,
            },
          ]),
        offers: async () => rows(current.map(toRow)),
        environmentIdentity: async () =>
          rows([{ environment_class: "development", project_ref: null }]),
      }),
      writes: async () => ({
        setOffer: async (input) => {
          calls.push(["setOffer", input]);
          return (answers.setOffer ?? []).shift() ?? answer("created", ID(990));
        },
        withdrawOffer: async (id) => {
          calls.push(["withdrawOffer", id]);
          return (answers.withdrawOffer ?? []).shift() ?? answer("withdrawn");
        },
      }),
      environment: () => ({
        configuredClass: "development",
        expectedProjectRef: null,
      }),
    },
  };
}

test("R4-AV-9. publishing makes the planned writes in order (sets before withdrawals), reports 'offerings_published', 'offerings_unchanged' with no write, the first refusal's own answer before anything went through, and 'offerings_partial' after", async () => {
  const current = [offer(1, "video", 30, 9000), offer(2, "audio", 30, 9000)];
  const fields = {
    currency: "USD",
    length: "60",
    price_60: "160",
    type: "video",
  };
  const run = offerSources({ current });
  assert.deepEqual(
    await publishConsultationOfferings(run.sources, form(fields)),
    { status: "outcome", outcome: "offerings_published" },
  );
  assert.deepEqual(run.calls, [
    [
      "setOffer",
      {
        modality: "video",
        durationMinutes: 60,
        listedPriceMinor: 16000,
        currency: "USD",
      },
    ],
    ["withdrawOffer", ID(801)],
    ["withdrawOffer", ID(802)],
  ]);
  const same = offerSources({ current });
  const unchanged = form({ currency: "USD", length: "30", price_30: "90" });
  unchanged.append("type", "video");
  unchanged.append("type", "audio");
  assert.deepEqual(
    await publishConsultationOfferings(same.sources, unchanged),
    {
      status: "outcome",
      outcome: "offerings_unchanged",
    },
  );
  assert.deepEqual(same.calls, []);
  const refused = offerSources({
    current,
    answers: { setOffer: [answer("rate_limited")] },
  });
  assert.deepEqual(
    await publishConsultationOfferings(refused.sources, form(fields)),
    { status: "outcome", outcome: "rate_limited" },
  );
  assert.equal(refused.calls.length, 1);
  const partial = offerSources({
    current,
    answers: { withdrawOffer: [answer("withdrawn"), { kind: "unreadable" }] },
  });
  assert.deepEqual(
    await publishConsultationOfferings(partial.sources, form(fields)),
    { status: "outcome", outcome: "offerings_partial" },
  );
  assert.equal(feeText(9000, "USD"), "$90");
  assert.equal(feeText(9050, "USD"), "$90.50");
  assert.equal(feeInputOf(16000, "USD"), "160");
  assert.equal(feeInputOf(20050, "USD"), "200.50");
});

// ---------------------------------------------------------------------------
// The pages
// ---------------------------------------------------------------------------

const FILES = [
  "app/attorney/schedule/page.tsx",
  "app/attorney/schedule/forms.tsx",
  "app/attorney/schedule/hours.tsx",
  "app/attorney/schedule/week/page.tsx",
  "app/attorney/offers/page.tsx",
  "app/attorney/offers/forms.tsx",
  "app/attorney/compliance/page.tsx",
  "app/attorney/professional/page.tsx",
  "src/presentation/availability-plan.ts",
];

test("R4-AV-10. no new page or form writes an inline style or raw HTML; the month cells and the calendar take a finite set of classes; the people-facing words leave the platform's terms behind ('Blackout', 'Instant mode', 'server deadline', 'Server check', UTC columns)", () => {
  for (const file of FILES) {
    const code = codeOf(read(file));
    // (LocalTime's own "style" prop names a text format, never a style.)
    assert.doesNotMatch(code, /\bstyle=\{|dangerouslySetInnerHTML/, file);
  }
  // DEV-001 release 6 staging fixes re-pin (P4, F12): the month calendar and
  // the date editor are drawn by hours.tsx (the draft shows in place).
  const page = codeOf(read("app/attorney/schedule/hours.tsx"));
  const forms = codeOf(read("app/attorney/schedule/forms.tsx"));
  const labels = codeOf(read("src/presentation/schedule-labels.ts"));
  for (const source of [
    codeOf(read("app/attorney/schedule/page.tsx")),
    page,
    forms,
  ]) {
    assert.doesNotMatch(
      source,
      /\bBlackout\b|Instant mode|server deadline|Server check|\(UTC\)|formatUtc\(/,
    );
  }
  // The labels keep the formatting helpers, not the platform's words.
  assert.doesNotMatch(
    labels,
    /"Blackout|Instant mode|server deadline|Server check/,
  );
  assert.ok(
    page.includes('"w-amc aw-amc",') &&
      page.includes('monthOf(plan.date) === month ? null : "out",') &&
      page.includes('plan.date < today ? "past" : null,') &&
      page.includes('plan.allOff ? "off" : null,') &&
      page.includes('plan.date === selected ? "sel" : null,'),
  );
  assert.ok(page.includes('<span className="w-amt date">Extra hours</span>'));
  assert.ok(page.includes('<span className="w-amt off">Part off</span>'));
  // The date editor is the selected date's own (?date=), full width on a
  // phone (the stylesheet's one column puts it right after the calendar).
  assert.ok(page.includes('id="date-editor"'));
  assert.ok(page.includes("<DateEditor\n          key={selected}"));
  const css = read("app/styles/product-attorney.css");
  assert.match(
    css,
    /grid-template-areas: "month" "editor" "weekly" "dates" "talk";/,
  );
  // One "Your time zone": every form sends the page's zone.
  // (A weekly chip's save and Copy to Mon–Fri, a new weekly range, the date
  // editor; the move confirmation sends the zone chosen.)
  assert.equal(forms.match(/name="timezone" value=\{zone\}/g).length, 4);
  assert.equal(forms.match(/name="timezone" value=\{moving\}/g).length, 1);
  assert.doesNotMatch(forms, /<option key=\{zone\} value=\{zone\}>/);
  assert.ok(forms.includes('role="combobox"'));
  assert.ok(forms.includes('role="listbox"'));
  assert.ok(forms.includes("Intl.DateTimeFormat().resolvedOptions().timeZone"));
  // 30-minute time choices only.
  assert.doesNotMatch(forms, /type="time"/);
  assert.ok(forms.includes("TIME_STEPS"));
});

// DEV-001 release 6 staging fixes (P4) re-pin: Response hours is no longer
// the placeholder; it shows the attorney's own response hours and booking
// settings, each a choice among the options Rosuno's scheduling policy offers
// (no value or default of its own), with Rosuno's value where none is offered.
test("R4-AV-11. Response hours shows the attorney's own response hours and booking settings, read from the database with no value or default of its own; Offerings & fees never shows a client fee or total (A8)", () => {
  const page = codeOf(read("app/attorney/schedule/page.tsx"));
  const response = page.slice(
    page.indexOf('section === "response" ? ('),
    page.indexOf(') : section === "preview" ? ('),
  );
  assert.ok(response.includes("<ResponseSection page={settingsPage} />"));
  assert.ok(
    page.includes(
      "? await resolveSchedulingSettings(ATTORNEY_SCHEDULE_SOURCES)",
    ),
  );
  const section = page.slice(
    page.indexOf("function ResponseSection("),
    page.indexOf("export default async function AttorneySchedulePage("),
  );
  assert.ok(section.includes("<ResponseHoursForm"));
  assert.ok(section.includes("<BookingSettingsForm"));
  assert.doesNotMatch(section, /per scheduling policy|<NotAvailableYet/);
  assert.doesNotMatch(section, /<select|<input/);
  assert.doesNotMatch(section, /\b(300|600|900|1800|3600|86400)\b/);
  for (const file of [
    "app/attorney/offers/page.tsx",
    "app/attorney/offers/forms.tsx",
  ]) {
    assert.doesNotMatch(
      codeOf(read(file)),
      /client_fee|clientFee|clientTotal|total_client|platform fee/i,
      file,
    );
  }
});

// DEV-001 release 6 (pass 17b) re-pin: the profile's booking panel is the
// reference's client state machine (BookingPanel) with the database's own
// bookable start times; the Client preview is that same panel, inert.
test("R4-AV-12. the Client preview is the public profile's own booking panel (Schedule) with the attorney's public offers and open times, inert (no form, no field, Continue shown but not a button); the panel itself posts the choice for clients", async () => {
  const page = codeOf(read("app/attorney/schedule/page.tsx"));
  assert.ok(page.includes("<BookingPanel"));
  const chooser = page.slice(
    page.indexOf("function ClientChooser("),
    page.indexOf("function cellClass("),
  );
  assert.ok(chooser.includes('continuation={{ kind: "preview" }}'));
  assert.ok(chooser.includes("talkNow={false}"));
  assert.ok(chooser.includes("syncAddress={false}"));
  assert.ok(chooser.includes("offers={offers}"));
  assert.ok(chooser.includes("nextOpening={view.nextStart}"));
  assert.ok(chooser.includes('tab: "scheduled",'));
  // Rendered: no form, no hidden field, no submit button.
  const directory = mkdtempSync(join(tmpdir(), "rosuno-r4-av-"));
  after(() => rmSync(directory, { recursive: true, force: true }));
  const appLink = writeAppLink(directory);
  const transpile = (path, name) => {
    const output = ts.transpileModule(read(path), {
      fileName: `${name}.tsx`,
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX,
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        verbatimModuleSyntax: true,
      },
    }).outputText;
    return output.replace(/(\bfrom\s+|\bimport\s+)"([^"]+)"/g, (_m, k, s) => {
      if (s === "react" || s === "react/jsx-runtime") {
        return `${k}"${import.meta.resolve(s)}"`;
      }
      if (s === "next/navigation") {
        return `${k}"${appLinkNavigation(directory)}"`;
      }
      if (s === "./local-time.tsx") {
        return `${k}"${pathToFileURL(join(directory, "local.mjs")).href}"`;
      }
      // DEV-001 release 6 staging fixes (owner direction 2026-12-07): the
      // dual-zone line the panel shows the attorney's time with.
      if (s === "./dual-zone.tsx") {
        return `${k}"${pathToFileURL(join(directory, "dual.mjs")).href}"`;
      }
      if (s === "./request-labels.ts") {
        return `${k}"${new URL("src/presentation/request-labels.ts", appRoot).href}"`;
      }
      if (s === "./app-link.tsx") {
        return `${k}"${appLink}"`;
      }
      throw new Error(`unexpected import ${s}`);
    });
  };
  writeFileSync(
    join(directory, "local.mjs"),
    transpile("src/presentation/local-time.tsx", "local"),
  );
  writeFileSync(
    join(directory, "dual.mjs"),
    transpile("src/presentation/dual-zone.tsx", "dual"),
  );
  writeFileSync(
    join(directory, "booking.mjs"),
    transpile("src/presentation/booking-panel.tsx", "booking"),
  );
  const { BookingPanel } = await import(
    pathToFileURL(join(directory, "booking.mjs")).href
  );
  const props = {
    name: "Jordan Synthetic",
    attorneyId: ID(1),
    jurisdictionId: ID(2),
    offers: [
      {
        modality: "video",
        durationMinutes: 30,
        listedPriceMinor: 9000,
        currency: "USD",
      },
    ],
    lengths: [30, 60],
    types: ["video", "audio"],
    talkNow: false,
    schedule: true,
    nextOpening: "2026-12-03T14:00:00.000Z",
    initial: {
      tab: "scheduled",
      length: null,
      type: null,
      date: null,
      slot: null,
    },
    syncAddress: false,
  };
  const preview = renderToStaticMarkup(
    createElement(BookingPanel, {
      ...props,
      continuation: { kind: "preview" },
    }),
  );
  assert.doesNotMatch(preview, /<form\b|type="hidden"|type="submit"/);
  assert.match(
    preview,
    /<span class="btn btn-ink l-minw176" aria-disabled="true">Continue to review<\/span>/,
  );
  assert.match(preview, /id="pm-tab-scheduled"/);
  assert.doesNotMatch(preview, /id="pm-tab-instant"/);
  assert.match(preview, /\$90/);
  assert.match(preview, /Not offered/);
  const live = renderToStaticMarkup(
    createElement(BookingPanel, {
      ...props,
      continuation: {
        kind: "action",
        action: async (state) => state,
        fields: { instant: null, scheduled: [["attorney", ID(1)]] },
      },
    }),
  );
  assert.match(live, /<form class="rz-bp-continue"/);
  assert.match(live, /<input type="hidden" name="attorney" value="[^"]+"\/>/);
  assert.match(live, /type="submit"[^>]*>Continue to review<\/button>/);
});

test("R4-AV-13. the Calendar: Day, Week, Month and Agenda from its own strictly read view and date (anything else is the week and today, within the read's span), Today, ‹ ›, local 12-hour labels in the schedule's zone, and open hours that open that date's editor from today on", () => {
  const page = codeOf(read("app/attorney/schedule/week/page.tsx"));
  assert.ok(
    page.includes(
      'const VIEWS = Object.freeze(["day", "week", "month", "agenda"] as const);',
    ),
  );
  assert.ok(page.includes(': "week";'));
  assert.ok(
    page
      .replace(/\s+/g, " ")
      .includes(
        "isDate(askedDate) && askedDate >= addDays(today, -DAYS_BACK) && askedDate <= addDays(today, DAYS_AHEAD) ? askedDate : today;",
      ),
  );
  assert.ok(
    page.includes(
      'return `${hour % 12 === 0 ? 12 : hour % 12} ${hour < 12 ? "AM" : "PM"}`;',
    ),
  );
  assert.ok(page.includes("href={editorHref(date)}"));
  assert.ok(page.includes("return date < today ? ("));
  // DEV-001 release 6 (pass 17a) re-pin: the first-party link.
  assert.ok(page.includes(">\n          Today\n        </AppLink>"));
  assert.ok(page.includes("label={`Previous ${periodName}`}"));
  assert.ok(page.includes('aria-label="Calendar view"'));
  // Month view: the attorney's own calendar read, a link per day.
  assert.ok(page.includes("await resolveScheduleCalendar("));
  // DEV-001 release 6 staging fixes (P3 limitations) re-pin: the day link
  // keeps the "Show on calendar" toggles.
  assert.ok(page.includes('href={calendarHref("day", plan.date, hidden)}'));
  const css = read("app/styles/product-attorney.css");
  assert.match(
    css,
    /\.aw \.aw-grid a\.w-win\.aw-winlink \{\n\s*pointer-events: auto;/,
  );
  assert.match(
    css,
    /\.aw \.aw-cg1 \{\n\s*grid-template-columns: 56px minmax\(0, 1fr\);\n\}/,
  );
});

test("R4-AV-14. an approved attorney's Public profile keeps the live editor first and the practice-areas link; its records are on Compliance & readiness as plain status cards (no 'profile stage only', no 'Each of these is a separate fact', no tables)", () => {
  const profile = codeOf(read("app/attorney/professional/page.tsx"));
  const approved = profile.slice(
    profile.indexOf('    <AttorneyWorkspace\n      section="profile"'),
  );
  // DEV-001 release 6 (pass 18a) re-pin, equally strict: the profile
  // studio first (the editor, its preview and the photo in one), then the
  // practice areas and the records; listing and readiness are the
  // Overview's activation panel (linked from the studio's card).
  const order = [
    'title="Your public profile"',
    "<ProfileStudio",
    'title="Practice areas"',
    'title="Licences, insurance and your application"',
  ].map((step) => approved.indexOf(step));
  assert.doesNotMatch(
    approved,
    /title="Listing and what to finish"|title="Profile photo"|<PhotoPanel/,
  );
  assert.ok(approved.includes('href="/attorney/dashboard#activation"'));
  assert.ok(
    order.every((at, n) => at > 0 && (n === 0 || at > order[n - 1])),
    String(order),
  );
  assert.ok(
    approved.includes('href: "/attorney/practice-areas", label: "Manage"'),
  );
  assert.doesNotMatch(
    approved,
    /License claims|Insurance claims|Where your application stands|separate fact|profile stage only|professional-history-title/,
  );
  const compliance = codeOf(read("app/attorney/compliance/page.tsx"));
  for (const title of [
    'title="Where you stand"',
    'title="Licences"',
    'title="Insurance"',
    'title="Dates to note"',
    'title="Practice areas"',
    'title="Discipline"',
    'title="Application history"',
  ]) {
    assert.ok(compliance.includes(title), title);
  }
  assert.doesNotMatch(
    compliance,
    /<Table|profile stage only|separate fact|Evidence reaches its age|utcText|Source check recorded/,
  );
  assert.ok(compliance.includes("<RecordRow"));
  assert.ok(
    compliance.includes(
      "resolveListingReadiness(ATTORNEY_PROFESSIONAL_SOURCES),",
    ),
  );
});
