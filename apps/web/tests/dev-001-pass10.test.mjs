// DEV-001 pass 10: the Review page's start times as the design's month
// calendar and day column (PASS3 N-C12, C-PROF-2; Profile.dc.html 135-175),
// the profile's booking panel carrying a length, type and optional date to
// Review (C-PROF-1). CSP holds throughout: no inline style, no inline
// script, no storage and no fetch.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import { reviewDayOf } from "../src/application/consultation-request.ts";
import { writeAppLink } from "./app-link-fixture.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// ---------------------------------------------------------------------------
// The client components, transpiled with stand-ins for their imports
// ---------------------------------------------------------------------------

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-pass10-"));
after(() => rmSync(directory, { recursive: true, force: true }));
// DEV-001 release 6 (pass 17a): the interface's first-party link, linked to
// the stand-ins of next/link and next/navigation (./app-link-fixture.mjs).
const appLink = writeAppLink(directory);
const STANDINS = {
  // The viewer's zone is only named after hydration; a server render never
  // asks for it.
  "./local-time.tsx":
    'export function zoneAbbreviation() { throw new Error("not on the server"); }',
};
const loaded = new Map();

async function loadModule(path) {
  if (loaded.has(path)) {
    return loaded.get(path);
  }
  const name = path.replace(/[^a-z]/gi, "_");
  const output = ts.transpileModule(read(path), {
    fileName: `${name}.tsx`,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  });
  assert.deepEqual(output.diagnostics, []);
  const local = new Map();
  for (const [, specifier] of output.outputText.matchAll(
    /(?:\bfrom\s+|\bimport\s+)"([^"]+)"/g,
  )) {
    if (specifier === "./slot-calendar.tsx") {
      await loadModule("src/presentation/slot-calendar.tsx");
      local.set(
        specifier,
        pathToFileURL(join(directory, "src_presentation_slot_calendar_tsx.mjs"))
          .href,
      );
    }
  }
  const code = output.outputText.replace(
    /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
    (_m, keyword, specifier) => {
      if (specifier === "react/jsx-runtime" || specifier === "react") {
        return `${keyword}"${import.meta.resolve(specifier)}"`;
      }
      if (local.has(specifier)) {
        return `${keyword}"${local.get(specifier)}"`;
      }
      if (Object.hasOwn(STANDINS, specifier)) {
        const file = `${specifier.replace(/[^a-z]/g, "_")}.mjs`;
        writeFileSync(join(directory, file), STANDINS[specifier]);
        return `${keyword}"${pathToFileURL(join(directory, file)).href}"`;
      }
      if (specifier === "./app-link.tsx") {
        return `${keyword}"${appLink}"`;
      }
      throw new Error(`unexpected import ${specifier}`);
    },
  );
  const out = join(directory, `${name}.mjs`);
  writeFileSync(out, code);
  const module = await import(pathToFileURL(out).href);
  loaded.set(path, module);
  return module;
}

const SLOTS = Object.freeze([
  { start: "2026-11-30T23:30:00.000Z", end: "2026-12-01T00:00:00.000Z" },
  { start: "2026-12-01T10:00:00.000Z", end: "2026-12-01T10:30:00.000Z" },
  { start: "2026-12-01T10:30:00.000Z", end: "2026-12-01T11:00:00.000Z" },
  { start: "2026-12-02T09:00:00.000Z", end: "2026-12-02T09:30:00.000Z" },
]);

const inputsOf = (html, name) =>
  [...html.matchAll(/<input\b[^>]*>/g)]
    .map((m) => m[0])
    .filter((tag) => tag.includes(` name="${name}"`));
const valueOf = (tag) => /value="([^"]*)"/.exec(tag)?.[1] ?? null;

test("P10-1. the slot calendar groups the answered start times by day (UTC, labelled, on the server and the first render), one radio per start in the field 'slot', the chosen start checked; its dates are radios that belong to no form; the chosen start's date, else the asked date with starts, else the first date is shown", async () => {
  const { SlotCalendar } = await loadModule(
    "src/presentation/slot-calendar.tsx",
  );
  const render = (props) =>
    renderToStaticMarkup(
      createElement(SlotCalendar, {
        heading: "Date and time",
        slots: SLOTS,
        selected: null,
        initialDay: null,
        dayForm: "request-review-days",
        ...props,
      }),
    );
  const html = render({ selected: SLOTS[2].start });
  assert.doesNotMatch(html, /\bstyle=|<script|<form\b/);
  assert.match(html, /Times in UTC/);
  // Every start, once, in the read's order, in the field "slot", required.
  const slots = inputsOf(html, "slot");
  assert.deepEqual(
    slots.map(valueOf),
    SLOTS.map((slot) => slot.start),
  );
  assert.ok(slots.every((tag) => / required=""/.test(tag)));
  assert.deepEqual(
    slots.map((tag) => / checked=""/.test(tag)),
    [false, false, true, false],
  );
  // The dates holding starts, each a radio of no form (an id that names no
  // form element), the chosen start's date checked.
  const days = inputsOf(html, "slot-day");
  assert.deepEqual(days.map(valueOf), [
    "2026-11-30",
    "2026-12-01",
    "2026-12-02",
  ]);
  assert.ok(days.every((tag) => tag.includes(' form="request-review-days"')));
  assert.deepEqual(
    days.map((tag) => / checked=""/.test(tag)),
    [false, true, false],
  );
  assert.ok(days[1].includes('aria-label="Open times, Tuesday, Dec 1"'));
  assert.doesNotMatch(html, /id="request-review-days"/);
  // Both months, a date without starts is plain text, the leading blanks of
  // a month are empty cells (December 2026 starts on a Tuesday).
  assert.match(html, /November 2026/);
  assert.match(html, /December 2026/);
  assert.match(html, /<span class="d" aria-hidden="true">29<\/span>/);
  assert.match(
    html,
    /<div class="cal cmp">(?:<span class="wd" aria-hidden="true">[SMTWF]<\/span>){7}<span aria-hidden="true"><\/span><span aria-hidden="true"><\/span><label class="d av">/,
  );
  // The clock times in the day columns (UTC here).
  for (const text of ["11:30 PM", "10:00 AM", "10:30 AM", "9:00 AM"]) {
    assert.ok(html.includes(`>${text}</time>`), text);
  }
  // Every date's column is rendered without script (CSS shows the chosen).
  assert.equal(html.match(/class="rz-slotday"/g).length, 3);
  // The asked date with starts opens; a date without starts does not.
  const asked = render({ initialDay: "2026-12-02" });
  assert.deepEqual(
    inputsOf(asked, "slot-day").map((tag) => / checked=""/.test(tag)),
    [false, false, true],
  );
  const missing = render({ initialDay: "2026-12-05" });
  assert.deepEqual(
    inputsOf(missing, "slot-day").map((tag) => / checked=""/.test(tag)),
    [true, false, false],
  );
  assert.deepEqual(
    inputsOf(missing, "slot").map((tag) => / checked=""/.test(tag)),
    [false, false, false, false],
  );
});

test("P10-2. the profile booking panel is a plain GET of the selection page with the selection's own fields, one length per public offer as the Review page's option value, the tab's path, and for Schedule an optional date from the open windows (submitted as 'day', nothing chosen first) with the design's hold placeholder; nothing is booked or priced", async () => {
  const { ProfileBookingForm } = await loadModule(
    "src/presentation/profile-booking.tsx",
  );
  const fields = [
    ["attorney", ID(1)],
    ["jurisdiction", ID(2)],
    ["availability", "scheduled"],
    ["page", "1"],
    ["path", "scheduled"],
  ];
  const options = [
    {
      value: "synthetic_video-30",
      length: "30 min",
      type: "Synthetic video",
      price: "XTS 50.00",
    },
    {
      value: "synthetic_video-60",
      length: "60 min",
      type: "Synthetic video",
      price: "XTS 90.00",
    },
  ];
  const windows = [
    { start: "2026-12-03T15:00:00.000Z", end: "2026-12-03T18:00:00.000Z" },
  ];
  const scheduled = renderToStaticMarkup(
    createElement(ProfileBookingForm, {
      action: "/find-an-attorney/select",
      fields,
      path: "scheduled",
      // DEV-001 pass 15c: the attorney's display name as recorded.
      name: "Maya",
      options,
      windows,
    }),
  );
  assert.doesNotMatch(scheduled, /\bstyle=|<script/);
  assert.match(scheduled, /^<form class="rz-book"[^>]*>/);
  const formTag = /^<form\b[^>]*>/.exec(scheduled)[0];
  assert.ok(formTag.includes(' action="/find-an-attorney/select"'));
  // DEV-001 release 6 (pass 17a) re-pin: the shared GET form (next/form)
  // sends no method attribute (GET, the HTML default).
  assert.ok(!formTag.includes(" method="));
  assert.equal(scheduled.match(/<form\b/g).length, 1);
  assert.deepEqual(
    [
      ...scheduled.matchAll(
        /<input type="hidden" name="([^"]+)" value="([^"]*)"\/>/g,
      ),
    ].map((m) => [m[1], m[2]]),
    fields,
  );
  const lengths = inputsOf(scheduled, "option");
  assert.deepEqual(lengths.map(valueOf), [
    "synthetic_video-30",
    "synthetic_video-60",
  ]);
  assert.ok(lengths.every((tag) => / required=""/.test(tag)));
  assert.ok(lengths.every((tag) => !/ checked=""/.test(tag)));
  const days = inputsOf(scheduled, "day");
  assert.deepEqual(days.map(valueOf), ["2026-12-03"]);
  assert.ok(days.every((tag) => !/ form=| checked=""| required=""/.test(tag)));
  assert.match(scheduled, /\[Hold period — per policy\]/);
  assert.match(scheduled, /Choose a length and type/);
  assert.match(scheduled, /Date and time chosen when you review/);
  assert.match(scheduled, />Continue to review<\/button>/);
  assert.match(scheduled, /3:00 PM to 6:00 PM/);
  // The only names: the selection's own fields, the option and the day.
  assert.deepEqual(
    [...new Set([...scheduled.matchAll(/ name="([^"]+)"/g)].map((m) => m[1]))],
    [...fields.map(([name]) => name), "option", "day"],
  );
  // Talk now: no date, the design's availability well (no fixed window).
  const instant = renderToStaticMarkup(
    createElement(ProfileBookingForm, {
      action: "/find-an-attorney/select",
      fields: fields.map(([name, value]) =>
        name === "path" || name === "availability"
          ? [name, "instant"]
          : [name, value],
      ),
      path: "instant",
      // DEV-001 pass 15c: the attorney's display name as recorded.
      name: "Maya",
      options,
      windows: [],
    }),
  );
  assert.equal(inputsOf(instant, "day").length, 0);
  assert.match(instant, /Maya is available now/);
  assert.match(instant, /Talk now · starts once Maya accepts/);
  assert.doesNotMatch(instant, /\b5 minutes\b|\b[0-9]+ minutes to respond/);
});

test("P10-3. the Review page's date is a real calendar date or nothing; it only opens the calendar on that date", () => {
  assert.equal(reviewDayOf({ day: "2026-12-03" }), "2026-12-03");
  assert.equal(reviewDayOf({ day: "2028-02-29" }), "2028-02-29");
  for (const day of [
    undefined,
    "",
    "2026-02-30",
    "2026-13-01",
    "2026-12-3",
    "2026-12-03T00:00:00Z",
    ["2026-12-03"],
  ]) {
    assert.equal(reviewDayOf({ day }), null, String(day));
  }
  const review = codeOf(read("app/client/requests/new/page.tsx"));
  assert.ok(review.includes("const day = reviewDayOf(await searchParams);"));
  assert.ok(review.includes("initialDay={day}"));
  // The confirmation never carries the date.
  assert.doesNotMatch(
    codeOf(read("app/client/requests/new/forms.tsx")),
    /\bday\b/,
  );
});

test("P10-4. the profile's tabs are its own addresses for a path the attorney offers now; each tab's form is built from that path's own profile selection and the attorney's public offers; no start time is read on the profile", () => {
  const page = codeOf(read("app/attorneys/[attorney]/page.tsx"));
  assert.ok(
    page.includes(
      "const { jurisdiction, book: bookValue, ...seen } = await searchParams;",
    ),
  );
  assert.match(
    page,
    /const book =\n\s+\(asked === "instant" && talkNow !== null\) \|\|\n\s+\(asked === "scheduled" && schedule !== null\)\n\s+\? asked\n\s+: null;/,
  );
  assert.ok(page.includes("action={SELECTION_PATH}"));
  assert.ok(page.includes("fields={selectionFields(booking)}"));
  assert.ok(page.includes("value: optionValueOf(offer),"));
  assert.doesNotMatch(page, /slotStarts|request_slot_starts|selectionPath\(/);
  // (LocalTime's own "style" prop names a text format, never an inline
  // style.)
  assert.doesNotMatch(page, /\bstyle=\{|dangerouslySetInnerHTML/);
  const booking = codeOf(read("src/presentation/profile-booking.tsx"));
  assert.match(
    read("src/presentation/profile-booking.tsx"),
    /^"use client";\n/,
  );
  assert.deepEqual(
    [...booking.matchAll(/\bname="([^"]+)"/g)].map((m) => m[1]),
    ["option"],
  );
  assert.ok(booking.includes("name={name}"));
  assert.doesNotMatch(
    booking,
    /fetch\(|localStorage|sessionStorage|document\.cookie|\bstyle=|dangerouslySetInnerHTML/,
  );
});

test("P10-5. times on the client and attorney pages of PASS3 T0-3 are in the viewer's zone: no fixed 'Times in UTC' or '(UTC)' label remains on them, each says the viewer's zone (UTC before the browser names it), and the attorney's consultations are grouped by the viewer's day", async () => {
  const pages = {
    "app/attorney/consultations/page.tsx": "<LocalZoneLabel />",
    "app/client/consultations/page.tsx": "<LocalZoneLabel />",
    "app/client/reviews/page.tsx": "<LocalZoneLabel />",
    "app/client/payments/[payment]/page.tsx": "<LocalZoneLabel />",
    "app/client/settings/page.tsx":
      '<LocalZoneLabel prefix="Times shown in" />',
    "app/client/notifications/page.tsx": "<LocalTime",
  };
  for (const [file, label] of Object.entries(pages)) {
    const code = codeOf(read(file));
    assert.doesNotMatch(
      code,
      /TIMES_IN_UTC|\(UTC\)|Times shown in UTC|\butcText\(|\bwhenText\(|\bdateText\(|\bclockText\(|\bdayText\(/,
      file,
    );
    assert.ok(code.includes(label), file);
  }
  const dashboard = codeOf(read("app/attorney/dashboard/page.tsx"));
  assert.equal(dashboard.match(/<LocalDateBadge timestamp=/g).length, 2);
  assert.doesNotMatch(
    codeOf(read("src/presentation/attorney-workspace.tsx")),
    /export function DateBadge/,
  );
  // The grouping: the read's own order, consecutive rows of one day under
  // its heading, rows without a time under the undated label; UTC days on
  // the server.
  const { LocalDayGroups } = await loadModule(
    "src/presentation/local-day-groups.tsx",
  );
  const html = renderToStaticMarkup(
    createElement(LocalDayGroups, {
      undatedLabel: "Now",
      rows: [
        { key: "a", at: null, row: createElement("p", null, "live") },
        {
          key: "b",
          at: "2026-12-01T23:30:00.000Z",
          row: createElement("p", null, "late"),
        },
        {
          key: "c",
          at: "2026-12-02T00:30:00.000Z",
          row: createElement("p", null, "early"),
        },
        {
          key: "d",
          at: "2026-12-02T10:00:00.000Z",
          row: createElement("p", null, "morning"),
        },
      ],
    }),
  );
  assert.equal(
    html,
    '<div class="w-clist"><section class="w-cgrp" aria-label="Now"><h2 class="w-gh">Now</h2><div class="w-box w-crs"><p>live</p></div></section><section class="w-cgrp" aria-label="Tue, Dec 1"><h2 class="w-gh">Tue, Dec 1</h2><div class="w-box w-crs"><p>late</p></div></section><section class="w-cgrp" aria-label="Wed, Dec 2"><h2 class="w-gh">Wed, Dec 2</h2><div class="w-box w-crs"><p>early</p><p>morning</p></div></section></div>',
  );
});

test("P10-6. 'N pending' beside My consultations: the client layout's one open-requests read gives the count of the client's own requests still awaiting the attorney (not those past their deadline; '+' when another page follows) to a display-only provider; each page's navigation shows it, and nothing without a count", async () => {
  const { ClientPendingCount, PendingChip } = await loadModule(
    "src/presentation/client-navigation-count.tsx",
  );
  const render = (pending) =>
    renderToStaticMarkup(
      createElement(
        ClientPendingCount,
        { pending },
        createElement("nav", null, createElement(PendingChip)),
      ),
    );
  assert.equal(render("2"), '<nav><span class="cx-ct">2 pending</span></nav>');
  assert.equal(
    render("25+"),
    '<nav><span class="cx-ct">25+ pending</span></nav>',
  );
  assert.equal(render(null), "<nav></nav>");
  assert.equal(
    renderToStaticMarkup(createElement(PendingChip)),
    "",
    "outside the client layout there is no count",
  );
  const layout = codeOf(read("app/client/layout.tsx")).replace(/\s+/g, " ");
  assert.equal(layout.match(/resolveClientRequests\(/g).length, 1);
  for (const fragment of [
    'const open = await resolveClientRequests( CLIENT_WORKSPACE_SOURCES, "open", "1", );',
    "const talkNow = waitingTalkNowRequest(open);",
    '(entry) => entry.displayState !== "expired",',
    'return count === 0 ? null : `${count}${view.pager.hasNext ? "+" : ""}`;',
    // DEV-001 release 6 (pass 17a) re-pin: around the layout's shell (the
    // site frame and the account navigation, whose chip reads the count),
    // which wraps the pages.
    '<ClientPendingCount pending={pendingCountOf(open)}> <ClientShell session={shell.session} signOut={signOut} navigation={open.status === "ready"} > {children} </ClientShell> </ClientPendingCount>',
  ]) {
    assert.ok(layout.includes(fragment), fragment);
  }
  const account = codeOf(read("src/presentation/client-account.tsx"));
  assert.ok(
    account.includes(
      '{link.area === "consultations" ? <PendingChip /> : null}',
    ),
  );
  // DEV-001 release 6 (pass 17a): the navigation is the account's own
  // (ClientNavigation), drawn by a page on its own or by the shell.
  assert.equal(account.match(/<PendingChip \/>/g).length, 1);
  assert.match(
    codeOf(read("src/presentation/client-shell.tsx")),
    /<ClientNavigation area=\{area\} \/>/,
  );
  const chip = codeOf(read("src/presentation/client-navigation-count.tsx"));
  assert.doesNotMatch(
    chip,
    /fetch\(|localStorage|sessionStorage|\bstyle=|dangerouslySetInnerHTML|import\s.*application/,
  );
});

test("P10-7. consultation rows offer Join once the server reports the window open (ready) or the consultation live, to the consultation page's room; before that a disabled Join described by when it opens (in the viewer's zone); client rows only while upcoming", async () => {
  // The component is a server module; its one import (LocalTime) is the
  // stand-in below, which shows the UTC fallback the real one renders first.
  // DEV-001 release 6 (pass 17a): and the first-party link of its Join,
  // linked as written.
  const source = read("src/presentation/join-window.tsx");
  assert.doesNotMatch(source, /^"use client"/);
  const output = ts.transpileModule(source, {
    fileName: "join-window.tsx",
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  });
  const standIn = join(directory, "join-local-time.mjs");
  writeFileSync(
    standIn,
    "export function LocalTime({ at }) { return `[${at}]`; }",
  );
  const out = join(directory, "join-window.mjs");
  writeFileSync(
    out,
    output.outputText
      .replace('"./local-time.tsx"', `"${pathToFileURL(standIn).href}"`)
      .replace('"./app-link.tsx"', `"${appLink}"`)
      .replace(
        '"react/jsx-runtime"',
        `"${import.meta.resolve("react/jsx-runtime")}"`,
      ),
  );
  const { JoinAction } = await import(pathToFileURL(out).href);
  const render = (props) =>
    renderToStaticMarkup(
      createElement(JoinAction, {
        id: ID(7),
        href: `/client/consultations/${ID(7)}`,
        ...props,
      }),
    );
  assert.equal(
    render({ active: true, opensAt: "2026-12-03T14:50:00.000Z" }),
    `<a class="btn btn-ink btn-sm" href="/client/consultations/${ID(7)}#room">Join</a>`,
  );
  assert.equal(
    render({ active: false, opensAt: "2026-12-03T14:50:00.000Z" }),
    `<button class="btn btn-ink btn-sm" type="button" disabled="" aria-describedby="join-opens-${ID(7)}">Join</button><span class="xs subtle rz-join-note" id="join-opens-${ID(7)}">Join opens at [2026-12-03T14:50:00.000Z]</span>`,
  );
  assert.match(
    render({ active: false, opensAt: null }),
    />Join opens when the room opens<\/span>$/,
  );
  const attorney = codeOf(read("app/attorney/consultations/page.tsx"));
  assert.match(
    attorney,
    /<JoinAction\s+id=\{entry\.id\}\s+href=\{attorneyConsultationPathFor\(entry\.id\)\}\s+active=\{\s+displayStateOf\(entry\) === "ready" \|\|\s+displayStateOf\(entry\) === "live"\s+\}\s+opensAt=\{entry\.opensAt\}\s+\/>/,
  );
  const client = codeOf(read("app/client/consultations/page.tsx"));
  assert.match(
    client,
    /<JoinAction\s+id=\{entry\.id\}\s+href=\{`\/client\/consultations\/\$\{entry\.id\}`\}\s+active=\{shown === "live" \|\| shown === "ready"\}\s+opensAt=\{entry\.opensAt\}\s+\/>/,
  );
  assert.match(
    client,
    /\{shown === "live" \|\|\s+shown === "ready" \|\|\s+shown === "created" \|\|\s+shown === "scheduled" \? \(/,
  );
});

test("P10-8. Account security's 'Send reset link' posts only the signed-in email address (the account standing read) to the existing password recovery action, and shows exactly the forgot-password page's neutral messages; without that address the page keeps its note", () => {
  const form = read("app/client/settings/security/forms.tsx");
  assert.match(form, /^"use client";\n/);
  const code = codeOf(form);
  assert.ok(
    code.includes(
      'import { requestRecovery } from "../../../forgot-password/actions.ts";',
    ),
  );
  assert.ok(
    code.includes(
      "const [state, formAction, pending] = useActionState(\n    requestRecovery,\n    INITIAL_RECOVERY_REQUEST_STATE,\n  );",
    ),
  );
  assert.deepEqual(
    [...code.matchAll(/\bname="([^"]+)"/g)].map((m) => m[1]),
    ["email"],
  );
  assert.ok(
    code.includes('<input type="hidden" name="email" value={email} />'),
  );
  // The same neutral messages as the forgot-password page, word for word.
  const flat = (text) =>
    text
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const recovery = flat(read("app/forgot-password/page.tsx"));
  for (const message of [
    "If this email address belongs to an account, a recovery link has been requested for it. Delivery isn&apos;t guaranteed. Open the link in this browser, and request a new one if no email arrives.",
    "Password recovery isn&apos;t available right now. Please try again later.",
    "Some details need attention before you can request a recovery link.",
  ]) {
    assert.ok(recovery.includes(message), message);
    assert.ok(flat(form).includes(message), message);
  }
  assert.doesNotMatch(code, /\bsent\b(?! to)|delivered|fetch\(|\bstyle=/i);
  const page = codeOf(read("app/client/settings/security/page.tsx"));
  assert.ok(
    page.includes(
      "const standing = await resolveAccountStanding(ACCOUNT_STANDING_SOURCES);",
    ),
  );
  assert.ok(page.includes("<SendResetLink email={standing.email} />"));
  assert.match(
    page,
    /\{standing\.status === "ready" \? \([\s\S]*<SendResetLink[\s\S]*\) : \([\s\S]*\{SIGN_IN_SECURITY_NOTE\}[\s\S]*\)\}/,
  );
});
