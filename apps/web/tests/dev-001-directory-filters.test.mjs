// DEV-001 pass 6 (PASS6-SPEC §2 with the integrator's decisions J-3 and
// J-4): the directory's filter bar and results. The offer refinements
// (offered type, length and a listed-price ceiling) are read strictly, offered
// only as the jurisdiction's configured choices (the price presets only for a
// currency that has them), never broaden a search, travel with the selection
// and its continuation, and are posted by the select form; the cards show
// the public offers and next opening from one batched read; the no-one-live
// state reads the scheduled list once; there is no sort, ranking, name or
// experience filter. Every id, name and price is synthetic test data.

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
  discoveryQueryOf,
  PRICE_CEILINGS,
  resolveDirectory,
  selectionOf,
} from "../src/application/discovery.ts";
import {
  continuationOf,
  intakeContinuationOf,
  intakeContinuationQuery,
  selectionPath,
} from "../src/application/sign-in-continuation.ts";
import { writeAppLink } from "./app-link-fixture.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const J = id(601);
const AREA = id(701);
const ATTORNEY = id(501);
const VIDEO = "synthetic_video";
const AUDIO = "synthetic_audio";
const NONE = Object.freeze({
  modality: null,
  durationMinutes: null,
  maxPriceMinor: null,
});

const rows = (list) => ({ kind: "rows", rows: list });

function directoryRow(position, overrides = {}) {
  return {
    display_position: position,
    attorney_id: id(500 + position),
    display_name: `Synthetic Attorney ${position}`,
    headline: null,
    years_experience: 4,
    practice_areas: [],
    available_now: false,
    has_scheduled_availability: true,
    more_after: false,
    ...overrides,
  };
}

function harness({
  currency = "USD",
  options,
  directory = () => [directoryRow(1)],
  details = (ids) =>
    ids.map((attorney) => ({
      attorney_id: attorney,
      next_window_start: "2026-12-01T15:00:00+00:00",
      offers: [
        {
          modality: VIDEO,
          duration_minutes: 30,
          listed_price_minor: 5000,
          currency_code: currency,
        },
      ],
      // DEV-001 release 6 (pass 17b2) re-pin: the card read's focus column.
      focus: [
        {
          practice_area: "Synthetic Housing",
          specializations: ["Synthetic deposits", "Synthetic repairs"],
        },
      ],
      // DEV-001 release 6 staging fixes (owner direction 2026-12-07) re-pin:
      // the card read's scheduling zone column.
      scheduling_timezone_name: "America/Denver",
    })),
} = {}) {
  const calls = [];
  const optionRows =
    options !== undefined
      ? options
      : [
          { option_kind: "currency", value: currency },
          { option_kind: "modality", value: AUDIO },
          { option_kind: "modality", value: VIDEO },
          { option_kind: "duration", value: "30" },
          { option_kind: "duration", value: "60" },
        ];
  const sources = {
    reads: async () => ({
      filters: async () =>
        rows([
          {
            filter_kind: "jurisdiction",
            id: J,
            code: "SYN",
            name: "Synthetic",
          },
          {
            filter_kind: "practice_area",
            id: AREA,
            code: "syn_area",
            name: "Synthetic area",
          },
        ]),
      directory: async (query) => {
        calls.push(["directory", query]);
        return rows(directory(query));
      },
      offerOptions: async (jurisdiction) => {
        calls.push(["offerOptions", jurisdiction]);
        return optionRows === null ? { kind: "unreadable" } : rows(optionRows);
      },
      cardDetails: async (jurisdiction, ids) => {
        calls.push(["cardDetails", jurisdiction, [...ids]]);
        return details === null ? { kind: "unreadable" } : rows(details(ids));
      },
    }),
  };
  return { sources, calls };
}

const query = (values) => discoveryQueryOf({ jurisdiction: J, ...values });

test("DFL-1. refinements are offered only as the jurisdiction's choices and the currency's presets; anything else is the invalid prompt, never a broader list", async () => {
  const { sources, calls } = harness();
  const view = await resolveDirectory(
    sources,
    query({ modality: VIDEO, duration: "30", max_price: "15000" }),
  );
  assert.equal(view.prompt, null);
  assert.deepEqual(view.options, {
    currency: "USD",
    modalities: [AUDIO, VIDEO],
    durations: [30, 60],
  });
  assert.deepEqual(calls.find((c) => c[0] === "directory")[1].refinements, {
    modality: VIDEO,
    durationMinutes: 30,
    maxPriceMinor: 15000,
  });
  assert.deepEqual(PRICE_CEILINGS, { USD: [10000, 15000, 20000] });
  for (const [values, h] of [
    [{ modality: "synthetic_chat" }, harness()],
    [{ duration: "90" }, harness()],
    [{ max_price: "12345" }, harness()],
    // No presets for another currency.
    [{ max_price: "15000" }, harness({ currency: "XTS" })],
    // The choices are unreadable: a refinement cannot be checked.
    [{ modality: VIDEO }, harness({ options: null })],
    // A malformed value.
    [{ duration: "thirty" }, harness()],
  ]) {
    const refused = await resolveDirectory(h.sources, query(values));
    assert.equal(refused.prompt, "invalid", JSON.stringify(values));
    assert.equal(refused.results, null);
    assert.equal(
      h.calls.some((c) => c[0] === "directory"),
      false,
      JSON.stringify(values),
    );
  }
  // Without a refinement an unreadable choice list still lists (no menus).
  const plain = await resolveDirectory(
    harness({ options: null }).sources,
    query({}),
  );
  assert.equal(plain.prompt, null);
  assert.equal(plain.options, null);
  assert.equal(plain.results.entries.length, 1);
  // A strict reader: a repeated or out-of-order row is no menu at all.
  for (const options of [
    [{ option_kind: "modality", value: VIDEO }],
    [
      { option_kind: "currency", value: "USD" },
      { option_kind: "currency", value: "EUR" },
    ],
    [
      { option_kind: "currency", value: "USD" },
      { option_kind: "duration", value: "30" },
      { option_kind: "modality", value: VIDEO },
    ],
    [{ option_kind: "currency", value: "usd" }],
    [{ option_kind: "currency", value: "USD", extra: 1 }],
  ]) {
    const odd = await resolveDirectory(harness({ options }).sources, query({}));
    assert.equal(odd.options, null, JSON.stringify(options));
  }
});

test("DFL-2. each listed attorney's card facts come from one batched read, read strictly; an unreadable or unexpected answer shows the cards without them", async () => {
  const two = () => [directoryRow(1), directoryRow(2)];
  const { sources, calls } = harness({ directory: two });
  const view = await resolveDirectory(sources, query({}));
  assert.deepEqual(
    calls.filter((c) => c[0] === "cardDetails"),
    [["cardDetails", J, [id(501), id(502)]]],
  );
  assert.deepEqual(view.details.get(id(501)), {
    nextWindowStart: "2026-12-01T15:00:00+00:00",
    offers: [
      {
        modality: VIDEO,
        durationMinutes: 30,
        listedPriceMinor: 5000,
        currency: "USD",
      },
    ],
    // DEV-001 release 6 (pass 17b2) re-pin: the focus, read strictly.
    focus: [
      {
        practiceArea: "Synthetic Housing",
        specializations: ["Synthetic deposits", "Synthetic repairs"],
      },
    ],
    // DEV-001 release 6 staging fixes re-pin: the scheduling zone.
    schedulingZone: "America/Denver",
  });
  // DEV-001 release 6 staging fixes: no zone (null) and a name this runtime
  // cannot use are both no zone; the card facts stay.
  for (const [zone, expected] of [
    [null, null],
    ["Mars/Olympus_Mons", null],
  ]) {
    const plainZone = await resolveDirectory(
      harness({
        directory: two,
        details: (ids) =>
          ids.map((a) => ({
            attorney_id: a,
            next_window_start: null,
            offers: [],
            focus: [],
            scheduling_timezone_name: zone,
          })),
      }).sources,
      query({}),
    );
    assert.equal(plainZone.details.size, 2);
    assert.equal(plainZone.details.get(id(501)).schedulingZone, expected);
  }
  // DEV-001 release 6 (pass 17b2) re-pin: every broken answer below also
  // carries the focus column, so each is broken for its own reason; and a
  // missing focus column or a malformed focus breaks the answer too.
  // DEV-001 release 6 staging fixes re-pin: each also carries the zone
  // column; a missing zone column or a zone that is not text breaks it too.
  for (const details of [
    null,
    () => [
      { attorney_id: id(999), next_window_start: null, offers: [], focus: [], scheduling_timezone_name: null },
    ],
    (ids) =>
      ids.map((a) => ({
        attorney_id: a,
        next_window_start: "soon",
        offers: [],
        focus: [],
        scheduling_timezone_name: null,
      })),
    (ids) =>
      ids.map((a) => ({
        attorney_id: a,
        next_window_start: null,
        offers: [{ modality: VIDEO }],
        focus: [],
        scheduling_timezone_name: null,
      })),
    (ids) =>
      [...ids, ids[0]].map((a) => ({
        attorney_id: a,
        next_window_start: null,
        offers: [],
        focus: [],
        scheduling_timezone_name: null,
      })),
    (ids) =>
      ids.map((a) => ({
        attorney_id: a,
        next_window_start: null,
        offers: [],
        scheduling_timezone_name: null,
      })),
    (ids) =>
      ids.map((a) => ({
        attorney_id: a,
        next_window_start: null,
        offers: [],
        focus: [{ practice_area: "Synthetic Housing" }],
        scheduling_timezone_name: null,
      })),
    (ids) =>
      ids.map((a) => ({
        attorney_id: a,
        next_window_start: null,
        offers: [],
        focus: [{ practice_area: " ", specializations: [] }],
        scheduling_timezone_name: null,
      })),
    (ids) =>
      ids.map((a) => ({
        attorney_id: a,
        next_window_start: null,
        offers: [],
        focus: [{ practice_area: "Synthetic Housing", specializations: [""] }],
        scheduling_timezone_name: null,
      })),
    (ids) =>
      ids.map((a) => ({
        attorney_id: a,
        next_window_start: null,
        offers: [],
        focus: [],
      })),
    (ids) =>
      ids.map((a) => ({
        attorney_id: a,
        next_window_start: null,
        offers: [],
        focus: [],
        scheduling_timezone_name: 7,
      })),
  ]) {
    const broken = await resolveDirectory(
      harness({ directory: two, details }).sources,
      query({}),
    );
    assert.equal(broken.status, "ready");
    assert.equal(broken.results.entries.length, 2);
    assert.equal(broken.details.size, 0);
  }
});

test("DFL-3. only an empty first page of the 'available now' filter reads the scheduled list, once, with the same filters", async () => {
  const empty = harness({
    directory: (q) =>
      q.availability === "instant" ? [] : [directoryRow(1), directoryRow(2)],
  });
  const view = await resolveDirectory(
    empty.sources,
    query({ availability: "instant", practice_area: AREA, modality: VIDEO }),
  );
  assert.deepEqual(view.scheduledAlternative, { count: 2, more: false });
  const reads = empty.calls.filter((c) => c[0] === "directory");
  assert.deepEqual(
    reads.map((c) => [c[1].availability, c[1].page, c[1].practiceAreaId]),
    [
      ["instant", 1, AREA],
      ["scheduled", 1, AREA],
    ],
  );
  assert.deepEqual(reads[1][1].refinements, reads[0][1].refinements);
  for (const values of [
    { availability: "any" },
    { availability: "scheduled" },
    { availability: "instant", page: "2" },
  ]) {
    const h = harness({ directory: () => [] });
    const other = await resolveDirectory(h.sources, query(values));
    assert.equal(other.scheduledAlternative, null, JSON.stringify(values));
    assert.equal(h.calls.filter((c) => c[0] === "directory").length, 1);
  }
  const listed = harness();
  await resolveDirectory(listed.sources, query({ availability: "instant" }));
  assert.equal(listed.calls.filter((c) => c[0] === "directory").length, 1);
});

test("DFL-4. the selection, its sign-in continuation and the intake continuation carry the path and the refinements, rebuilt from checked values", () => {
  const selection = selectionOf({
    attorney: ATTORNEY,
    jurisdiction: J,
    practice_area: AREA,
    availability: "any",
    page: "2",
    path: "scheduled",
    modality: VIDEO,
    duration: "60",
    max_price: "20000",
  });
  assert.deepEqual(selection.refinements, {
    modality: VIDEO,
    durationMinutes: 60,
    maxPriceMinor: 20000,
  });
  const path = selectionPath(selection);
  assert.equal(
    path,
    `/find-an-attorney/select?attorney=${ATTORNEY}&jurisdiction=${J}&practice_area=${AREA}&availability=any&page=2&path=scheduled&modality=${VIDEO}&duration=60&max_price=20000`,
  );
  assert.ok(path.length < 400);
  assert.equal(continuationOf(path), path);
  const query = intakeContinuationQuery(selection);
  const back = intakeContinuationOf(
    Object.fromEntries(new URLSearchParams(query)),
  );
  assert.deepEqual(back, selection);
  assert.equal(
    selectionOf({
      ...Object.fromEntries(new URLSearchParams(path.split("?")[1])),
      duration: "0",
    }),
    null,
  );
});

test("DFL-5. the select form and the start form post the refinements; the page's chips remove one filter each and Clear all keeps the jurisdiction; the order is named, never chosen", () => {
  const select = codeOf(read("app/(public)/find-an-attorney/select/forms.tsx"));
  for (const name of ["modality", "duration", "max_price"]) {
    assert.match(
      select,
      new RegExp(
        `selection\\.refinements\\.\\w+ === null \\? null : \\([\\s\\S]*?name="${name}"`,
      ),
      name,
    );
  }
  const start = codeOf(read("app/client/forms.tsx"));
  for (const name of ["modality", "duration", "max_price"]) {
    assert.match(start, new RegExp(`name="${name}"`), name);
  }
  const page = codeOf(read("app/(public)/find-an-attorney/page.tsx"));
  assert.match(page, /aria-label=\{`Remove \$\{chip\.label\}`\}/);
  assert.match(
    page,
    /href=\{`\/find-an-attorney\?jurisdiction=\$\{jurisdiction\.id\}`\}\n\s+>\n\s+Clear all/,
  );
  assert.match(page, /<span className="xs subtle">\{ORDER_LABEL\}<\/span>/);
  assert.match(page, /No attorneys match these filters/);
  assert.match(page, /can be scheduled at an open time instead\./);
  assert.match(
    page,
    /details=\{view\.details\.get\(entry\.attorneyId\) \?\? null\}/,
  );
  assert.doesNotMatch(page, /\bsort\b|searchParams\.\w*sort/);
  for (const file of [
    "app/(public)/find-an-attorney/page.tsx",
    "src/presentation/directory-filters.tsx",
    "src/presentation/attorney-card.tsx",
  ]) {
    // DEV-001 release 6 (pass 17b) re-pin: and LocalTime's "slot" and
    // "slot-short" styles.
    assert.doesNotMatch(
      codeOf(read(file)).replace(/style="(?:day-time|slot|slot-short)"/g, ""),
      /\bstyle=|dangerouslySetInnerHTML|localStorage|sessionStorage|\bfetch\(|setTimeout|setInterval/,
      file,
    );
  }
  // No experience, language or name filter is offered (J-3, J-4).
  const filters = codeOf(read("src/presentation/directory-filters.tsx"));
  assert.doesNotMatch(filters, /experience|language|min_years|name_query|"q"/i);
});

// ---------------------------------------------------------------------------
// Rendering the presentation modules
// ---------------------------------------------------------------------------

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-directory-"));
after(() => rmSync(directory, { recursive: true, force: true }));
// DEV-001 release 6 (pass 17a): the interface's first-party link, linked to
// the stand-ins of next/link and next/navigation (./app-link-fixture.mjs).
const appLink = writeAppLink(directory);
const jsxRuntime = import.meta.resolve("react/jsx-runtime");
const react = import.meta.resolve("react");
const loaded = new Map();

async function load(path) {
  if (loaded.has(path)) {
    return loaded.get(path);
  }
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
  const imports = [];
  const code = output.outputText.replace(
    /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
    (_m, keyword, specifier) => {
      if (specifier === "react/jsx-runtime") {
        return `${keyword}"${jsxRuntime}"`;
      }
      if (specifier === "react") {
        return `${keyword}"${react}"`;
      }
      const target = new URL(specifier, new URL(path, appRoot));
      if (
        target.href === new URL("src/presentation/app-link.tsx", appRoot).href
      ) {
        return `${keyword}"${appLink}"`;
      }
      if (specifier.endsWith(".tsx")) {
        const relative = target.pathname.slice(appRoot.pathname.length);
        imports.push(relative);
        return `${keyword}"${pathToFileURL(join(directory, `${relative.replace(/[/[\]]/g, "_")}.mjs`)).href}"`;
      }
      return `${keyword}"${target.href}"`;
    },
  );
  for (const dependency of imports) {
    await load(dependency);
  }
  const name = `${path.replace(/[/[\]]/g, "_")}.mjs`;
  writeFileSync(join(directory, name), code);
  const module = await import(pathToFileURL(join(directory, name)).href);
  loaded.set(path, module);
  return module;
}

// DEV-001 release 6 (pass 17b) re-pin (the owner's directive: the reference
// card, AttorneyCard.dc.html; owner decision: one chip per length, the type
// chosen separately): the lengths are the reference's radio group (one chip
// per length of the jurisdiction, "$90", "from $X" across types, "Not
// offered"), and the actions open the profile's booking panel, never the
// selection page; booking readiness decides the state.
test("DFL-6. the card shows each offered type, one length chip per length as the reference's radio group with its listed price, the next opening, and actions that open the profile's booking panel", async () => {
  const card = await load("src/presentation/attorney-card.tsx");
  const details = {
    nextWindowStart: "2026-12-01T15:00:00.000Z",
    offers: [
      {
        modality: AUDIO,
        durationMinutes: 60,
        listedPriceMinor: 12000,
        currency: "USD",
      },
      {
        modality: VIDEO,
        durationMinutes: 30,
        listedPriceMinor: 5000,
        currency: "USD",
      },
      {
        modality: VIDEO,
        durationMinutes: 60,
        listedPriceMinor: 11000,
        currency: "USD",
      },
    ],
  };
  assert.deepEqual(card.offeredModalities(details), [AUDIO, VIDEO]);
  assert.deepEqual(card.cardLengthsOf(details, [30, 60, 90]), [
    { minutes: 30, value: "$50", off: false },
    { minutes: 60, value: "from $110", off: false },
    { minutes: 90, value: "Not offered", off: true },
  ]);
  assert.equal(card.cardStatusOf({ availableNow: false }, details), "schedule");
  assert.equal(card.cardStatusOf({ availableNow: true }, details), "now");
  assert.equal(
    card.cardStatusOf({ availableNow: true }, { ...details, offers: [] }),
    "off",
  );
  assert.equal(
    card.cardStatusOf(
      { availableNow: false },
      { ...details, nextWindowStart: null },
    ),
    "off",
  );
  const html = renderToStaticMarkup(
    createElement(card.AttorneyCard, {
      entry: {
        attorneyId: ATTORNEY,
        displayName: "Synthetic Attorney",
        headline: null,
        yearsExperience: null,
        practiceAreas: [],
        availableNow: false,
        scheduledAvailability: true,
      },
      jurisdictionName: "Synthetic",
      profileHref: `/attorneys/${ATTORNEY}?jurisdiction=${J}`,
      details,
      lengths: [30, 60, 90],
    }),
  );
  assert.match(html, /Next opening<span class="t">/);
  assert.match(
    html,
    /<div class="dur" role="radiogroup" aria-label="Consultation length for Synthetic Attorney">/,
  );
  assert.equal(html.match(/role="radio"/g).length, 3);
  assert.equal(html.match(/class="dopt off"/g).length, 1);
  assert.match(html, /Synthetic audio/);
  assert.match(html, /Licensed in Synthetic/);
  assert.match(
    html,
    new RegExp(
      `href="/attorneys/${ATTORNEY}\\?jurisdiction=${J}&amp;book=scheduled"`,
    ),
  );
  assert.doesNotMatch(html, /find-an-attorney\/select|book=instant/);
  assert.match(html, /<div class="acts">/);
  // Without facts: no chips, nothing bookable, View profile alone.
  const plain = renderToStaticMarkup(
    createElement(card.AttorneyCard, {
      entry: {
        attorneyId: ATTORNEY,
        displayName: "Synthetic Attorney",
        headline: null,
        yearsExperience: null,
        practiceAreas: [],
        availableNow: false,
        scheduledAvailability: true,
      },
      jurisdictionName: "Synthetic",
      profileHref: `/attorneys/${ATTORNEY}`,
    }),
  );
  assert.doesNotMatch(plain, /class="dur"|Next opening|book=/);
  assert.match(plain, /Not taking bookings right now/);
  assert.match(plain, /<div class="acts one">/);
});

// DEV-001 release 6 staging fixes (P4 4.3): under "Available now" the
// lengths follow the Talk Now fit read (public_attorney_talk_now_lengths):
// a length that fits shows its price, one that can only be scheduled reads
// "Schedule" (choosing it makes the action Schedule), else "Not available
// now" (disabled). Without the read, or when not available now, the chips
// are the prices as before.
test("DFL-6b. the card's chips under Available now follow the Talk Now fit: the price, Schedule (the action becomes Schedule) or Not available now", async () => {
  const card = await load("src/presentation/attorney-card.tsx");
  const details = {
    nextWindowStart: "2026-12-01T15:00:00.000Z",
    offers: [
      {
        modality: VIDEO,
        durationMinutes: 30,
        listedPriceMinor: 5000,
        currency: "USD",
      },
      {
        modality: VIDEO,
        durationMinutes: 60,
        listedPriceMinor: 11000,
        currency: "USD",
      },
      {
        modality: VIDEO,
        durationMinutes: 90,
        listedPriceMinor: 15000,
        currency: "USD",
      },
    ],
    talkLengths: [
      { minutes: 30, fitsNow: true, schedulable: true },
      { minutes: 60, fitsNow: false, schedulable: true },
      { minutes: 90, fitsNow: false, schedulable: false },
    ],
  };
  assert.equal(card.CARD_SCHEDULE_CHIP, "Schedule");
  assert.equal(card.CARD_NOT_NOW_CHIP, "Not available now");
  assert.deepEqual(card.cardLengthsOf(details, [30, 60, 90], "now"), [
    { minutes: 30, value: "$50", off: false },
    { minutes: 60, value: "Schedule", off: false, schedule: true },
    { minutes: 90, value: "Not available now", off: true },
  ]);
  // Not available now, or no read: the prices.
  const prices = [
    { minutes: 30, value: "$50", off: false },
    { minutes: 60, value: "$110", off: false },
    { minutes: 90, value: "$150", off: false },
  ];
  assert.deepEqual(
    card.cardLengthsOf(details, [30, 60, 90], "schedule"),
    prices,
  );
  assert.deepEqual(
    card.cardLengthsOf({ ...details, talkLengths: null }, [30, 60, 90], "now"),
    prices,
  );
  // A length the read does not name fits no Talk Now: "Not available now".
  assert.deepEqual(
    card.cardLengthsOf(
      {
        ...details,
        talkLengths: [{ minutes: 30, fitsNow: true, schedulable: true }],
      },
      [30, 60],
      "now",
    ),
    [
      { minutes: 30, value: "$50", off: false },
      { minutes: 60, value: "Not available now", off: true },
      { minutes: 90, value: "Not available now", off: true },
    ],
  );
  const html = renderToStaticMarkup(
    createElement(card.AttorneyCard, {
      entry: {
        attorneyId: ATTORNEY,
        displayName: "Synthetic Attorney",
        headline: null,
        yearsExperience: null,
        practiceAreas: [],
        availableNow: true,
        scheduledAvailability: true,
      },
      jurisdictionName: "Synthetic",
      profileHref: `/attorneys/${ATTORNEY}?jurisdiction=${J}`,
      details,
      lengths: [30, 60, 90],
    }),
  );
  assert.match(html, />Schedule</);
  assert.match(html, />Not available now</);
  assert.equal(html.match(/class="dopt off"/g).length, 1);
  assert.match(html, /book=instant/);
  // The choice module makes the action Schedule for a Schedule chip (while
  // the status is "now").
  const choice = read("src/presentation/attorney-card-choice.tsx");
  assert.match(
    choice,
    /const scheduleChosen =\s*chosen !== null &&\s*lengths\.some\(\(length\) => length\.minutes === chosen && length\.schedule\);/,
  );
  // The directory reads the fit for the attorneys available now only.
  const discovery = read("src/application/discovery.ts");
  assert.ok(discovery.includes("async function withTalkLengths("));
});

test("DFL-7. the filter bar is one GET form of radios: availability segments, the practice area, the jurisdiction (no Any) and only the configured refinement menus", async () => {
  const module = await load("src/presentation/directory-filters.tsx");
  const props = {
    jurisdictions: [{ value: J, label: "Synthetic" }],
    practiceAreas: [{ value: AREA, label: "Synthetic area" }],
    options: {
      currency: "USD",
      modalities: [VIDEO],
      durations: [30, 60],
      priceCeilings: [10000, 15000, 20000],
    },
    selected: {
      jurisdiction: J,
      practiceArea: null,
      availability: "instant",
      modality: VIDEO,
      duration: null,
      maxPrice: null,
    },
  };
  const html = renderToStaticMarkup(
    createElement(module.DirectoryFilters, props),
  );
  assert.equal(html.match(/<form\b/g).length, 1);
  // DEV-001 release 6 (pass 17a) re-pin: the shared GET form (next/form)
  // sends no method attribute (GET, the HTML default), and no other.
  assert.match(html, /<form action="\/find-an-attorney">/);
  assert.doesNotMatch(html, /\smethod=/);
  assert.deepEqual(
    [...new Set([...html.matchAll(/\sname="([^"]+)"/g)].map((m) => m[1]))],
    [
      "availability",
      "practice_area",
      "jurisdiction",
      "modality",
      "duration",
      "max_price",
    ],
  );
  assert.ok(
    [...html.matchAll(/<input\b[^>]*>/g)].every((m) =>
      /type="radio"/.test(m[0]),
    ),
  );
  assert.match(
    html,
    /<label class="on"><input class="sr-only" type="radio" name="availability" (?:checked="" value="instant"|value="instant" checked="")\/>Available now<\/label>/,
  );
  assert.match(html, /<summary class="fbtn on"><span>Synthetic video<\/span>/);
  assert.match(html, /Up to USD\s150\.00/);
  // The jurisdiction menu offers no "Any".
  const jurisdictionMenu = html.slice(
    html.indexOf('<legend class="sr-only">Licensed in</legend>'),
  );
  assert.ok(
    !/value=""[^>]*>[^<]*<span class="sm">Any/.test(
      jurisdictionMenu.split("</fieldset>")[0],
    ),
  );
  const menus = module.filterMenus({ ...props, options: null });
  assert.deepEqual(
    menus.map((m) => m.name),
    ["practice_area", "jurisdiction"],
  );
  const noPresets = module.filterMenus({
    ...props,
    options: { ...props.options, currency: "XTS", priceCeilings: [] },
  });
  assert.deepEqual(
    noPresets.map((m) => m.name),
    ["practice_area", "jurisdiction", "modality", "duration"],
  );
});
