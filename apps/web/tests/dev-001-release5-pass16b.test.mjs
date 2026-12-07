// DEV-001 release 5, pass 16b (the owner's directive of 2026-11-30): the
// five-section application (Personal information, Licences & credentials,
// Practice areas & specializations, Verification & documents, Review &
// submit) behind the authenticator gate, its section states and resume, its
// autosave through the existing writes (never a claim from a half-typed
// form, never browser storage), the routing per attorney state, the
// applicant workspace's "Prepare your profile", the staff review as one
// package (practice areas decided in place, documents as tiles, targeted
// flags into the information request), supplemental practice areas after
// approval, and the phone navigation. Synthetic data only.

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
  APPLICATION_SECTIONS,
  neighboursOf,
  resumeSectionOf,
  SECTION_QUERY,
  sectionHref,
  sectionOf,
  sectionStatesOf,
} from "../src/application/application-sections.ts";
import {
  ACCOUNT_NAME_COLUMNS,
  accountNamesOf,
  resolveProfessionalSetup,
  saveLicenseClaim,
  saveProfileDetails,
} from "../src/application/attorney-professional.ts";
import { resolvePracticeAreaOverview } from "../src/application/practice-areas.ts";
import {
  resolveStaffPracticeAreaReview,
  reviewActionsOf,
} from "../src/application/staff-practice-areas.ts";
import { informationRequestOf } from "../src/application/staff-verification.ts";
import {
  ATTORNEY_DESTINATIONS,
  workspaceDestinationOf,
} from "../src/application/workspace-routing.ts";
import {
  FLAG_EVENT,
  FLAG_LINE_MAX,
  flagLineOf,
  flagSuggestionOf,
} from "../src/presentation/staff-review-labels.ts";
import {
  addAttorney,
  addJurisdiction,
  addLicense,
  attorneyReadsFor,
  attorneySources,
  auditsOf,
  createWorld,
  form,
} from "./m4-fixtures.mjs";
import { appLinkNavigation, writeAppLink } from "./app-link-fixture.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const rows = (list) => ({ kind: "rows", rows: list });

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-16b-"));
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

const ACTIONS_STUB = (() => {
  const file = join(directory, "actions-stub.mjs");
  writeFileSync(
    file,
    `const action = async (state) => state;
export const saveDetails = action, saveLicense = action, saveInsurance = action, correctClaim = action, submitForReview = action, uploadPhoto = action, removePhoto = action;
export const startRequest = action, startRequests = action, saveRequest = action, submitRequest = action, withdrawRequest = action, setSubcategory = action, uploadDocument = action, detachDocument = action, openDocument = action;
`,
  );
  return pathToFileURL(file).href;
})();

const FACTS = Object.freeze({
  submitted: false,
  displayName: "",
  licences: 0,
  policies: 0,
  flaggedClaims: 0,
  practiceAreasRead: true,
  practiceAreasChosen: false,
  unsendableDrafts: 0,
  incompleteDrafts: 0,
});

// ---------------------------------------------------------------------------
// The five sections
// ---------------------------------------------------------------------------

test("P16B-1. the application is five sections in the owner's order, opened by one strict query value (the earlier step values open the section that holds them), with the authenticator gate before them and not one of them", async () => {
  // DEV-001 release 6 (pass 18a) re-pin: About you replaces Verification
  // & documents (what configuration asks for a chosen area is drawn under
  // it), whose query value still opens the practice areas.
  assert.deepEqual(APPLICATION_SECTIONS, [
    "personal",
    "credentials",
    "practice-areas",
    "about",
    "review",
  ]);
  assert.equal(sectionOf("verification"), "practice-areas");
  assert.equal(SECTION_QUERY, "section");
  assert.equal(
    sectionHref("credentials"),
    "/attorney/professional?section=credentials",
  );
  for (const section of APPLICATION_SECTIONS) {
    assert.equal(sectionOf(section), section);
  }
  // Read strictly: anything else names nothing, and a section value (even
  // an unknown one) wins over the earlier step value.
  for (const value of ["", "Personal", "About", ["review"], 1, null]) {
    assert.equal(sectionOf(value), null, String(value));
  }
  assert.equal(sectionOf("elsewhere", "licences"), null);
  // The earlier steps, as links already sent still name them.
  assert.equal(sectionOf(undefined, "licences"), "credentials");
  assert.equal(sectionOf(undefined, "insurance"), "credentials");
  assert.equal(sectionOf(undefined, "practice-areas"), "practice-areas");
  assert.equal(sectionOf(undefined, "review"), "review");
  assert.equal(sectionOf(undefined, "about"), "about");
  for (const legacy of ["welcome", "security", "constructor", ""]) {
    assert.equal(sectionOf(undefined, legacy), null, legacy);
  }
  assert.deepEqual(neighboursOf("personal"), {
    previous: null,
    next: "credentials",
  });
  assert.deepEqual(neighboursOf("review"), {
    previous: "about",
    next: null,
  });
  // The rail's labels. DEV-001 release 6 (pass 17c1) re-pin
  // (DEC-20261201-MFA-ACTIVATION): no authenticator gate before the
  // sections; two-step sign-in is an account-preparation task.
  const frame = await load("src/presentation/applicant-frame.tsx");
  assert.deepEqual(Object.values(frame.APPLICATION_SECTION_LABELS), [
    "Personal information",
    "Licences & credentials",
    "Practice areas & specializations",
    "About you",
    "Review & submit",
  ]);
  const before = frame.railBefore();
  assert.equal("gate" in before, false);
  assert.equal(before.quiet, true);
  assert.ok(before.sections.every((item) => item.href === null));
  const html = renderToStaticMarkup(
    createElement(frame.ApplicantFrame, {
      title: "Synthetic",
      titleId: "synthetic-title",
      area: "application",
      // DEV-001 release 6 (pass 17c1) re-pin: the applicant navigation is
      // drawn only when asked for (once the application is sent).
      nav: true,
      rail: {
        sections: APPLICATION_SECTIONS.map((section, index) => ({
          section,
          state: ["done", "attention", "todo", "todo", "todo"][index],
          current: section === "credentials",
          href: sectionHref(section),
        })),
      },
      kicker: "Section 2 of 5",
      children: null,
    }),
  );
  // Done, needing attention (the current section), to finish; each other
  // section a link that leaves through the section's autosave.
  assert.ok(
    html.includes(
      '<span class="vstep warn cur" aria-current="step"><span class="sn" aria-hidden="true">!</span>',
    ),
  );
  assert.ok(
    html.includes(
      '<span class="rz-rail__s" data-state="attention">Needs attention</span>',
    ),
  );
  assert.ok(
    html.includes('<span class="rz-rail__s" data-state="done">Done</span>'),
  );
  assert.ok(
    html.includes(
      '<span class="rz-rail__s" data-state="todo">To finish</span>',
    ),
  );
  assert.ok(
    html.includes(
      '<a class="vstep done" href="/attorney/professional?section=personal" data-section-link="">',
    ),
  );
  assert.equal(html.includes("Secure your account"), false);
  // On a phone the rail folds into one disclosure; no script is needed.
  assert.ok(html.includes('<details class="rz-rail-phone">'));
  assert.ok(html.includes("2 of 5 · Needs attention"));
  // The applicant's navigation leaves through the autosave too, Overview
  // first.
  assert.match(
    html,
    /<nav class="rz-apnav" aria-label="Your application"><a href="\/attorney\/application" data-section-link="">Overview<\/a>/,
  );
});

test("P16B-2. each section's state follows what the page read (done, to finish, needing attention), and a visit opens the first section not done; once sent every section is done and the review opens", () => {
  const empty = sectionStatesOf(FACTS);
  assert.deepEqual(empty, {
    personal: "todo",
    credentials: "todo",
    "practice-areas": "todo",
    about: "todo",
    review: "todo",
  });
  assert.equal(resumeSectionOf(empty, false), "personal");
  // A name saved; a licence but no policy yet.
  const named = sectionStatesOf({
    ...FACTS,
    displayName: "Synthetic Name",
    licences: 1,
  });
  assert.equal(named.personal, "done");
  assert.equal(named.credentials, "todo");
  assert.equal(resumeSectionOf(named, false), "credentials");
  // Credentials done; a flagged claim needs attention whatever else holds.
  const credentials = { ...FACTS, displayName: "N", licences: 1, policies: 1 };
  assert.equal(sectionStatesOf(credentials).credentials, "done");
  const flagged = sectionStatesOf({ ...credentials, flaggedClaims: 1 });
  assert.equal(flagged.credentials, "attention");
  assert.equal(resumeSectionOf(flagged, false), "credentials");
  // Practice areas: chosen is done; a draft that can't be sent needs
  // attention; unread is never done.
  const chosen = { ...credentials, practiceAreasChosen: true };
  assert.equal(sectionStatesOf(chosen)["practice-areas"], "done");
  assert.equal(
    sectionStatesOf({ ...chosen, unsendableDrafts: 1 })["practice-areas"],
    "attention",
  );
  assert.equal(
    sectionStatesOf({ ...chosen, practiceAreasRead: false })["practice-areas"],
    "todo",
  );
  // DEV-001 release 6 (pass 18a) re-pin: what configuration asks is under
  // each area, so a draft missing something keeps the practice areas to
  // finish; About you is done with a headline and a biography, and, being
  // recommended, is never where a visit resumes.
  const incomplete = sectionStatesOf({ ...chosen, incompleteDrafts: 2 });
  assert.equal(incomplete["practice-areas"], "todo");
  assert.equal(resumeSectionOf(incomplete, false), "practice-areas");
  assert.equal(sectionStatesOf(chosen).about, "todo");
  assert.equal(sectionStatesOf({ ...chosen, aboutAdded: true }).about, "done");
  // Everything required done: the review opens (About you still to add);
  // the review itself is never done before sending.
  const all = sectionStatesOf(chosen);
  assert.equal(all.review, "todo");
  assert.equal(resumeSectionOf(all, false), "review");
  // Sent: every section done, the review opens.
  const sent = sectionStatesOf({ ...FACTS, submitted: true });
  assert.ok(Object.values(sent).every((state) => state === "done"));
  assert.equal(resumeSectionOf(sent, true), "review");
  // The page builds the facts from its own reads only.
  const page = codeOf(read("app/attorney/professional/page.tsx"));
  assert.ok(
    page.includes(
      "const current = requested ?? resumeSectionOf(states, submitted);",
    ),
  );
  assert.ok(page.includes("requested={sectionOf(section, step)}"));
  assert.ok(
    page.includes(
      "flaggedClaims: [...view.licenses, ...view.insurance].filter(\n      (claim) => claim.correctable === true,\n    ).length,",
    ),
  );
  assert.ok(page.includes("unsendableDrafts: waitlisted.length,"));
});

// ---------------------------------------------------------------------------
// Personal information, and what submission requires
// ---------------------------------------------------------------------------

test("P16B-3. Personal information starts the name shown to clients from the account's own first and last name (read strictly from its own User row), keeps years in practice in the application, and submission still requires none of what moved out", async () => {
  // The account's own names, read strictly.
  const USER = id(2);
  assert.deepEqual(ACCOUNT_NAME_COLUMNS, ["id", "first_name", "last_name"]);
  assert.deepEqual(
    accountNamesOf(
      rows([{ id: USER, first_name: "Synthetic", last_name: "Applicant" }]),
      USER,
    ),
    { firstName: "Synthetic", lastName: "Applicant" },
  );
  assert.deepEqual(
    accountNamesOf(
      rows([{ id: USER, first_name: null, last_name: null }]),
      USER,
    ),
    { firstName: null, lastName: null },
  );
  for (const result of [
    rows([]),
    rows([{ id: id(9), first_name: "A", last_name: "B" }]),
    rows([{ id: USER, first_name: "A", last_name: null }]),
    rows([{ id: USER, first_name: " ", last_name: "B" }]),
    rows([{ id: USER, first_name: "x".repeat(61), last_name: "B" }]),
    rows([{ id: USER, first_name: "A", last_name: "B", email: "x" }]),
    { kind: "unreadable" },
  ]) {
    assert.equal(accountNamesOf(result, USER), null, JSON.stringify(result));
  }
  // Through the setup's own read (absent: null, never unavailable).
  const w = createWorld();
  const me = addAttorney(w, 10, "applicant");
  const plain = await resolveProfessionalSetup(attorneySources(w, me.authId));
  assert.equal(plain.status, "ready");
  assert.equal(plain.accountNames, null);
  const named = await resolveProfessionalSetup(
    attorneySources(w, me.authId, {
      reads: async () => ({
        ...attorneyReadsFor(w, me.authId),
        accountNamesOf: async (userId) =>
          rows([{ id: userId, first_name: "Synthetic", last_name: "Member" }]),
      }),
    }),
  );
  assert.deepEqual(named.accountNames, {
    firstName: "Synthetic",
    lastName: "Member",
  });
  // The adapter's one literal read of the account's own row.
  const adapter = codeOf(
    read("src/infrastructure/professional/attorney-professional-adapter.ts"),
  );
  assert.ok(
    adapter.includes(
      'accountNamesOf: async (userId: string) =>\n          rowsResultOf(\n            await client\n              .from("users")\n              .select(ACCOUNT_NAME_COLUMNS.join(", "))\n              .eq("id", userId)\n              .limit(2),\n          ),',
    ),
  );
  // The form: the name from the account until saved, years from a list.
  const { PersonalDetailsForm } = await load(
    "app/attorney/professional/forms.tsx",
    { "./actions.ts": ACTIONS_STUB },
  );
  const html = renderToStaticMarkup(
    createElement(PersonalDetailsForm, {
      displayName: "",
      yearsExperience: "",
      suggestedName: "Synthetic Member",
    }),
  );
  assert.match(html, /name="display_name"[^>]*value="Synthetic Member"/);
  assert.ok(html.includes('data-autosave="on"'));
  assert.ok(html.includes('name="years_experience"'));
  assert.ok(html.includes("From your account."));
  assert.equal(html.includes('name="headline"'), false);
  assert.equal(html.includes('name="bio"'), false);
  const saved = renderToStaticMarkup(
    createElement(PersonalDetailsForm, {
      displayName: "Synthetic Attorney",
      yearsExperience: "7",
      suggestedName: "Synthetic Member",
    }),
  );
  assert.equal(saved.includes("Synthetic Member"), false);
  // attorney_submit_application checks the stage and the application drafts
  // only (20261205010000, unchanged): the headline, biography and photo
  // that moved to the workspace were never required, and the name shown to
  // clients and years in practice stay in the application.
  const submit = read(
    "../../supabase/migrations/20261205010000_dev_001_application_notifications.sql",
  );
  const body = submit.slice(
    submit.indexOf(
      "create or replace function public.attorney_submit_application()",
    ),
    submit.indexOf(
      "create or replace function public.staff_change_profile_stage(",
    ),
  );
  assert.doesNotMatch(body, /display_name|headline|bio|years_experience/);
  const page = codeOf(read("app/attorney/professional/page.tsx"));
  assert.ok(page.includes("<PersonalDetailsForm"));
  assert.equal(page.includes('name="headline"'), false);
  assert.equal(page.includes("<PhotoUploadForm"), false);
});

// ---------------------------------------------------------------------------
// Autosave
// ---------------------------------------------------------------------------

test("P16B-4. autosave saves through the existing writes when a section is left, never from browser storage, and never creates a claim, request or document from a half-typed form", async () => {
  const autosave = read("src/presentation/section-autosave.tsx");
  assert.match(autosave, /^"use client";\n/);
  const code = codeOf(autosave);
  assert.doesNotMatch(
    code,
    /localStorage|sessionStorage|indexedDB|document\.cookie|caches\.|navigator\.sendBeacon|fetch\(|beforeunload|setInterval|style=\{|dangerouslySetInnerHTML/,
  );
  // It acts only on the section's own links and a confirmed save.
  assert.ok(
    code.includes('closest<HTMLAnchorElement>("a[data-section-link]")'),
  );
  assert.ok(code.includes('!href.startsWith("/")'));
  // DEV-001 release 6 (pass 17a) re-pin: once saved, the link is followed
  // with the App Router (no document load), and the click is looked at in
  // the capture phase, before the link itself acts.
  assert.ok(code.includes("  navigate(href);\n}"));
  assert.equal(code.match(/\(next\) => router\.push\(next\)/g).length, 2);
  assert.ok(
    code.includes('document.addEventListener("click", onClick, true);'),
  );
  assert.ok(
    code.includes('document.removeEventListener("click", onClick, true);'),
  );
  assert.doesNotMatch(code, /window\.location/);
  const { leaveStepOf } = await load("src/presentation/section-autosave.tsx");
  assert.equal(leaveStepOf({ dirty: 0, invalid: 0, pending: 0 }), "follow");
  assert.equal(leaveStepOf({ dirty: 2, invalid: 0, pending: 0 }), "save");
  assert.equal(leaveStepOf({ dirty: 2, invalid: 1, pending: 0 }), "invalid");
  assert.equal(leaveStepOf({ dirty: 0, invalid: 0, pending: 1 }), "warn");
  assert.equal(leaveStepOf({ dirty: 1, invalid: 0, pending: 1 }), "save");
  // What registers: the personal details, an existing unchecked claim's
  // revision and an existing draft's details; what never does: a new or
  // corrected licence or policy, the catalog picker, a document upload,
  // each naming what it holds.
  const forms = codeOf(read("app/attorney/professional/forms.tsx"));
  assert.ok(
    forms.includes(
      "const revision = replacing === undefined && revised !== undefined;\n  const autosave = useClaimAutosave(form, revision, saveLicense);",
    ),
  );
  assert.ok(
    forms.includes(
      "const revision = replacing === undefined && revised !== undefined;\n  const autosave = useClaimAutosave(form, revision, saveInsurance);",
    ),
  );
  assert.equal(
    forms.match(/data-autosave=\{revision \? "on" : undefined\}/g).length,
    2,
  );
  assert.ok(forms.includes('"a licence you haven\'t added yet"'));
  assert.ok(forms.includes('"a policy you haven\'t added yet"'));
  assert.ok(forms.includes('"a corrected licence you haven\'t saved yet"'));
  const areaForms = codeOf(read("app/attorney/practice-areas/forms.tsx"));
  assert.ok(
    areaForms.includes('"practice areas you chose but haven\'t added"'),
  );
  assert.ok(
    areaForms.includes(
      '<form action={formAction} data-pending="a document you haven\'t uploaded">',
    ),
  );
  assert.equal(areaForms.match(/useSectionSaver\(/g).length, 1);
  assert.ok(areaForms.includes('data-autosave={autosave ? "on" : undefined}'));
  // The rendered forms say the same.
  const professional = await load("app/attorney/professional/forms.tsx", {
    "./actions.ts": ACTIONS_STUB,
  });
  const LICENCE = {
    id: id(41),
    jurisdictionId: id(51),
    jurisdiction: "Synthetic State A",
    licenseNumber: "SYN-1",
    licenseType: "",
    effectiveFrom: "",
    effectiveUntil: "",
    observedStatus: null,
    verification: "awaiting_review",
    editable: true,
    waitlist: false,
  };
  const jurisdictions = [{ value: id(51), label: "Synthetic State A" }];
  const fresh = renderToStaticMarkup(
    createElement(professional.LicenseForm, { jurisdictions }),
  );
  assert.equal(fresh.includes("data-autosave"), false);
  assert.ok(
    fresh.includes('data-pending="a licence you haven&#x27;t added yet"'),
  );
  const revision = renderToStaticMarkup(
    createElement(professional.LicenseForm, {
      jurisdictions,
      license: LICENCE,
    }),
  );
  assert.ok(revision.includes('data-autosave="on"'));
  assert.equal(revision.includes("data-pending"), false);
  const correction = renderToStaticMarkup(
    createElement(professional.LicenseForm, {
      jurisdictions,
      replacing: { ...LICENCE, verification: "needs_attention" },
    }),
  );
  assert.equal(correction.includes("data-autosave"), false);
  // The server never creates a claim from an incomplete form: a licence
  // without its number is refused before anything is written.
  const w = createWorld();
  const a = addJurisdiction(w, 1, "SYN_A");
  const me = addAttorney(w, 10, "applicant");
  const half = await saveLicenseClaim(
    attorneySources(w, me.authId),
    form({ record: "", jurisdiction_id: a, license_number: "" }),
  );
  assert.equal(half.status, "invalid");
  assert.equal(w.licenses.length, 0);
  assert.equal(w.audit_events.length, 0);
});

test("P16B-5. a profile-details form that doesn't carry a field keeps it as recorded: the application's personal details keep the headline and biography, the workspace's headline and biography keep the name and years; a field carried empty is still cleared; one save, one audit event", async () => {
  const w = createWorld();
  const me = addAttorney(w, 10, "applicant", { display_name: "Synthetic Old" });
  const profile = w.attorney_profiles[0];
  Object.assign(profile, {
    headline: "Synthetic headline",
    bio: "Synthetic biography",
    years_experience: 5,
  });
  const sources = attorneySources(w, me.authId);
  // Personal information: name and years only.
  assert.deepEqual(
    await saveProfileDetails(
      sources,
      form({ display_name: "Synthetic New", years_experience: "7" }),
    ),
    { status: "saved" },
  );
  assert.deepEqual(
    [
      profile.display_name,
      profile.headline,
      profile.bio,
      profile.years_experience,
    ],
    ["Synthetic New", "Synthetic headline", "Synthetic biography", 7],
  );
  // Prepare your profile: headline and biography only.
  assert.deepEqual(
    await saveProfileDetails(
      sources,
      form({ headline: "Synthetic headline 2", bio: "Synthetic biography 2" }),
    ),
    { status: "saved" },
  );
  assert.deepEqual(
    [
      profile.display_name,
      profile.headline,
      profile.bio,
      profile.years_experience,
    ],
    ["Synthetic New", "Synthetic headline 2", "Synthetic biography 2", 7],
  );
  // A field carried empty is cleared, as before.
  await saveProfileDetails(sources, form({ headline: "" }));
  assert.equal(profile.headline, null);
  assert.equal(profile.bio, "Synthetic biography 2");
  assert.equal(auditsOf(w, "attorney_profile_details_revised").length, 3);
  // Under review the name and years stay as submitted, sent or not.
  profile.profile_state = "under_review";
  const refused = await saveProfileDetails(
    sources,
    form({ display_name: "Synthetic Other", headline: "H" }),
  );
  assert.deepEqual(Object.keys(refused.fieldErrors), ["display_name"]);
  assert.deepEqual(
    await saveProfileDetails(sources, form({ headline: "H", bio: "B" })),
    { status: "saved" },
  );
  assert.deepEqual(
    [profile.display_name, profile.years_experience, profile.headline],
    ["Synthetic New", 7, "H"],
  );
});

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

function ready(overrides = {}) {
  return {
    status: "ready",
    email: "member@example.invalid",
    displayName: "Synthetic Member",
    accountState: "active",
    registrationPath: "attorney",
    staff: false,
    client: false,
    attorney: null,
    informationRequests: [],
    ...overrides,
  };
}

test("P16B-6. each attorney lands where the owner's routing says: a new attorney on the application's start (then the gate, then Personal information), an application being prepared on its first unfinished section, a sent one on the applicant workspace, an approved attorney on the workspace, a declined one on its page; clients and staff unchanged", () => {
  assert.equal(workspaceDestinationOf(ready()), "/attorney/apply");
  for (const [standing, destination] of [
    ["in-progress", "/attorney/professional"],
    ["more-information", "/attorney/professional"],
    ["under-review", "/attorney/application"],
    ["approved", "/attorney/dashboard"],
    ["suspended", "/attorney/application"],
    ["removed", "/attorney/application"],
  ]) {
    assert.equal(
      workspaceDestinationOf(ready({ attorney: standing })),
      destination,
      standing,
    );
    assert.equal(ATTORNEY_DESTINATIONS[standing], destination, standing);
  }
  assert.equal(
    workspaceDestinationOf(ready({ registrationPath: "client", client: true })),
    "/",
  );
  assert.equal(
    workspaceDestinationOf(ready({ staff: true, attorney: "approved" })),
    "/staff",
  );
  // The start sends an application on record where its standing lands.
  const apply = codeOf(read("app/attorney/apply/page.tsx"));
  assert.ok(
    apply.includes(
      'redirect(\n      standing.status === "ready" && standing.attorney !== null\n        ? ATTORNEY_DESTINATIONS[standing.attorney]\n        : "/attorney/professional",\n    );',
    ),
  );
  // DEV-001 release 6 (pass 17c1) re-pin (DEC-20261201-MFA-ACTIVATION): no
  // authenticator gate after the start; from the applicant's own pages the
  // setup is the account-preparation task, with no application rail; the
  // start names the sections.
  const security = codeOf(read("app/account/security/page.tsx"));
  // DEV-001 release 6 (pass 18c) re-pin (owner decision #40): the same
  // title, or "Set up your new authenticator" after a staff-assisted reset
  // the database reports for the caller's own account // DEV-001
  assert.ok(
    security.includes(
      'title={resetAt === null ? "Set up two-step sign-in" : RESET_TITLE}',
    ),
  );
  assert.ok(
    security.includes('const RESET_TITLE = "Set up your new authenticator";'),
  );
  assert.ok(security.includes('kicker="Account preparation"'));
  assert.doesNotMatch(security, /railBefore|SECURE_RAIL|stepNote=/);
  assert.ok(apply.includes("const START_RAIL = railBefore();"));
  // Fees and hours, prepared before approval, keep the applicant's own
  // navigation.
  for (const file of [
    "app/attorney/offers/page.tsx",
    "app/attorney/schedule/page.tsx",
  ]) {
    assert.ok(
      codeOf(read(file)).includes(
        'applicant={view.stage === "approved" ? null : "/attorney/application"}',
      ),
      file,
    );
  }
  // Every link that once named a step names its section.
  for (const file of [
    "app/attorney/application/page.tsx",
    "app/attorney/practice-areas/page.tsx",
    "src/presentation/listing-labels.ts",
  ]) {
    assert.doesNotMatch(read(file), /professional\?step=/, file);
  }
});

// ---------------------------------------------------------------------------
// The applicant workspace
// ---------------------------------------------------------------------------

test("P16B-7. the applicant workspace's 'Prepare your profile': the real editor and preview for the headline and biography (the name and years shown, never sent), the photo, fees and hours as their own reads answer, locked only when the server refuses, and nothing said public", async () => {
  // DEV-001 release 6 (pass 18a) re-pin, equally strict: preparation is the
  // checklist (each task linked, completed from the reads) in the applicant
  // workspace, and the profile is prepared in the application's About you
  // (the profile studio, which shows the name and years, never sends them,
  // and says once that nothing is shown to clients yet).
  const page = codeOf(read("app/attorney/application/page.tsx"));
  assert.ok(page.includes("<ActivationPanel\n        checklist={checklist}"));
  assert.doesNotMatch(page, /<PrepareProfile\b|<ProfileEditor\b|<PhotoPanel\b/);
  assert.doesNotMatch(
    page,
    /\bis public\b|\bnow live\b|\bvisible to clients now\b/i,
  );
  const { ProfileStudio } = await load(
    "app/attorney/professional/profile-studio.tsx",
    { "./actions.ts": ACTIONS_STUB },
  );
  const facts = {
    attorneyId: id(3),
    jurisdiction: "Synthetic State A",
    profileHref: null,
    practiceAreas: [],
    availableNow: false,
    scheduledAvailability: false,
    details: null,
    photoUrl: null,
    listed: false,
    managed: [],
  };
  const html = renderToStaticMarkup(
    createElement(ProfileStudio, {
      mode: "application",
      facts,
      displayName: "Synthetic Attorney",
      yearsExperience: "9",
      headline: "Synthetic headline",
      bio: "Synthetic biography",
      nameEditable: false,
      detailsEditable: true,
      photo: { status: "unavailable" },
      practiceHref: "/attorney/professional?section=practice-areas",
      personalHref: null,
      testEnvironment: false,
    }),
  );
  assert.ok(html.includes('id="studio-headline"'));
  assert.ok(html.includes('id="studio-bio"'));
  assert.equal(html.includes('id="studio-name"'), false);
  assert.ok(html.includes("Synthetic Attorney · 9 years in practice"));
  assert.equal(html.match(/Not shown to clients yet/g)?.length, 1);
  // The preview is the real directory card and profile page.
  const studio = codeOf(read("app/attorney/professional/profile-studio.tsx"));
  assert.ok(studio.includes("<AttorneyCard\n"));
  assert.ok(studio.includes("<AttorneyProfile\n"));
});

// ---------------------------------------------------------------------------
// The staff review as one package
// ---------------------------------------------------------------------------

test("P16B-8. the practice areas are decided in the record through the practice-area review's own actions (one rule for both pages, the same server action, step-up and revalidation), with the dossier and documents in place", async () => {
  const header = (status, decidedAt = null) => ({ status, decidedAt });
  assert.deepEqual(
    reviewActionsOf(header("requested"), { state: "submitted" }),
    ["start_review", "approve", "request_information", "deny"],
  );
  assert.deepEqual(
    reviewActionsOf(header("requested"), { state: "under_review" }),
    ["approve", "request_information", "deny"],
  );
  assert.deepEqual(
    reviewActionsOf(header("requested"), { state: "information_requested" }),
    ["approve", "deny"],
  );
  assert.deepEqual(reviewActionsOf(header("requested"), null), [
    "approve",
    "request_information",
    "deny",
  ]);
  assert.deepEqual(
    reviewActionsOf(header("requested", "2026-11-30T00:00:00Z"), null),
    [],
  );
  assert.deepEqual(reviewActionsOf(header("authorised"), null), [
    "suspend",
    "revoke",
  ]);
  assert.deepEqual(reviewActionsOf(header("suspended"), null), [
    "reinstate",
    "revoke",
  ]);
  assert.deepEqual(reviewActionsOf(header("refused"), null), []);
  const record = codeOf(read("app/staff/verification/record.tsx"));
  assert.ok(
    record.includes(
      'import { ReviewForm, StaffDocumentOpenForm } from "./practice-areas/forms.tsx";',
    ),
  );
  assert.ok(
    record.includes(": reviewActionsOf(review.header, review.openRequest);"),
  );
  assert.ok(record.includes("membership={review.header.authorisationId}"));
  assert.ok(
    record.includes(
      "resolveStaffPracticeAreaReview(\n            STAFF_PRACTICE_AREA_SOURCES,\n            record.id,\n          );",
    ),
  );
  assert.ok(
    record.includes("href={`/staff/verification/practice-areas/${record.id}`}"),
  );
  const areaPage = codeOf(
    read("app/staff/verification/practice-areas/[authorisation]/page.tsx"),
  );
  assert.ok(
    areaPage.includes("reviewActionsOf(header, openRequest).map((action) => ("),
  );
  assert.ok(
    areaPage.includes(
      "href={`/staff/verification?record=${header.attorneyId}`}",
    ),
  );
  const actions = codeOf(
    read("app/staff/verification/practice-areas/actions.ts"),
  );
  assert.ok(actions.includes('const refusal = await stepUpRefusal("staff");'));
  assert.match(
    actions,
    /revalidatePath\("\/staff\/verification\/practice-areas"\);\n\s*revalidatePath\("\/staff\/verification"\);/,
  );
  // The documents carry their type and size from the resources' metadata.
  const STAFF_AUTH = id(31);
  const STAFF_USER = id(32);
  const AUTH = id(70);
  const REQUEST = id(71);
  const DOC = id(72);
  const stamp = "2026-12-01T15:15:00Z";
  const review = await resolveStaffPracticeAreaReview(
    {
      session: { currentSubject: async () => STAFF_AUTH },
      account: {
        currentAccount: async () => ({
          kind: "user",
          id: STAFF_AUTH,
          emailConfirmedAt: "2026-10-01T00:00:00Z",
        }),
      },
      reads: async () => ({
        usersOf: async () =>
          rows([
            {
              id: STAFF_USER,
              auth_user_id: STAFF_AUTH,
              account_state: "active",
            },
          ]),
        staffProfilesOf: async () =>
          rows([{ id: id(33), user_id: STAFF_USER, staff_state: "active" }]),
        queue: async () => rows([]),
        review: async () =>
          rows([
            {
              authorisation_id: AUTH,
              attorney_id: id(3),
              display_name: "Synthetic",
              profile_state: "under_review",
              jurisdiction_id: id(5),
              jurisdiction_name: "Synthetic State A",
              practice_area_id: id(6),
              practice_area_name: "Synthetic area",
              status: "requested",
              requested_at: stamp,
              decided_at: null,
              effective_from: null,
              effective_until: null,
              updated_at: stamp,
              approved_areas: [],
            },
          ]),
        requestsOf: async () =>
          rows([
            {
              id: REQUEST,
              attorney_id: id(3),
              jurisdiction_id: id(5),
              practice_area_id: id(6),
              authorisation_id: AUTH,
              origin: "application",
              request_kind: "area",
              state: "submitted",
              statement: null,
              answers: {},
              acknowledged_keys: [],
              subcategory_ids: [],
              requirements: null,
              requirements_policy_version_id: null,
              submitted_at: stamp,
              decided_at: null,
              created_at: stamp,
              updated_at: stamp,
            },
          ]),
        eventsOf: async () => rows([]),
        subcategoriesOf: async () => rows([]),
        selectionsOf: async () => rows([]),
        documentsOf: async () =>
          rows([{ resource_id: DOC, created_at: stamp }]),
        documentResourcesOf: async (ids) => {
          assert.deepEqual(ids, [DOC]);
          return rows([
            {
              id: DOC,
              mime_type: "application/pdf",
              byte_size: 4000,
              visibility_state: "available",
            },
          ]);
        },
      }),
      writes: async () => ({}),
      clock: () => 0,
    },
    AUTH,
  );
  assert.equal(review.status, "ready");
  assert.deepEqual(review.documents[REQUEST], [
    {
      resourceId: DOC,
      createdAt: stamp,
      mimeType: "application/pdf",
      byteSize: 4000,
      available: true,
    },
  ]);
  const adapter = codeOf(
    read("src/infrastructure/staff/staff-practice-area-adapter.ts"),
  );
  assert.ok(
    adapter.includes(
      '.from("resources")\n                  .select(DOCUMENT_RESOURCE_COLUMNS.join(", "))\n                  .in("id", ids)\n                  .eq("resource_kind", "practice_area_document")',
    ),
  );
});

test("P16B-9. a targeted flag adds one specific line to the information request (the composer's own 'Please:' list), within its bound, only for a licence, insurance or practice-area item while the application can be returned", () => {
  assert.equal(FLAG_EVENT, "rosuno:information-flag");
  assert.equal(FLAG_LINE_MAX, 200);
  assert.equal(
    flagLineOf(
      "Licence · Synthetic State A · SYN-1",
      "  Correct the\nbar number ",
    ),
    "Licence · Synthetic State A · SYN-1: Correct the bar number",
  );
  assert.equal(flagLineOf("S", "x".repeat(400)).length, 200);
  const licence = { kind: "license", evidence: [], withdrawal: null };
  assert.equal(
    flagSuggestionOf(licence),
    "Check and correct the licence details",
  );
  assert.equal(
    flagSuggestionOf({ ...licence, evidence: [{ discrepancy: true }] }),
    "Correct or withdraw this licence",
  );
  assert.equal(
    flagSuggestionOf({ kind: "insurance", evidence: [] }),
    "Check and correct the policy details",
  );
  assert.equal(
    flagSuggestionOf({ kind: "practice_area_authorisation", evidence: [] }),
    "Tell us more about your practice in this area",
  );
  // The composed message: the flagged lines and the standard items, one
  // "Please:" list, then the message.
  const line = flagLineOf(
    "Licence · Synthetic State A · SYN-1",
    "Correct or withdraw this licence: the number isn't in the directory",
  );
  const composed = informationRequestOf(
    form({
      attorney: id(3),
      ask: [line, "Add your professional liability insurance"],
      ask_message: "Thanks.",
    }),
  );
  assert.ok(composed instanceof FormData);
  assert.equal(
    composed.get("message"),
    `Please:\n- ${line}\n- Add your professional liability insurance\n\nThanks.`,
  );
  // The record offers the flag on claims still on file (licences and
  // insurance) and on practice areas, only while it can be returned.
  const record = codeOf(read("app/staff/verification/record.tsx"));
  assert.ok(
    record.includes(
      'profile !== null && profile.transitions.includes("request_information");',
    ),
  );
  assert.ok(
    record.includes(
      '{flaggable &&\n                  !withdrawn(record) &&\n                  (record.kind === "license" || record.kind === "insurance") ? (',
    ),
  );
  assert.equal(record.match(/<FlagForCorrection\b/g).length, 2);
  const forms = codeOf(read("app/staff/verification/forms.tsx"));
  assert.ok(forms.includes("window.addEventListener(FLAG_EVENT, onFlag);"));
  assert.ok(
    forms.includes(
      "list.includes(line) || list.length >= INFORMATION_ASK_LIMIT",
    ),
  );
  assert.ok(
    forms.includes(
      'name="ask"\n                value={line}\n                label={line}\n                defaultChecked',
    ),
  );
  assert.ok(forms.includes("detail: flagLineOf(subject, issue),"));
});

test("P16B-10. a document is previewed inline only as a PNG, JPEG or WebP image served from this site; everything else is a tile with its name, type, size and its own Open; nothing is ever framed or embedded", async () => {
  // The tile is a .tsx module: transpiled as written.
  const tile = await load("src/presentation/document-tile.tsx");
  const {
    documentPreviewOf,
    documentSizeText,
    documentTypeLabel,
    isSameOriginPath,
    PREVIEW_IMAGE_TYPES,
  } = tile;
  assert.deepEqual(PREVIEW_IMAGE_TYPES, [
    "image/png",
    "image/jpeg",
    "image/webp",
  ]);
  for (const mimeType of PREVIEW_IMAGE_TYPES) {
    assert.equal(
      documentPreviewOf({
        mimeType,
        sameOriginSrc: "/attorneys/x/photo/a.png",
      }),
      "image",
    );
    assert.equal(documentPreviewOf({ mimeType, sameOriginSrc: null }), "tile");
    for (const src of [
      "https://storage.example.invalid/doc.png",
      "//storage.example.invalid/doc.png",
      "/\\evil",
      "javascript:alert(1)",
      "/a/../b",
      "/with space",
      "",
    ]) {
      assert.equal(
        documentPreviewOf({ mimeType, sameOriginSrc: src }),
        "tile",
        src,
      );
    }
  }
  for (const mimeType of [
    "application/pdf",
    "image/svg+xml",
    "image/gif",
    "text/html",
    null,
  ]) {
    assert.equal(
      documentPreviewOf({ mimeType, sameOriginSrc: "/doc" }),
      "tile",
      String(mimeType),
    );
  }
  assert.equal(isSameOriginPath("/staff/doc"), true);
  assert.equal(isSameOriginPath("//x"), false);
  assert.equal(documentTypeLabel("application/pdf"), "PDF");
  assert.equal(documentTypeLabel("image/jpeg"), "JPEG image");
  assert.equal(documentTypeLabel("application/zip"), "Document");
  assert.equal(documentSizeText(412000), "412 KB");
  assert.equal(documentSizeText(999), "999 bytes");
  assert.equal(documentSizeText(2_500_000), "2.5 MB");
  assert.equal(documentSizeText(null), null);
  const { DocumentTile } = tile;
  const pdf = renderToStaticMarkup(
    createElement(DocumentTile, {
      name: "Supporting document 1",
      mimeType: "application/pdf",
      byteSize: 412000,
      sameOriginSrc: "/doc.pdf",
      action: createElement("a", { href: "#open" }, "Open"),
    }),
  );
  assert.ok(pdf.includes('data-preview="tile"'));
  assert.ok(pdf.includes("PDF · 412 KB"));
  assert.ok(pdf.includes("Open"));
  assert.doesNotMatch(pdf, /<img|<iframe|<object|<embed/);
  const image = renderToStaticMarkup(
    createElement(DocumentTile, {
      name: "Synthetic photo",
      mimeType: "image/png",
      byteSize: 1000,
      sameOriginSrc: "/attorneys/x/photo/a.png",
    }),
  );
  assert.ok(
    image.includes(
      '<img class="rz-doc__img" src="/attorneys/x/photo/a.png" alt="Synthetic photo"',
    ),
  );
  const remote = renderToStaticMarkup(
    createElement(DocumentTile, {
      name: "Remote",
      mimeType: "image/png",
      byteSize: 1000,
      sameOriginSrc: "https://storage.example.invalid/a.png",
    }),
  );
  assert.equal(remote.includes("<img"), false);
  // No page frames or embeds a document, and the security headers are
  // untouched (img-src 'self', object-src 'none').
  for (const file of [
    "app/staff/verification/record.tsx",
    "app/staff/verification/practice-areas/[authorisation]/page.tsx",
    "app/attorney/professional/page.tsx",
    "src/presentation/document-tile.tsx",
  ]) {
    assert.doesNotMatch(
      codeOf(read(file)),
      /<iframe|<object|<embed|srcDoc|style=\{|dangerouslySetInnerHTML/,
      file,
    );
  }
  const headers = read("next.config.ts");
  assert.ok(headers.includes("img-src 'self'"));
  assert.ok(headers.includes("object-src 'none'"));
});

// ---------------------------------------------------------------------------
// Supplemental practice areas after approval
// ---------------------------------------------------------------------------

test("P16B-11. after approval further practice areas are requested from the Public profile: only licensed jurisdictions Rosuno is open in are offered, the others are named with why, approved areas stay as they are, and each request is decided for one state", async () => {
  const PROFILE = id(3);
  const AUTH = id(1);
  const USER = id(2);
  const [A, B, C] = [id(51), id(52), id(53)];
  const overview = await resolvePracticeAreaOverview({
    session: { currentSubject: async () => AUTH },
    account: {
      currentAccount: async () => ({
        kind: "user",
        id: AUTH,
        emailConfirmedAt: "2026-10-01T00:00:00Z",
      }),
    },
    reads: async () => ({
      usersOf: async () =>
        rows([{ id: USER, auth_user_id: AUTH, account_state: "active" }]),
      profilesOf: async () =>
        rows([
          {
            id: PROFILE,
            user_id: USER,
            display_name: "x",
            headline: null,
            bio: null,
            years_experience: null,
            profile_state: "approved",
            created_at: "2026-11-01T00:00:00Z",
            updated_at: "2026-11-02T00:00:00Z",
          },
        ]),
      standing: async () => rows([]),
      requestsOf: async () => rows([]),
      eventsOf: async () => rows([]),
      documentsOf: async () => rows([]),
      licensesOf: async () =>
        rows([
          { jurisdiction_id: A },
          { jurisdiction_id: B },
          { jurisdiction_id: C },
        ]),
      practiceAreas: async () =>
        rows([
          { id: id(61), code: "syn", name: "Synthetic area", active: true },
        ]),
      subcategories: async () => rows([]),
    }),
    directory: async () => ({
      jurisdictions: async () =>
        rows([
          {
            id: A,
            code: "A",
            name: "Synthetic State A",
            lifecycle_state: "live",
          },
          {
            id: B,
            code: "B",
            name: "Synthetic State B",
            lifecycle_state: "waitlist",
          },
          {
            id: C,
            code: "C",
            name: "Synthetic State C",
            lifecycle_state: "restricted",
          },
        ]),
    }),
    writes: async () => ({}),
  });
  assert.equal(overview.status, "ready");
  assert.deepEqual(
    overview.jurisdictions.map((j) => [j.name, j.waitlist, j.paused]),
    [
      ["Synthetic State A", false, false],
      ["Synthetic State B", true, false],
      ["Synthetic State C", false, true],
    ],
  );
  const page = codeOf(read("app/attorney/professional/page.tsx"));
  assert.ok(
    page.includes(
      "const open = areas.jurisdictions.filter(\n    (j) => !j.waitlist && j.paused !== true,\n  );",
    ),
  );
  assert.ok(page.includes("<SupplementalAreas areas={areas} />"));
  assert.ok(page.includes("applicant={false}\n            closed={closed}"));
  const areasPage = codeOf(read("app/attorney/practice-areas/page.tsx"));
  assert.ok(
    areasPage.includes(".filter((j) => !j.waitlist && j.paused !== true)"),
  );
  // The picker names the closed ones with why, and says approved areas stay.
  const { CatalogPicker } = await load(
    "app/attorney/practice-areas/forms.tsx",
    {
      "./actions.ts": ACTIONS_STUB,
    },
  );
  const html = renderToStaticMarkup(
    createElement(CatalogPicker, {
      jurisdictions: [{ value: A, label: "Synthetic State A" }],
      practiceAreas: [{ value: id(61), label: "Synthetic area" }],
      subcategories: [],
      blocked: [],
      applicant: false,
      closed: [
        { name: "Synthetic State B", reason: "waitlist" },
        { name: "Synthetic State C", reason: "paused" },
      ],
    }),
  );
  assert.ok(
    html.includes("Synthetic State B</b>: Rosuno isn’t open there yet."),
  );
  assert.ok(
    html.includes(
      "Synthetic State C</b>: Rosuno has paused new requests there for now. Your approved areas there are kept as they are.",
    ),
  );
  assert.ok(html.includes("the areas you already have stay as they are"));
  assert.ok(
    html.includes(
      'data-pending="practice areas you chose but haven&#x27;t requested"',
    ),
  );
});

// ---------------------------------------------------------------------------
// Phone navigation, and the pages' own rules
// ---------------------------------------------------------------------------

test("P16B-12. on a phone the workspace navigation folds into one Menu disclosure listing exactly the same pages (no script, no inline style), hidden above 700 px where the navigation is unchanged", async () => {
  const shell = await load("src/presentation/attorney-workspace.tsx");
  const render = (applicant, section = "profile") =>
    renderToStaticMarkup(
      shell.AttorneyWorkspace({
        section,
        titleId: "synthetic-title",
        title: "Synthetic",
        applicant,
        children: null,
      }),
    );
  const approved = render(null);
  const menu = approved.slice(
    approved.indexOf('<details class="aw-phonenav">'),
  );
  assert.ok(
    menu.startsWith(
      '<details class="aw-phonenav"><summary><span class="aw-phonenav__k">Menu</span><span class="aw-phonenav__c">Public profile</span></summary>',
    ),
  );
  const nav = approved.slice(
    approved.indexOf('<nav class="w-nav"'),
    approved.indexOf("</nav>"),
  );
  const hrefs = (html) =>
    [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(
    hrefs(menu.slice(0, menu.indexOf("</details>"))),
    hrefs(nav),
  );
  const applicant = render("/attorney/application");
  assert.ok(applicant.includes('<span class="aw-phonenav__c">Overview</span>'));
  assert.equal(applicant.includes("Talk Now"), false);
  const css = read("app/styles/product-attorney.css");
  assert.ok(css.includes(".aw .aw-phonenav {\n  display: none;\n}"));
  assert.ok(
    css.includes(
      "@media (max-width: 700px) {\n  .aw .w-side > .w-nav {\n    display: none;\n  }",
    ),
  );
  assert.ok(
    css.includes(
      "@media (max-width: 760px) {\n  .rz.rz-apply .rz-rail-side {\n    display: none;\n  }",
    ),
  );
  for (const file of [
    "src/presentation/attorney-workspace.tsx",
    "src/presentation/applicant-frame.tsx",
    "src/presentation/section-autosave.tsx",
    "app/attorney/application/page.tsx",
    "app/attorney/professional/page.tsx",
    "app/attorney/professional/forms.tsx",
    "app/attorney/practice-areas/forms.tsx",
    "app/staff/verification/forms.tsx",
  ]) {
    assert.doesNotMatch(
      codeOf(read(file)),
      /style=\{|dangerouslySetInnerHTML|localStorage|sessionStorage|<iframe|<object/,
      file,
    );
  }
});
