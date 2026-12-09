// MVP-001 S5: discovery, the sign-in handoff, client selection and the
// client's Referral attempts, driven through fake ports that answer exactly
// as the trusted sources and the database's own functions do; and the
// banned-claims and fixed-wording checks over every S5 string. Every
// attorney, client, Intake, jurisdiction and value is synthetic test data.
//
// DEV-001 release 6 (pass 17b2) re-pin: the public pages moved into the
// app/(public) route group (their addresses unchanged); every page path
// pinned here names its file there, exactly as before.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { test } from "node:test";

import {
  bookingChoiceOf,
  createReferral,
  DIRECTORY_COLUMNS,
  discoveryQueryOf,
  INITIAL_SELECTION_STATE,
  PROFILE_COLUMNS,
  PUBLIC_OFFER_COLUMNS,
  REFERRAL_ATTEMPT_COLUMNS,
  resolveAttorneyProfile,
  resolveAttorneyProfileForLink,
  resolveDirectory,
  resolveIntakeReferrals,
  resolveSelection,
  selectionOf,
} from "../src/application/discovery.ts";
import {
  publicContentOf,
  PUBLIC_CONTENT_TOPICS,
} from "../src/application/public-content.ts";
import {
  bookingChoiceFrom,
  CONTINUATION_FIELD,
  continuationOf,
  intakeContinuationOf,
  isCalendarDay,
  NO_BOOKING_CHOICE,
  selectionFields,
  selectionPathWith,
  intakeContinuationOfForm,
  intakeContinuationQuery,
  selectionPath,
  signInDestinationOf,
  signInPathFor,
  WORKSPACE_PATH,
} from "../src/application/sign-in-continuation.ts";
import { referralAnswerOf } from "../src/infrastructure/discovery/discovery-adapter.ts";
import * as labels from "../src/presentation/discovery-labels.ts";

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
const ACTIVE_INTAKE = id(402);
const DRAFT_INTAKE = id(403);
const ATTORNEY = id(501);
const OTHER_ATTORNEY = id(502);
const J_A = id(601);
const J_B = id(602);
const AREA = id(701);
const REFERRAL = id(801);
// An id with hexadecimal letters, for the case checks.
const LETTERED = "abcdef01-2345-4678-9abc-def012345678";
const T = (minute) =>
  `2026-11-18T10:${String(minute).padStart(2, "0")}:00+00:00`;

const rows = (list) => ({ kind: "rows", rows: list });
const UNREADABLE = Object.freeze({ kind: "unreadable" });
const answer = (outcome, value = null) => ({ kind: "answer", outcome, value });

// MBS section 10's banned recommendation claims, and affirmative claims that
// a law applies or that anything is approved or live (MBS section 17).
const BANNED =
  /best match|recommended attorney|perfect attorney|ai-selected|ai selected|right lawyer for you|best attorney|rosuno recommends|top rated|top-rated|(?<!which )law (definitely )?applies|is the governing law|approved by the|licensed by the|live in your state|guarantee/i;

function directoryRow(position, overrides = {}) {
  return {
    display_position: position,
    attorney_id: position === 1 ? ATTORNEY : id(500 + position),
    display_name: `Synthetic Attorney ${position}`,
    headline: null,
    years_experience: 4,
    practice_areas: ["Synthetic family"],
    available_now: false,
    has_scheduled_availability: true,
    more_after: false,
    ...overrides,
  };
}

function profileRow(overrides = {}) {
  return {
    attorney_id: ATTORNEY,
    display_name: "Synthetic Attorney 1",
    headline: "Synthetic headline",
    bio: "Synthetic biography.",
    years_experience: 4,
    jurisdictions: [{ id: J_A, code: "SYN_A", name: "Synthetic A" }],
    practice_areas: ["Synthetic family"],
    available_now: false,
    upcoming_windows: [
      {
        starts_at: "2026-11-19T00:00:00+00:00",
        ends_at: "2026-11-20T00:00:00+00:00",
      },
    ],
    // DEV-001 release 6 staging fixes (owner direction 2026-12-07) re-pin:
    // the attorney's scheduling zone name.
    scheduling_timezone_name: "America/Denver",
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
      {
        id: ACTIVE_INTAKE,
        client_id: CLIENT,
        state: "active",
        created_at: T(4),
        closed_at: null,
      },
      {
        id: DRAFT_INTAKE,
        client_id: CLIENT,
        state: "draft",
        created_at: T(3),
        closed_at: null,
      },
    ],
    filters: [
      {
        filter_kind: "jurisdiction",
        id: J_A,
        code: "SYN_A",
        name: "Synthetic A",
      },
      {
        filter_kind: "practice_area",
        id: AREA,
        code: "SYN_FAM",
        name: "Synthetic family",
      },
    ],
    directory: [directoryRow(1), directoryRow(2)],
    profile: [profileRow()],
    // MVP-001 S6 PS-A3: the listed attorney's public offers.
    offers: [],
    referrals: [],
    environment: [{ environment_class: "development", project_ref: null }],
    configuredClass: "development",
    createAnswer: answer("created", REFERRAL),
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
      filters: async () => {
        calls.push(["filters"]);
        return state.filters === null ? UNREADABLE : rows(state.filters);
      },
      directory: async (query) => {
        calls.push(["directory", query]);
        return rows(state.directory);
      },
      profile: async (attorney, jurisdiction) => {
        calls.push(["profile", attorney, jurisdiction]);
        return rows(state.profile);
      },
      offers: async (attorney, jurisdiction) => {
        calls.push(["offers", attorney, jurisdiction]);
        return state.offers === null ? UNREADABLE : rows(state.offers);
      },
      clientReferrals: async (intake) => {
        calls.push(["clientReferrals", intake]);
        return rows(state.referrals);
      },
      environmentIdentity: async () => {
        calls.push(["environmentIdentity"]);
        return rows(state.environment);
      },
    }),
    writes: async () => ({
      createReferral: async (input) => {
        calls.push(["createReferral", input]);
        return state.createAnswer;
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

// DEV-001 pass 6: a selection carries the card's request path separately
// from the availability filter the client saw (null: the page asks), and the
// offer refinements of that list (none here).
const NO_REFINEMENTS = Object.freeze({
  modality: null,
  durationMinutes: null,
  maxPriceMinor: null,
});
const SELECTION = Object.freeze({
  attorneyId: ATTORNEY,
  jurisdictionId: J_A,
  practiceAreaId: null,
  availability: "any",
  page: 1,
  requestPath: null,
  refinements: NO_REFINEMENTS,
});
const CANONICAL = `/find-an-attorney/select?attorney=${ATTORNEY}&jurisdiction=${J_A}&availability=any&page=1`;

// ---------------------------------------------------------------------------
// The sign-in handoff
// ---------------------------------------------------------------------------

test("S5-1. a continuation is only the attorney selection path rebuilt from checked parameters; every other value, open redirect or manipulation answers null and sign-in returns home", () => {
  assert.equal(selectionPath(SELECTION), CANONICAL);
  assert.equal(continuationOf(CANONICAL), CANONICAL);
  const withArea = `/find-an-attorney/select?attorney=${ATTORNEY}&jurisdiction=${J_A}&practice_area=${AREA}&availability=scheduled&page=3`;
  assert.equal(continuationOf(withArea), withArea);
  // DEV-001 pass 6: the card's request path (path) is a selection key of its
  // own, independent of the availability filter.
  const withPath = `${CANONICAL}&path=instant`;
  assert.equal(continuationOf(withPath), withPath);
  assert.equal(
    selectionPath({ ...SELECTION, page: 3, requestPath: "scheduled" }),
    CANONICAL.replace("page=1", "page=3") + "&path=scheduled",
  );
  assert.equal(
    continuationOf(
      `/find-an-attorney/select?path=scheduled&page=1&availability=any&jurisdiction=${J_A}&attorney=${ATTORNEY}`,
    ),
    `${CANONICAL}&path=scheduled`,
  );
  assert.equal(continuationOf(`${CANONICAL}&path=`), CANONICAL);
  // DEV-001 pass 6: the offer refinements of the list are selection keys,
  // rebuilt in their fixed order; a malformed one is no continuation.
  const refined = `${CANONICAL}&path=instant&modality=synthetic_video&duration=30&max_price=15000`;
  assert.equal(continuationOf(refined), refined);
  assert.equal(
    continuationOf(
      `${CANONICAL}&max_price=15000&path=instant&duration=30&modality=synthetic_video`,
    ),
    refined,
  );
  assert.equal(
    selectionPath({
      ...SELECTION,
      requestPath: "instant",
      refinements: {
        modality: "synthetic_video",
        durationMinutes: 30,
        maxPriceMinor: 15000,
      },
    }),
    refined,
  );
  // Reordered parameters are rebuilt in canonical order; an empty practice
  // area is the same as none.
  assert.equal(
    continuationOf(
      `/find-an-attorney/select?page=1&availability=any&practice_area=&jurisdiction=${J_A}&attorney=${ATTORNEY}`,
    ),
    CANONICAL,
  );
  for (const value of [
    undefined,
    null,
    42,
    ["/find-an-attorney/select"],
    "",
    "/",
    "//evil.invalid",
    "https://evil.invalid/find-an-attorney/select?attorney=x",
    "/find-an-attorney/select",
    "/find-an-attorney/select?",
    `/find-an-attorney/select/../client?attorney=${ATTORNEY}&jurisdiction=${J_A}&availability=any&page=1`,
    `/find-an-attorney/selectx?attorney=${ATTORNEY}&jurisdiction=${J_A}&availability=any&page=1`,
    `/FIND-AN-ATTORNEY/select?attorney=${ATTORNEY}&jurisdiction=${J_A}&availability=any&page=1`,
    `${CANONICAL}#x`,
    `${CANONICAL}&next=/`,
    `${CANONICAL}&page=2`,
    `${CANONICAL}&attorney=${OTHER_ATTORNEY}`,
    `${CANONICAL}&path=any`,
    `${CANONICAL}&path=soon`,
    `${CANONICAL}&path=instant&path=instant`,
    `${CANONICAL}&path=INSTANT`,
    `${CANONICAL}&modality=Video`,
    `${CANONICAL}&modality=v`,
    `${CANONICAL}&duration=0`,
    `${CANONICAL}&duration=030`,
    `${CANONICAL}&duration=1441`,
    `${CANONICAL}&max_price=0`,
    `${CANONICAL}&max_price=1000000000001`,
    `${CANONICAL}&sort=price`,
    CANONICAL.replace("page=1", "page=0"),
    CANONICAL.replace("page=1", "page=26"),
    CANONICAL.replace("page=1", "page=01"),
    CANONICAL.replace("availability=any", "availability=best"),
    CANONICAL.replace(ATTORNEY, LETTERED.toUpperCase()),
    CANONICAL.replace(ATTORNEY, "not-a-uuid"),
    CANONICAL.replace("&jurisdiction=", "%26jurisdiction="),
    CANONICAL.replace("?", "%3F"),
    `${CANONICAL} `,
    `${CANONICAL}\n`,
    `/find-an-attorney/select?attorney=${ATTORNEY}&jurisdiction=${J_A}&availability=any`,
    `${CANONICAL}${"&page=1".repeat(60)}`,
  ]) {
    assert.equal(continuationOf(value), null, String(value));
    // DEV-001: without a valid continuation, sign-in goes to the fixed
    // workspace route (which decides the workspace on the server).
    assert.equal(
      signInDestinationOf(form({ [CONTINUATION_FIELD]: String(value) })),
      WORKSPACE_PATH,
      String(value),
    );
  }
  assert.equal(
    signInDestinationOf(form({ [CONTINUATION_FIELD]: CANONICAL })),
    CANONICAL,
  );
  assert.equal(signInDestinationOf(form({})), WORKSPACE_PATH);
  assert.equal(
    signInDestinationOf(form({ [CONTINUATION_FIELD]: [CANONICAL, CANONICAL] })),
    WORKSPACE_PATH,
  );
  assert.equal(signInDestinationOf(new URLSearchParams()), WORKSPACE_PATH);
  assert.equal(signInDestinationOf(null), WORKSPACE_PATH);
  assert.equal(WORKSPACE_PATH, "/workspace");
  assert.equal(
    signInPathFor(SELECTION),
    `/sign-in?continuation=${encodeURIComponent(CANONICAL)}`,
  );
});

// ---------------------------------------------------------------------------
// Public content
// ---------------------------------------------------------------------------

test("S5-2. the public content renderer fails closed: each known topic only says its information is not yet available, and any other topic is not found", () => {
  // DEV-001 release 6 (pass 17b2) re-pin: How it works, For attorneys,
  // About and Contact draw the copy the owner approved (decision register
  // row 37; pinned in public-site.test.mjs S5-P1); the topics whose text is
  // the counsel's to write stay fail-closed here.
  assert.deepEqual(Object.keys(PUBLIC_CONTENT_TOPICS), [
    "terms",
    "disclosures",
  ]);
  for (const approved of [
    "how-it-works",
    "for-attorneys",
    "about",
    "contact",
  ]) {
    assert.deepEqual(publicContentOf(approved), { status: "not-found" });
  }
  for (const [topic, title] of Object.entries(PUBLIC_CONTENT_TOPICS)) {
    assert.deepEqual(publicContentOf(topic), {
      status: "not-available",
      title,
      statement: `${title} information is not yet available.`,
    });
  }
  for (const topic of [
    "privacy-policy",
    "__proto__",
    "constructor",
    "toString",
    "",
    null,
    undefined,
    ["terms"],
    "Terms",
  ]) {
    assert.deepEqual(
      publicContentOf(topic),
      { status: "not-found" },
      String(topic),
    );
  }
});

test("S5-3. every public content page is a fixed page rendered by the one renderer for its own topic, reading nothing from the request", () => {
  // DEV-001 release 6 (pass 17b2) re-pin: the counsel's pages (Terms,
  // Disclosures) stay on the one fail-closed renderer, in the app/(public)
  // route group (their addresses unchanged, one directory deeper); the pages
  // whose copy the owner approved (decision register row 37) are fixed pages
  // of their own, each drawing exactly its one approved content component and
  // reading nothing from the request either.
  const pages = {
    terms: "TermsPage",
    disclosures: "DisclosuresPage",
  };
  for (const [topic, name] of Object.entries(pages)) {
    const file = `app/(public)/${topic}/page.tsx`;
    const source = read(file);
    const code = codeOf(source);
    assert.deepEqual(filesIn(`app/(public)/${topic}/`), [file]);
    assert.deepEqual(importsOf(source), [
      "next",
      "next/navigation",
      "../../../src/application/public-content.ts",
      "../../../src/presentation/public-site.tsx",
    ]);
    assert.doesNotMatch(source, /["']use (?:client|server)["']/);
    assert.doesNotMatch(
      code,
      /searchParams|params|connection|headers\(|cookies\(|process\.env|fetch\(|dangerouslySetInnerHTML|\bstyle=|https?:|\bawait\b/,
      file,
    );
    assert.ok(
      code.includes(
        `export default function ${name}() {\n  const view = publicContentOf("${topic}");\n  if (view.status !== "not-available") {\n    notFound();\n  }\n  return <PublicContentPage title={view.title} statement={view.statement} />;\n}`,
      ),
      file,
    );
    assert.ok(
      code.includes(
        `export const metadata: Metadata = {\n  title: "${PUBLIC_CONTENT_TOPICS[topic]}",\n};`,
      ),
      file,
    );
  }
  for (const [topic, name, content, title] of [
    ["how-it-works", "HowItWorksPage", "HowItWorksContent", "How Rosuno works"],
    [
      "for-attorneys",
      "ForAttorneysPage",
      "ForAttorneysContent",
      "For attorneys",
    ],
    ["about", "AboutPage", "AboutContent", "About"],
    ["help", "HelpPage", "HelpContent", "Help"],
    ["contact", "ContactPage", "ContactContent", "Contact"],
  ]) {
    const file = `app/(public)/${topic}/page.tsx`;
    const source = read(file);
    const code = codeOf(source);
    assert.deepEqual(filesIn(`app/(public)/${topic}/`), [file]);
    assert.deepEqual(importsOf(source), [
      "next",
      "../../../src/presentation/public-pages.tsx",
    ]);
    assert.doesNotMatch(source, /["']use (?:client|server)["']/);
    assert.doesNotMatch(
      code,
      /searchParams|params|connection|headers\(|cookies\(|process\.env|fetch\(|dangerouslySetInnerHTML|\bstyle=|https?:|\bawait\b/,
      file,
    );
    assert.ok(
      code.includes(
        `export default function ${name}() {\n  return <${content} />;\n}`,
      ),
      file,
    );
    assert.ok(
      code.includes(
        `export const metadata: Metadata = {\n  title: "${title}",\n};`,
      ),
      file,
    );
  }
});

// ---------------------------------------------------------------------------
// The directory
// ---------------------------------------------------------------------------

test("S5-4. the directory query reads only its four values; a present but malformed value is reported, never broadened", () => {
  // DEV-001 pass 6: and the three optional offer refinements.
  assert.deepEqual(discoveryQueryOf({}), {
    jurisdictionId: null,
    practiceAreaId: null,
    availability: "any",
    page: 1,
    refinements: NO_REFINEMENTS,
    malformed: false,
  });
  assert.deepEqual(
    discoveryQueryOf({
      jurisdiction: J_A,
      practice_area: AREA,
      availability: "instant",
      page: "2",
    }),
    {
      jurisdictionId: J_A,
      practiceAreaId: AREA,
      availability: "instant",
      page: 2,
      refinements: NO_REFINEMENTS,
      malformed: false,
    },
  );
  assert.deepEqual(
    discoveryQueryOf({
      jurisdiction: J_A,
      modality: "synthetic_video",
      duration: "60",
      max_price: "15000",
    }).refinements,
    { modality: "synthetic_video", durationMinutes: 60, maxPriceMinor: 15000 },
  );
  for (const values of [
    { modality: "Video" },
    { modality: ["synthetic_video", "synthetic_audio"] },
    { duration: "0" },
    { duration: "61.5" },
    { max_price: "-1" },
    { max_price: "01" },
  ]) {
    const malformed = discoveryQueryOf(values);
    assert.equal(malformed.malformed, true, JSON.stringify(values));
    assert.deepEqual(malformed.refinements, NO_REFINEMENTS);
  }
  for (const values of [
    { jurisdiction: "x" },
    { jurisdiction: [J_A, J_B] },
    { practice_area: "1" },
    { availability: "best" },
    { page: "26" },
    { page: "0" },
    { page: "-1" },
  ]) {
    assert.equal(
      discoveryQueryOf(values).malformed,
      true,
      JSON.stringify(values),
    );
  }
});

test("S5-5. the directory shows the database's own page in its own order with the allowlisted fields only, asks for a jurisdiction first, refuses unlisted or malformed filters, and reads every row strictly", async () => {
  const { sources, calls } = harness();
  const choose = await resolveDirectory(sources, discoveryQueryOf({}));
  assert.equal(choose.status, "ready");
  assert.equal(choose.prompt, "choose");
  assert.equal(choose.results, null);
  assert.deepEqual(choose.jurisdictions, [
    { id: J_A, code: "SYN_A", name: "Synthetic A" },
  ]);
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["filters"],
  );
  const view = await resolveDirectory(
    sources,
    discoveryQueryOf({ jurisdiction: J_A, availability: "scheduled" }),
  );
  assert.equal(view.prompt, null);
  assert.deepEqual(
    view.results.entries.map((e) => [e.position, e.attorneyId, e.displayName]),
    [
      [1, ATTORNEY, "Synthetic Attorney 1"],
      [2, id(502), "Synthetic Attorney 2"],
    ],
  );
  assert.deepEqual(Object.keys(view.results.entries[0]).sort(), [
    "attorneyId",
    "availableNow",
    "displayName",
    "headline",
    "moreAfter",
    "position",
    "practiceAreas",
    "scheduledAvailability",
    "yearsExperience",
  ]);
  assert.deepEqual(calls.at(-1), [
    "directory",
    {
      jurisdictionId: J_A,
      practiceAreaId: null,
      availability: "scheduled",
      page: 1,
      // DEV-001 pass 6: the refinements travel with every directory read.
      refinements: NO_REFINEMENTS,
    },
  ]);
  assert.equal(view.results.nextPage, null);
  assert.equal(view.results.previousPage, null);
  for (const query of [
    { jurisdiction: J_B },
    { jurisdiction: J_A, practice_area: id(799) },
    { jurisdiction: J_A, availability: "best" },
  ]) {
    const refused = await resolveDirectory(
      harness().sources,
      discoveryQueryOf(query),
    );
    assert.equal(refused.prompt, "invalid", JSON.stringify(query));
    assert.equal(refused.results, null);
  }
  // Paging: positions continue from the page; more_after on every row means
  // a next page exists.
  const paged = harness({
    directory: Array.from({ length: 20 }, (_v, i) =>
      directoryRow(21 + i, { attorney_id: id(900 + i), more_after: true }),
    ),
  });
  const page2 = await resolveDirectory(
    paged.sources,
    discoveryQueryOf({ jurisdiction: J_A, page: "2" }),
  );
  assert.equal(page2.results.nextPage, 3);
  assert.equal(page2.results.previousPage, 1);
  // Strict rows: an extra or missing column, a gap or repeat in positions, a
  // duplicated attorney, a malformed value, or too many rows is unavailable.
  const extra = { ...directoryRow(1), user_id: USER };
  const missing = directoryRow(1);
  delete missing.more_after;
  for (const directory of [
    [extra],
    [missing],
    [directoryRow(2)],
    [directoryRow(1), directoryRow(3)],
    [directoryRow(1), directoryRow(2, { attorney_id: ATTORNEY })],
    [directoryRow(1, { display_name: "" })],
    [directoryRow(1, { available_now: "yes" })],
    [directoryRow(1, { practice_areas: "Synthetic family" })],
    Array.from({ length: 21 }, (_v, i) =>
      directoryRow(i + 1, { attorney_id: id(900 + i) }),
    ),
  ]) {
    const broken = await resolveDirectory(
      harness({ directory }).sources,
      discoveryQueryOf({ jurisdiction: J_A }),
    );
    assert.deepEqual(broken, { status: "unavailable" });
  }
  assert.deepEqual(
    await resolveDirectory(
      harness({ filters: null }).sources,
      discoveryQueryOf({}),
    ),
    { status: "unavailable" },
  );
  assert.deepEqual(DIRECTORY_COLUMNS, [
    "display_position",
    "attorney_id",
    "display_name",
    "headline",
    "years_experience",
    "practice_areas",
    "available_now",
    "has_scheduled_availability",
    "more_after",
  ]);
});

test("S5-6. a profile shows only the allowlisted fields; a malformed, unknown or unlisted id is the same not-found answer, and an unexpected row is unavailable", async () => {
  const { sources, calls } = harness();
  const view = await resolveAttorneyProfile(sources, ATTORNEY, J_A);
  assert.equal(view.status, "ready");
  assert.equal(view.profile.displayName, "Synthetic Attorney 1");
  assert.deepEqual(view.profile.windows, [
    {
      startsAt: "2026-11-19T00:00:00+00:00",
      endsAt: "2026-11-20T00:00:00+00:00",
    },
  ]);
  // DEV-001 release 6 staging fixes: the scheduling zone name only (null
  // when none; a name this runtime cannot use is no zone).
  assert.equal(view.profile.schedulingZone, "America/Denver");
  for (const [zone, expected] of [
    [null, null],
    ["Mars/Olympus_Mons", null],
  ]) {
    const zoned = await resolveAttorneyProfile(
      harness({ profile: [profileRow({ scheduling_timezone_name: zone })] })
        .sources,
      ATTORNEY,
      J_A,
    );
    assert.equal(zoned.status, "ready");
    assert.equal(zoned.profile.schedulingZone, expected);
  }
  // MVP-001 S6 PS-A3: then the public offers for the same choice.
  assert.deepEqual(calls, [
    ["profile", ATTORNEY, J_A],
    ["offers", ATTORNEY, J_A],
  ]);
  assert.deepEqual(view.offers, []);
  for (const [attorney, jurisdiction] of [
    ["not-a-uuid", J_A],
    [LETTERED.toUpperCase(), J_A],
    [ATTORNEY, "x"],
    [ATTORNEY, [J_A, J_B]],
    [undefined, J_A],
  ]) {
    const fresh = harness();
    assert.deepEqual(
      await resolveAttorneyProfile(fresh.sources, attorney, jurisdiction),
      { status: "not-found" },
    );
    assert.deepEqual(fresh.calls, []);
  }
  assert.deepEqual(
    await resolveAttorneyProfile(
      harness({ profile: [] }).sources,
      ATTORNEY,
      J_A,
    ),
    { status: "not-found" },
  );
  for (const profile of [
    [{ ...profileRow(), email: "x" }],
    [profileRow({ attorney_id: OTHER_ATTORNEY })],
    [
      profileRow({
        jurisdictions: [{ id: J_B, code: "SYN_B", name: "Synthetic B" }],
      }),
    ],
    [
      profileRow({
        upcoming_windows: Array.from(
          { length: 6 },
          () => profileRow().upcoming_windows[0],
        ),
      }),
    ],
    [
      profileRow({
        jurisdictions: [
          { id: J_A, code: "SYN_A", name: "Synthetic A", license: "x" },
        ],
      }),
    ],
    [profileRow(), profileRow()],
    // DEV-001 release 6 staging fixes: a zone that is not text, or no zone
    // column, is an unexpected row.
    [profileRow({ scheduling_timezone_name: 7 })],
    [
      Object.fromEntries(
        Object.entries(profileRow()).filter(
          ([key]) => key !== "scheduling_timezone_name",
        ),
      ),
    ],
  ]) {
    assert.deepEqual(
      await resolveAttorneyProfile(harness({ profile }).sources, ATTORNEY, J_A),
      { status: "unavailable" },
    );
  }
  assert.deepEqual(PROFILE_COLUMNS, [
    "attorney_id",
    "display_name",
    "headline",
    "bio",
    "years_experience",
    "jurisdictions",
    "practice_areas",
    "available_now",
    "upcoming_windows",
    "scheduling_timezone_name",
  ]);
});

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

test("S5-7. the selection page: a malformed selection is invalid, an anonymous visitor is handed to sign-in with exactly this selection, a non-client is refused, an unlisted attorney is not available, and a client is offered only their own submitted or active Intakes", async () => {
  assert.equal(selectionOf({ attorney: ATTORNEY, jurisdiction: J_A }), null);
  assert.deepEqual(await resolveSelection(harness().sources, null), {
    status: "invalid",
  });
  const anonymous = harness({ subject: null });
  assert.deepEqual(await resolveSelection(anonymous.sources, SELECTION), {
    status: "sign-in-required",
    signInHref: `/sign-in?continuation=${encodeURIComponent(CANONICAL)}`,
  });
  assert.deepEqual(anonymous.calls, []);
  const attorneyOnly = harness({ contexts: ["attorney"] });
  assert.deepEqual(await resolveSelection(attorneyOnly.sources, SELECTION), {
    status: "denied",
  });
  assert.deepEqual(attorneyOnly.calls, []);
  assert.deepEqual(
    await resolveSelection(harness({ profile: [] }).sources, SELECTION),
    { status: "not-available" },
  );
  const { sources, calls } = harness();
  const view = await resolveSelection(sources, SELECTION);
  assert.equal(view.status, "ready");
  assert.equal(view.attorneyName, "Synthetic Attorney 1");
  assert.deepEqual(
    view.intakes.map((i) => [i.id, i.state]),
    [
      [INTAKE, "submitted"],
      [ACTIVE_INTAKE, "active"],
    ],
  );
  assert.equal(view.moreIntakes, false);
  assert.equal(
    view.backHref,
    `/find-an-attorney?jurisdiction=${J_A}&availability=any&page=1`,
  );
  assert.deepEqual(calls, [["profile", ATTORNEY, J_A]]);
});

test("S5-8. confirming a selection checks every field once, the client's own Intake and the environment binding, sends exactly the checked values, and reports only the database's fixed outcome", async () => {
  const valid = {
    intake: INTAKE,
    path: "scheduled",
    attorney: ATTORNEY,
    jurisdiction: J_A,
    availability: "any",
    page: "1",
  };
  const { sources, calls } = harness();
  // MVP-001 S6: a recorded selection answers its Referral id (for the
  // request review link).
  assert.deepEqual(await createReferral(sources, form(valid)), {
    status: "created",
    referralId: REFERRAL,
  });
  assert.deepEqual(calls.at(-1), [
    "createReferral",
    {
      intakeId: INTAKE,
      attorneyId: ATTORNEY,
      jurisdictionId: J_A,
      practiceAreaId: null,
      path: "scheduled",
      availability: "any",
      page: 1,
      // DEV-001 pass 6: the refinements of the list (none here).
      refinements: NO_REFINEMENTS,
    },
  ]);
  // DEV-001 pass 6: the select form's refinement fields are sent checked.
  const refinedCalls = harness();
  await createReferral(
    refinedCalls.sources,
    form({
      ...valid,
      modality: "synthetic_video",
      duration: "30",
      max_price: "15000",
    }),
  );
  assert.deepEqual(refinedCalls.calls.at(-1)[1].refinements, {
    modality: "synthetic_video",
    durationMinutes: 30,
    maxPriceMinor: 15000,
  });
  for (const [outcome, status] of [
    ["invalid", "invalid"],
    ["not_found", "not-found"],
    ["intake_not_ready", "intake-not-ready"],
    ["not_available", "not-available"],
    ["rate_limited", "rate-limited"],
  ]) {
    assert.deepEqual(
      await createReferral(
        harness({ createAnswer: answer(outcome) }).sources,
        form(valid),
      ),
      { status },
      outcome,
    );
  }
  for (const [createAnswer, status] of [
    [answer("created", null), "outcome-unknown"],
    [answer("created", "x"), "outcome-unknown"],
    [answer("selected"), "outcome-unknown"],
    [UNREADABLE, "outcome-unknown"],
    [{ kind: "rejected" }, "unavailable"],
  ]) {
    assert.deepEqual(
      await createReferral(harness({ createAnswer }).sources, form(valid)),
      { status },
    );
  }
  // Malformed or repeated fields are refused before anything is read.
  for (const fields of [
    { ...valid, path: "soon" },
    { ...valid, availability: "best" },
    { ...valid, page: "26" },
    { ...valid, intake: "x" },
    { ...valid, attorney: [ATTORNEY, OTHER_ATTORNEY] },
    { ...valid, intake: [INTAKE, ACTIVE_INTAKE] },
    { ...valid, practice_area: "x" },
    (({ path: _p, ...rest }) => rest)(valid),
    // DEV-001 pass 6: a malformed or repeated refinement.
    { ...valid, modality: "Video" },
    { ...valid, duration: ["30", "60"] },
    { ...valid, max_price: "0" },
  ]) {
    const fresh = harness();
    assert.deepEqual(await createReferral(fresh.sources, form(fields)), {
      status: "invalid",
    });
    assert.deepEqual(fresh.calls, []);
  }
  // Another client's or an unknown Intake: not found, nothing sent.
  const foreign = harness();
  assert.deepEqual(
    await createReferral(foreign.sources, form({ ...valid, intake: id(499) })),
    { status: "not-found" },
  );
  assert.equal(
    foreign.calls.some((c) => c[0] === "createReferral"),
    false,
  );
  // An unrecorded or mismatched environment refuses before the write.
  for (const overrides of [
    { environment: [{ environment_class: "unrecorded", project_ref: null }] },
    { configuredClass: "staging" },
    { environment: [] },
  ]) {
    const refused = harness(overrides);
    assert.deepEqual(await createReferral(refused.sources, form(valid)), {
      status: "unavailable",
    });
    assert.equal(
      refused.calls.some((c) => c[0] === "createReferral"),
      false,
    );
  }
  // Anonymous and non-client callers.
  assert.deepEqual(
    await createReferral(harness({ subject: null }).sources, form(valid)),
    { status: "sign-in-required" },
  );
  assert.deepEqual(
    await createReferral(
      harness({ contexts: ["attorney"] }).sources,
      form(valid),
    ),
    { status: "denied" },
  );
  assert.deepEqual(await createReferral(sources, null), {
    status: "unavailable",
  });
  assert.deepEqual(INITIAL_SELECTION_STATE, { status: "idle" });
});

test("S5-9. the referral answer is read strictly: exactly one row of outcome and referral id with a known outcome; a database error is rejected, anything else unreadable", () => {
  assert.deepEqual(
    referralAnswerOf({
      data: [{ outcome: "created", referral_id: REFERRAL }],
      error: null,
    }),
    { kind: "answer", outcome: "created", value: REFERRAL },
  );
  for (const result of [
    { data: [], error: null },
    { data: [{ outcome: "created" }], error: null },
    {
      data: [{ outcome: "created", referral_id: REFERRAL, extra: 1 }],
      error: null,
    },
    { data: [{ outcome: "chosen", referral_id: null }], error: null },
    { data: [{ outcome: "created", referral_id: 1 }], error: null },
    { data: null, error: null },
    { data: null, error: { code: "08006" }, status: 503 },
    { data: null, error: { message: "x" }, status: 500 },
  ]) {
    assert.deepEqual(referralAnswerOf(result), { kind: "unreadable" });
  }
  assert.deepEqual(
    referralAnswerOf({ data: null, error: { code: "42501" }, status: 403 }),
    { kind: "rejected" },
  );
});

test("S5-10. the Intake page lists the client's own attempts in order with only whether an outcome is recorded (never the gated outcome code as wording), and offers the directory only while the Intake is submitted or active", async () => {
  const attempt = (n, overrides = {}) => ({
    attempt_ordinal: n,
    created_at: T(10 + n),
    attorney_display_name: `Synthetic Attorney ${n}`,
    request_path: "scheduled",
    outcome_code: null,
    ...overrides,
  });
  const { sources, calls } = harness({
    referrals: [
      attempt(1, { outcome_code: "synthetic_declined" }),
      attempt(2, { request_path: "instant" }),
    ],
  });
  const view = await resolveIntakeReferrals(sources, INTAKE);
  assert.deepEqual(view, {
    status: "ready",
    attempts: [
      {
        ordinal: 1,
        createdAt: T(11),
        attorneyName: "Synthetic Attorney 1",
        path: "scheduled",
        outcomeRecorded: true,
      },
      {
        ordinal: 2,
        createdAt: T(12),
        attorneyName: "Synthetic Attorney 2",
        path: "instant",
        outcomeRecorded: false,
      },
    ],
    canSelect: true,
  });
  assert.deepEqual(calls, [["clientReferrals", INTAKE]]);
  const draft = await resolveIntakeReferrals(harness().sources, DRAFT_INTAKE);
  assert.equal(draft.canSelect, false);
  assert.deepEqual(await resolveIntakeReferrals(harness().sources, id(499)), {
    status: "not-found",
  });
  for (const referrals of [
    [attempt(2)],
    [attempt(1), attempt(1)],
    [{ ...attempt(1), attorney_id: ATTORNEY }],
    [attempt(1, { request_path: "soon" })],
    [attempt(1, { outcome_code: "Declined by Attorney" })],
  ]) {
    assert.deepEqual(
      await resolveIntakeReferrals(harness({ referrals }).sources, INTAKE),
      { status: "unavailable" },
    );
  }
  assert.deepEqual(REFERRAL_ATTEMPT_COLUMNS, [
    "attempt_ordinal",
    "created_at",
    "attorney_display_name",
    "request_path",
    "outcome_code",
  ]);
});

// ---------------------------------------------------------------------------
// Wording
// ---------------------------------------------------------------------------

test("S5-11. banned claims: no S5 label, message, navigation entry, content statement or page text makes a recommendation, ranking, match or live or approved status claim, and no legal text is written", () => {
  const texts = [];
  for (const value of Object.values(labels)) {
    if (typeof value === "string") {
      texts.push(value);
    } else if (typeof value === "object" && value !== null) {
      texts.push(...Object.values(value).filter((v) => typeof v === "string"));
    }
  }
  for (const status of [
    "created",
    "invalid",
    "not-found",
    "intake-not-ready",
    "not-available",
    "rate-limited",
    "outcome-unknown",
    "sign-in-required",
    "denied",
    "unavailable",
  ]) {
    const message = labels.selectionMessage(
      status === "created" ? { status, referralId: REFERRAL } : { status },
    );
    assert.ok(message !== null, status);
    texts.push(message.title, message.body);
  }
  assert.equal(labels.selectionMessage({ status: "idle" }), null);
  texts.push(labels.yearsText(1), labels.yearsText(12));
  for (const topic of Object.keys(PUBLIC_CONTENT_TOPICS)) {
    const view = publicContentOf(topic);
    texts.push(view.title, view.statement);
  }
  const pageFiles = [
    "app/(public)/find-an-attorney/page.tsx",
    "app/(public)/find-an-attorney/select/page.tsx",
    "app/(public)/find-an-attorney/select/forms.tsx",
    "app/(public)/attorneys/[attorney]/page.tsx",
    "src/presentation/public-site.tsx",
    "src/presentation/attorney-card.tsx",
    "src/presentation/discovery-labels.ts",
    "src/application/discovery.ts",
    // DEV-001 release 6 (pass 17b2) re-pin: in the app/(public) route group;
    // and the approved copy of How it works, For attorneys, About, Help and
    // Contact (decision register row 37), held to the same banned claims and
    // legal text.
    ...Object.keys(PUBLIC_CONTENT_TOPICS).map(
      (t) => `app/(public)/${t}/page.tsx`,
    ),
    ...["how-it-works", "for-attorneys", "about", "help", "contact"].map(
      (t) => `app/(public)/${t}/page.tsx`,
    ),
    "src/presentation/public-pages.tsx",
    "src/presentation/faq-list.tsx",
  ];
  for (const file of pageFiles) {
    texts.push(codeOf(read(file)));
  }
  for (const text of texts) {
    assert.doesNotMatch(text, BANNED, text.slice(0, 120));
    assert.doesNotMatch(
      text,
      /legal advice|disclaim|liabilit|warrant|terms of (?:use|service)|privacy policy|we collect|personal data|cookie policy/i,
      text.slice(0, 120),
    );
  }
  // The selection confirms only that the choice is recorded and (MVP-001 S6)
  // that the client can now review and request a consultation from it, which
  // the form links to for exactly the recorded Referral.
  // DEV-001 release 5 (pass 16e; hosted E2E O2) re-pin: the product's term,
  // "legal matter", in client-facing text.
  assert.equal(
    labels.selectionMessage({ status: "created", referralId: REFERRAL }).body,
    "Your selection is recorded for your legal matter. You can now review the consultation options for this attorney and request a consultation.",
  );
  assert.equal(labels.REQUEST_REVIEW_LINK, "Review and request a consultation");
  // DEV-001 pass 10 (PASS3 C-PROF-1): the link (and the automatic step)
  // goes to exactly the recorded Referral's review, with the profile
  // booking panel's checked choice appended after the review's own address.
  const selectForms = codeOf(
    read("app/(public)/find-an-attorney/select/forms.tsx"),
  );
  assert.ok(
    selectForms.includes("href={reviewHrefFor(state.referralId, choice)}"),
  );
  assert.ok(
    selectForms.includes(
      "router.push(reviewHrefFor(state.referralId, choice));",
    ),
  );
  assert.match(
    selectForms,
    /return \[requestReviewPathFor\(referralId\), \.\.\.bookingChoiceQuery\(choice\)\]\.join\(\s*"&",\s*\);/,
  );
  assert.equal(labels.ORDER_LABEL, "Sorted by name");
  // A recorded outcome is shown only as recorded.
  assert.equal(labels.OUTCOME_RECORDED, "Outcome recorded");
});

test("S5-12. the discovery routes are exactly the directory, the selection page, its form and action, and the profile; each reads only its own request values and reaches the database only through the discovery use cases and production sources", () => {
  assert.deepEqual(filesIn("app/(public)/find-an-attorney/"), [
    // DEV-001 (hosted E2E D8): no loading boundary (it would stream the
    // selection page, whose not-found then answered 200;
    // application-shell test 3).
    // DEV-001 release 6 (pass 17b) re-pin: "Help me find an attorney", the
    // directory's unsaved pre-filter (pinned below).
    "app/(public)/find-an-attorney/help/page.tsx",
    "app/(public)/find-an-attorney/page.tsx",
    "app/(public)/find-an-attorney/select/actions.ts",
    "app/(public)/find-an-attorney/select/forms.tsx",
    "app/(public)/find-an-attorney/select/page.tsx",
  ]);
  assert.deepEqual(filesIn("app/(public)/attorneys/"), [
    // DEV-001 release 6 (pass 17b) re-pin: the booking continuation's server
    // action, the page of a direct link, the profile screen it shares with
    // the dialog (app/@modal) and the booking panel's start-times route.
    "app/(public)/attorneys/[attorney]/actions.ts",
    "app/(public)/attorneys/[attorney]/page.tsx",
    // DEV-001 pass 5 (Feature 4): the attorney profile photo route (its own
    // contract is in attorney-photo.test.mjs).
    "app/(public)/attorneys/[attorney]/photo/[asset]/route.ts",
    // DEV-001: the profile read made once per request, shared by the page's
    // metadata and the screen.
    "app/(public)/attorneys/[attorney]/profile-read.ts",
    "app/(public)/attorneys/[attorney]/profile-screen.tsx",
    "app/(public)/attorneys/[attorney]/starts/route.ts",
  ]);
  assert.deepEqual(filesIn("app/@modal/"), [
    "app/@modal/(.)attorneys/[attorney]/page.tsx",
    "app/@modal/[...rest]/page.tsx",
    "app/@modal/default.tsx",
    "app/@modal/page.tsx",
  ]);
  const help = codeOf(read("app/(public)/find-an-attorney/help/page.tsx"));
  assert.match(help, /await connection\(\);/);
  assert.ok(
    help.includes("resolveDirectory(DISCOVERY_SOURCES, discoveryQueryOf({})),"),
  );
  assert.ok(help.includes("resolveAreaPresentations(DISCOVERY_SOURCES),"));
  const directory = codeOf(read("app/(public)/find-an-attorney/page.tsx"));
  assert.match(directory, /await connection\(\);/);
  // DEV-001 pass 10 (PASS3 C-DISC-2): the query is the request's own, and
  // the page uses the query the directory answered (the only listed
  // jurisdiction chosen when none is asked for; tested in pass 10).
  assert.match(
    directory,
    /const asked = discoveryQueryOf\(await searchParams\);\n {2}const view = await resolveDirectory\(DISCOVERY_SOURCES, asked, \{\n {4}chooseOnlyJurisdiction: true,\n {2}\}\);\n {2}const query = view\.status === "ready" \? view\.query : asked;/,
  );
  // The filter form is a plain first-party GET of the directory's values.
  // DEV-001 pass 6 (Browse.dc.html filter bar): the form moved to its
  // client component (radios; a choice submits at once), with the same
  // first-party GET and only the directory's own names (the menus are named
  // by their field, the availability segments by theirs); the page holds no
  // form and reads no sort.
  assert.doesNotMatch(directory, /<form\b/);
  assert.match(directory, /<DirectoryFilters\b/);
  const filters = codeOf(read("src/presentation/directory-filters.tsx"));
  assert.match(
    read("src/presentation/directory-filters.tsx"),
    /^"use client";\n/,
  );
  assert.deepEqual(
    [...filters.matchAll(/<form\b[\s\S]*?>/g)].map((m) =>
      m[0].replace(/\s+/g, " "),
    ),
    // DEV-001 release 6 (pass 17a) re-pin: the shared GET form (AppForm,
    // next/form; a GET without a method attribute).
    [],
  );
  assert.deepEqual(
    [...filters.matchAll(/<AppForm\b[\s\S]*?>/g)].map((m) =>
      m[0].replace(/\s+/g, " "),
    ),
    [
      '<AppForm ref={form} action="/find-an-attorney" onSubmit={onSubmit} onChange={onChange} >',
    ],
  );
  assert.deepEqual(
    [...filters.matchAll(/\bname(?:="([^"]+)"|: "([^"]+)")/g)].map(
      (m) => m[1] ?? m[2],
    ),
    [
      "practice_area",
      "jurisdiction",
      "modality",
      "duration",
      "max_price",
      "availability",
    ],
  );
  assert.equal(filters.match(/\bname=\{name\}/g)?.length, 1);
  assert.doesNotMatch(directory + filters, /\bsort\b|\bstyle=/);
  // DEV-001 release 6 (pass 17b) re-pin: the page and the dialog each ask
  // for a fresh request and draw the shared profile screen, which reads the
  // profile through the discovery use case.
  for (const route of [
    "app/(public)/attorneys/[attorney]/page.tsx",
    "app/@modal/(.)attorneys/[attorney]/page.tsx",
  ]) {
    assert.match(codeOf(read(route)), /await connection\(\);/, route);
  }
  const profile = codeOf(
    read("app/(public)/attorneys/[attorney]/profile-screen.tsx"),
  );
  assert.match(
    profile,
    // DEV-001 release 6 staging fixes (L1): through the direct-link
    // resolution (the attorney's one listed jurisdiction).
    /const view = await readProfileForLink\(attorney, jurisdiction\);\n {2}if \(view\.status === "not-found"\) \{\n {4}notFound\(\);\n {2}\}/,
  );
  const continueAction = read("app/(public)/attorneys/[attorney]/actions.ts");
  assert.match(continueAction, /^"use server";\n/);
  assert.equal(
    codeOf(continueAction).match(/export async function \w+\(/g).length,
    1,
  );
  assert.ok(
    codeOf(continueAction).includes(
      "const answer = await continueBooking(DISCOVERY_SOURCES, formData);",
    ),
  );
  const select = codeOf(read("app/(public)/find-an-attorney/select/page.tsx"));
  assert.match(select, /await connection\(\);/);
  // DEV-001 pass 10 (PASS3 C-PROF-1): and the booking panel's choice,
  // checked by the same use case (a malformed one is not found either).
  assert.match(
    select,
    /const view = await resolveSelection\(\n {4}DISCOVERY_SOURCES,\n {4}selectionOf\(await searchParams\),\n {4}bookingChoiceOf\(await searchParams\),\n {2}\);\n {2}if \(view\.status === "invalid"\) \{\n {4}notFound\(\);\n {2}\}/,
  );
  const actions = read("app/(public)/find-an-attorney/select/actions.ts");
  assert.match(actions, /^"use server";\n/);
  assert.equal(codeOf(actions).match(/export async function \w+\(/g).length, 1);
  assert.ok(
    codeOf(actions).includes(
      "const state = await createReferral(DISCOVERY_SOURCES, formData);",
    ),
  );
  const forms = read("app/(public)/find-an-attorney/select/forms.tsx");
  assert.match(forms, /^"use client";\n/);
  // The form sends the selection's own five values, one Intake and one path.
  // DEV-001 (journey fixes): the path is asked (two choices) or, when the
  // card already chose it, sent as that choice (one hidden field). DEV-001
  // pass 6: and the list's offer refinements, each only when given.
  assert.deepEqual(
    [...codeOf(forms).matchAll(/\bname="([^"]+)"/g)].map((m) => m[1]),
    [
      "attorney",
      "jurisdiction",
      "practice_area",
      "availability",
      "page",
      "modality",
      "duration",
      "max_price",
      "intake",
      "path",
      "path",
      "path",
    ],
  );
  for (const file of [
    "app/(public)/find-an-attorney/page.tsx",
    "app/(public)/find-an-attorney/help/page.tsx",
    "app/(public)/find-an-attorney/select/page.tsx",
    "app/(public)/find-an-attorney/select/forms.tsx",
    "app/(public)/find-an-attorney/select/actions.ts",
    "app/(public)/attorneys/[attorney]/page.tsx",
    "app/(public)/attorneys/[attorney]/profile-screen.tsx",
    "app/(public)/attorneys/[attorney]/profile-read.ts",
    "app/(public)/attorneys/[attorney]/actions.ts",
    "app/(public)/attorneys/[attorney]/starts/route.ts",
    "app/@modal/(.)attorneys/[attorney]/page.tsx",
    "src/application/booking-continuation.ts",
    "src/application/booking-review.ts",
    "src/application/discovery.ts",
    "src/application/sign-in-continuation.ts",
    "src/application/public-content.ts",
    "src/presentation/public-site.tsx",
    "src/presentation/discovery-labels.ts",
    "src/infrastructure/discovery/discovery-adapter.ts",
  ]) {
    const code = codeOf(read(file));
    assert.doesNotMatch(
      code,
      /createClient\b|ADMIN_KEY|service_role|SERVICE_ROLE|sb_secret|registration-provisioning|\.from\(|cookies\(|headers\(|dangerouslySetInnerHTML|process\.env/,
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
  // The continuation module and the content module depend on nothing but the
  // shared record checks.
  assert.deepEqual(importsOf(read("src/application/sign-in-continuation.ts")), [
    "./professional-records.ts",
  ]);
  assert.deepEqual(importsOf(read("src/application/public-content.ts")), []);
});

test("S5-13. the public navigation is the fixed list of public pages, linked as first-party paths in order, and the home page renders it", () => {
  const source = codeOf(read("src/presentation/public-site.tsx"));
  // DEV-001 release 6 (pass 17b2) re-pin: the For attorneys page's two entry
  // points moved into its approved page (src/presentation/public-pages.tsx;
  // pinned in dev-001-release5-pass16e P16E-7); the navigation is the only
  // link list here.
  assert.equal(source.indexOf("CONTENT_ACTIONS"), -1);
  assert.deepEqual(
    [...source.matchAll(/\{ href: "([^"]+)", label: "([^"]+)" \}/g)].map(
      (m) => [m[1], m[2]],
    ),
    [
      ["/", "Home"],
      ["/find-an-attorney", "Find an attorney"],
      ["/how-it-works", "How Rosuno works"],
      ["/for-attorneys", "For attorneys"],
      ["/about", "About"],
      ["/help", "Help"],
      ["/contact", "Contact"],
      ["/privacy", "Privacy"],
      ["/terms", "Terms"],
      ["/disclosures", "Disclosures"],
    ],
  );
  // DEV-001: the public frames render the site chrome of the owner's design.
  // DEV-001 release 6 (pass 17a): their links are the interface's one
  // first-party link.
  assert.deepEqual(importsOf(read("src/presentation/public-site.tsx")), [
    "react",
    "./app-link.tsx",
    "./site-chrome.tsx",
  ]);
  // DEV-001: the home page renders the site chrome of the owner's design,
  // whose primary navigation is fixed first-party links.
  assert.match(
    codeOf(read("app/(public)/page.tsx")),
    // DEV-001 pass 15c: the header's session from the shell view and, for a
    // signed-in request, the account standing (a staff member's header).
    /<SitePage session=\{await siteSessionFor\(view\)\} signOut=\{signOut\}>/,
  );
  assert.deepEqual(
    [
      ...codeOf(read("src/presentation/site-chrome.tsx"))
        .slice(
          0,
          codeOf(read("src/presentation/site-chrome.tsx")).indexOf(
            "SITE_FOOTER",
          ),
        )
        .matchAll(/\{ href: "([^"]+)", label: "([^"]+)" \}/g),
    ].map((m) => [m[1], m[2]]),
    [
      ["/find-an-attorney", "Find an attorney"],
      ["/#legal-issues", "Legal matters"],
      ["/how-it-works", "How it works"],
      ["/help", "Help"],
    ],
  );
});

// ---------------------------------------------------------------------------
// MVP-001 S6 PS-A3: public offers on the profile
// ---------------------------------------------------------------------------

test("S5-14. PS-A3: a profile carries the listed attorney's public offers exactly as the database answers them (modality, duration, listed price, currency, in its own order), read strictly; a duplicate pair, a second currency for a chosen jurisdiction, or an unreadable answer makes the profile unavailable; the page shows each offer in words with the currency's own decimal places and never ranks", async () => {
  const offer = (overrides = {}) => ({
    modality: "synthetic_video",
    duration_minutes: 30,
    listed_price_minor: 5000,
    currency_code: "XTS",
    ...overrides,
  });
  const offers = [
    offer(),
    offer({ modality: "synthetic_audio", listed_price_minor: 4000 }),
  ];
  const view = await resolveAttorneyProfile(
    harness({ offers }).sources,
    ATTORNEY,
    J_A,
  );
  assert.equal(view.status, "ready");
  assert.deepEqual(view.offers, [
    {
      modality: "synthetic_video",
      durationMinutes: 30,
      listedPriceMinor: 5000,
      currency: "XTS",
    },
    {
      modality: "synthetic_audio",
      durationMinutes: 30,
      listedPriceMinor: 4000,
      currency: "XTS",
    },
  ]);
  // Without a jurisdiction, several currencies may be shown.
  const anywhere = await resolveAttorneyProfile(
    harness({
      offers: [
        offer(),
        offer({ currency_code: "XXX", listed_price_minor: 3000 }),
      ],
      profile: [profileRow({ upcoming_windows: [] })],
    }).sources,
    ATTORNEY,
    undefined,
  );
  assert.equal(anywhere.status, "ready");
  assert.equal(anywhere.offers.length, 2);
  for (const bad of [
    null,
    [offer(), offer()],
    [offer(), offer({ currency_code: "XXX" })],
    [{ ...offer(), offer_id: "x" }],
    [offer({ listed_price_minor: 0 })],
    [offer({ duration_minutes: 1441 })],
    [offer({ modality: "Video" })],
    [offer({ currency_code: "xts" })],
    Array.from({ length: 101 }, (_, i) => offer({ duration_minutes: i + 1 })),
  ]) {
    assert.deepEqual(
      await resolveAttorneyProfile(
        harness({ offers: bad }).sources,
        ATTORNEY,
        J_A,
      ),
      { status: "unavailable" },
      JSON.stringify(bad)?.slice(0, 120),
    );
  }
  assert.deepEqual(PUBLIC_OFFER_COLUMNS, [
    "modality",
    "duration_minutes",
    "listed_price_minor",
    "currency_code",
  ]);
  assert.equal(
    labels.offerText({
      modality: "synthetic_video",
      durationMinutes: 30,
      listedPriceMinor: 5000,
      currency: "XTS",
    }),
    // Intl separates the code with a no-break space.
    "Synthetic video, 30 minutes: XTS\u00a050.00",
  );
  for (const text of [
    labels.NO_OFFERS,
    labels.OFFERS_NOTE,
    labels.OFFERS_JURISDICTION_NOTE,
  ]) {
    assert.doesNotMatch(
      text,
      /best|recommend|top|cheapest|lowest|ranked|match/i,
      text,
    );
  }
  // DEV-001 release 6 (pass 17b) re-pin: the profile screen (the page's and
  // the dialog's) hands the offers, in the database's order, to the shared
  // profile and to the booking panel; the list price reads "$90" (the
  // currency's narrow symbol, whole units without decimals; Builder
  // decision), the exact amounts with their currency staying on the Review.
  const page = codeOf(
    read("app/(public)/attorneys/[attorney]/profile-screen.tsx"),
  );
  assert.ok(page.includes("const { profile, jurisdictionId, offers } = view;"));
  // DEV-001 release 4 (pass 15c; Profile.dc.html): the page hands the offers,
  // in the database's order, to the shared profile, which shows each one as
  // the design's two columns (its length, with its type when several types
  // are offered, and its listed price) and the consultation types below;
  // nothing sorts or ranks them.
  assert.ok(page.includes("        offers,\n"));
  assert.ok(page.includes("        offers={offers}\n"));
  const shared = codeOf(read("src/presentation/attorney-profile.tsx"));
  assert.ok(shared.includes("const fees = feeRowsOf(content.offers);"));
  assert.ok(
    shared.includes(
      "price: listPriceText(offer.listedPriceMinor, offer.currency),",
    ),
  );
  for (const source of [page, shared]) {
    assert.doesNotMatch(source, /\.sort\(|\.reverse\(/);
  }
});

// DEV-001 (journey fixes, L6): a selection carried through starting a legal
// matter is rebuilt from its checked values only; anything else is none.
test("S5-13b. the intake continuation carries exactly a checked selection and is rebuilt from it; another next, a repeated, malformed or missing value is no continuation", () => {
  const values = {
    next: "select",
    attorney: ATTORNEY,
    jurisdiction: J_A,
    practice_area: AREA,
    availability: "instant",
    dpage: "2",
  };
  const selection = intakeContinuationOf(values);
  assert.deepEqual(selection, {
    attorneyId: ATTORNEY,
    jurisdictionId: J_A,
    practiceAreaId: AREA,
    availability: "instant",
    page: 2,
    requestPath: null,
    refinements: NO_REFINEMENTS,
  });
  // DEV-001 pass 6: the card's request path travels with the continuation.
  const withPath = intakeContinuationOf({ ...values, path: "scheduled" });
  assert.deepEqual(withPath, { ...selection, requestPath: "scheduled" });
  assert.equal(
    intakeContinuationQuery(withPath),
    `next=select&attorney=${ATTORNEY}&jurisdiction=${J_A}&practice_area=${AREA}&availability=instant&dpage=2&path=scheduled`,
  );
  assert.equal(
    selectionPath(withPath),
    `/find-an-attorney/select?attorney=${ATTORNEY}&jurisdiction=${J_A}&practice_area=${AREA}&availability=instant&page=2&path=scheduled`,
  );
  const pathForm = new FormData();
  for (const [name, value] of Object.entries({
    ...values,
    path: "scheduled",
  })) {
    pathForm.append(name, value);
  }
  assert.deepEqual(intakeContinuationOfForm(pathForm), withPath);
  assert.equal(
    intakeContinuationQuery(selection),
    `next=select&attorney=${ATTORNEY}&jurisdiction=${J_A}&practice_area=${AREA}&availability=instant&dpage=2`,
  );
  assert.equal(
    selectionPath(selection),
    `/find-an-attorney/select?attorney=${ATTORNEY}&jurisdiction=${J_A}&practice_area=${AREA}&availability=instant&page=2`,
  );
  for (const broken of [
    { ...values, next: "other" },
    { ...values, next: undefined },
    { ...values, attorney: [ATTORNEY, ATTORNEY] },
    { ...values, jurisdiction: "https://example.invalid/" },
    { ...values, availability: "soon" },
    { ...values, dpage: "26" },
    { ...values, dpage: undefined },
    { ...values, path: "any" },
    { ...values, path: ["instant", "instant"] },
  ]) {
    assert.equal(intakeContinuationOf(broken), null, JSON.stringify(broken));
  }
  const form = new FormData();
  for (const [name, value] of Object.entries(values)) {
    form.append(name, value);
  }
  assert.deepEqual(intakeContinuationOfForm(form), selection);
  form.append("attorney", ATTORNEY);
  assert.equal(intakeContinuationOfForm(form), null);
  assert.equal(intakeContinuationOfForm(new FormData()), null);
});

// ---------------------------------------------------------------------------
// DEV-001 pass 10 (PASS3 C-PROF-1, C-DISC-2)
// ---------------------------------------------------------------------------

test("P10-D1. the profile booking panel's choice (an option and a calendar date) is checked like the selection, carried through sign-in rebuilt from its checked values, never a broadened or echoed value, and the selection itself is unchanged", () => {
  assert.deepEqual(bookingChoiceFrom({}), NO_BOOKING_CHOICE);
  assert.deepEqual(
    bookingChoiceFrom({ option: "", day: "" }),
    NO_BOOKING_CHOICE,
  );
  // DEV-001 release 6 (pass 17b) re-pin: the choice also names the exact
  // start and the price shown, each null when not given.
  assert.deepEqual(
    bookingChoiceFrom({ option: "synthetic_video-30", day: "2026-12-03" }),
    {
      option: "synthetic_video-30",
      day: "2026-12-03",
      slot: null,
      price: null,
    },
  );
  assert.deepEqual(bookingChoiceFrom({ option: "synthetic_video-30" }), {
    option: "synthetic_video-30",
    day: null,
    slot: null,
    price: null,
  });
  for (const option of [
    "Synthetic_video-30",
    "synthetic video-30",
    "synthetic_video-0",
    "synthetic_video-10000",
    "synthetic_video",
    "-30",
    ["synthetic_video-30"],
    30,
    null,
  ]) {
    assert.equal(bookingChoiceFrom({ option }), null, String(option));
  }
  for (const day of [
    "2026-02-30",
    "2026-13-01",
    "2026-1-5",
    "20261203",
    "2026-12-03T00:00:00Z",
    ["2026-12-03"],
    null,
  ]) {
    assert.equal(bookingChoiceFrom({ day }), null, String(day));
    assert.equal(isCalendarDay(day), false, String(day));
  }
  assert.equal(isCalendarDay("2028-02-29"), true);
  // From the selection page's query: a repeated value is malformed.
  assert.equal(
    bookingChoiceOf({ option: ["synthetic_video-30", "synthetic_video-60"] }),
    null,
  );
  assert.deepEqual(bookingChoiceOf({}), NO_BOOKING_CHOICE);
  // The canonical selection path, then the choice, in a fixed order.
  const choice = { option: "synthetic_video-30", day: "2026-12-03" };
  const withChoice = `${CANONICAL}&option=synthetic_video-30&day=2026-12-03`;
  assert.equal(selectionPathWith(SELECTION, choice), withChoice);
  assert.equal(selectionPathWith(SELECTION, NO_BOOKING_CHOICE), CANONICAL);
  assert.equal(continuationOf(withChoice), withChoice);
  assert.equal(
    continuationOf(`${CANONICAL}&day=2026-12-03&option=synthetic_video-30`),
    withChoice,
  );
  assert.equal(continuationOf(`${CANONICAL}&option=`), CANONICAL);
  for (const bad of [
    `${CANONICAL}&option=synthetic_video-30&option=synthetic_video-60`,
    `${CANONICAL}&option=Synthetic-30`,
    `${CANONICAL}&day=2026-02-30`,
    `${CANONICAL}&slot=2026-12-03`,
    // DEV-001 release 6 (pass 17b): a start or a price only with an option,
    // each a real UTC minute or a price with its currency.
    `${CANONICAL}&slot=202612031630`,
    `${CANONICAL}&option=synthetic_video-30&slot=202612031690`,
    `${CANONICAL}&option=synthetic_video-30&slot=2026-12-03T16:30:00Z`,
    `${CANONICAL}&price=9000-usd`,
    `${CANONICAL}&option=synthetic_video-30&price=9000`,
    `${CANONICAL}&option=synthetic_video-30&price=0-usd`,
    `${CANONICAL}&book=scheduled`,
  ]) {
    assert.equal(continuationOf(bad), null, bad);
  }
  assert.equal(
    signInPathFor(SELECTION, choice),
    `/sign-in?${CONTINUATION_FIELD}=${encodeURIComponent(withChoice)}`,
  );
  assert.equal(
    signInPathFor(SELECTION),
    `/sign-in?${CONTINUATION_FIELD}=${encodeURIComponent(CANONICAL)}`,
  );
  // The selection's own fields for a GET form: exactly the canonical path's
  // pairs, in its order (and only the given optional ones).
  assert.deepEqual(selectionFields(SELECTION), [
    ["attorney", ATTORNEY],
    ["jurisdiction", J_A],
    ["availability", "any"],
    ["page", "1"],
  ]);
  const full = selectionOf({
    attorney: ATTORNEY,
    jurisdiction: J_A,
    practice_area: AREA,
    availability: "scheduled",
    page: "2",
    path: "scheduled",
    modality: "synthetic_video",
    duration: "30",
    max_price: "5000",
  });
  assert.deepEqual(
    selectionFields(full).map(([name]) => name),
    [
      "attorney",
      "jurisdiction",
      "practice_area",
      "availability",
      "page",
      "path",
      "modality",
      "duration",
      "max_price",
    ],
  );
  assert.equal(
    `${"/find-an-attorney/select"}?${selectionFields(full)
      .map(([name, value]) => `${name}=${value}`)
      .join("&")}`,
    selectionPath(full),
  );
});

test("P10-D2. the selection page checks the booking choice with the selection (a malformed one is invalid), hands an anonymous visitor to sign-in with it, answers it to the form, and the Referral it records is exactly the selection's own", async () => {
  const choice = { option: "synthetic_video-30", day: "2026-12-03" };
  assert.deepEqual(await resolveSelection(harness().sources, SELECTION, null), {
    status: "invalid",
  });
  const anonymous = harness({ subject: null });
  assert.deepEqual(
    await resolveSelection(anonymous.sources, SELECTION, choice),
    {
      status: "sign-in-required",
      signInHref: `/sign-in?continuation=${encodeURIComponent(
        `${CANONICAL}&option=synthetic_video-30&day=2026-12-03`,
      )}`,
    },
  );
  const { sources, calls } = harness();
  const view = await resolveSelection(sources, SELECTION, choice);
  assert.equal(view.status, "ready");
  assert.deepEqual(view.choice, choice);
  assert.deepEqual(view.selection, SELECTION);
  assert.deepEqual(calls, [["profile", ATTORNEY, J_A]]);
  // Without a choice it is none.
  const plain = await resolveSelection(harness().sources, SELECTION);
  assert.deepEqual(plain.choice, NO_BOOKING_CHOICE);
  // The form posts no choice field: the selection action never reads one.
  const forms = codeOf(read("app/(public)/find-an-attorney/select/forms.tsx"));
  assert.doesNotMatch(forms, /name="(?:option|day)"/);
});

test("P10-D3. the directory chooses the only listed jurisdiction when none is asked for (and only when asked to, as the page does); two listed jurisdictions, a malformed value or an unknown one are answered as asked", async () => {
  const only = harness();
  const view = await resolveDirectory(
    only.sources,
    discoveryQueryOf({ availability: "any" }),
    { chooseOnlyJurisdiction: true },
  );
  assert.equal(view.status, "ready");
  assert.equal(view.prompt, null);
  assert.equal(view.query.jurisdictionId, J_A);
  assert.equal(view.results.entries.length, 2);
  assert.ok(only.calls.some(([name]) => name === "directory"));
  // Without the setting, the directory still asks (its own contract).
  const asked = await resolveDirectory(harness().sources, discoveryQueryOf({}));
  assert.equal(asked.prompt, "choose");
  assert.equal(asked.query.jurisdictionId, null);
  // Two listed jurisdictions: the visitor chooses.
  const two = harness({
    filters: [
      {
        filter_kind: "jurisdiction",
        id: J_A,
        code: "SYN_A",
        name: "Synthetic A",
      },
      {
        filter_kind: "jurisdiction",
        id: J_B,
        code: "SYN_B",
        name: "Synthetic B",
      },
    ],
  });
  const both = await resolveDirectory(two.sources, discoveryQueryOf({}), {
    chooseOnlyJurisdiction: true,
  });
  assert.equal(both.prompt, "choose");
  assert.equal(both.query.jurisdictionId, null);
  assert.ok(!two.calls.some(([name]) => name === "directory"));
  // A malformed value is never replaced by the only jurisdiction.
  const malformed = await resolveDirectory(
    harness().sources,
    discoveryQueryOf({ jurisdiction: "x" }),
    { chooseOnlyJurisdiction: true },
  );
  assert.equal(malformed.prompt, "invalid");
  // An unknown one is invalid too.
  const unknown = await resolveDirectory(
    harness().sources,
    discoveryQueryOf({ jurisdiction: J_B }),
    { chooseOnlyJurisdiction: true },
  );
  assert.equal(unknown.prompt, "invalid");
});

// DEV-001 release 6 staging fixes (L1): a direct /attorneys/<id> link.
test("L1. a profile opened with no jurisdiction is the profile for the attorney's one listed jurisdiction; listed in several, or with a jurisdiction named, it is read exactly as asked", async () => {
  const neutral = profileRow({ upcoming_windows: [] });
  const one = harness({ profile: [neutral] });
  const view = await resolveAttorneyProfileForLink(
    one.sources,
    ATTORNEY,
    undefined,
  );
  assert.equal(view.status, "ready");
  assert.equal(view.jurisdictionId, J_A);
  assert.deepEqual(
    one.calls.filter(([name]) => name === "profile"),
    [
      ["profile", ATTORNEY, null],
      ["profile", ATTORNEY, J_A],
    ],
  );
  const several = harness({
    profile: [
      profileRow({
        upcoming_windows: [],
        jurisdictions: [
          { id: J_A, code: "SYN_A", name: "Synthetic A" },
          { id: J_B, code: "SYN_B", name: "Synthetic B" },
        ],
      }),
    ],
  });
  const neutralView = await resolveAttorneyProfileForLink(
    several.sources,
    ATTORNEY,
    undefined,
  );
  assert.equal(neutralView.status, "ready");
  assert.equal(neutralView.jurisdictionId, null);
  assert.equal(several.calls.filter(([name]) => name === "profile").length, 1);
  const named = harness();
  assert.deepEqual(
    await resolveAttorneyProfileForLink(named.sources, ATTORNEY, J_A),
    await resolveAttorneyProfile(harness().sources, ATTORNEY, J_A),
  );
  assert.equal(named.calls.filter(([name]) => name === "profile").length, 1);
  assert.deepEqual(
    await resolveAttorneyProfileForLink(named.sources, "x", undefined),
    { status: "not-found" },
  );
});

test("L2. DEV-001: the profile's independent reads are asked together, not one after another", async () => {
  // Each read waits until all six have started: asked one after another, the
  // first would wait for a start that never comes and the race below loses.
  const wanted = 6;
  const started = [];
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const asked = (name, result) => async () => {
    started.push(name);
    if (started.length === wanted) {
      release();
    }
    await gate;
    return result;
  };
  const sources = {
    reads: async () => ({
      profile: async () => rows([profileRow({ upcoming_windows: [] })]),
      offers: asked("offers", rows([])),
      practiceAreas: asked("practiceAreas", rows([])),
      offerOptions: asked("offerOptions", rows([])),
      cardDetails: asked("cardDetails", rows([])),
      talkNowLengths: asked("talkNowLengths", rows([])),
      holdPeriod: asked("holdPeriod", rows([])),
    }),
  };
  const view = await Promise.race([
    resolveAttorneyProfile(sources, ATTORNEY, J_A),
    new Promise((resolve) => setTimeout(() => resolve("sequential"), 1000)),
  ]);
  assert.notEqual(view, "sequential");
  assert.equal(view.status, "ready");
  assert.deepEqual([...started].sort(), [
    "cardDetails",
    "holdPeriod",
    "offerOptions",
    "offers",
    "practiceAreas",
    "talkNowLengths",
  ]);
});
