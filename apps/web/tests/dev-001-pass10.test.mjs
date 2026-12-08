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
  // DEV-001 release 6 staging fixes (F6): the viewer's preferred zone
  // (none outside an attorney workspace).
  "./local-time.tsx":
    'export function zoneAbbreviation() { throw new Error("not on the server"); }\nexport function useViewerZone() { return undefined; }',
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

// DEV-001 release 6 (pass 17b) re-pin (the owner's directive: restore the
// reference's scheduling workflow; decision register row 39): the slot
// calendar of the Review and the profile's GET form are gone. The profile's
// booking panel (src/presentation/booking-panel.tsx) is the reference's
// client state machine with the database's own bookable start times, and
// the Review summarises exactly the choice made there. The four checks below
// pin the successors as strictly; tests/dev-001-release6-pass17b.test.mjs
// renders and exercises them.

test("P10-1. the booking panel groups the answered start times by the viewer's day (UTC on the server and the first render), one time button per start of the chosen date with the chosen one marked, the dates as the reference's day buttons; no radio input or form field carries a date or a time", () => {
  const panel = read("src/presentation/booking-panel.tsx");
  const code = codeOf(panel);
  assert.match(panel, /^"use client";\n/);
  // UTC until the browser names its zone, then the viewer's own.
  assert.ok(
    code.includes('}>({ zone: "UTC", label: "Times in UTC", ready: false });'),
  );
  assert.ok(code.includes('label: zoneLabelText("Times in", true),'));
  // Grouped by the viewer's day, inside the shown month.
  assert.ok(
    code.includes("const key = dayKeyOf(Date.parse(item.start), zone);"),
  );
  // One radio button per start, the chosen one .on. DEV-001 release 6
  // staging fixes (owner direction 2026-12-07) re-pin: a start whose
  // attorney time differs also carries .rz-bp-dz (its second line).
  assert.match(
    code,
    /className=\{\[\n\s+"slot",\n\s+start === slot \? "on" : "",\n\s+slotOthers\[index\] === null \? "" : "rz-bp-dz",\n\s+\]\n\s+\.filter\(Boolean\)\n\s+\.join\(" "\)\}/,
  );
  assert.ok(code.includes('role="radio"'));
  assert.ok(code.includes("aria-checked={start === slot}"));
  // The dates are the reference's day buttons.
  assert.match(
    code,
    /"d",\n\s+cell\.available \? "av" : "",\n\s+cell\.today \? "today" : "",\n\s+cell\.selected \? "sel" : "",/,
  );
  assert.doesNotMatch(code, /type="radio"|name="day"|name="slot-day"/);
  assert.doesNotMatch(
    code,
    /\bstyle=\{|dangerouslySetInnerHTML|localStorage|sessionStorage/,
  );
});

test("P10-2. the booking panel's Continue posts exactly the selection's own fields for the tab's path, the option value, the listed price shown and, for Schedule, the exact start (a UTC minute) to the booking continuation's server action; nothing is booked or priced", () => {
  const code = codeOf(read("src/presentation/booking-panel.tsx"));
  assert.deepEqual(
    [...code.matchAll(/\bname="([^"]+)"/g)].map((m) => m[1]),
    ["option", "price", "slot"],
  );
  assert.ok(
    code.includes(
      '<input key={field} type="hidden" name={field} value={value} />',
    ),
  );
  assert.ok(
    code.includes(
      'continuation.kind === "action" && tab !== ""\n      ? continuation.fields[tab]\n      : null;',
    ),
  );
  assert.ok(
    code.includes(
      '{isSched && slot !== null ? (\n              <input type="hidden" name="slot" value={slotKeyOf(slot)} />',
    ),
  );
  assert.doesNotMatch(code, /SELECTION_PATH|request_create|referral_create/);
  // DEV-001 release 6 staging fixes (P4): the hold period comes from the
  // jurisdiction's policy (public_jurisdiction_hold_period), with an honest
  // "per policy" line when unset; the placeholder is gone.
  assert.ok(!code.includes("[Hold period — per policy]"));
  assert.ok(code.includes("{holdPeriodText(holdPeriod)}"));
});

test("P10-3. the Review page's date is a real calendar date or nothing; the Review draws no calendar and offers no start time: it shows exactly the start chosen", () => {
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
  assert.doesNotMatch(review, /SlotCalendar|slotStarts|initialDay/);
  // DEV-001 release 6 staging fixes (P4 4.6) re-pin: the chosen start as
  // the dual-zone line ("(your time) · … for {first}").
  assert.match(
    review,
    /<DualZoneTime\s+at=\{slotStart\}\s+otherZone=\{attorneyZone\}\s+otherName=\{attorneyFirst\}\s+style="slot"\s+\/>/,
  );
  // The confirmation never carries the date.
  assert.doesNotMatch(
    codeOf(read("app/client/requests/new/forms.tsx")),
    /\bday\b/,
  );
});

test("P10-4. the profile's tabs are client state for a path the attorney can book now; each path's Continue fields are that path's own profile selection; no start time is read on the profile page itself", () => {
  const screen = codeOf(
    read("app/(public)/attorneys/[attorney]/profile-screen.tsx"),
  );
  assert.ok(
    screen.includes(
      "const talkNow =\n    jurisdictionId !== null && profile.availableNow && offers.length > 0;",
    ),
  );
  assert.ok(
    screen.includes(
      "const schedule =\n    jurisdictionId !== null && view.nextStart !== null && offers.length > 0;",
    ),
  );
  assert.match(
    screen,
    /instant: talkNow\n\s+\? selectionFields\(\n\s+profileSelectionOf\(\n\s+attorney,\n\s+jurisdictionId,\n\s+context,\n\s+"instant",/,
  );
  assert.match(
    screen,
    /scheduled: schedule\n\s+\? selectionFields\(\n\s+profileSelectionOf\(\n\s+attorney,\n\s+jurisdictionId,\n\s+context,\n\s+"scheduled",/,
  );
  assert.doesNotMatch(
    screen,
    /slotStarts|request_slot_starts|bookingStarts|resolveBookingStarts|selectionPath\(/,
  );
  assert.doesNotMatch(screen, /\bstyle=\{|dangerouslySetInnerHTML/);
  const panel = codeOf(read("src/presentation/booking-panel.tsx"));
  assert.match(panel, /role="tab"\n\s+id="pm-tab-instant"/);
  assert.match(panel, /role="tab"\n\s+id="pm-tab-scheduled"/);
  assert.ok(panel.includes("window.history.replaceState("));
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
  // DEV-001 release 6 staging fixes (P3) re-pin: and the time change row's
  // badge of its new time (three).
  assert.equal(dashboard.match(/<LocalDateBadge timestamp=/g).length, 3);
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
  // DEV-001 release 6 pass 18e: the number shown, the word kept for
  // assistive technology (the same text, the same count).
  assert.equal(
    render("2"),
    '<nav><span class="cx-ct">2<span class="cx-ct__word"> pending</span></span></nav>',
  );
  assert.equal(
    render("25+"),
    '<nav><span class="cx-ct">25+<span class="cx-ct__word"> pending</span></span></nav>',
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
    // which wraps the pages. DEV-001 release 6 (pass 17b2) re-pin: the shell
    // also takes the admitted client's account view and the streamed bell
    // (its header's pill reads the same count).
    // DEV-001 release 6 (pass 18b) re-pin: and the account avatar menu.
    '<ClientPendingCount pending={pendingCountOf(open)}> <ClientShell session={shell.session} signOut={signOut} navigation={open.status === "ready"} account={ summary === null ? null : clientAccountViewOf(summary.displayName, summary.email) } menu={menu} bell={ <Suspense fallback={null}> <ClientBell /> </Suspense> } > {children} </ClientShell> </ClientPendingCount>',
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
  // DEV-001 release 6 (pass 17b2) re-pin: with the admitted client's
  // account block; and the header's pill reads the same count (PendingPill),
  // once, beside My consultations.
  const shellCode = codeOf(read("src/presentation/client-shell.tsx"));
  assert.match(
    shellCode,
    /<ClientNavigation area=\{area\} account=\{client\} \/>/,
  );
  assert.equal(shellCode.match(/<PendingPill \/>/g).length, 1);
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
