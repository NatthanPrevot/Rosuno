// DEV-001 pass 11: the attorney Overview's "To finish" card (PASS3 A-PROF-1),
// the calendar laid out in the attorney's own zone (N-A3), fees per length
// with "What clients see" (A-PRICE-1/2), the schedule's split forms and
// "Times a client can pick" (A-AVL-1/2), staff times in the viewer's zone
// (N-S2), the staff consultation lists (S-CONS-1/2), the small items and the
// attorney's application history (A-APP-5). CSP holds throughout: no inline
// style and no raw markup.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  isListed,
  notListedGapsOf,
} from "../src/application/attorney-listing.ts";
import {
  addStaff,
  configurationSources,
  createWorld,
  grant,
} from "./configuration-fixtures.mjs";
import {
  addAttorney,
  attorneySources,
  createWorld as createProfessionalWorld,
} from "./m4-fixtures.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("P11-1. the Overview's 'To finish' card: after the activity counts, and only once they are read (an approved attorney), the attorney's own offers and listing are read, each deciding access again; the rows name each permitted length without a fee, no weekly hours and (DEV-001 release 4) each fact the listing readiness read gives for a jurisdiction not listed, never a guess", () => {
  const code = codeOf(read("app/attorney/dashboard/page.tsx"));
  // DEV-001 release 6 (pass 18a) re-pin, equally strict: after the activity
  // counts, and only for an approved attorney, the offers, the professional
  // setup, the listing readiness, the practice areas and the activation read
  // (each deciding access again) build the activation panel, which replaces
  // "To finish": only what the attorney controls is a to-do, with its words.
  // DEV-001 release 6 staging fixes (final retest) re-pin, equally strict: the
  // schedule's own settings read joins the same reads, so the checklist can
  // ask for the response hours.
  const order = [
    "await resolveAttorneyDashboard(",
    "await resolveAttorneyActivity(",
    "resolveAttorneyOffers(OFFER_SOURCES),",
    "resolveMarketplaceActivation(ACTIVATION_SOURCES),",
    "resolveSchedulingSettings(ATTORNEY_SCHEDULE_SOURCES),",
  ].map((step) => code.indexOf(step));
  assert.ok(
    order.every((at, n) => at > 0 && (n === 0 || at > order[n - 1])),
    String(order),
  );
  assert.equal(code.match(/resolveAttorneyOffers\(/g).length, 1);
  assert.equal(code.match(/resolveListingReadiness\(/g).length, 1);
  assert.equal(code.match(/resolveSchedulingSettings\(/g).length, 1);
  assert.ok(
    code
      .replace(/\s+/g, " ")
      .includes(
        'const [offers, setup, readiness, areas, activation, schedulingSettings] = activity.status === "ready" ? await Promise.all([',
      ),
  );
  assert.ok(code.includes('title="Availability"'));
  assert.doesNotMatch(code, /To finish/);
  const checklist = codeOf(read("src/application/activation-checklist.ts"));
  assert.ok(checklist.includes('"Set your consultation fees",'));
  assert.ok(checklist.includes('"Needed before clients can book you."'));
  assert.doesNotMatch(checklist, /No fee set for|request this length yet/);
  // DEV-001 release 4: the listing facts, from the attorney's own listing
  // readiness read (the directory's own rule, now), never a recorded
  // determination (which listing does not use); the public profile read
  // answers only when the readiness read could not.
  const listing = (overrides = {}) => ({
    jurisdictionId: ID(1),
    jurisdiction: "Synthetic One (SY1)",
    waitlist: false,
    profile: { status: "not-found" },
    readiness: null,
    ...overrides,
  });
  const readiness = (overrides = {}) => ({
    jurisdictionId: ID(1),
    waitlist: false,
    listed: false,
    namePresentable: true,
    assessment: "eligible",
    factors: [],
    practiceAreas: [],
    publicOffers: 0,
    offeredWindow: false,
    ...overrides,
  });
  assert.equal(isListed(listing()), false);
  assert.equal(
    isListed(listing({ profile: { status: "ready", offers: [] } })),
    true,
  );
  assert.equal(isListed(listing({ profile: null })), false);
  assert.equal(
    isListed(
      listing({
        profile: { status: "ready", offers: [] },
        readiness: readiness(),
      }),
    ),
    false,
  );
  assert.equal(
    isListed(listing({ readiness: readiness({ listed: true }) })),
    true,
  );
  // Without the readiness read nothing is guessed.
  assert.equal(notListedGapsOf(listing()), null);
  assert.deepEqual(
    notListedGapsOf(listing({ readiness: readiness({ waitlist: true }) })),
    [{ kind: "waitlist" }],
  );
  assert.deepEqual(
    notListedGapsOf(listing({ readiness: readiness({ listed: true }) })),
    [],
  );
  // The helper reads only existing use cases (DEV-001 release 4: and the
  // listing readiness, once for the listings and once for the switch).
  const helper = codeOf(read("src/application/attorney-listing.ts"));
  assert.equal(helper.match(/await resolveProfessionalSetup\(/g).length, 1);
  assert.equal(helper.match(/await resolveAttorneyProfile\(/g).length, 1);
  assert.equal(helper.match(/await resolveListingReadiness\(/g).length, 2);
  assert.doesNotMatch(helper, /\.rpc\(|\.from\(|createClient|service_role/);
});

// ---------------------------------------------------------------------------
// P11-2: the calendar in the attorney's own zone
// ---------------------------------------------------------------------------

const SUBJECT = "6f1c2d3e-4a5b-4c6d-8e7f-901234567890";
const rows = (list) => ({ kind: "rows", rows: list });
const attorneyPrincipal = (stage = "approved") => ({
  session: { currentSubject: async () => SUBJECT },
  attorney: {
    contextsOf: async () => ["attorney"],
    principalOf: async () => ({ contexts: ["attorney"], stage }),
  },
});

test("P11-2. the week view is laid out in the zone the schedule is shown in: local midnights (23- and 25-hour days at a daylight-saving change), the zone's today, each entry on the first local day of the week it overlaps, the grid placed and labelled by wall-clock time there, the now line in that zone; UTC exactly as before without one; the zone read is only the attorney's own rules", async () => {
  const { zonedDayStart, zonedDateOf, zoneShortName } =
    await import("../src/application/zone-clock.ts");
  const NY = "America/New_York";
  // 2026-11-01 is the New York fall-back day (25 hours).
  assert.equal(
    new Date(zonedDayStart("2026-11-01", NY)).toISOString(),
    "2026-11-01T04:00:00.000Z",
  );
  assert.equal(
    new Date(zonedDayStart("2026-11-02", NY)).toISOString(),
    "2026-11-02T05:00:00.000Z",
  );
  // 2026-03-08 is the spring-forward day (23 hours).
  assert.equal(
    zonedDayStart("2026-03-09", NY) - zonedDayStart("2026-03-08", NY),
    23 * 3600000,
  );
  assert.equal(
    new Date(zonedDayStart("2026-11-20", "Asia/Tokyo")).toISOString(),
    "2026-11-19T15:00:00.000Z",
  );
  assert.equal(
    zonedDayStart("2026-11-20", "UTC"),
    Date.parse("2026-11-20T00:00:00Z"),
  );
  assert.equal(zonedDayStart("2026-02-30", NY), null);
  assert.equal(zonedDayStart("2026-11-20", "Mars/Phobos"), null);
  assert.equal(
    zonedDateOf(Date.parse("2026-11-20T03:00:00Z"), NY),
    "2026-11-19",
  );
  assert.equal(zoneShortName("UTC", Date.parse("2026-11-20T12:00:00Z")), "UTC");
  assert.equal(zoneShortName(NY, Date.parse("2026-11-20T12:00:00Z")), "EST");

  const { weekGridOf, quarterOf } =
    await import("../src/presentation/week-grid.ts");
  const grid = weekGridOf(
    ["2026-11-01", "2026-11-02"],
    [
      // 09:00-10:30 local on the 25-hour day (EST after the change).
      {
        kind: "booking",
        id: "b1",
        startsAt: "2026-11-01T14:00:00Z",
        endsAt: "2026-11-01T15:30:00Z",
      },
      // 23:00 local on the 1st to 01:00 local on the 2nd.
      {
        kind: "hold",
        id: "h1",
        startsAt: "2026-11-02T04:00:00Z",
        endsAt: "2026-11-02T06:00:00Z",
      },
    ],
    NY,
  );
  assert.deepEqual(
    grid.map((day) => [
      day.date,
      day.blocks.map((b) => [b.kind, b.top, b.height, b.timeText]),
    ]),
    [
      [
        "2026-11-01",
        [
          ["booking", 36, 6, "09:00–10:30"],
          ["hold", 92, 4, "23:00–24:00"],
        ],
      ],
      ["2026-11-02", [["hold", 0, 4, "00:00–01:00"]]],
    ],
  );
  assert.equal(
    quarterOf("2026-11-19", Date.parse("2026-11-20T03:00:00Z"), NY),
    88,
  );
  assert.equal(
    quarterOf("2026-11-20", Date.parse("2026-11-20T03:00:00Z"), NY),
    null,
  );

  const { resolveScheduleWeek } =
    await import("../src/application/participant-workspaces.ts");
  const calls = [];
  const entry = (id, kind, startsAt, endsAt) => ({
    entry_kind: kind,
    entry_id: id,
    starts_at: startsAt,
    ends_at: endsAt,
    timezone_name: null,
    local_date: null,
    entry_state: "confirmed",
    reason_code: null,
  });
  const sources = {
    ...attorneyPrincipal(),
    reads: async () => ({
      calendar: async (from, days) => {
        calls.push([from, days]);
        return rows([
          // Local 2026-11-19 22:00 EST: before the local week.
          entry(
            ID(1),
            "booking",
            "2026-11-20T03:00:00Z",
            "2026-11-20T04:00:00Z",
          ),
          // Local 2026-11-20 09:00: the first local day.
          entry(
            ID(2),
            "booking",
            "2026-11-20T14:00:00Z",
            "2026-11-20T15:00:00Z",
          ),
          // Local 2026-11-26 21:00: the last local day (the 27th in UTC).
          entry(
            ID(3),
            "booking",
            "2026-11-27T02:00:00Z",
            "2026-11-27T03:00:00Z",
          ),
          // Local 2026-11-27 00:30: after the local week.
          entry(
            ID(4),
            "booking",
            "2026-11-27T05:30:00Z",
            "2026-11-27T06:00:00Z",
          ),
        ]);
      },
    }),
    writes: async () => ({}),
    // 2026-11-20 03:00 UTC is still the 19th in New York.
    clock: () => Date.parse("2026-11-20T03:00:00Z"),
  };
  const view = await resolveScheduleWeek(sources, "2026-11-20", NY);
  assert.equal(view.status, "ready");
  assert.equal(view.zone, NY);
  assert.equal(view.today, "2026-11-19");
  assert.deepEqual(calls, [["2026-11-19", 9]]);
  assert.deepEqual(
    view.days.map((day) => [day.date, day.entries.map((e) => e.id)]),
    [
      ["2026-11-20", [ID(2)]],
      ["2026-11-21", []],
      ["2026-11-22", []],
      ["2026-11-23", []],
      ["2026-11-24", []],
      ["2026-11-25", []],
      ["2026-11-26", [ID(3)]],
    ],
  );
  // Without a value, the zone's today starts the week; an unusable zone is
  // UTC, and the view says so.
  assert.equal(
    (await resolveScheduleWeek(sources, undefined, NY)).start,
    "2026-11-19",
  );
  const utc = await resolveScheduleWeek(sources, undefined, "Mars/Phobos");
  assert.equal(utc.zone, "UTC");
  assert.equal(utc.start, "2026-11-20");

  const { resolveScheduleZone } =
    await import("../src/application/attorney-schedule.ts");
  const rule = (zone) => ({
    id: ID(9),
    rule_kind: "recurring",
    timezone_name: zone,
    weekday: 1,
    specific_date: null,
    local_start_time: "09:00:00",
    local_end_time: "17:00:00",
    effective_from: "2026-11-01",
    effective_until: null,
    created_at: "2026-11-01T00:00:00Z",
  });
  const zoneSources = (answer, stage = "approved") => ({
    ...attorneyPrincipal(stage),
    reads: async () => ({ activeRules: async () => answer }),
    writes: async () => ({}),
    clock: () => Date.now(),
  });
  assert.equal(await resolveScheduleZone(zoneSources(rows([rule(NY)]))), NY);
  assert.equal(await resolveScheduleZone(zoneSources(rows([]))), "UTC");
  assert.equal(
    await resolveScheduleZone(zoneSources(rows([{ ...rule(NY), extra: 1 }]))),
    null,
  );
  assert.equal(
    await resolveScheduleZone({
      ...zoneSources(rows([rule(NY)])),
      session: { currentSubject: async () => null },
    }),
    null,
  );

  const page = codeOf(read("app/attorney/schedule/week/page.tsx"));
  // DEV-001 release 4 (pass 14b) re-pin: the zone, then today in it by the
  // schedule sources' own clock, then the week (its Monday in the Week view)
  // read in that zone; the legend names the zone in words.
  const order = [
    '  const zone = (await resolveScheduleZone(ATTORNEY_SCHEDULE_SOURCES)) ?? "UTC";\n',
    "  const today = scheduleTodayOf(ATTORNEY_SCHEDULE_SOURCES, zone);\n",
    "? addDays(anchor, 1 - isoWeekdayOf(anchor))",
    "  const view = await resolveScheduleWeek(ATTORNEY_SCHEDULE_SOURCES, week, zone);\n",
  ].map((step) => page.indexOf(step));
  assert.ok(
    order.every((at, n) => at > 0 && (n === 0 || at > order[n - 1])),
    String(order),
  );
  assert.doesNotMatch(page, /\(UTC\)|TIMES_IN_UTC|formatUtc|times in UTC/);
  assert.ok(page.includes("<WeekNowLine dates={dates} zone={view.zone} />"));
  assert.ok(
    page.includes("{`Times in ${shortName(shownDate)} · ${zoneName}`}"),
  );
  assert.ok(page.includes("const zoneName = zoneLabelOf(view.zone);"));
});

test("P11-3. fees: one card per length the platform permits (DEV-001 release 4, pass 14b: the design's one form; the fee field holds that length's current published fee, the attorney's own entry, never a suggestion), prices no longer permitted or in another currency listed apart and still withdrawable; 'What clients see' shows only the public profile's own listed prices and types per listed jurisdiction, read after the offers, never a client fee or total", () => {
  const page = codeOf(read("app/attorney/offers/page.tsx"));
  const forms = codeOf(read("app/attorney/offers/forms.tsx"));
  const order = [
    "await resolveAttorneyOffers(OFFER_SOURCES);",
    "await resolveOwnListings(",
  ].map((step) => page.indexOf(step));
  assert.ok(order[0] > 0 && order[1] > order[0], String(order));
  assert.equal(page.match(/<OfferingsForm\b/g).length, 1);
  const flat = page.replace(/\s+/g, " ");
  assert.ok(
    flat.includes(
      ": settable.durations.map((minutes) => { const own = view.current.filter( (offer) => inForm(offer) && offer.durationMinutes === minutes, );",
    ),
  );
  // The fee shown is the length's own current offer, else empty.
  assert.ok(
    flat.includes(
      'fee: own.length === 0 ? "" : feeInputOf(own[0].listedPriceMinor, own[0].currency),',
    ),
  );
  assert.equal(
    page.match(/<WithdrawOfferForm offerId=\{offer\.id\} \/>/g).length,
    1,
  );
  assert.ok(forms.includes("name={`price_${length.minutes}`}"));
  assert.ok(forms.includes('name="length"'));
  assert.ok(forms.includes('name="type"'));
  assert.doesNotMatch(forms + page, /suggest|recommend/i);
  // What clients see: the public read's own offers only.
  const summary = page.slice(
    page.indexOf("function WhatClientsSee("),
    page.indexOf("function nowText("),
  );
  assert.ok(summary.includes("listing.profile.offers"));
  assert.ok(summary.includes("offer.listedPriceMinor"));
  assert.doesNotMatch(
    summary,
    /client_fee|clientFee|total|platform|options|view\.current/i,
  );
});

test("P11-4. schedule (DEV-001 release 4, pass 14b): weekly hours are added from each weekday's own '+' (the inline editor's form: the weekly kind, the weekday and the attorney's time zone as hidden fields, posting the existing rule action), and a date's extra hours from the date editor (the single-date kind as a hidden field, posting the same action); what each form posts is a valid rule for the existing parser", async () => {
  // DEV-001 release 6 staging fixes re-pin (P4, F12): the Hours section is
  // drawn by hours.tsx (the draft shows in place), and adding hours is a
  // draft change of the same action.
  const page = codeOf(read("app/attorney/schedule/hours.tsx"));
  const forms = codeOf(read("app/attorney/schedule/forms.tsx"));
  assert.doesNotMatch(
    codeOf(read("app/attorney/schedule/page.tsx")) + page + forms,
    /\bRuleForm\b|WeeklyHoursForm|SpecificDateForm/,
  );
  assert.equal(page.match(/<WeeklyHours rows=\{weeklyRows\} \/>/g).length, 1);
  assert.equal(page.match(/<DateEditor\b/g).length, 1);
  const add = forms.slice(
    forms.indexOf("function AddHours("),
    forms.indexOf("function TurnOff("),
  );
  assert.ok(add.includes("useDraftForm(addAvailabilityRule)"));
  assert.ok(
    add.includes('<input type="hidden" name="kind" value="recurring" />'),
  );
  assert.ok(
    add.includes(
      '<input type="hidden" name="weekday" value={String(row.weekday)} />',
    ),
  );
  assert.ok(
    add.includes('<input type="hidden" name="timezone" value={zone} />'),
  );
  assert.ok(add.includes("aria-label={`Add hours on ${label}s`}"));
  assert.doesNotMatch(add, /name="date"/);
  const editor = forms.slice(
    forms.indexOf("export function DateEditor("),
    forms.indexOf("function DateRemovals("),
  );
  assert.ok(editor.includes("useDraftForm(addAvailabilityRule)"));
  assert.ok(
    editor.includes('<input type="hidden" name="kind" value="one_time" />'),
  );
  assert.ok(
    editor.includes('<input type="hidden" name="date" value={date} />'),
  );
  assert.doesNotMatch(editor, /name="weekday"|name="effective_/);
  // What each form posts parses as a rule.
  const { readRuleForm } =
    await import("../src/application/attorney-schedule.ts");
  const form = (entries) => {
    const data = new FormData();
    for (const [k, v] of Object.entries(entries)) data.append(k, v);
    return data;
  };
  const weeklyPost = readRuleForm(
    form({
      kind: "recurring",
      weekday: "2",
      timezone: "UTC",
      effective_from: "",
      effective_until: "",
      start_time: "09:00",
      end_time: "12:00",
    }),
    "2026-11-30",
  );
  assert.equal(weeklyPost.ok, true);
  assert.equal(weeklyPost.input.weekday, 2);
  const datePost = readRuleForm(
    form({
      date: "2026-12-04",
      timezone: "UTC",
      kind: "one_time",
      start_time: "13:00",
      end_time: "24:00",
    }),
    "2026-11-30",
  );
  assert.equal(datePost.ok, true);
  assert.equal(datePost.input.date, "2026-12-04");
});

test("P11-5. schedule: 'Times a client can pick' (DEV-001 release 4, pass 14b: on the Client preview) shows the open times the public profile shows (upcoming_windows of the public read, per listed jurisdiction, after the schedule), in the viewer's zone; nothing is computed from the attorney's own rules", () => {
  const page = codeOf(read("app/attorney/schedule/page.tsx"));
  const order = [
    "await resolveAttorneySchedule(ATTORNEY_SCHEDULE_SOURCES);",
    "await resolveOwnListings(",
  ].map((step) => page.indexOf(step));
  assert.ok(order[0] > 0 && order[1] > order[0], String(order));
  const times = page.slice(
    page.indexOf("function ClientTimes("),
    page.indexOf("function ClientChooser("),
  );
  assert.ok(times.includes("listing.profile.profile.windows"));
  assert.ok(
    times.includes('<LocalTime at={window.startsAt} style="day-time" />'),
  );
  assert.doesNotMatch(times, /view\.|rules|calendar/);
  assert.ok(page.includes('<h2 className="w-h2" id="client-times-title">'));
  assert.ok(
    page.includes("<ClientTimes listings={listings as OwnListingsView} />"),
  );
});

test("P11-6. staff times in the viewer's zone (PASS3 N-S2): the lists and records whose tables or headers said '(UTC)' show each time as a LocalTime and say the viewer's zone; the audit trail, break-glass access, configuration inputs and the finance period keep their exact UTC", () => {
  const frame = codeOf(read("app/staff/frame.tsx"));
  assert.ok(
    frame.includes(
      "aside={local ? <LocalZoneLabel /> : utc ? TIMES_IN_UTC : undefined}",
    ),
  );

  const converted = [
    "app/staff/attorneys/page.tsx",
    "app/staff/attorneys/[attorney]/page.tsx",
    "app/staff/referrals/page.tsx",
    "app/staff/consultations/page.tsx",
    "app/staff/consultations/[consultation]/page.tsx",
    "app/staff/compliance/page.tsx",
    "app/staff/data-requests/page.tsx",
    "app/staff/data-requests/[request]/page.tsx",
    "app/staff/finance/page.tsx",
    "app/staff/finance/exceptions/page.tsx",
    "app/staff/finance/[payment]/page.tsx",
    "app/staff/reviews/page.tsx",
    "app/staff/legal-holds/page.tsx",
    "app/staff/review-item-list.tsx",
    "app/staff/operations/page.tsx",
    "app/staff/complaints/page.tsx",
    "app/staff/complaints/[case]/page.tsx",
    "app/staff/clients/page.tsx",
    "app/staff/clients/[client]/page.tsx",
  ];
  for (const file of converted) {
    const code = codeOf(read(file));
    assert.doesNotMatch(
      code,
      /\(UTC\)|times in UTC|\butcText\(|\bTIMES_IN_UTC\b|^\s+utc$/m,
      file,
    );
    assert.ok(code.includes("<LocalTime at={"), file);
  }
  // The frames of the converted lists say the viewer's zone.
  for (const file of converted.filter(
    (f) => f.endsWith("/page.tsx") && !f.includes("["),
  )) {
    const code = codeOf(read(file));
    assert.match(code, /^\s+local$/m, file);
  }
  // Kept in UTC on purpose: the finance period (whole UTC days, as the
  // server reads it).
  for (const [file, pattern] of [
    ["app/staff/finance/summary/page.tsx", /From \(UTC day\)/],
  ]) {
    assert.match(codeOf(read(file)), pattern, file);
  }
  // DEV-001 release 5, pass 16c (the owner's directive: local time wherever
  // a person reads a time): the activity log, its events, break-glass access
  // and the jobs show each time as a LocalTime in frames that say the
  // viewer's zone; the exact UTC instant stays only under an event's or a
  // job's Technical details, and the log's period is chosen in the viewer's
  // own days (each posting the exact UTC minute the server reads).
  for (const file of [
    "app/staff/audit/page.tsx",
    "app/staff/break-glass/page.tsx",
    "app/staff/break-glass/[grant]/page.tsx",
    "app/staff/jobs/page.tsx",
  ]) {
    const code = codeOf(read(file));
    assert.doesNotMatch(
      code,
      /\(UTC\)|times in UTC|\butcText\(|\bTIMES_IN_UTC\b|^\s+utc$/m,
      file,
    );
    assert.ok(code.includes("<LocalTime at={"), file);
  }
  for (const file of [
    "app/staff/audit/page.tsx",
    "app/staff/break-glass/page.tsx",
    "app/staff/jobs/page.tsx",
  ]) {
    assert.match(codeOf(read(file)), /^\s+local$/m, file);
  }
  {
    const event = codeOf(read("app/staff/audit/[event]/page.tsx"));
    assert.doesNotMatch(event, /times in UTC|\(UTC\)/);
    assert.ok(
      event.includes("reference={<LocalTime at={event.occurredAt} />}"),
    );
    assert.ok(
      event.includes(
        '["When", <LocalTime key="when" at={event.occurredAt} />],',
      ),
    );
    // utcText only inside the event's Technical details.
    const technical = event.slice(event.indexOf("<TechnicalDetails"));
    assert.equal(event.match(/\butcText\(/g).length, 2);
    assert.equal(technical.match(/\butcText\(/g).length, 2);
    const audit = codeOf(read("app/staff/audit/page.tsx"));
    assert.equal(audit.match(/<LocalDayField\b/g).length, 2);
    assert.doesNotMatch(audit, /type="date"|UTC day/);
  }
  // DEV-001 release 4 (pass 15b; the owner's direction that administrators
  // choose times in their own zone): the policy forms' times are local
  // date-and-time fields that still post the same UTC field names the
  // server reads (LocalDateTimeField), and say no "(UTC" in their labels.
  const policyForms = codeOf(read("app/staff/policies/forms.tsx"));
  assert.doesNotMatch(policyForms, /\(UTC|type="datetime-local"/);
  for (const name of ["effective_from", "effective_until", "retrieved_at"]) {
    assert.match(
      policyForms,
      new RegExp(`<LocalDateTimeField\\s[^>]*name="${name}"`),
      name,
    );
  }
  assert.equal(policyForms.match(/<LocalDateTimeField\b/g).length, 6);
});

// ---------------------------------------------------------------------------
// P11-7: the staff consultation lists (20261208020000)
// ---------------------------------------------------------------------------

const T = "2026-11-20T10:00:00+00:00";
const LATER = "2026-11-20T10:30:00+00:00";
const DEV = rows([{ environment_class: "development", project_ref: null }]);

function staffSources(grants, reads) {
  const world = createWorld();
  const staff = addStaff(world, 7);
  for (const [capability, jurisdiction] of grants) {
    grant(world, staff.userId, capability, {
      jurisdiction_id: jurisdiction ?? null,
    });
  }
  const calls = [];
  return {
    calls,
    sources: {
      staff: configurationSources(world, staff.authId),
      reads: async () => reads(calls),
      environment: () => ({
        configuredClass: "development",
        expectedProjectRef: null,
      }),
      providers: () => ({}),
    },
  };
}

test("P11-7. the staff Closed list and the Requests awaiting the attorney: each use case admits staff with its own capability in some scope, sends the group and the page's offset, reads every row strictly (a closed row needs its end and an outcome of its state, a held slot both its ends; nothing else is accepted) and never names a participant; the adapters call the literal functions once each; the page offers the two tabs and pages them", async () => {
  const { resolveConsultationList } =
    await import("../src/application/consultation-outcomes.ts");
  const { resolveOpenRequests } =
    await import("../src/application/operations-workspace.ts");
  const closedRow = {
    consultation_id: ID(1),
    jurisdiction_id: ID(5),
    state: "cancelled",
    outcome_code: "client_cancelled",
    request_path: "scheduled",
    duration_minutes: 30,
    booking_starts_at: T,
    booking_ends_at: LATER,
    started_at: null,
    ended_at: LATER,
    attorney_joined: false,
    client_joined: false,
    both_present: false,
    payment_state: "authorized",
  };
  const listWorld = (grants, answer) =>
    staffSources(grants, (calls) => ({
      consultations: async (state, offset) => {
        calls.push(["consultations", state, offset]);
        return rows(answer);
      },
      environmentIdentity: async () => DEV,
    }));
  const ok = listWorld(
    [["manage_consultation_operations", ID(5)]],
    [closedRow],
  );
  const view = await resolveConsultationList(ok.sources, "closed", "2");
  assert.equal(view.status, "ready");
  assert.deepEqual(ok.calls, [["consultations", "closed", 25]]);
  assert.equal(view.consultations[0].outcomeCode, "client_cancelled");
  for (const broken of [
    { ...closedRow, ended_at: null },
    { ...closedRow, outcome_code: "normal" },
    { ...closedRow, state: "scheduled", outcome_code: null, ended_at: null },
    { ...closedRow, booking_ends_at: null },
    { ...closedRow, both_present: true },
    { ...closedRow, client_user_id: ID(9) },
  ]) {
    const b = listWorld([["manage_consultation_operations"]], [broken]);
    assert.equal(
      (await resolveConsultationList(b.sources, "closed", "1")).status,
      "unavailable",
      JSON.stringify(broken),
    );
  }
  assert.equal(
    (
      await resolveConsultationList(
        listWorld([["view_referral_operations"]], []).sources,
        "closed",
        "1",
      )
    ).status,
    "denied",
  );
  assert.equal(
    (
      await resolveConsultationList(
        listWorld([["manage_consultation_operations"]], []).sources,
        "archived",
        "1",
      )
    ).status,
    "unavailable",
  );
  const openRow = {
    request_id: ID(11),
    referral_id: ID(12),
    jurisdiction_id: ID(5),
    request_path: "scheduled",
    requested_modality: "video",
    duration_minutes: 30,
    slot_start_at: T,
    slot_end_at: LATER,
    created_at: T,
    response_deadline_at: LATER,
    decide_by: LATER,
    expired_due: false,
  };
  const openWorld = (grants, answer) =>
    staffSources(grants, (calls) => ({
      openRequests: async (offset) => {
        calls.push(["openRequests", offset]);
        return rows(answer);
      },
      jurisdictionNames: async () =>
        rows([{ jurisdiction_id: ID(5), code: "SYN_A", name: "Synthetic A" }]),
      environmentIdentity: async () => DEV,
    }));
  const open = openWorld([["view_referral_operations", ID(5)]], [openRow]);
  const openView = await resolveOpenRequests(open.sources, "1");
  assert.equal(openView.status, "ready");
  assert.deepEqual(open.calls, [["openRequests", 0]]);
  assert.equal(openView.requests[0].decideBy, LATER);
  for (const broken of [
    { ...openRow, slot_end_at: null },
    { ...openRow, expired_due: "no" },
    { ...openRow, duration_minutes: 0 },
    { ...openRow, attorney_id: ID(9) },
  ]) {
    const b = openWorld([["view_referral_operations"]], [broken]);
    assert.equal(
      (await resolveOpenRequests(b.sources, "1")).status,
      "unavailable",
      JSON.stringify(broken),
    );
  }
  assert.equal(
    (
      await resolveOpenRequests(
        openWorld([["manage_consultation_operations"]], []).sources,
        "1",
      )
    ).status,
    "denied",
  );
  // The adapters: one literal call each, through the request's session.
  const completion = read(
    "src/infrastructure/consultations/completion-adapter.ts",
  );
  const operations = read("src/infrastructure/staff/operations-adapter.ts");
  assert.equal(
    completion.match(/client\.rpc\("staff_consultations"/g).length,
    1,
  );
  assert.equal(
    operations.match(/client\.rpc\("staff_open_requests"/g).length,
    1,
  );
  assert.ok(
    completion.includes(
      'client.rpc("staff_consultations", {\n              p_state: state,\n              p_offset: offset,\n            }),',
    ),
  );
  // The page: the two tabs and their pages.
  const page = codeOf(read("app/staff/consultations/page.tsx"));
  for (const text of [
    'href: "/staff/consultations?view=closed", label: "Closed" }',
    'href: "/staff/consultations?view=awaiting",',
    'label: "Awaiting attorney response",',
    'if (list === "closed") {\n    return ClosedConsultations({ page });',
    'if (list === "awaiting") {\n    return AwaitingRequests({ page });',
    'resolveConsultationList(\n    OPERATIONS_SOURCES,\n    "closed",\n    page,\n  );',
    "resolveOpenRequests(OPERATIONS_WORKSPACE_SOURCES, page);",
  ]) {
    assert.ok(page.includes(text), text);
  }
});

test("P11-8. the small items: Recent updates from the notification read the dashboard already makes; the performance period switch (whole UTC periods of the dashboard's own clock, within the activity read's 366 days); the attorney's own card preview from the public read only; 'Your day' from the week view's calendar read; the Operations metrics link to their lists; 'Waiting since' from the queue read's own instant; the attorney-now-sees line after a recorded stage decision; the attorney record links to the listing block", async () => {
  const dashboard = codeOf(read("app/attorney/dashboard/page.tsx"));
  assert.ok(
    dashboard.includes(
      // DEV-001 release 6 (pass 18a) re-pin: six (the design's count; the
      // "To finish" card is gone).
      'kept.notifications?.status === "ready"\n      ? kept.notifications.entries.slice(0, 6)\n      : null;',
    ),
  );
  assert.ok(dashboard.includes('title="Recent updates"'));
  assert.equal(dashboard.match(/resolveAttorneyNotifications\(/g).length, 1);
  assert.ok(
    dashboard.includes(
      '<div className="seg w-segsm" role="group" aria-label="Period">',
    ),
  );
  // The periods.
  const shell = read("src/presentation/attorney-workspace.tsx");
  for (const text of [
    'export const ACTIVITY_CHOICES = Object.freeze([\n  "today",\n  "week",\n  "month",\n  "year",\n] as const);',
    "return monthPeriodOf(now);",
  ]) {
    assert.ok(shell.includes(text), text);
  }
  // The card preview: the public read's own facts only, no booking links.
  // DEV-001 release 4: the preview is the profile editor's (the real card,
  // with the values being typed); the facts it is handed are still the
  // public read's own (listed.view, from the same preview), and its card
  // has no booking links.
  const professional = codeOf(read("app/attorney/professional/page.tsx"));
  // DEV-001 release 6 (pass 18a) re-pin: the editor is the profile studio.
  const editor = codeOf(read("app/attorney/professional/profile-studio.tsx"));
  // DEV-001 release 6 (pass 17b) re-pin: the shared card's actions are its
  // own (links to the profile's booking panel); in the preview it is inert
  // (interactive={false}: nothing is a link or a control).
  assert.ok(editor.includes("interactive={false}"));
  assert.doesNotMatch(editor, /talkNowHref|scheduleHref|selectionPath/);
  // DEV-001 release 5 (pass 16b): the preview's facts are built in the
  // shared module both the Public profile and the applicant workspace use.
  assert.ok(
    codeOf(read("src/presentation/preview-facts.ts")).includes(
      "offers: listed.view.offers,",
    ),
  );
  assert.ok(
    professional.includes(
      "facts={previewFactsOf(view, areas, photo, preview)}",
    ),
  );
  assert.ok(
    professional.includes(
      "await resolvePublicPhotoPaths(ATTORNEY_PHOTO_SOURCES, [\n                view.attorneyId,\n              ])",
    ),
  );
  // Your day.
  const request = codeOf(read("app/attorney/requests/[request]/page.tsx"));
  assert.ok(
    request.includes(
      'record.path === "scheduled" && record.slotStart !== null\n      ? await yourDayOf(record.slotStart)\n      : null;',
    ),
  );
  assert.ok(
    request.includes(
      "const week = await resolveScheduleWeek(ATTORNEY_SCHEDULE_SOURCES, date, zone);",
    ),
  );
  // Operations metrics and the verification queue.
  const operations = codeOf(read("app/staff/operations/page.tsx"));
  for (const href of [
    'href="/staff/consultations?view=awaiting"',
    'href="/staff/consultations?view=upcoming"',
    'href="/staff/consultations"',
    'href="/staff/jobs"',
  ]) {
    assert.ok(operations.includes(href), href);
  }
  const staffVerification = codeOf(
    read("src/application/staff-verification.ts"),
  );
  // DEV-001 release 4 (pass 15a): an application under review waits from
  // its latest submission in the profile's audit history, or from the
  // profile's last change when the history records none.
  assert.ok(
    staffVerification.includes(
      'waitingSince:\n            profile.state === "under_review"\n              ? (submission?.submittedAt ?? profile.updatedAt)\n              : null,',
    ),
  );
  const forms = codeOf(read("app/staff/verification/forms.tsx"));
  assert.ok(
    forms.includes(
      '{state.status === "recorded" ? (\n        <p className="st-note" role="status">\n          {`The attorney now sees: ${ATTORNEY_NOW_SEES[intent]}`}',
    ),
  );
  assert.ok(
    codeOf(read("app/staff/attorneys/[attorney]/page.tsx")).includes(
      "href={`/staff/verification/${attorney.id}#staff-review-listing`}",
    ),
  );
});

test("P11-9. the attorney's application history: admitted as the professional setup admits (signed out, no application, suspended or removed refused before the read), then the database's own read with no argument, every row read strictly (an instant, a known kind, known stages), newest first, the newest 50 shown and the rest said; the card shows each step in plain words with its time in the viewer's zone; the adapter's one literal call", async () => {
  const { resolveApplicationHistory } =
    await import("../src/application/attorney-professional.ts");
  const world = createProfessionalWorld();
  const me = addAttorney(world, 10, "under_review");
  const row = (at, kind, before, after) => ({
    occurred_at: at,
    event_kind: kind,
    stage_before: before,
    stage_after: after,
  });
  const answers = [
    row(
      "2026-11-21T10:00:00+00:00",
      "stage_changed",
      "under_review",
      "approved",
    ),
    row("2026-11-20T10:00:00+00:00", "submitted", "applicant", "under_review"),
  ];
  const calls = [];
  const sourcesWith = (answer, authId = me.authId) => {
    const base = attorneySources(world, authId);
    return {
      ...base,
      reads: async () => ({
        ...(await base.reads()),
        applicationHistory: async (...args) => {
          calls.push(args);
          return { kind: "rows", rows: answer };
        },
      }),
    };
  };
  const view = await resolveApplicationHistory(sourcesWith(answers));
  assert.equal(view.status, "ready");
  assert.deepEqual(calls, [[]]);
  assert.deepEqual(
    view.events.map((e) => [e.kind, e.stageBefore, e.stageAfter]),
    [
      ["stage_changed", "under_review", "approved"],
      ["submitted", "applicant", "under_review"],
    ],
  );
  assert.equal(view.more, false);
  for (const broken of [
    [{ ...answers[0], actor_user_id: ID(9) }],
    [{ ...answers[0], event_kind: "decided" }],
    [{ ...answers[0], stage_after: "rejected" }],
    [{ ...answers[0], occurred_at: "yesterday" }],
    [answers[1], answers[0]],
  ]) {
    assert.equal(
      (await resolveApplicationHistory(sourcesWith(broken))).status,
      "unavailable",
      JSON.stringify(broken),
    );
  }
  const many = Array.from({ length: 51 }, (_, n) =>
    row(
      new Date(Date.parse("2026-11-21T10:00:00Z") - n * 60000).toISOString(),
      "stage_changed",
      "under_review",
      "under_review",
    ),
  );
  const capped = await resolveApplicationHistory(sourcesWith(many));
  assert.equal(capped.events.length, 50);
  assert.equal(capped.more, true);
  assert.equal(
    (await resolveApplicationHistory(sourcesWith([...many, many[50]]))).status,
    "unavailable",
  );
  // Refused before the read.
  calls.length = 0;
  assert.equal(
    (await resolveApplicationHistory(sourcesWith(answers, null))).status,
    "sign-in-required",
  );
  const suspended = addAttorney(world, 12, "suspended");
  assert.equal(
    (await resolveApplicationHistory(sourcesWith(answers, suspended.authId)))
      .status,
    "denied",
  );
  assert.deepEqual(calls, []);
  // The card. DEV-001 release 4 (pass 14b) re-pin: an approved attorney's
  // history card is on Compliance & readiness (a status card, each step in
  // plain words with its time in the viewer's zone); the guided application
  // still reads it for its own review step.
  const page = codeOf(read("app/attorney/professional/page.tsx"));
  assert.ok(
    page.includes("resolveApplicationHistory(ATTORNEY_PROFESSIONAL_SOURCES),"),
  );
  assert.doesNotMatch(page, /professional-history-title|actor|staff note/i);
  const compliance = codeOf(read("app/attorney/compliance/page.tsx"));
  assert.ok(compliance.includes('title="Application history"'));
  assert.ok(
    compliance.includes("detail={<LocalTime at={event.occurredAt} />}"),
  );
  assert.ok(
    compliance.includes(
      "resolveApplicationHistory(ATTORNEY_PROFESSIONAL_SOURCES),",
    ),
  );
  assert.doesNotMatch(compliance, /actor|staff note/i);
});
