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
  accountSummaryOf,
  siteSessionOf,
  workspaceDestinationOf,
  WORKSPACE_DESTINATIONS,
} from "../src/application/workspace-routing.ts";
import { signInEntryOf } from "../src/presentation/sign-in-entry.ts";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-15c-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const jsxRuntime = import.meta.resolve("react/jsx-runtime");
const react = import.meta.resolve("react");
const loaded = new Map();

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
      const target = new URL(specifier, new URL(path, appRoot));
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
  // The sign-in action still lets a checked continuation win (unchanged):
  // the page posts the rebuilt continuation, the action rebuilds it again.
  const action = codeOf(read("app/sign-in/actions.ts"));
  assert.ok(action.includes("redirect(signInDestinationOf(formData));"));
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
  const signUp = codeOf(read("app/sign-up/page.tsx"));
  assert.ok(
    signUp.includes(
      "continuation={selectionContinuationOf(query.continuation)}",
    ),
  );
  assert.ok(
    signUp.includes("const selection = attorneyPath ? null : continuation;"),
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
  // client profile too); elsewhere the account's workspaces are unchanged.
  const qa02 = ready({ staff: true, client: true });
  const accountPages = accountSummaryOf(qa02, null);
  assert.equal(accountPages.role, "Staff account");
  assert.deepEqual(accountPages.workspaces, []);
  assert.deepEqual(
    accountSummaryOf(qa02, "staff").workspaces.map((w) => w.label),
    ["Client workspace"],
  );
  assert.deepEqual(
    accountSummaryOf(ready({ attorney: "approved" }), null).workspaces.map(
      (w) => w.label,
    ),
    ["Client workspace"],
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
