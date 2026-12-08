// DEV-001 release 5, pass 16e (the hosted E2E of release 4 on Staging, r118):
// administrators and attorneys never appear as clients in their frames (D1,
// O4); the attorney Overview says first whether the attorney is listed (D2);
// the staff record's readiness lines wrap (D3); the booking continuation goes
// straight to "Sign in to send your request" and, when the legal matter is
// unambiguous, on to the request review after sign-in (D4); "Add weekly
// hours" means weekly hours (D5); the Overview's words, dates and counts
// (D6); "Sign in" everywhere (O1); "legal matter" in client-facing text
// (O2); a prefilled name is not an unsaved change (O3); and a plain new
// licence claim with the number of a withdrawn one names it for staff (the
// pass-16d follow-up). Synthetic data only.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import { listingSummaryOf } from "../src/application/attorney-listing.ts";
import { hasWeeklyHours } from "../src/application/attorney-schedule.ts";
import { continuedSignInOf } from "../src/application/booking-continuation.ts";
import {
  NO_BOOKING_CHOICE,
  resolveSelection,
  selectionOf,
} from "../src/application/discovery.ts";
import { resolveStaffReview } from "../src/application/staff-verification.ts";
import {
  accountMenuLinksOf,
  accountSummaryOf,
  workspacesOf,
} from "../src/application/workspace-routing.ts";
import { selectionMessage } from "../src/presentation/discovery-labels.ts";
import { gapText, listedInText } from "../src/presentation/listing-labels.ts";
import {
  availabilityText,
  calendarDateWords,
  countText,
  evidenceAgedText,
  instantText,
  lapsedText,
  nextDateText,
  openComplaintsText,
  openFindingsText,
  unacknowledgedText,
} from "../src/presentation/workspace-labels.ts";
import {
  addAttorney,
  addEvidence,
  addGrant,
  addJurisdiction,
  addLicense,
  addStaff,
  createWorld,
  staffReadsFor,
  staffSources,
} from "./m4-fixtures.mjs";
import { appLinkNavigation, writeAppLink } from "./app-link-fixture.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const flat = (source) => codeOf(source).replace(/\s+/g, " ");
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const rows = (list) => ({ kind: "rows", rows: list });

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-16e-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const jsxRuntime = import.meta.resolve("react/jsx-runtime");
const react = import.meta.resolve("react");
const loaded = new Map();
// DEV-001 release 6 (pass 17a): the interface's first-party link, linked to
// the stand-ins of next/link and next/navigation (./app-link-fixture.mjs).
const appLink = writeAppLink(directory);

// A presentation module transpiled as written, its .tsx imports likewise and
// its .ts imports as the real files.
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
      // DEV-001 release 6 (pass 17a): the router's stand-in (the autosave
      // and the profile editor follow their links with the App Router).
      if (specifier === "next/navigation") {
        return `${keyword}"${appLinkNavigation(directory)}"`;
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

function ready(overrides = {}) {
  return {
    status: "ready",
    email: "member@example.invalid",
    displayName: "Synthetic Member",
    accountState: "active",
    registrationPath: "client",
    staff: false,
    client: true,
    attorney: null,
    informationRequests: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// D1 and O4: no client workspace in the staff and attorney frames
// ---------------------------------------------------------------------------

test("P16E-1. the staff frame, the attorney frame and a staff or attorney account's step-up and setup pages list no client workspace (the owner's directive: administrators must not appear as clients); the client area still lists the other workspaces, and the account page lists every one, the client workspace included", async () => {
  const labels = (summary) => summary.workspaces.map((w) => w.label);
  // QA-02: staff with a client profile.
  const qa02 = ready({ staff: true, client: true });
  assert.deepEqual(labels(accountSummaryOf(qa02, "staff")), []);
  assert.deepEqual(labels(accountSummaryOf(qa02, null)), []);
  assert.equal(accountSummaryOf(qa02, "staff").role, "Staff account");
  // An approved attorney with a client profile, in the attorney frame and on
  // the account pages (the attorney step-up page among them).
  const attorney = ready({ attorney: "approved", client: true });
  assert.deepEqual(labels(accountSummaryOf(attorney, "attorney")), []);
  assert.deepEqual(labels(accountSummaryOf(attorney, null)), []);
  assert.equal(accountSummaryOf(attorney, null).role, "Attorney account");
  // An applicant (the application frame is the attorney area too).
  assert.deepEqual(
    labels(accountSummaryOf(ready({ attorney: "in-progress" }), "attorney")),
    [],
  );
  // Several roles: the other professional workspace stays listed.
  const all = ready({ staff: true, attorney: "approved", client: true });
  assert.deepEqual(labels(accountSummaryOf(all, "staff")), [
    "Attorney workspace",
  ]);
  assert.deepEqual(labels(accountSummaryOf(all, "attorney")), [
    "Staff workspace",
  ]);
  // The client area and a client-only account are unchanged.
  assert.deepEqual(labels(accountSummaryOf(all, "client")), [
    "Staff workspace",
    "Attorney workspace",
  ]);
  assert.deepEqual(labels(accountSummaryOf(ready(), "client")), []);
  assert.deepEqual(
    labels(accountSummaryOf(ready({ registrationPath: "attorney" }), "client")),
    ["Attorney application"],
  );
  // The account page lists every workspace the account holds.
  assert.deepEqual(
    workspacesOf(qa02).map((w) => [w.href, w.label]),
    [
      ["/staff", "Staff workspace"],
      ["/client", "Client workspace"],
    ],
  );
  const account = codeOf(read("app/account/page.tsx"));
  assert.ok(account.includes("const workspaces = workspacesOf(standing);"));
  assert.ok(account.includes("{workspaces.map((workspace, index) => ("));
  // The strip as drawn: no client link, the account page and sign-out kept.
  // DEV-001 release 6 (pass 18b) re-pin: the strip's Account link and
  // sign-out are in the account avatar menu, built from the same standing
  // (accountMenuLinksOf, as app/account/strip.tsx builds it) and drawn here
  // as the strip draws it; the menu lists no client link either.
  const { AccountStrip } = await load("src/presentation/account-strip.tsx");
  const { AccountMenu } = await load("src/presentation/account-menu.tsx");
  const { accountMenuViewOf } = await load(
    "src/presentation/account-menu-view.ts",
  );
  for (const [standing, area] of [
    [qa02, "staff"],
    [qa02, null],
    [attorney, "attorney"],
    [attorney, null],
  ]) {
    const summary = accountSummaryOf(standing, area);
    const html = renderToStaticMarkup(
      createElement(AccountStrip, {
        view: summary,
        menu: createElement(AccountMenu, {
          view: accountMenuViewOf(summary, accountMenuLinksOf(standing, area)),
          signOut: async () => {},
          variant: "strip",
        }),
      }),
    );
    assert.doesNotMatch(html, /href="\/client|Client workspace/, `${area}`);
    assert.ok(html.includes('href="/account"'));
    assert.ok(html.includes(">Sign out</button>"));
  }
  // The frames and their gates are unchanged: each draws the strip for its
  // own area, the staff layout still asks the step-up gate first.
  const staffLayout = codeOf(read("app/staff/layout.tsx"));
  assert.ok(staffLayout.includes('await steppedUp("staff")'));
  // DEV-001 release 6 pass 18d re-pin: the strip without a staff home stays
  // the plain one; with a staff home it also carries the staff bell and the
  // notifications page. Still exactly two strips, both for the staff area.
  assert.equal(staffLayout.match(/<SignedInStrip area="staff" \/>/g).length, 1);
  assert.equal(
    staffLayout.match(/<SignedInStrip\s+area="staff"\s+notifications=\{/g)
      .length,
    1,
  );
  assert.equal(staffLayout.match(/<SignedInStrip\b/g).length, 2);
  assert.ok(
    codeOf(read("app/attorney/layout.tsx")).includes('area="attorney"'),
  );
  assert.ok(
    codeOf(read("app/account/layout.tsx")).includes(
      "<SignedInStrip area={null} />",
    ),
  );
  const routing = codeOf(read("src/application/workspace-routing.ts"));
  assert.ok(
    routing.includes(
      'const professional = role === "staff" || role === "attorney";',
    ),
  );
  assert.ok(
    routing.includes(
      'link.role !== role && !(professional && link.role === "client"),',
    ),
  );
});

// ---------------------------------------------------------------------------
// D2: the Overview says whether the attorney is listed
// ---------------------------------------------------------------------------

const readinessRow = (jurisdictionId, overrides = {}) => ({
  jurisdictionId,
  waitlist: false,
  paused: false,
  listed: false,
  namePresentable: true,
  assessment: "eligible",
  factors: [],
  practiceAreas: [],
  publicOffers: 1,
  offeredWindow: true,
  ...overrides,
});
const ownListing = (n, name, readiness, profile = { status: "not-found" }) => ({
  jurisdictionId: id(n),
  jurisdiction: name,
  waitlist: readiness?.waitlist ?? false,
  profile,
  readiness,
});
const listingsView = (listings) => ({
  status: "ready",
  attorneyId: id(9),
  stage: "approved",
  eligibility: [],
  listings,
  licenses: [],
});

test("P16E-2. the Overview's listing card: listed in each jurisdiction the readiness read lists (the public profile read only when the readiness read could not answer), or not listed yet with what keeps each jurisdiction unlisted, the waitlist and a paused jurisdiction in their own words; nothing guessed when a read could not answer", () => {
  const listedA = ownListing(
    1,
    "Synthetic State A",
    readinessRow(id(1), { listed: true }),
  );
  const listedB = ownListing(2, "Synthetic State B", null, {
    status: "ready",
    offers: [],
  });
  const waitlisted = ownListing(
    3,
    "Synthetic State C",
    readinessRow(id(3), { waitlist: true }),
  );
  const paused = ownListing(
    4,
    "Synthetic State D",
    readinessRow(id(4), { paused: true }),
  );
  const unknown = ownListing(5, "Synthetic State E", null);
  const summary = listingSummaryOf(
    listingsView([listedA, listedB, waitlisted, paused, unknown]),
  );
  assert.deepEqual(
    summary.listed.map((l) => l.jurisdiction),
    ["Synthetic State A", "Synthetic State B"],
  );
  assert.deepEqual(
    summary.notListed.map(({ listing, gaps }) => [listing.jurisdiction, gaps]),
    [
      ["Synthetic State C", [{ kind: "waitlist" }]],
      ["Synthetic State D", [{ kind: "paused" }]],
      ["Synthetic State E", null],
    ],
  );
  assert.equal(
    listedInText(summary.listed.map((l) => l.jurisdiction)),
    "Listed in Synthetic State A and Synthetic State B",
  );
  assert.equal(listedInText(["A"]), "Listed in A");
  assert.equal(listedInText(["A", "B", "C"]), "Listed in A, B and C");
  const words = (gap, jurisdiction) =>
    gapText(gap, { jurisdiction, approved: true, licenseNumber: () => null });
  assert.equal(
    words({ kind: "waitlist" }, "Synthetic State C").title,
    "Rosuno isn’t open to clients in Synthetic State C yet",
  );
  assert.equal(
    words({ kind: "paused" }, "Synthetic State D").title,
    "Rosuno isn’t taking requests in Synthetic State D right now",
  );
  // Not listed anywhere, with a gap to act on; and no licence at all.
  const unlisted = listingSummaryOf(
    listingsView([
      ownListing(
        1,
        "Synthetic State A",
        readinessRow(id(1), { namePresentable: false }),
      ),
    ]),
  );
  assert.equal(unlisted.listed.length, 0);
  assert.deepEqual(unlisted.notListed[0].gaps, [{ kind: "name" }]);
  assert.deepEqual(listingSummaryOf(listingsView([])), {
    listed: [],
    notListed: [],
  });
  // A read that could not answer is no answer.
  assert.equal(listingSummaryOf(null), null);
  assert.equal(listingSummaryOf({ status: "unavailable" }), null);
  // DEV-001 release 6 (pass 18a) re-pin, equally strict: the activation
  // panel comes first, above the Overview grid, from the reads the page
  // makes once; listed and listable jurisdictions, the waitlist and a paused
  // jurisdiction are worded there (the latter only in the listing line,
  // never as an action), and the links that said "see what's missing" open
  // the panel.
  const page = codeOf(read("app/attorney/dashboard/page.tsx"));
  const card = page.indexOf("<ActivationPanel\n");
  assert.ok(card > 0 && card < page.indexOf('<div className="w-ov">'));
  assert.equal(page.match(/<ActivationPanel\b/g).length, 1);
  assert.equal(page.match(/resolveMarketplaceActivation\(/g).length, 1);
  const checklist = codeOf(read("src/application/activation-checklist.ts"));
  for (const text of [
    "{ ok: true, text: `Listed in ${names(listedNames)}.` }",
    "text: `Eligible to be listed in ${names(listableNames)} once you go live.`,",
    '"Whether you can be listed can\'t be checked right now."',
    '"Listing paused: clients don\'t see you until you go live again."',
  ]) {
    assert.ok(checklist.includes(text), text);
  }
  const panel = codeOf(read("src/presentation/activation-panel.tsx"));
  assert.ok(panel.includes('id = "activation",'));
  assert.ok(panel.includes("<dt>Public listing</dt>"));
  assert.ok(panel.includes("<dt>Consultation booking</dt>"));
  assert.ok(
    read("app/attorney/presence.tsx").includes(
      'href="/attorney/dashboard#activation"',
    ),
  );
  assert.ok(
    read("app/attorney/compliance/page.tsx").includes(
      'href="/attorney/dashboard#activation"',
    ),
  );
  const css = read("app/styles/product-attorney.css");
  // The page's own column (gap) spaces the card from the grid below it.
  assert.match(
    css,
    /\.aw \.aw-page \{\n {2}display: flex;\n {2}flex-direction: column;\n {2}gap: 16px;\n\}/,
  );
  assert.match(
    css,
    /\.rz\.rz-act \{\n {2}display: flex;\n {2}flex-direction: column;/,
  );
  assert.doesNotMatch(page, /style=\{|dangerouslySetInnerHTML/);
});

// ---------------------------------------------------------------------------
// D3: the staff record's readiness lines wrap
// ---------------------------------------------------------------------------

test("P16E-3. each 'What remains before listing' line, its link and its outcome included, wraps inside its card at any width", () => {
  const css = read("app/styles/product-staff.css");
  assert.match(
    css,
    /\.W\.st \.st-checks \.st-link \{\n {2}white-space: normal;\n\}/,
  );
  assert.match(
    css,
    /\.W\.st \.st-checks > li \{\n {2}min-width: 0;\n {2}max-width: 100%;\n {2}overflow-wrap: break-word;\n\}/,
  );
  assert.ok(
    read("app/staff/verification/record.tsx").includes(
      '"Practice area authorised (needed for practice-area filters only)"',
    ),
  );
});

// ---------------------------------------------------------------------------
// D4: the booking continuation
// ---------------------------------------------------------------------------

const ACCOUNT = id(101);
const USER = id(201);
const CLIENT = id(301);
const INTAKE = id(401);
const SECOND = id(402);
const ATTORNEY = id(501);
const J_A = id(601);
const REFERRAL = id(801);
const T = (minute) =>
  `2026-11-18T10:${String(minute).padStart(2, "0")}:00+00:00`;
const answer = (outcome, value = null) => ({ kind: "answer", outcome, value });

function discovery(overrides = {}) {
  const calls = [];
  const state = {
    subject: ACCOUNT,
    contexts: ["client"],
    intakes: [
      {
        id: INTAKE,
        client_id: CLIENT,
        state: "submitted",
        created_at: T(5),
        closed_at: null,
      },
      {
        id: id(403),
        client_id: CLIENT,
        state: "draft",
        created_at: T(3),
        closed_at: null,
      },
    ],
    profile: [
      {
        attorney_id: ATTORNEY,
        display_name: "Synthetic Attorney 1",
        headline: null,
        bio: null,
        years_experience: 4,
        jurisdictions: [{ id: J_A, code: "SYN_A", name: "Synthetic A" }],
        practice_areas: [],
        available_now: false,
        upcoming_windows: [],
        // DEV-001 release 6 staging fixes re-pin: the scheduling zone.
        scheduling_timezone_name: null,
      },
    ],
    createAnswer: answer("created", REFERRAL),
    matches: null,
    matterReads: [],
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
        rows(
          a === ACCOUNT
            ? [{ id: USER, auth_user_id: ACCOUNT, account_state: "active" }]
            : [],
        ),
      clientProfilesOf: async (u) =>
        rows(u === USER ? [{ id: CLIENT, user_id: USER }] : []),
      intakesOf: async (c, offset, count) =>
        rows(
          state.intakes
            .filter((i) => i.client_id === c)
            .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
            .slice(offset, offset + count),
        ),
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
      profile: async (attorney, jurisdiction) => {
        calls.push(["profile", attorney, jurisdiction]);
        return rows(state.profile);
      },
      environmentIdentity: async () => {
        calls.push(["environmentIdentity"]);
        return rows([{ environment_class: "development", project_ref: null }]);
      },
      // DEV-001 release 6 staging fixes (D-B): which open legal matters the
      // attorney can be booked for (all of them unless a case says which).
      ...(state.matches === "absent"
        ? {}
        : {
            bookingMatters: async (attorney, jurisdiction, intakeIds) => {
              state.matterReads.push([attorney, jurisdiction, [...intakeIds]]);
              return rows(
                (state.matches ?? intakeIds)
                  .filter((intake) => intakeIds.includes(intake))
                  .map((intake) => ({ intake_id: intake })),
              );
            },
          }),
    }),
    writes: async () => ({
      createReferral: async (input) => {
        calls.push(["createReferral", input]);
        return state.createAnswer;
      },
    }),
    environment: () => ({
      configuredClass: "development",
      expectedProjectRef: null,
    }),
  };
  return { sources, calls, state };
}

const SCHEDULED = `/find-an-attorney/select?attorney=${ATTORNEY}&jurisdiction=${J_A}&availability=any&page=1&path=scheduled&option=video-30&day=2026-12-01`;

test("P16E-4. after a confirmed sign-in, a booking continuation that names how soon goes on to the request review when the client has exactly one open legal matter: the selection is decided as its page decides it and recorded exactly as its form posts it, and the review keeps the booking choice; anything else keeps the checked destination (the selection page)", async () => {
  // One open legal matter (a draft is not open): recorded, then the review.
  const one = discovery();
  assert.deepEqual(await continuedSignInOf(one.sources, SCHEDULED), {
    destination: `/client/requests/new?referral=${REFERRAL}&option=video-30&day=2026-12-01`,
    selection: "created",
  });
  assert.deepEqual(one.calls, [
    ["profile", ATTORNEY, J_A],
    ["environmentIdentity"],
    [
      "createReferral",
      {
        intakeId: INTAKE,
        attorneyId: ATTORNEY,
        jurisdictionId: J_A,
        practiceAreaId: null,
        path: "scheduled",
        availability: "any",
        page: 1,
        refinements: {
          modality: null,
          durationMinutes: null,
          maxPriceMinor: null,
        },
      },
    ],
  ]);
  // The open legal matter was checked against the attorney's approved
  // practice areas in the jurisdiction before anything was recorded.
  assert.deepEqual(one.state.matterReads, [[ATTORNEY, J_A, [INTAKE]]]);
  // DEV-001 release 6 staging fixes (D-B): an open legal matter the attorney
  // cannot be booked for, or one whose match could not be read, is never
  // attached: the selection page decides, and nothing is recorded.
  for (const matches of [[], "absent"]) {
    const h = discovery({ matches });
    assert.deepEqual(await continuedSignInOf(h.sources, SCHEDULED), {
      destination: SCHEDULED,
      selection: null,
    });
    assert.equal(
      h.calls.some(([name]) => name === "createReferral"),
      false,
      JSON.stringify(matches),
    );
  }
  // Two open legal matters of which only one matches: still the select step,
  // which offers only the matching one and says one was left out.
  const mixed = discovery({
    intakes: [
      {
        id: INTAKE,
        client_id: CLIENT,
        state: "submitted",
        created_at: T(5),
        closed_at: null,
      },
      {
        id: SECOND,
        client_id: CLIENT,
        state: "active",
        created_at: T(4),
        closed_at: null,
      },
    ],
    matches: [SECOND],
  });
  assert.deepEqual(await continuedSignInOf(mixed.sources, SCHEDULED), {
    destination: SCHEDULED,
    selection: null,
  });
  const mixedView = await resolveSelection(
    mixed.sources,
    selectionOf(
      Object.fromEntries(new URLSearchParams(SCHEDULED.split("?")[1])),
    ),
    NO_BOOKING_CHOICE,
  );
  assert.equal(mixedView.status, "ready");
  assert.deepEqual(
    mixedView.intakes.map((intake) => intake.id),
    [SECOND],
  );
  assert.equal(mixedView.matterMatch, "known");
  assert.equal(mixedView.unmatchedIntakes, 1);
  // Without a booking choice the review has none either.
  const plain = discovery();
  const instant = `/find-an-attorney/select?attorney=${ATTORNEY}&jurisdiction=${J_A}&availability=instant&page=2&path=instant`;
  assert.equal(
    (await continuedSignInOf(plain.sources, instant)).destination,
    `/client/requests/new?referral=${REFERRAL}`,
  );
  assert.equal(plain.calls.at(-1)[1].path, "instant");
  // Nothing is asked for anything but the canonical selection path that
  // already says how soon.
  for (const destination of [
    "/workspace",
    "/attorney/dashboard",
    `/find-an-attorney/select?attorney=${ATTORNEY}&jurisdiction=${J_A}&availability=any&page=1`,
    `/find-an-attorney/select?jurisdiction=${J_A}&attorney=${ATTORNEY}&availability=any&page=1&path=scheduled`,
    `/find-an-attorney/select?attorney=${ATTORNEY}&jurisdiction=${J_A}&availability=any&page=1&path=scheduled&path=instant`,
    `/find-an-attorney/select?attorney=${ATTORNEY}&jurisdiction=${J_A}&availability=any&page=1&path=later`,
    `https://elsewhere.invalid/find-an-attorney/select?attorney=${ATTORNEY}`,
  ]) {
    const h = discovery();
    assert.deepEqual(await continuedSignInOf(h.sources, destination), {
      destination,
      selection: null,
    });
    assert.deepEqual(h.calls, [], destination);
  }
  // Two open legal matters, or more than one page of them: the select step.
  const two = discovery({
    intakes: [
      {
        id: INTAKE,
        client_id: CLIENT,
        state: "submitted",
        created_at: T(5),
        closed_at: null,
      },
      {
        id: SECOND,
        client_id: CLIENT,
        state: "active",
        created_at: T(4),
        closed_at: null,
      },
    ],
  });
  assert.deepEqual(await continuedSignInOf(two.sources, SCHEDULED), {
    destination: SCHEDULED,
    selection: null,
  });
  assert.equal(
    two.calls.some(([name]) => name === "createReferral"),
    false,
  );
  // The newest legal matter is the only open one on the first page, but an
  // older page exists, so whether it is the only open one is not known.
  const many = discovery({
    intakes: Array.from({ length: 30 }, (_, n) => ({
      id: id(1000 + n),
      client_id: CLIENT,
      state: n === 0 ? "submitted" : "closed",
      created_at: new Date(Date.UTC(2026, 10, 30, 10) - n * 3600000)
        .toISOString()
        .replace("Z", "+00:00"),
      closed_at: n === 0 ? null : "2026-11-30T12:00:00+00:00",
    })),
  });
  const shown = await resolveSelection(
    many.sources,
    selectionOf(
      Object.fromEntries(new URLSearchParams(SCHEDULED.split("?")[1])),
    ),
    NO_BOOKING_CHOICE,
  );
  assert.equal(shown.status, "ready");
  assert.deepEqual(
    shown.intakes.map((intake) => intake.id),
    [id(1000)],
  );
  assert.equal(shown.moreIntakes, true);
  many.calls.length = 0;
  const manyAnswer = await continuedSignInOf(many.sources, SCHEDULED);
  assert.equal(manyAnswer.destination, SCHEDULED);
  assert.equal(manyAnswer.selection, null);
  assert.equal(
    many.calls.some(([name]) => name === "createReferral"),
    false,
  );
  // No legal matter, not signed in, not a client, the attorney not listed:
  // nothing is recorded.
  for (const overrides of [
    { intakes: [] },
    { subject: null },
    { contexts: ["attorney"] },
    { profile: [] },
  ]) {
    const h = discovery(overrides);
    assert.deepEqual(await continuedSignInOf(h.sources, SCHEDULED), {
      destination: SCHEDULED,
      selection: null,
    });
    assert.equal(
      h.calls.some(([name]) => name === "createReferral"),
      false,
      JSON.stringify(overrides),
    );
  }
  // A selection not recorded keeps the selection page and says why.
  for (const [given, status] of [
    [answer("rate_limited"), "rate-limited"],
    [answer("not_available"), "not-available"],
    [{ kind: "unreadable" }, "outcome-unknown"],
    [{ kind: "rejected" }, "unavailable"],
    [answer("created", "not-a-uuid"), "outcome-unknown"],
  ]) {
    const h = discovery({ createAnswer: given });
    assert.deepEqual(await continuedSignInOf(h.sources, SCHEDULED), {
      destination: SCHEDULED,
      selection: status,
    });
  }
  // A throwing source never throws out of it.
  const broken = discovery();
  broken.sources.reads = async () => {
    throw new Error("synthetic");
  };
  assert.deepEqual(await continuedSignInOf(broken.sources, SCHEDULED), {
    destination: SCHEDULED,
    selection: null,
  });
  // The module decides through the selection page's and form's own use
  // cases only, and touches nothing else.
  const module = codeOf(read("src/application/booking-continuation.ts"));
  assert.equal(module.match(/await resolveSelection\(/g).length, 1);
  assert.equal(module.match(/await createReferral\(/g).length, 1);
  assert.doesNotMatch(
    module,
    /\.rpc\(|\.from\(|createClient|service_role|cookies|headers/,
  );
  // A signed-out visitor goes straight to "Sign in to send your request".
  const page = codeOf(read("app/(public)/find-an-attorney/select/page.tsx"));
  assert.ok(
    page.includes(
      'if (view.status === "sign-in-required") {\n    redirect(view.signInHref);\n  }',
    ),
  );
  assert.ok(
    page.includes('import { notFound, redirect } from "next/navigation";'),
  );
  assert.doesNotMatch(
    page,
    /Sign in to your client account to select this attorney/,
  );
  const { signInEntryOf } =
    await import("../src/presentation/sign-in-entry.ts");
  const entry = signInEntryOf(SCHEDULED);
  assert.equal(entry.title, "Sign in to send your request");
  assert.equal(entry.lead, "Your attorney and consultation choices are kept.");
  assert.doesNotMatch(`${entry.title} ${entry.lead}`, /client account/i);
  // The sign-in action asks the continuation only after a confirmed sign-in.
  const action = codeOf(read("app/sign-in/actions.ts"));
  const signedIn = action.indexOf('if (state.status === "signed-in") {');
  assert.ok(
    signedIn > 0 && signedIn < action.indexOf("await continuedSignInOf("),
  );
});

// ---------------------------------------------------------------------------
// D5: "Add weekly hours" means weekly hours
// ---------------------------------------------------------------------------

test("P16E-5. 'Add weekly hours' is done only with a weekly rule: a date's extra hours alone are not weekly hours, on the Overview, the Public profile and the applicant workspace alike", () => {
  const rule = (kind) => ({
    id: id(kind === "recurring" ? 1 : 2),
    kind,
    timezone: "UTC",
    weekday: kind === "recurring" ? 2 : null,
    date: kind === "recurring" ? null : "2026-12-01",
    startTime: "13:00",
    endTime: "22:00",
    effectiveFrom: kind === "recurring" ? "2026-11-01" : null,
    effectiveUntil: null,
  });
  assert.equal(hasWeeklyHours([]), false);
  assert.equal(hasWeeklyHours([rule("one_time")]), false);
  assert.equal(hasWeeklyHours([rule("recurring")]), true);
  assert.equal(hasWeeklyHours([rule("one_time"), rule("recurring")]), true);
  // DEV-001 release 6 (pass 18a) re-pin: the Overview and the applicant
  // workspace hand the checklist weekly hours only (hasWeeklyHours), and the
  // database's own readiness counts active weekly rules only.
  const dashboard = codeOf(read("app/attorney/dashboard/page.tsx"));
  assert.ok(
    dashboard.includes(
      'kept.schedule?.status === "ready"\n              ? hasWeeklyHours(kept.schedule.rules)\n              : null,',
    ),
  );
  const application = codeOf(read("app/attorney/application/page.tsx"));
  assert.equal(
    application.match(
      /const hoursDone =\n {4}schedule !== null &&\n {4}schedule\.status === "ready" &&\n {4}hasWeeklyHours\(schedule\.rules\);/g,
    ).length,
    1,
  );
  assert.ok(
    application.includes(
      'hours: schedule === null || schedule.status !== "ready" ? null : hoursDone,',
    ),
  );
  assert.match(
    read(
      "../../supabase/migrations/20261214010000_dev_001_marketplace_go_live.sql",
    ),
    /and r\.rule_kind = 'recurring'/,
  );
  for (const file of [
    "app/attorney/dashboard/page.tsx",
    "app/attorney/professional/page.tsx",
    "app/attorney/application/page.tsx",
  ]) {
    assert.doesNotMatch(codeOf(read(file)), /rules\.length > 0/, file);
  }
});

// ---------------------------------------------------------------------------
// D6: the Overview's words, dates and counts
// ---------------------------------------------------------------------------

test("P16E-6. the Overview says Talk Now, lists as to-dos only what blocks booking, shows the next opening in the viewer's zone and record dates as Compliance does, and words every count in the singular or plural", () => {
  assert.equal(instantText(false, true), "Talk Now is off.");
  assert.equal(instantText(true, true), "Talk Now is on.");
  assert.equal(instantText(null, null), "Talk Now status could not be read.");
  assert.equal(
    instantText(false, false),
    "Talk Now hasn’t been set up on Rosuno yet.",
  );
  assert.equal(
    availabilityText(1, 14),
    "1 availability window in the next 14 days.",
  );
  assert.equal(
    availabilityText(3, 14),
    "3 availability windows in the next 14 days.",
  );
  assert.equal(availabilityText(0, 14), "No availability in the next 14 days.");
  assert.equal(
    unacknowledgedText(1),
    "1 notification waiting for your acknowledgement.",
  );
  assert.equal(openComplaintsText(2), "2 reported problems not yet resolved.");
  assert.equal(
    lapsedText(1),
    "1 licence or insurance record past its recorded end date.",
  );
  assert.equal(
    lapsedText(2),
    "2 licence or insurance records past their recorded end date.",
  );
  assert.match(evidenceAgedText(1), /^1 record whose /);
  assert.equal(
    openFindingsText(1),
    "1 discipline finding recorded without a resolved date.",
  );
  assert.equal(countText(1, "blackout", "blackouts"), "1 blackout");
  assert.equal(countText(0, "blackout", "blackouts"), "0 blackouts");
  assert.equal(
    nextDateText("2026-12-29"),
    "Next recorded end or evidence date: Dec 29, 2026.",
  );
  assert.equal(calendarDateWords("2027-01-01"), "Jan 1, 2027");
  assert.equal(calendarDateWords("not a date"), "not a date");
  const labels = codeOf(read("src/presentation/workspace-labels.ts"));
  assert.doesNotMatch(labels, /\(s\)|Instant mode is|Instant mode status/);
  const dashboard = codeOf(read("app/attorney/dashboard/page.tsx"));
  assert.doesNotMatch(dashboard, /\(s\)|formatInZone|No fee set for/);
  assert.ok(
    flat(read("app/attorney/dashboard/page.tsx")).includes(
      '{"Next availability: "} <LocalTime at={availability.nextWindow.startsAt} style="day-time" />',
    ),
  );
  // DEV-001 release 6 (pass 18a) re-pin: the only fee to-do is the
  // checklist's (no current offer: what the database's Go live requires),
  // once, beside its done and Rosuno-held forms.
  const checklist = codeOf(read("src/application/activation-checklist.ts"));
  assert.ok(checklist.includes('"Set your consultation fees",'));
  assert.equal(checklist.match(/item\(\s*"fees",/g).length, 3);
  assert.equal(checklist.match(/"fees",\s+"you",/g).length, 1);
  assert.doesNotMatch(dashboard, /key: "fees"|To finish/);
});

// ---------------------------------------------------------------------------
// O1: "Sign in" everywhere
// ---------------------------------------------------------------------------

test("P16E-7. every link to the role-neutral sign-in page says 'Sign in': the header, the footer and the For attorneys page", async () => {
  const chrome = await load("src/presentation/site-chrome.tsx");
  const header = renderToStaticMarkup(
    createElement(chrome.SiteHeader, { session: "anonymous" }),
  );
  assert.ok(
    header.includes(
      '<a class="btn btn-quiet btn-sm" href="/sign-in">Sign in</a>',
    ),
  );
  assert.doesNotMatch(header, /Log in/);
  const footer = renderToStaticMarkup(createElement(chrome.SiteFooter));
  assert.ok(footer.includes('href="/sign-in">Sign in</a>'));
  assert.doesNotMatch(footer, /Attorney sign in/);
  // DEV-001 release 6 (pass 17b2) re-pin: the For attorneys page draws the
  // approved copy (decision register row 37; src/presentation/public-pages.tsx),
  // whose hero and closing call each link "Sign in" to the sign-in page and
  // "Apply to join" to the attorney registration entry, and nothing says
  // "Attorney sign in".
  const pages = codeOf(read("src/presentation/public-pages.tsx")).replace(
    /\s+/g,
    " ",
  );
  const links = [
    ...pages.matchAll(
      /<AppLink className="[^"]*" href="([^"]+)" ?> ?([^<]+?) ?<\/AppLink>/g,
    ),
  ].map((m) => [m[1], m[2].trim()]);
  assert.deepEqual(
    links.filter(([href]) => href === "/sign-in"),
    [
      ["/sign-in", "Sign in"],
      ["/sign-in", "Sign in"],
    ],
  );
  assert.deepEqual(
    links.filter(([href]) => href === "/sign-up?path=attorney"),
    [
      ["/sign-up?path=attorney", "Apply to join"],
      ["/sign-up?path=attorney", "Apply to join"],
    ],
  );
  assert.doesNotMatch(pages, /Attorney sign in|Log in/);
});

// ---------------------------------------------------------------------------
// O2: "legal matter" in client-facing text
// ---------------------------------------------------------------------------

test("P16E-8. client-facing text says 'legal matter', never the developer term 'Intake': the selection page, its messages, the legal matter's own page, requests and voice memos", () => {
  assert.ok(
    read("app/(public)/find-an-attorney/select/forms.tsx").includes(
      '<FieldGroup legend="Which legal matter is this for?">',
    ),
  );
  for (const status of [
    "invalid",
    "not-found",
    "intake-not-ready",
    "rate-limited",
    "outcome-unknown",
  ]) {
    const message = selectionMessage({ status });
    assert.doesNotMatch(
      `${message.title} ${message.body}`,
      /\bIntakes?\b/,
      status,
    );
  }
  const literal = /["`][^"`\n]*\bIntakes?\b[^"`\n]*["`]/;
  for (const file of [
    "app/(public)/find-an-attorney/select/forms.tsx",
    "app/(public)/find-an-attorney/select/page.tsx",
    "src/presentation/discovery-labels.ts",
    "src/presentation/client-intake-labels.ts",
    "src/presentation/request-labels.ts",
    "src/presentation/voice-memo-labels.ts",
    "app/client/intakes/[intake]/page.tsx",
    "app/client/intakes/[intake]/forms.tsx",
  ]) {
    const lines = codeOf(read(file))
      .split("\n")
      .filter((line) => !/^\s*import\b|^\s*\} from /.test(line));
    for (const line of lines) {
      assert.doesNotMatch(line, literal, `${file}: ${line.trim()}`);
    }
  }
  assert.ok(
    read("src/presentation/workspace-labels.ts").includes(
      '    intakes: "Legal matters",',
    ),
  );
});

// ---------------------------------------------------------------------------
// O3: a prefilled name is not an unsaved change
// ---------------------------------------------------------------------------

test("P16E-9. Personal information: the account's name filled in as the name shown to clients is saved with the section when the applicant leaves it, but shows no 'Unsaved changes' on arrival; only the applicant's own change does", async () => {
  const autosave = codeOf(read("src/presentation/section-autosave.tsx"));
  for (const text of [
    "readonly changed: boolean;",
    "dirty: [...entries.values()].some((entry) => entry.changed),",
    "  changed = true,\n",
    "const shown = dirty && changed;",
    "      changed: shown,\n",
    "}, [dirty, changed]);",
  ]) {
    assert.ok(autosave.includes(text), text);
  }
  // Leaving the section still saves every form that holds a change (a
  // prefill included), and warns about nothing it saved.
  assert.ok(
    autosave.includes(
      'const dirty = [...entries.values()].filter((entry) => entry.dirty);\n  if (dirty.length === 0) {\n    return "nothing";\n  }',
    ),
  );
  const forms = codeOf(read("app/attorney/professional/forms.tsx"));
  assert.ok(
    forms.includes(
      "const dirty = name !== displayName || years !== yearsExperience;",
    ),
  );
  assert.ok(
    forms.includes(
      "const changed =\n    name !== (suggested ?? displayName) || years !== yearsExperience;",
    ),
  );
  assert.ok(forms.includes("  useSectionSaver({\n    dirty,\n    changed,\n"));
  // The quiet indicator renders nothing before anything changed.
  const { AutosaveIndicator } = await load(
    "src/presentation/section-autosave.tsx",
  );
  const html = renderToStaticMarkup(createElement(AutosaveIndicator));
  assert.equal(
    html,
    '<span class="rz-as" role="status" aria-live="polite"></span>',
  );
});

// ---------------------------------------------------------------------------
// The pass-16d follow-up: a plain new claim with a withdrawn licence's number
// ---------------------------------------------------------------------------

test("P16E-10. a licence added as a plain new claim with the jurisdiction and number of one of the attorney's own withdrawn licences names it for staff, linked to its row, as a correction does; another number, another jurisdiction, a correction and the withdrawn licence itself do not", async () => {
  const w = createWorld();
  const a = addJurisdiction(w, 1, "SYN_A");
  const b = addJurisdiction(w, 2, "SYN_B");
  const applicant = addAttorney(w, 10, "under_review");
  const older = addLicense(w, applicant.attorneyId, a, {
    license_number: "SYN-RE",
  });
  addEvidence(w, "license", older, { discrepancy_flag: true });
  const withdrawn = addLicense(w, applicant.attorneyId, a, {
    license_number: "SYN-RE",
  });
  addEvidence(w, "license", withdrawn, { discrepancy_flag: true });
  const readded = addLicense(w, applicant.attorneyId, a, {
    license_number: "SYN-RE",
  });
  const otherNumber = addLicense(w, applicant.attorneyId, a, {
    license_number: "SYN-OTHER",
  });
  const otherPlace = addLicense(w, applicant.attorneyId, b, {
    license_number: "SYN-RE",
  });
  const flagged = addLicense(w, applicant.attorneyId, b, {
    license_number: "SYN-FIX",
  });
  const corrected = addLicense(w, applicant.attorneyId, b, {
    license_number: "SYN-FIX",
  });
  const reviewer = addStaff(w, 30);
  addGrant(w, reviewer.userId);
  const withdrawal = (n, from, to, at) => ({
    id: `00000000-0000-4000-8000-0000000000f${n}`,
    attorney_id: applicant.attorneyId,
    license_id: from.id,
    insurance_record_id: null,
    replacement_license_id: to === null ? null : to.id,
    replacement_insurance_record_id: null,
    withdrawn_at: at,
  });
  const withdrawals = [
    withdrawal(1, older, null, "2026-11-20T10:00:00Z"),
    withdrawal(2, withdrawn, null, "2026-11-28T10:00:00Z"),
    withdrawal(3, flagged, corrected, "2026-11-29T10:00:00Z"),
  ];
  const review = await resolveStaffReview(
    staffSources(w, reviewer.authId, {
      reads: async () => ({
        ...staffReadsFor(w, reviewer.authId),
        claimWithdrawalsOf: async (attorneyId) =>
          rows(withdrawals.filter((row) => row.attorney_id === attorneyId)),
      }),
    }),
    applicant.attorneyId,
  );
  assert.equal(review.status, "ready");
  const of = (record) =>
    review.records.find((entry) => entry.id === record.id).sameNumberAsId;
  // The most recently withdrawn licence with that number.
  assert.equal(of(readded), withdrawn.id);
  for (const record of [
    otherNumber,
    otherPlace,
    corrected,
    older,
    withdrawn,
    flagged,
  ]) {
    assert.equal(of(record), null, record.license_number);
  }
  // The correction keeps its own line.
  const fix = review.records.find((entry) => entry.id === corrected.id);
  assert.equal(fix.replacesId, flagged.id);
  assert.equal(fix.replacesSameNumber, true);
  // The record's row: the same words and link as the correction's.
  const record = flat(read("app/staff/verification/record.tsx"));
  assert.ok(
    record.includes(
      '{record.sameNumberAsId === undefined || record.sameNumberAsId === null ? null : ( <p className="st-itemd"> {"Same number as a withdrawn licence: "} {claimLink(record.sameNumberAsId, "a withdrawn claim")} {". Check it again like any new claim."} </p> )}',
    ),
  );
});
