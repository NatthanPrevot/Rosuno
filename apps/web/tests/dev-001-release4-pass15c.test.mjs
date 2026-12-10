// DEV-001 release 4, pass 15c (the owner's directive "PRODUCT EXPERIENCE,
// ONBOARDING AND MARKETPLACE REFINEMENT"): routing by role and state, a
// booking continuation carried through creating an account (never an open
// redirect), administrators who never look like clients while signing in,
// and the onboarding, profile and staff refinements of this pass. Synthetic
// data only.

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
  continuationOf,
  selectionContinuationOf,
  signInPathWith,
  signUpPathWith,
  SELECTION_PATH,
} from "../src/application/sign-in-continuation.ts";
import {
  resolvePracticeAreaOverview,
  waitlistedDraftsOf,
} from "../src/application/practice-areas.ts";
import { moneyText } from "../src/presentation/request-labels.ts";
import { informationAsksOf } from "../src/presentation/staff-review-labels.ts";
import {
  accountSummaryOf,
  siteSessionOf,
  workspaceDestinationOf,
  WORKSPACE_DESTINATIONS,
} from "../src/application/workspace-routing.ts";
import { signInEntryOf } from "../src/presentation/sign-in-entry.ts";
import { appLinkNavigation, writeAppLink } from "./app-link-fixture.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-15c-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const jsxRuntime = import.meta.resolve("react/jsx-runtime");
const react = import.meta.resolve("react");
const loaded = new Map();
// DEV-001 release 6 (pass 17a): the interface's first-party link, linked to
// the stand-ins of next/link and next/navigation (./app-link-fixture.mjs).
const appLink = writeAppLink(directory);

// A presentation module transpiled as written, its .tsx imports likewise and
// its .ts imports as the real files (or a named stand-in: a server action
// module is never loaded here).
async function load(path, stubs = {}) {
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
      if (Object.hasOwn(stubs, specifier)) {
        return `${keyword}"${stubs[specifier]}"`;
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

const ATTORNEY = "00000000-0000-4000-8000-000000000010";
const JURISDICTION = "00000000-0000-4000-8000-000000000020";
const SELECTION = `${SELECTION_PATH}?attorney=${ATTORNEY}&jurisdiction=${JURISDICTION}&availability=any&page=1&path=scheduled`;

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
// Routing
// ---------------------------------------------------------------------------

test("15C-1. routing per role and state: clients land on the home page, applicants on the application, submitted applicants on the status page, approved attorneys on the workspace, staff on the administration workspace, and an unreadable or inactive account on the neutral account page", () => {
  const cases = [
    [ready(), "/"],
    [ready({ client: false }), "/"],
    [ready({ registrationPath: "attorney" }), "/attorney/apply"],
    [ready({ attorney: "in-progress" }), "/attorney/professional"],
    [ready({ attorney: "more-information" }), "/attorney/professional"],
    [ready({ attorney: "under-review" }), "/attorney/application"],
    [ready({ attorney: "approved" }), "/attorney/dashboard"],
    [ready({ staff: true }), "/staff"],
    // QA-02: a staff member who also holds a client profile.
    [ready({ staff: true, client: true }), "/staff"],
    [{ status: "unavailable" }, "/account"],
    [ready({ accountState: null, client: false }), "/account"],
    [ready({ accountState: "suspended", staff: true }), "/account"],
    [ready({ accountState: "pending_verification" }), "/auth/confirm"],
    [{ status: "sign-in-required" }, "/sign-in"],
  ];
  for (const [standing, destination] of cases) {
    assert.equal(
      workspaceDestinationOf(standing),
      destination,
      JSON.stringify(standing),
    );
    assert.ok(WORKSPACE_DESTINATIONS.includes(destination));
  }
  // Nothing routes to the client workspace any more.
  for (const [standing] of cases) {
    assert.notEqual(workspaceDestinationOf(standing), "/client");
  }
  // The sign-in action still lets a checked continuation win: the page
  // posts the rebuilt continuation, the action rebuilds it again. DEV-001
  // release 5 (pass 16e; hosted E2E D4) re-pin, equally strict: the rebuilt
  // destination goes through the booking continuation's use case (its own
  // destination, or the review of the selection the database recorded).
  const action = codeOf(read("app/sign-in/actions.ts"));
  assert.ok(
    action.includes(
      "const continued = await continuedSignInOf(\n      DISCOVERY_SOURCES,\n      signInDestinationOf(formData),\n    );",
    ),
  );
  assert.ok(action.includes("redirect(continued.destination);"));
});

test("15C-2. a booking continuation is carried through creating an account: the sign-in page's sign-up link, the sign-up page's sign-in link and the 'Check your email' panel keep only the checked selection path, never anything else", async () => {
  // The sign-in card's "Create an account" keeps the checked selection.
  const entry = signInEntryOf(continuationOf(SELECTION));
  assert.equal(
    entry.switchHref,
    `/sign-up?continuation=${encodeURIComponent(SELECTION)}`,
  );
  assert.equal(entry.audience, "client");
  // Round trip: each hop rebuilds exactly the same checked path.
  const carried = new URL(entry.switchHref, "https://rosuno.invalid");
  assert.equal(
    selectionContinuationOf(carried.searchParams.get("continuation")),
    SELECTION,
  );
  assert.equal(
    signInPathWith(SELECTION),
    `/sign-in?continuation=${encodeURIComponent(SELECTION)}`,
  );
  // Open redirects and anything that is not a booking continuation are
  // refused: the plain pages, never the value.
  for (const hostile of [
    "https://elsewhere.invalid/find-an-attorney/select",
    "//elsewhere.invalid",
    "/\\elsewhere.invalid",
    `${SELECTION}&next=https://elsewhere.invalid`,
    `${SELECTION}#fragment`,
    `${SELECTION_PATH}?attorney=${ATTORNEY}`,
    "/client",
    "/staff",
    "/attorney/apply",
    "javascript:alert(1)",
    "",
    null,
    undefined,
    ["one", "two"],
  ]) {
    assert.equal(selectionContinuationOf(hostile), null, String(hostile));
    assert.equal(signUpPathWith(hostile), "/sign-up", String(hostile));
    assert.equal(signInPathWith(hostile), "/sign-in", String(hostile));
  }
  // The sign-up page reads it only through the checks, on the client path,
  // never posts it and never stores it.
  // DEV-001 release 6 (pass 17c1) re-pin: the server page reads it through
  // the checks and hands it to the client form (form.tsx).
  const signUpPage = codeOf(read("app/sign-up/page.tsx"));
  const signUp = codeOf(read("app/sign-up/form.tsx"));
  assert.ok(
    signUpPage.includes(
      "continuation={selectionContinuationOf(query.continuation)}",
    ),
  );
  assert.ok(
    signUp.includes("const selection = attorneyPath ? null : continuation;"),
  );
  assert.doesNotMatch(
    signUpPage,
    /name=\{CONTINUATION_FIELD\}|name="continuation"|localStorage|sessionStorage|document\.cookie/,
  );
  assert.doesNotMatch(
    signUp,
    /name=\{CONTINUATION_FIELD\}|name="continuation"|localStorage|sessionStorage|document\.cookie/,
  );
  // The panel: with a kept request, the way back to it once confirmed and a
  // sign-in link that keeps it; without one (or on the attorney entry), the
  // plain links.
  const { RegistrationSent } = await load(
    "src/presentation/registration-feedback.tsx",
  );
  const render = (props) =>
    renderToStaticMarkup(
      createElement(RegistrationSent, {
        titleId: "synthetic-sent",
        email: "member@example.invalid",
        attorney: false,
        resend: async (state) => state,
        onUseDifferentEmail: () => {},
        ...props,
      }),
    );
  const hrefs = (html) =>
    [...html.matchAll(/href="([^"]*)"/g)].map((m) =>
      m[1].replaceAll("&amp;", "&"),
    );
  const kept = render({ continuation: SELECTION });
  assert.deepEqual(hrefs(kept), [
    SELECTION,
    `/sign-in?continuation=${encodeURIComponent(SELECTION)}`,
    "/forgot-password",
  ]);
  assert.ok(kept.includes("continue my request"));
  const plain = render({});
  assert.deepEqual(hrefs(plain), ["/sign-in", "/forgot-password"]);
  const hostile = render({ continuation: "https://elsewhere.invalid" });
  assert.deepEqual(hrefs(hostile), ["/sign-in", "/forgot-password"]);
  const attorney = render({ attorney: true, continuation: SELECTION });
  assert.deepEqual(hrefs(attorney), [
    "/sign-in?continuation=%2Fattorney%2Fapply",
    "/forgot-password",
  ]);
  // The confirmation link and its route stay fixed (P2-006): no
  // destination is read there.
  const confirm = codeOf(read("app/auth/confirm/route.ts"));
  assert.doesNotMatch(confirm, /continuation/);
});

// ---------------------------------------------------------------------------
// Administrators never look like clients while signing in
// ---------------------------------------------------------------------------

test("15C-3. the sign-in card is role-neutral; a staff member's step-up and setup pages use the staff frame and staff wording; the account pages' strip offers a staff member no client workspace; the public header offers a staff member the Admin link", async () => {
  const plain = signInEntryOf(null);
  assert.equal(plain.title, "Sign in to Rosuno");
  assert.equal(plain.audience, "neutral");
  const frame = await load("src/presentation/auth-frame.tsx");
  assert.equal(frame.asideOf("neutral"), frame.NEUTRAL_AUTH_ASIDE);
  assert.equal(frame.asideOf("client"), frame.CLIENT_AUTH_ASIDE);
  assert.equal(frame.asideOf("attorney"), frame.ATTORNEY_AUTH_ASIDE);
  assert.doesNotMatch(
    JSON.stringify(frame.NEUTRAL_AUTH_ASIDE.title),
    /client|legal help/i,
  );
  // The step-up and setup pages: the staff frame for a staff principal only
  // (the use case's own kind), with every state, form and check unchanged.
  for (const page of [
    "app/account/step-up/page.tsx",
    "app/account/security/page.tsx",
  ]) {
    const code = codeOf(read(page));
    assert.ok(code.includes("<StaffSecurityFrame"), page);
    assert.ok(code.includes('subtitle="Admin · Sign-in security"'), page);
    assert.match(code, /staff=\{view\.kind === "staff"\}/, page);
  }
  const stepUp = codeOf(read("app/account/step-up/page.tsx"));
  assert.ok(stepUp.includes('"Confirm your staff sign-in"'));
  assert.ok(stepUp.includes("<StepUpForm to={view.target} />"));
  // The strip: staff takes precedence on the account pages (QA-02 holds a
  // client profile too). DEV-001 release 5 (pass 16e; hosted E2E D1 and O4,
  // the owner's directive: administrators must not appear as clients)
  // re-pin, equally strict: the staff frame and the attorney frame (and an
  // attorney's step-up and setup pages) list no client workspace either; the
  // client area still lists the account's other workspaces, and the account
  // page lists every workspace (tests/dev-001-release5-pass16e.test.mjs).
  const qa02 = ready({ staff: true, client: true });
  const accountPages = accountSummaryOf(qa02, null);
  assert.equal(accountPages.role, "Staff account");
  assert.deepEqual(accountPages.workspaces, []);
  assert.deepEqual(accountSummaryOf(qa02, "staff").workspaces, []);
  assert.deepEqual(
    accountSummaryOf(ready({ attorney: "approved" }), null).workspaces,
    [],
  );
  assert.deepEqual(
    accountSummaryOf(ready({ attorney: "approved" }), "attorney").workspaces,
    [],
  );
  assert.deepEqual(
    accountSummaryOf(qa02, "client").workspaces.map((w) => w.label),
    ["Staff workspace"],
  );
  // The public header.
  assert.equal(siteSessionOf(qa02), "staff");
  assert.equal(siteSessionOf(ready()), "authenticated");
  assert.equal(
    siteSessionOf(ready({ staff: true, accountState: "suspended" })),
    "authenticated",
  );
  assert.equal(siteSessionOf({ status: "unavailable" }), "authenticated");
  assert.equal(siteSessionOf({ status: "sign-in-required" }), "anonymous");
  const { SiteHeader } = await load("src/presentation/site-chrome.tsx");
  const header = (session) =>
    renderToStaticMarkup(
      createElement(SiteHeader, { session, signOut: async () => {} }),
    );
  assert.ok(header("staff").includes('href="/staff"'));
  assert.ok(header("staff").includes(">Admin<"));
  assert.equal(header("staff").includes("Your workspace"), false);
  assert.ok(header("authenticated").includes('href="/workspace"'));
  assert.equal(header("authenticated").includes('href="/staff"'), false);
});

// ---------------------------------------------------------------------------
// Onboarding
// ---------------------------------------------------------------------------

const ACTIONS_STUB = (() => {
  const file = join(directory, "professional-actions-stub.mjs");
  writeFileSync(
    file,
    // DEV-001 release 5: and the flagged-claim correction.
    "const action = async (state) => state;\nexport const saveDetails = action, saveLicense = action, saveInsurance = action, submitForReview = action, uploadPhoto = action, removePhoto = action, correctClaim = action;\n",
  );
  return pathToFileURL(file).href;
})();

const FACTS = Object.freeze({
  attorneyId: ATTORNEY,
  jurisdiction: "Synthetic State A",
  profileHref: null,
  practiceAreas: [],
  availableNow: false,
  scheduledAvailability: false,
  details: null,
  photoUrl: null,
  listed: false,
  managed: [],
});

test("15C-4. 'Name shown to clients' starts from the account's own name when none is saved (the applicant's to change, saved only with the form), the editor says it holds unsaved changes, and About you offers 'Save and continue'; a saved name is never replaced", async () => {
  // DEV-001 release 6 (pass 18a) re-pin, equally strict: the name lives in
  // Personal information (the studio shows it, never sends it), prefilled
  // from the account's own name until one is saved, never replacing a saved
  // name; About you (the profile studio) has no Save or "Save and
  // continue" of its own: the section's Continue saves it.
  const { PersonalDetailsForm } = await load(
    "app/attorney/professional/forms.tsx",
    { "./actions.ts": ACTIONS_STUB },
  );
  const render = (props) =>
    renderToStaticMarkup(
      createElement(PersonalDetailsForm, {
        displayName: "",
        yearsExperience: "",
        suggestedName: null,
        ...props,
      }),
    );
  const prefilled = render({ suggestedName: "Synthetic Member" });
  assert.match(prefilled, /name="display_name"[^>]*value="Synthetic Member"/);
  assert.ok(prefilled.includes("From your account."));
  const saved = render({
    displayName: "Synthetic Attorney",
    suggestedName: "Synthetic Member",
  });
  assert.match(saved, /name="display_name"[^>]*value="Synthetic Attorney"/);
  assert.equal(saved.includes("Synthetic Member"), false);
  const { ProfileStudio } = await load(
    "app/attorney/professional/profile-studio.tsx",
    { "./actions.ts": ACTIONS_STUB },
  );
  const studio = renderToStaticMarkup(
    createElement(ProfileStudio, {
      mode: "application",
      facts: FACTS,
      displayName: "Synthetic Attorney",
      yearsExperience: "7",
      headline: "",
      bio: "",
      nameEditable: false,
      detailsEditable: true,
      photo: { status: "unavailable" },
      practiceHref: "/attorney/professional?section=practice-areas",
      personalHref: "/attorney/professional?section=personal",
      testEnvironment: false,
    }),
  );
  assert.equal(studio.includes("Save and continue"), false);
  assert.equal(studio.includes("Save changes"), false);
  assert.equal(studio.includes('name="display_name"'), false);
  assert.ok(studio.includes("Saved when you continue."));
  assert.ok(studio.includes("Synthetic Attorney · 7 years in practice"));
  // The wizard hands over the account's own name and email address from the
  // centralized standing, and shows the account on the review step.
  const page = codeOf(read("app/attorney/professional/page.tsx"));
  // DEV-001 release 6 (pass 17c1) re-pin: read beside the configured
  // credential options.
  assert.ok(
    page.includes(
      "const [standing, choices, identityView] = await Promise.all([\n      resolveAccountStanding(ACCOUNT_STANDING_SOURCES),",
    ),
  );
  // DEV-001 release 5 (pass 16b) re-pin: the name starts from the
  // account's own first and last name (else its recorded name) in Personal
  // information, and leaving any section by Continue, Back, the rail or the
  // review's links saves its changed forms first and warns about anything
  // that would add a claim (section-autosave), instead of the guard.
  assert.ok(
    page.includes(
      "? `${accountNames.firstName} ${accountNames.lastName}`\n      : (account?.name ?? null);",
    ),
  );
  assert.ok(page.includes("suggestedName={suggestedName}"));
  // DEV-001 release 6 (pass 18a) re-pin: the account is shown in Personal
  // information (the review summarises the sections only).
  assert.ok(page.includes('{account?.email ?? "Can\'t be shown right now"}'));
  assert.ok(page.includes('<SectionAutosave scopeId="application-section" />'));
  assert.equal(page.includes("GuardedContinue"), false);
  assert.ok(
    page.includes(
      '<ButtonLink\n              variant="primary"\n              href={sectionHref(next)}\n              data-section-link=""\n            >',
    ),
  );
});

test("15C-5. the unsaved-changes guard: a form whose fields differ from what the page rendered, or that marks itself unsaved, keeps the visitor on the step; nothing else does", async () => {
  const { formHasUnsavedChanges } = await load(
    "src/presentation/step-continue.tsx",
  );
  const field = (props) => Object.assign(Object.create(null), props);
  class FakeInput {
    constructor(props) {
      Object.assign(this, props);
    }
  }
  class FakeTextArea {
    constructor(props) {
      Object.assign(this, props);
    }
  }
  class FakeSelect {
    constructor(props) {
      Object.assign(this, props);
    }
  }
  globalThis.HTMLInputElement = FakeInput;
  globalThis.HTMLTextAreaElement = FakeTextArea;
  globalThis.HTMLSelectElement = FakeSelect;
  try {
    const form = (elements, unsaved) => ({
      dataset: unsaved ? { unsaved: "true" } : {},
      elements,
    });
    assert.equal(formHasUnsavedChanges(form([], true)), true);
    assert.equal(
      formHasUnsavedChanges(
        form([
          new FakeInput({ type: "hidden", value: "x", defaultValue: "y" }),
          new FakeInput({ type: "search", value: "x", defaultValue: "" }),
          new FakeInput({ type: "text", value: "same", defaultValue: "same" }),
          new FakeSelect({
            value: "a",
            options: [
              field({ value: "a", defaultSelected: false }),
              field({ value: "b", defaultSelected: false }),
            ],
          }),
        ]),
      ),
      false,
    );
    assert.equal(
      formHasUnsavedChanges(
        form([new FakeInput({ type: "text", value: "new", defaultValue: "" })]),
      ),
      true,
    );
    assert.equal(
      formHasUnsavedChanges(
        form([
          new FakeTextArea({
            value: "typed",
            defaultValue: "",
            disabled: false,
          }),
        ]),
      ),
      true,
    );
    assert.equal(
      formHasUnsavedChanges(
        form([
          new FakeInput({
            type: "checkbox",
            checked: true,
            defaultChecked: false,
          }),
        ]),
      ),
      true,
    );
    assert.equal(
      formHasUnsavedChanges(
        form([
          new FakeSelect({
            value: "b",
            options: [
              field({ value: "a", defaultSelected: true }),
              field({ value: "b", defaultSelected: false }),
            ],
          }),
        ]),
      ),
      true,
    );
  } finally {
    delete globalThis.HTMLInputElement;
    delete globalThis.HTMLTextAreaElement;
    delete globalThis.HTMLSelectElement;
  }
});

// A practice-area world: an applicant licensed in a waitlisted and an open
// jurisdiction, with application drafts in each.
const pid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const J_WAIT = pid(110);
const J_OPEN = pid(111);
const AREA = pid(120);
const DOC_REQUIREMENTS = Object.freeze({
  statement_required: false,
  questions: [],
  documents: { required: true, max_count: 3 },
  acknowledgments: [],
});
function areaWorld({ documents = [], documentRead = "rows" } = {}) {
  const rows = (value) => ({ kind: "rows", rows: value });
  const draft = (id, jurisdiction, requirements) => ({
    id,
    attorney_id: pid(3),
    jurisdiction_id: jurisdiction,
    practice_area_id: AREA,
    authorisation_id: null,
    origin: "application",
    request_kind: "area",
    state: "draft",
    statement: null,
    answers: {},
    acknowledged_keys: [],
    subcategory_ids: [],
    requirements,
    requirements_policy_version_id: pid(160),
    submitted_at: null,
    decided_at: null,
    created_at: "2026-11-29T12:00:00+00:00",
    updated_at: "2026-11-29T12:05:00+00:00",
  });
  const reads = {
    usersOf: async () =>
      rows([{ id: pid(2), auth_user_id: pid(1), account_state: "active" }]),
    profilesOf: async () =>
      rows([
        {
          id: pid(3),
          user_id: pid(2),
          display_name: "",
          headline: null,
          bio: null,
          years_experience: null,
          profile_state: "applicant",
          created_at: "2026-11-29T12:00:00+00:00",
          updated_at: "2026-11-29T12:00:00+00:00",
        },
      ]),
    standing: async () => rows([]),
    requestsOf: async () =>
      rows([
        draft(pid(150), J_WAIT, {
          ...DOC_REQUIREMENTS,
          documents: { required: false, max_count: 0 },
        }),
        draft(pid(151), J_OPEN, DOC_REQUIREMENTS),
      ]),
    eventsOf: async () => rows([]),
    documentsOf: async () =>
      documentRead === "rows" ? rows(documents) : { kind: "error" },
    documentResourcesOf: async (ids) =>
      rows(
        ids.map((resource) => ({
          id: resource,
          state: "available",
          mime_type: "application/pdf",
          byte_size: 1000,
        })),
      ),
    licensesOf: async () =>
      rows([{ jurisdiction_id: J_WAIT }, { jurisdiction_id: J_OPEN }]),
    practiceAreas: async () =>
      rows([
        { id: AREA, code: "syn_area", name: "Synthetic area", active: true },
      ]),
    subcategories: async () => rows([]),
  };
  return {
    session: { currentSubject: async () => pid(1) },
    account: {
      currentAccount: async () => ({
        kind: "user",
        id: pid(1),
        emailConfirmedAt: "2026-11-29T12:00:00+00:00",
      }),
    },
    reads: async () => reads,
    directory: async () => ({
      jurisdictions: async () =>
        rows([
          {
            id: J_WAIT,
            code: "SYN_W",
            name: "Synthetic Waitlist",
            lifecycle_state: "waitlist",
          },
          {
            id: J_OPEN,
            code: "SYN_O",
            name: "Synthetic Open",
            lifecycle_state: "live",
          },
        ]),
    }),
    writes: async () => ({}),
  };
}

test("15C-6. a draft in a waitlisted jurisdiction is flagged before submission (the database would refuse the whole application), and a missing required document makes a draft unfinished", async () => {
  const missing = await resolvePracticeAreaOverview(areaWorld());
  assert.equal(missing.status, "ready");
  const byId = new Map(missing.requests.map((r) => [r.id, r]));
  assert.equal(byId.get(pid(150)).waitlist, true);
  assert.equal(byId.get(pid(151)).waitlist, false);
  // The open jurisdiction's draft needs a supporting document it lacks.
  assert.equal(byId.get(pid(151)).complete, false);
  assert.deepEqual(
    waitlistedDraftsOf(missing).map((r) => [r.id, r.jurisdiction]),
    [[pid(150), "Synthetic Waitlist"]],
  );
  // With an available document, the draft is complete.
  const withDocument = await resolvePracticeAreaOverview(
    areaWorld({
      documents: [
        { resource_id: pid(170), created_at: "2026-11-29T12:06:00+00:00" },
      ],
    }),
  );
  assert.equal(
    withDocument.requests.find((r) => r.id === pid(151)).complete,
    true,
  );
  // A document list that can't be read decides nothing here (as before);
  // the database checks every draft again on submission.
  const unread = await resolvePracticeAreaOverview(
    areaWorld({ documentRead: "error" }),
  );
  assert.equal(unread.requests.find((r) => r.id === pid(151)).complete, true);
  assert.deepEqual(waitlistedDraftsOf({ status: "unavailable" }), []);
  // The steps warn before submission and offer no submit button meanwhile.
  const page = codeOf(read("app/attorney/professional/page.tsx"));
  assert.ok(page.includes("const waitlisted = waitlistedDraftsOf(areas);"));
  // DEV-001 release 6 (pass 18a) re-pin: after the exact missing items, a
  // waitlisted draft warns instead of the submit button.
  assert.ok(
    page.includes(
      ") : waitlisted.length > 0 ? (\n              <WaitlistWarning drafts={waitlisted} review />",
    ),
  );
  const cards = codeOf(read("app/attorney/practice-areas/cards.tsx"));
  assert.ok(
    cards.includes(
      'if (request !== null && request.state === "draft" && request.waitlist) {',
    ),
  );
  // A licence comes first, said plainly, with the way to add one.
  const areas = codeOf(read("app/attorney/practice-areas/page.tsx"));
  // DEV-001 release 5 (pass 16b) re-pin: the Licences & credentials section.
  assert.ok(
    areas.includes('href="/attorney/professional?section=credentials"'),
  );
  // Before approval no specialization is marked as needing its own review.
  const forms = codeOf(read("app/attorney/practice-areas/forms.tsx"));
  assert.ok(forms.includes("{sub.approvalRequired && !applicant ? ("));
});

test("15C-7. the status hub shows nothing as Locked to an applicant: weekly hours can be set now, fees open after approval with the plain reason", async () => {
  // DEV-001 release 6 (pass 18a) re-pin, equally strict: the hub's
  // checklist (one model for the applicant workspace and the Overview).
  // Fees are "with Rosuno" only where the offer read itself answers no
  // options for the stage, never by the page's own rule; weekly hours are
  // always the attorney's, with their link; both are offered at every stage.
  const page = codeOf(read("app/attorney/application/page.tsx"));
  assert.ok(page.includes("resolveAttorneyOffers(OFFER_SOURCES),"));
  assert.ok(
    page.includes("resolveAttorneySchedule(ATTORNEY_SCHEDULE_SOURCES),"),
  );
  assert.ok(page.includes("checklistFromReads({"));
  assert.equal(page.includes(">Locked<"), false);
  assert.equal(page.includes("Fees after approval"), false);
  const { feesFactOf } =
    await import("../src/presentation/activation-facts.ts");
  assert.equal(feesFactOf(null), null);
  assert.equal(feesFactOf({ status: "unavailable" }), null);
  assert.equal(
    feesFactOf({ status: "ready", options: null, current: [] }),
    "locked",
  );
  assert.equal(
    feesFactOf({ status: "ready", options: {}, current: [] }),
    "not-set",
  );
  assert.equal(
    feesFactOf({ status: "ready", options: {}, current: [{}] }),
    "set",
  );
  const { checklistOf } =
    await import("../src/application/activation-checklist.ts");
  const facts = (overrides) => ({
    stage: "under-review",
    informationItems: [],
    profileHref: "/attorney/professional?section=about",
    photoHref: "/attorney/professional?section=about&tab=photo",
    profile: { name: true, headline: true, bio: true },
    photo: "published",
    fees: "not-set",
    hours: false,
    twoStep: "on",
    configuredPending: 0,
    verification: null,
    practiceAreas: null,
    activation: null,
    jurisdictionName: () => "Synthetic State",
    ...overrides,
  });
  const item = (list, key) => list.items.find((entry) => entry.key === key);
  const open = checklistOf(facts({}));
  assert.deepEqual(
    [item(open, "fees").group, item(open, "fees").href],
    ["you", "/attorney/offers"],
  );
  assert.deepEqual(
    [item(open, "hours").group, item(open, "hours").href],
    ["you", "/attorney/schedule"],
  );
  const locked = checklistOf(facts({ fees: "locked" }));
  assert.equal(item(locked, "fees").group, "rosuno");
  assert.equal(item(locked, "fees").href, null);
  assert.equal(item(locked, "hours").group, "you");
});

test("15C-8. the information request offers only what the applicant can act on today; staff see jurisdictions by name", () => {
  const asks = informationAsksOf([
    { kind: "license", jurisdiction: "State A", title: "L", evidence: [] },
    { kind: "insurance", jurisdiction: "State A", title: "I", evidence: [{}] },
    { kind: "discipline", jurisdiction: "State A", title: "D", evidence: [] },
  ]);
  assert.deepEqual(asks, [
    "Check and correct your licence details · State A",
    "Check and correct your personal information: the name shown to clients and your years in practice", // DEV-001
  ]);
  for (const file of [
    "src/application/operations-workspace.ts",
    "src/application/staff-configuration.ts",
    "src/application/attorney-professional.ts",
  ]) {
    assert.doesNotMatch(
      codeOf(read(file)),
      /`\$\{(?:j\.)?name\} \(\$\{(?:j\.)?code\}\)`/,
      file,
    );
  }
});

// ---------------------------------------------------------------------------
// The public profile and its booking panel, shared with the editor preview
// ---------------------------------------------------------------------------

const PROFILE_CONTENT = Object.freeze({
  name: "Synthetic Attorney QA-01",
  headline: "Synthetic headline",
  bio: "Synthetic biography",
  yearsExperience: 11,
  practiceAreas: ["Synthetic Housing"],
  areaDetails: [
    { name: "Synthetic Housing", subcategories: ["Synthetic deposits"] },
  ],
  licensedIn: ["Synthetic State A"],
  availableNow: false,
  nextOpening: "2026-12-04T15:00:00.000Z",
  offers: [
    {
      modality: "video",
      durationMinutes: 30,
      listedPriceMinor: 9000,
      currency: "USD",
    },
    {
      modality: "audio",
      durationMinutes: 60,
      listedPriceMinor: 16000,
      currency: "USD",
    },
  ],
  photoUrl: null,
  reviews: null,
});

// DEV-001 release 6 (pass 17b) re-pin (the owner's directive: restore the
// reference's profile: the dialog over the list, independent scrolling and
// the reference's booking panel): the page and the dialog draw the shared
// profile through the shared profile screen; the panel is the caller's
// BookingPanel in the panel column; the phone's sticky bar is gone (the
// panel's footer is the sheet's sticky footer, as in the reference); list
// prices read "$90".
test("15C-9. the public profile (page and dialog) and the profile editor's preview draw the same shared component; it shows the design's next-opening pill, consultation types, Licensing, two-column fees, the next opening in the Schedule choice and the caller's booking panel, with stars only from published ratings, and no open-times list, languages, save or phone bar", async () => {
  // One component for both.
  const screen = codeOf(
    read("app/(public)/attorneys/[attorney]/profile-screen.tsx"),
  );
  // DEV-001 release 6 (pass 18a) re-pin: the editor is the profile studio.
  const editor = codeOf(read("app/attorney/professional/profile-studio.tsx"));
  // DEV-001 release 6 (pass 17b2) re-pin: the profile screen moved into the
  // app/(public) route group (its address unchanged), one directory deeper.
  for (const [source, from] of [
    [
      screen,
      /from "\.\.\/\.\.\/\.\.\/\.\.\/src\/presentation\/attorney-profile\.tsx";/,
    ],
    [
      editor,
      /from "\.\.\/\.\.\/\.\.\/src\/presentation\/attorney-profile\.tsx";/,
    ],
  ]) {
    assert.match(source, from);
    assert.equal(source.match(/<AttorneyProfile\b/g).length, 1);
  }
  for (const route of [
    "app/(public)/attorneys/[attorney]/page.tsx",
    "app/@modal/(.)attorneys/[attorney]/page.tsx",
  ]) {
    const code = codeOf(read(route));
    assert.equal(code.match(/<ProfileScreen\b/g).length, 1, route);
    assert.doesNotMatch(code, /<AttorneyProfile\b/, route);
  }
  assert.ok(editor.includes("booking={null}"));
  assert.doesNotMatch(editor, /ProfilePagePreview|profile-preview/);
  // The profile names the attorney by the display name, never its first word.
  assert.doesNotMatch(screen, /firstNameOf|split\(\/\\s\+\/\)/);
  assert.ok(screen.includes("const name = profile.displayName;"));
  assert.doesNotMatch(screen, /Open times|NO_WINDOWS|WINDOWS_NOTE/);
  const { AttorneyProfile, consultationTypesText, feeRowsOf } = await load(
    "src/presentation/attorney-profile.tsx",
  );
  assert.equal(consultationTypesText(PROFILE_CONTENT.offers), "Video or audio");
  assert.deepEqual(
    feeRowsOf(PROFILE_CONTENT.offers).map((row) => [row.label, row.price]),
    [
      ["30 min · Video", "$90"],
      ["60 min · Audio", "$160"],
    ],
  );
  const render = (content, booking, frame) =>
    renderToStaticMarkup(
      createElement(AttorneyProfile, {
        titleId: "profile-title",
        title: createElement("h1", { id: "profile-title" }, content.name),
        content,
        booking,
        ...(frame === undefined ? {} : { frame }),
      }),
    );
  const live = render(PROFILE_CONTENT, {
    jurisdictionKnown: true,
    directoryHref: "/find-an-attorney?jurisdiction=y",
    panel: null,
  });
  const text = live.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  for (const piece of [
    "Next opening ·",
    "11 years in practice",
    "Consultation types",
    "Video or audio",
    "Licensing",
    "Licensed in Synthetic State A",
    "[Verification status — per verification policy]",
    "Schedule a time",
    "Lengths and fees · set by Synthetic Attorney QA-01",
    "Nothing is booked until Synthetic Attorney QA-01 accepts.",
    "Synthetic deposits",
    "Request a consultation",
  ]) {
    assert.ok(text.includes(piece), piece);
  }
  assert.doesNotMatch(
    text,
    /Languages|Save\b|Open times|until Synthetic accepts/,
  );
  // Two columns: the length, then its price.
  assert.ok(
    live.includes(
      '<span class="sm">30 min · Video</span><span class="sm num l-fw600">$90</span>',
    ),
  );
  // The page frame: the reference's .pm2, labelled by its title.
  assert.match(
    live,
    /<div class="pm2 rz-pfv rz-pfv-page" aria-labelledby="profile-title">/,
  );
  assert.equal(live.includes("rz-pf-bar"), false);
  // No reviews: no stars or rating anywhere.
  assert.doesNotMatch(live, /rz-pf-star|Average rating/);
  // Published reviews with real ratings: the average and one star row each.
  const reviewed = render(
    {
      ...PROFILE_CONTENT,
      nextOpening: null,
      reviews: {
        count: 2,
        average: 4.5,
        reviews: [
          {
            rating: 5,
            text: "Synthetic review",
            publishedAt: "2026-11-02T10:00:00Z",
          },
          { rating: 4, text: null, publishedAt: "2026-11-01T10:00:00Z" },
        ],
      },
    },
    {
      jurisdictionKnown: true,
      directoryHref: "/find-an-attorney",
      panel: null,
    },
  );
  assert.ok(
    reviewed.includes("Average rating 4.5 of 5 from 2 published reviews"),
  );
  assert.ok(reviewed.includes('aria-label="Rating: 5 of 5"'));
  assert.equal(reviewed.match(/rz-pf-star on/g).length, 5 + 5 + 4);
  // Nothing bookable now: the design's well (listing is not booking).
  assert.ok(reviewed.includes("Not taking requests right now"));
  // The caller's booking panel replaces the static panel, in the dialog
  // frame: the reference's dialog attributes on .pm2 and its close control.
  const dialog = render(
    PROFILE_CONTENT,
    {
      jurisdictionKnown: true,
      directoryHref: "/find-an-attorney",
      panel: createElement("div", { className: "synthetic-panel" }),
      close: createElement("button", { id: "pm-close" }),
    },
    "modal",
  );
  assert.ok(dialog.includes('class="synthetic-panel"'));
  assert.ok(dialog.includes('id="pm-close"'));
  assert.match(
    dialog,
    /<div class="pm2 rz-pfv rz-pfv-modal" id="pm-dialog" role="dialog" aria-modal="true" aria-label="Synthetic Attorney QA-01 — attorney profile and booking">/,
  );
  assert.ok(dialog.includes('<div class="pm2-l" id="pm-left">'));
  assert.equal(dialog.includes("Lengths and fees · set by"), false);
  // The preview: the same profile, nothing a link or a control.
  const preview = render(PROFILE_CONTENT, null);
  assert.doesNotMatch(preview, /<a\b|<form\b|rz-pf-bar/);
  assert.ok(preview.includes("Preview only — not clickable"));
  assert.ok(preview.includes("Next opening ·"));
  // No inline style anywhere.
  assert.doesNotMatch(
    codeOf(read("src/presentation/attorney-profile.tsx")),
    /style=\{|dangerouslySetInnerHTML|<img\b/,
  );
});

test("15C-10. the review queue shows the submission date with its time on a quieter line, lets names wrap instead of cutting them, and keeps each status pill on one line", async () => {
  const page = codeOf(read("app/staff/verification/page.tsx"));
  assert.ok(page.includes('<LocalTime at={submitted} style="short-date" />'));
  assert.match(
    page,
    /<span className="rz-st-time">\s+<LocalTime at=\{submitted\} style="time" \/>/,
  );
  assert.equal(page.includes('style="month-time"'), false);
  assert.ok(page.includes('<div className="rz-st-queue">'));
  const css = read("app/styles/product-staff.css");
  assert.match(
    css,
    /\.W\.st \.rz-st-queue \.st-cell \.st-cv \{\n {2}white-space: normal;/,
  );
  assert.match(
    css,
    /\.W\.st \.rz-st-queue \.st-cell\.pc \.pill \{\n {2}max-width: none;\n {2}white-space: nowrap;/,
  );
  const { zonedText } = await load("src/presentation/local-time.tsx");
  assert.equal(
    zonedText("2026-11-30T10:27:00Z", "short-date", "UTC"),
    "Nov 30, 2026",
  );
});
