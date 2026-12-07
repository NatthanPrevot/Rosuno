// DEV-001 pass 6 (PASS6-SPEC §3): the staff dashboard of the owner's UI/UX
// design (Staff.dc.html, the Dashboard) over the database's exact figures.
// The readers are strict; a section is read only for the surfaces that open
// it and an unreadable read leaves only its own section unavailable; the
// headline figures, tasks and rows link only to surfaces the caller holds;
// the 14-day ribbon buckets days in UTC first and then in the viewer's zone;
// no participant identity is read and no inline style is written. Every id
// is synthetic test data.

import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import {
  marketplaceCountsOf,
  QUEUE_NAMES,
  queueCountsOf,
  resolveStaffDashboard,
  SCHEDULE_COLUMNS,
  scheduleOf,
} from "../src/application/staff-dashboard.ts";
import {
  attentionRows,
  dashboardTasks,
  dashboardTiles,
} from "../src/presentation/staff-dashboard-view.ts";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const J_A = id(601);
const NOW = Date.parse("2026-11-29T15:00:00.000Z");
const at = (minutes) => new Date(NOW + minutes * 60_000).toISOString();

const queue = (name, value, marker = null) => ({
  queue: name,
  value,
  marker_at: marker,
});
const consultation = (n, startsAt, state = "scheduled") => ({
  item_kind: "consultation",
  item_id: id(n),
  jurisdiction_id: J_A,
  state,
  request_path: startsAt === null ? "instant" : "scheduled",
  modality: "synthetic_video",
  duration_minutes: 30,
  starts_at: startsAt,
  ends_at:
    startsAt === null ? null : at(30 + (Date.parse(startsAt) - NOW) / 60_000),
  respond_by: null,
});
const request = (n, respondBy, startsAt = null) => ({
  item_kind: "request",
  item_id: id(n),
  jurisdiction_id: J_A,
  state: "awaiting_attorney",
  request_path: startsAt === null ? "instant" : "scheduled",
  modality: "synthetic_video",
  duration_minutes: null,
  starts_at: startsAt,
  ends_at:
    startsAt === null ? null : at(30 + (Date.parse(startsAt) - NOW) / 60_000),
  respond_by: respondBy,
});

test("DASH-1. the readers are strict: known queues, whole sections, exact columns, no identity", () => {
  const verification = [
    queue("verification.under_review", 2, at(-60)),
    queue("practice_areas.waiting", 1),
    queue("practice_areas.information_requested", 0),
  ];
  const counts = queueCountsOf(verification);
  assert.equal(counts.get("verification.under_review").value, 2);
  assert.equal(counts.get("practice_areas.waiting").markerAt, null);
  assert.equal(queueCountsOf([]).size, 0);
  for (const rows of [
    [{ ...queue("verification.under_review", 1), extra: 1 }],
    [queue("verification.unknown", 1)],
    [queue("verification.under_review", -1)],
    [queue("verification.under_review", 1.5)],
    [queue("verification.under_review", 1, "yesterday")],
    [
      queue("verification.under_review", 1),
      queue("verification.under_review", 1),
    ],
    // A section is answered whole or not at all.
    [queue("practice_areas.waiting", 1)],
    [queue("complaints.opened", 1), queue("complaints.in_review", 0)],
  ]) {
    assert.equal(queueCountsOf(rows), null, JSON.stringify(rows));
  }
  assert.equal(QUEUE_NAMES.length, 19);

  // The schedule: its exact columns, which name no person.
  assert.deepEqual(SCHEDULE_COLUMNS, [
    "item_kind",
    "item_id",
    "jurisdiction_id",
    "state",
    "request_path",
    "modality",
    "duration_minutes",
    "starts_at",
    "ends_at",
    "respond_by",
  ]);
  for (const column of SCHEDULE_COLUMNS) {
    assert.doesNotMatch(
      column,
      /name|email|user|client|attorney|intake|message/,
    );
  }
  const items = scheduleOf([consultation(1, at(60)), request(2, at(30))]);
  assert.equal(items.length, 2);
  assert.deepEqual(Object.keys(items[0]).sort(), [
    "durationMinutes",
    "endsAt",
    "id",
    "jurisdictionId",
    "kind",
    "modality",
    "path",
    "respondBy",
    "startsAt",
    "state",
  ]);
  for (const row of [
    { ...consultation(1, at(60)), client_name: "Synthetic" },
    { ...consultation(1, at(60)), state: "completed" },
    { ...consultation(1, at(60)), respond_by: at(10) },
    { ...consultation(1, at(60)), ends_at: null },
    { ...consultation(1, at(60)), modality: "Video call" },
    { ...consultation(1, at(60)), duration_minutes: 0 },
    { ...request(2, at(30)), state: "expired" },
    { ...request(2, at(30)), item_kind: "booking" },
    { ...request(2, at(30)), jurisdiction_id: "J_A" },
  ]) {
    assert.equal(scheduleOf([row]), null, JSON.stringify(row));
  }
  assert.equal(scheduleOf([request(2, at(30)), request(2, at(30))]), null);

  // The marketplace counts: the jurisdictions, then exactly one total last.
  const market = marketplaceCountsOf([
    { jurisdiction_id: J_A, listed: 3, available_now: 1, scheduled: 2 },
    { jurisdiction_id: null, listed: 3, available_now: 1, scheduled: 2 },
  ]);
  assert.deepEqual(market.total, { listed: 3, availableNow: 1, scheduled: 2 });
  for (const rows of [
    [],
    [{ jurisdiction_id: J_A, listed: 3, available_now: 1, scheduled: 2 }],
    [{ jurisdiction_id: null, listed: 1, available_now: 2, scheduled: 0 }],
    [
      { jurisdiction_id: null, listed: 1, available_now: 0, scheduled: 0 },
      { jurisdiction_id: null, listed: 1, available_now: 0, scheduled: 0 },
    ],
  ]) {
    assert.equal(marketplaceCountsOf(rows), null, JSON.stringify(rows));
  }
});

function reads(answers, calls) {
  const answer =
    (name, value) =>
    async (...args) => {
      calls.push([name, ...args]);
      return value === undefined ? { kind: "unreadable" } : value;
    };
  return {
    queueCounts: answer("queueCounts", answers.counts),
    schedule: answer("schedule", answers.schedule),
    marketplaceCounts: answer("marketplaceCounts", answers.marketplace),
    jurisdictionNames: answer("jurisdictionNames", answers.names),
  };
}
const rows = (list) => ({ kind: "rows", rows: list });

test("DASH-2. each section is read only for the surfaces that open it, and an unreadable read leaves only its own section unavailable", async () => {
  const calls = [];
  const sources = (answers) => ({
    staff: null,
    reads: async () => reads(answers, calls),
  });
  // A holder of verification only: the counts, nothing else.
  const plain = await resolveStaffDashboard(sources({ counts: rows([]) }), [
    "verification",
    "break-glass",
  ]);
  assert.deepEqual(calls, [["queueCounts"]]);
  assert.equal(plain.counts.kind, "ready");
  assert.equal(plain.schedule, null);
  assert.equal(plain.marketplace, null);
  // Consultations open the schedule (14 days) and the names; operations open
  // the marketplace counts.
  calls.length = 0;
  const full = await resolveStaffDashboard(
    sources({
      counts: rows([
        queue("consultations.live", 0),
        queue("consultations.outcome_due", 1),
      ]),
      schedule: rows([consultation(1, at(60))]),
      marketplace: undefined,
      names: rows([
        { jurisdiction_id: J_A, code: "SYN_A", name: "Synthetic A" },
      ]),
    }),
    ["consultations", "operations"],
  );
  assert.deepEqual(calls.map((call) => call.join(":")).sort(), [
    "jurisdictionNames",
    "marketplaceCounts",
    "queueCounts",
    "schedule:14",
  ]);
  assert.equal(full.schedule.kind, "ready");
  assert.equal(full.schedule.value.complete, true);
  assert.equal(full.marketplace.kind, "unavailable");
  // DEV-001 pass 15c: the jurisdiction by its name (codes are technical).
  assert.equal(full.jurisdictionNames.get(J_A), "Synthetic A");
  // A malformed schedule row: only the schedule is unavailable.
  const broken = await resolveStaffDashboard(
    sources({
      counts: rows([]),
      schedule: rows([{ ...consultation(1, at(60)), extra: true }]),
      names: rows([]),
    }),
    ["referrals"],
  );
  assert.equal(broken.counts.kind, "ready");
  assert.equal(broken.schedule.kind, "unavailable");
  // No port at all: every shown section is unavailable; the page still
  // renders.
  const none = await resolveStaffDashboard(
    { staff: null, reads: async () => null },
    ["referrals"],
  );
  assert.equal(none.counts.kind, "unavailable");
  assert.equal(none.schedule.kind, "unavailable");
  assert.equal(none.marketplace, null);
});

const dashboard = (counts, schedule = null, marketplace = null) => ({
  counts: { kind: "ready", value: queueCountsOf(counts) },
  schedule:
    schedule === null
      ? null
      : {
          kind: "ready",
          value: { items: scheduleOf(schedule), complete: true },
        },
  marketplace:
    marketplace === null
      ? null
      : { kind: "ready", value: marketplaceCountsOf(marketplace) },
  jurisdictionNames: new Map(),
});

const ALL_COUNTS = [
  queue("requests.awaiting_attorney", 3, at(45)),
  queue("consultations.live", 1),
  queue("consultations.outcome_due", 2),
  queue("verification.under_review", 4),
  queue("practice_areas.waiting", 1),
  queue("practice_areas.information_requested", 2),
  queue("complaints.opened", 1),
  queue("complaints.in_review", 1),
  queue("complaints.escalated", 1),
  queue("reviews.submitted", 0),
  queue("data_requests.submitted", 1),
  queue("data_requests.in_review", 1),
  queue("finance.exceptions_open", 2),
  queue("finance.disputes_open", 1),
  queue("review_exceptions.compliance", 0),
  queue("review_exceptions.operations", 0),
  queue("break_glass.requested", 0),
  queue("operations.jobs_escalated", 0),
  queue("operations.notifications_failed", 0),
];

// Each linked page exists as a route (the query aside).
function assertRoute(href) {
  const path = href.split("?")[0];
  const file = `app${path}/page.tsx`;
  assert.ok(existsSync(new URL(file, appRoot)), href);
}

test("DASH-3. the headline figures: the first four the caller holds, in the design's order, then the fallbacks; each links to a held surface", () => {
  const schedule = [
    consultation(1, at(60)),
    consultation(2, at(-10), "live"),
    consultation(3, at(60 * 26)),
  ];
  const market = [
    { jurisdiction_id: J_A, listed: 5, available_now: 2, scheduled: 4 },
    { jurisdiction_id: null, listed: 5, available_now: 2, scheduled: 4 },
  ];
  const everything = [
    "referrals",
    "consultations",
    "operations",
    "verification",
    "complaints",
    "finance",
    "data-requests",
  ];
  const tiles = dashboardTiles(
    dashboard(ALL_COUNTS, schedule, market),
    everything,
    NOW,
  );
  assert.deepEqual(
    tiles.map((tile) => [tile.id, tile.value, tile.href]),
    [
      // DEV-001 release 5, pass 16c: each figure links to the filtered list
      // it counts (the requests awaiting an attorney on the bookings page,
      // which this caller holds; the approved attorneys).
      ["awaiting", 3, "/staff/consultations?view=awaiting"], // DEV-001
      // Starting from now: the live one has started.
      ["upcoming", 2, "/staff/consultations?view=upcoming"],
      ["live", 1, "/staff/consultations?view=upcoming"],
      ["talk-now", 2, "/staff/attorneys?section=approved"], // DEV-001
    ],
  );
  assert.equal(tiles[3].of, 5);
  assert.deepEqual(tiles[0].note, { kind: "deadline", at: at(45) });
  assert.equal(tiles[3].note.text, "4 take scheduled requests");
  // Without the operations and referral surfaces, the fallbacks fill in.
  const fallback = dashboardTiles(
    dashboard(ALL_COUNTS),
    ["verification", "complaints", "finance", "data-requests"],
    NOW,
  );
  assert.deepEqual(
    fallback.map((tile) => [tile.id, tile.value, tile.href]),
    [
      ["applications", 4, "/staff/verification"],
      ["complaints", 3, "/staff/complaints"],
      ["payment-exceptions", 2, "/staff/finance/exceptions"],
      ["data-requests", 2, "/staff/data-requests"],
    ],
  );
  // A count answered for a surface the caller does not hold is not linked.
  assert.deepEqual(
    dashboardTiles(dashboard(ALL_COUNTS), ["break-glass"], NOW),
    [],
  );
  // Nothing answered: no figure.
  assert.deepEqual(dashboardTiles(dashboard([]), everything, NOW), []);
  for (const tile of [...tiles, ...fallback]) {
    assertRoute(tile.href);
  }
});

test("DASH-4. the tasks: one per answered queue whose surface the caller holds, with its exact count (zero included)", () => {
  const surfaces = [
    "verification",
    "consultations",
    "complaints",
    "reviews",
    "data-requests",
    "finance",
    "compliance",
    "break-glass",
    "jobs",
    "operations",
  ];
  const tasks = dashboardTasks(queueCountsOf(ALL_COUNTS), surfaces);
  assert.deepEqual(
    tasks.map((task) => [task.id, task.count, task.href]),
    [
      ["applications", 4, "/staff/verification"],
      ["practice-areas", 1, "/staff/verification/practice-areas"],
      ["outcomes", 2, "/staff/consultations"],
      ["complaints", 3, "/staff/complaints"],
      ["reviews", 0, "/staff/reviews"],
      ["data-requests", 2, "/staff/data-requests"],
      ["payment-exceptions", 2, "/staff/finance/exceptions"],
      ["compliance", 0, "/staff/compliance"],
      ["operations-items", 0, "/staff/consultations"],
      ["break-glass", 0, "/staff/break-glass"],
      ["jobs", 0, "/staff/jobs"],
      ["emails", 0, "/staff/operations"],
    ],
  );
  assert.equal(
    tasks[1].description,
    "2 waiting for the attorney's information",
  );
  // DEV-001 release 6 (pass 18d) re-pin: one dispute in the singular; the
  // count is still the database's own // DEV-001
  assert.equal(tasks[6].description, "1 dispute");
  for (const task of tasks) {
    assertRoute(task.href);
  }
  assert.deepEqual(
    dashboardTasks(queueCountsOf(ALL_COUNTS), ["break-glass"]).map((t) => t.id),
    ["break-glass"],
  );
  assert.deepEqual(dashboardTasks(null, surfaces), []);
  assert.deepEqual(dashboardTasks(queueCountsOf([]), surfaces), []);
});

test("DASH-5. needs attention: requests by response deadline (none recorded last), then live consultations, then the outcomes to record", () => {
  const view = dashboard(ALL_COUNTS, [
    request(10, null),
    request(11, at(200), at(60 * 30)),
    consultation(12, at(-5), "live"),
    request(13, at(20)),
    consultation(14, at(90)),
  ]);
  const rowsOf = (surfaces) =>
    attentionRows(view, surfaces).map((row) =>
      row.kind === "outcomes"
        ? `outcomes:${row.count}`
        : `${row.kind}:${row.item.id.slice(-2)}`,
    );
  assert.deepEqual(rowsOf(["referrals", "consultations"]), [
    "request:13",
    "request:11",
    "request:10",
    "live:12",
    "outcomes:2",
  ]);
  assert.deepEqual(rowsOf(["referrals"]), [
    "request:13",
    "request:11",
    "request:10",
    "live:12",
  ]);
});

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-dashboard-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const jsxRuntime = import.meta.resolve("react/jsx-runtime");
const react = import.meta.resolve("react");

async function load(path) {
  const output = ts.transpileModule(read(path), {
    fileName: path,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  });
  assert.deepEqual(output.diagnostics, [], path);
  const code = output.outputText.replace(
    /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
    (_m, keyword, specifier) => {
      if (specifier === "react/jsx-runtime") {
        return `${keyword}"${jsxRuntime}"`;
      }
      if (specifier === "react") {
        return `${keyword}"${react}"`;
      }
      throw new Error(`unexpected import ${specifier}`);
    },
  );
  const name = `${path.replace(/[/[\]]/g, "_")}.mjs`;
  writeFileSync(join(directory, name), code);
  return import(pathToFileURL(join(directory, name)).href);
}

const ribbon = await load("src/presentation/staff-schedule-ribbon.tsx");

test("DASH-6. the ribbon's days: UTC first, then the viewer's zone, across a daylight-saving change", () => {
  const now = Date.parse("2026-10-31T20:00:00.000Z");
  const items = [
    { kind: "consultation", startsAt: "2026-11-01T07:30:00.000Z" },
    { kind: "request", startsAt: "2026-11-02T07:30:00.000Z" },
    { kind: "consultation", startsAt: "2026-10-30T12:00:00.000Z" },
    { kind: "consultation", startsAt: "2026-11-20T12:00:00.000Z" },
  ];
  const utc = ribbon.bucketDays(items, now, "UTC", 14);
  assert.equal(utc.length, 14);
  assert.deepEqual(
    utc
      .slice(0, 4)
      .map((d) => [d.key, d.weekday, d.weekend, d.confirmed, d.awaiting]),
    [
      ["2026-10-31", "Sat", true, 0, 0],
      ["2026-11-01", "Sun", true, 1, 0],
      ["2026-11-02", "Mon", false, 0, 1],
      ["2026-11-03", "Tue", false, 0, 0],
    ],
  );
  assert.equal(utc[13].key, "2026-11-13");
  // Los Angeles: both items fall on Sunday November 1 (the clocks go back at
  // 09:00 UTC that day); the days stay whole calendar days.
  const la = ribbon.bucketDays(items, now, "America/Los_Angeles", 14);
  assert.deepEqual(
    la.slice(0, 3).map((d) => [d.key, d.confirmed, d.awaiting]),
    [
      ["2026-10-31", 0, 0],
      ["2026-11-01", 1, 1],
      ["2026-11-02", 0, 0],
    ],
  );
  assert.equal(la[1].label, "Sun Nov 1");
  // Late evening in Los Angeles is already tomorrow in UTC.
  const evening = Date.parse("2026-11-30T06:30:00.000Z");
  assert.equal(
    ribbon.bucketDays([], evening, "America/Los_Angeles", 1)[0].key,
    "2026-11-29",
  );
  assert.equal(ribbon.bucketDays([], evening, "UTC", 1)[0].key, "2026-11-30");
  assert.equal(
    ribbon.upcomingNoteOf([at(60), at(60 * 20)], NOW, "UTC"),
    "1 later today · 1 tomorrow",
  );
  assert.equal(
    ribbon.upcomingNoteOf([], NOW, "UTC"),
    "None in the next two days",
  );
});

test("DASH-7. the ribbon's markup: labelled counts, at most three pips, a data table, a legend and the 7/14 toggle; no inline style", () => {
  const html = renderToStaticMarkup(
    createElement(ribbon.ScheduleRibbon, {
      items: [
        { kind: "consultation", startsAt: at(60) },
        { kind: "consultation", startsAt: at(70) },
        { kind: "consultation", startsAt: at(80) },
        { kind: "request", startsAt: at(90) },
        { kind: "request", startsAt: at(60 * 24 * 8) },
      ],
      now: new Date(NOW).toISOString(),
    }),
  );
  assert.match(
    html,
    /<div class="st-rib" role="img" aria-label="Next 14 days: 3 confirmed consultations and 2 requests awaiting a response">/,
  );
  // Today (a Sunday in UTC): four items, three pips.
  assert.match(
    html,
    /<div class="st-day today wk" title="Sun Nov 29: 3 confirmed, 1 awaiting response"><span class="st-dc num">4<\/span><span class="st-stack"><span class="st-pip c"><\/span><span class="st-pip c"><\/span><span class="st-pip c"><\/span><\/span><span class="st-wd">Sun<\/span><span class="st-dn num">29<\/span><\/div>/,
  );
  assert.match(
    html,
    /<div class="st-day w2" title="Mon Dec 7: 0 confirmed, 1 awaiting response"><span class="st-dc num">1<\/span><span class="st-stack"><span class="st-pip h"><\/span><\/span>/,
  );
  assert.match(html, /<span class="st-dc num z">0<\/span>/);
  assert.equal(html.match(/<div class="st-day/g).length, 14);
  // Hosted E2E r116 R7: the visually hidden table sits in a visually hidden
  // block that clips it (a table is never narrower than its cells).
  assert.match(html, /<div class="st-sr"><table><caption>/);
  assert.equal(html.match(/<table/g).length, 1);
  assert.equal(html.match(/<tr>/g).length, 15);
  assert.match(html, /Confirmed · <b class="num">3<\/b>/);
  assert.match(html, /Awaiting response · <b class="num">2<\/b>/);
  assert.match(
    html,
    /<button type="button" class="st-link st-cal14" aria-pressed="false">Show 14 days<\/button>/,
  );
  assert.doesNotMatch(html, /style=/);
});

const NEW_FILES = [
  "app/staff/page.tsx",
  "src/application/staff-dashboard.ts",
  "src/infrastructure/staff/staff-dashboard-adapter.ts",
  "src/presentation/staff-dashboard.tsx",
  "src/presentation/staff-dashboard-view.ts",
  "src/presentation/staff-schedule-ribbon.tsx",
];

test("DASH-8. no inline style, no participant identity, no business figure, and the consultations page reads its view strictly", () => {
  for (const file of NEW_FILES) {
    const code = codeOf(read(file)).replace(
      /(<LocalTime[^>]*?) style="(?:day-time|time|date|datetime|day)"/g,
      "$1",
    );
    assert.doesNotMatch(code, /\bstyle=|<style|dangerouslySetInnerHTML/, file);
    assert.doesNotMatch(
      code,
      /\b(?:client|attorney)_(?:name|email|user_id)\b|display_name|full_name|\bemail\b/,
      file,
    );
    assert.doesNotMatch(code, /localStorage|sessionStorage|fetch\(/, file);
  }
  // The Finance card shows no figure (D-A2).
  const parts = codeOf(read("src/presentation/staff-dashboard.tsx"));
  const finance = parts.slice(parts.indexOf("export function FinanceCard"));
  assert.doesNotMatch(finance, /\{[^}]*(?:amount|total|count|value)[^}]*\}/);
  // The page reads nothing of the request.
  assert.doesNotMatch(
    codeOf(read("app/staff/page.tsx")),
    /searchParams|params/,
  );
  const consultations = codeOf(read("app/staff/consultations/page.tsx"));
  assert.match(
    consultations,
    /if \(list === "upcoming"\) \{\n\s+return UpcomingConsultations\(\);/,
  );
  assert.match(
    consultations,
    /resolveUpcomingConsultations\(STAFF_DASHBOARD_SOURCES\)/,
  );
  // The adapter calls each dashboard function once and never names the
  // jurisdiction read.
  const adapter = codeOf(
    read("src/infrastructure/staff/staff-dashboard-adapter.ts"),
  );
  for (const name of [
    "staff_queue_counts",
    "staff_dashboard_schedule",
    "staff_marketplace_counts",
  ]) {
    assert.equal(
      adapter.match(new RegExp(`client\\.rpc\\("${name}"`, "g")).length,
      1,
      name,
    );
  }
  assert.doesNotMatch(adapter, /staff_jurisdiction_names/);
});
