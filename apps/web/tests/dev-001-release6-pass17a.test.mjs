// DEV-001 release 6, pass 17a (the owner's directive: client-side navigation,
// stateful interactions, persistent workspace shells, immediate feedback,
// safe prefetching, targeted refreshes; authoritative server checks kept).
//
// Source and rendering checks of the interaction architecture: the one
// first-party link and its rule for which addresses stay plain anchors, the
// GET forms, the server-action submit button, the loading boundaries, the
// presence's one call per tick, the Server Actions that answer with their
// destination, the layouts' persistent shells (every page keeping its own
// gate), the per-render identity reads, and the hashed fonts. The browser
// check against a local production build is
// tests/dev-001-release6-pass17a-browser.mjs (run by hand).

import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { prefetched, writeAppLink } from "./app-link-fixture.mjs";
import {
  LOADING_BOUNDARIES,
  assertLoadingBoundary,
} from "./loading-boundaries.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const flat = (source) => codeOf(source).replace(/\s+/g, " ");

function filesIn(directory) {
  return readdirSync(new URL(directory, appRoot), { recursive: true })
    .map((file) => `${directory}${String(file).replaceAll("\\", "/")}`)
    .filter((file) => statSync(new URL(file, appRoot)).isFile())
    .sort();
}

const TSX = [...filesIn("app/"), ...filesIn("src/presentation/")].filter(
  (file) => file.endsWith(".tsx"),
);

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-17a-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const link = await import(writeAppLink(directory));

// ---------------------------------------------------------------------------
// The one first-party link
// ---------------------------------------------------------------------------

// Every plain anchor left in the interface, and why it is not the App
// Router's: a boundary that must leave the app's state by a document load,
// another origin or URI scheme, a signed download, a new browsing context, a
// hash on the same page, or a deliberate full navigation.
const PLAIN_ANCHORS = Object.freeze({
  // The error and not-found boundaries (the shell contract: react, next and
  // application modules only; a document load leaves the failed state).
  "app/error.tsx": 2,
  "app/global-error.tsx": 1,
  "app/not-found.tsx": 3,
  // The authenticator's otpauth: URI.
  "app/account/security/forms.tsx": 1,
  // DEV-001 release 6 pass 18g: the replacement authenticator's otpauth:
  // URI (owner decision #55) // DEV-001
  "app/account/authenticator/replace/forms.tsx": 1,
  // Signed download addresses on the storage origin.
  "app/attorney/consultations/[consultation]/forms.tsx": 1,
  "app/client/consultations/[consultation]/forms.tsx": 1,
  "app/attorney/practice-areas/forms.tsx": 1,
  "app/staff/verification/practice-areas/forms.tsx": 1,
  // DEV-001 (application identity): the applicant's and the reviewer's signed
  // address of a private identity document.
  "app/attorney/identity/forms.tsx": 1,
  "app/staff/verification/identity-forms.tsx": 1,
  // DEV-001 (booking materials): the client's and the attorney's signed
  // downloads of a booking's documents and voice memo.
  "app/client/requests/new/materials-forms.tsx": 1,
  "app/attorney/requests/[request]/materials-forms.tsx": 1,
  // The appearance preview, opened in a new window.
  "app/staff/appearance/preview-frame.tsx": 1,
  "app/staff/appearance/studio.tsx": 1,
  // Same-page hashes.
  "app/(public)/page.tsx": 1,
  "app/attorney/professional/page.tsx": 1,
  "app/attorney/schedule/forms.tsx": 1,
  // DEV-001 (pass 18f): the decision bar's two jump links are gone (their
  // sections keep the actions); the two claim hashes remain.
  "app/staff/verification/record.tsx": 2,
  "src/presentation/attorney-profile.tsx": 1,
  // A same-origin image route opened in a new window.
  "src/presentation/document-tile.tsx": 1,
  // DEV-001 (Add to Calendar): the Google Calendar link, another origin
  // opened in a new window.
  "src/presentation/add-to-calendar.tsx": 1,
  // The account was confirmed in another tab: a full navigation on purpose.
  "src/presentation/registration-feedback.tsx": 1,
  // The link itself: its plain-anchor branch and its no-script continue.
  "src/presentation/app-link.tsx": 2,
});

test("P17A-1. no first-party page link is a plain anchor: every <a> left is one of the listed route handlers, other origins, hashes, new windows, boundaries or deliberate full navigations", () => {
  const found = {};
  for (const file of TSX) {
    const count = (codeOf(read(file)).match(/<a\b/g) ?? []).length;
    if (count > 0) {
      found[file] = count;
    }
  }
  assert.deepEqual(found, PLAIN_ANCHORS);
  // The listed hashes are hashes, the boundaries link only home or help.
  assert.match(
    read("app/(public)/page.tsx"),
    /<a\s+className="link sm l-mb26"[^>]*href="#available"/,
  );
  assert.match(
    read("app/attorney/professional/page.tsx"),
    /href="#add-claims"/,
  );
  assert.match(read("app/attorney/schedule/forms.tsx"), /href=\{`#weekday-/);
  assert.match(
    read("src/presentation/attorney-profile.tsx"),
    /href="#pm-reviews"/,
  );
  // DEV-001 release 6 pass 18g: the replacement link's one anchor is the
  // setup's otpauth: URI // DEV-001
  assert.deepEqual(
    [
      ...codeOf(read("app/account/authenticator/replace/forms.tsx")).matchAll(
        /<a\b[^>]*href=\{([^}]+)\}/g,
      ),
    ].map((m) => m[1]),
    ["setup.uri"],
  );
  for (const file of [
    "app/error.tsx",
    "app/global-error.tsx",
    "app/not-found.tsx",
  ]) {
    assert.deepEqual(
      [
        ...new Set(
          [...codeOf(read(file)).matchAll(/<a\b[^>]*href="([^"]+)"/g)].map(
            (m) => m[1],
          ),
        ),
      ].filter((href) => href !== "/" && href !== "/help"),
      [],
      file,
    );
  }
  for (const file of [
    "app/staff/appearance/preview-frame.tsx",
    "app/staff/appearance/studio.tsx",
  ]) {
    assert.match(
      read(file),
      /<a href=\{address\} target="_blank" rel="noopener noreferrer">/,
      file,
    );
  }
  // The shells hold no plain anchor at all.
  for (const file of [
    "src/presentation/site-chrome.tsx",
    "src/presentation/attorney-workspace.tsx",
    "src/presentation/attorney-shell.tsx",
    "src/presentation/staff-workspace.tsx",
    "src/presentation/staff-record.tsx",
    "src/presentation/client-account.tsx",
    "src/presentation/client-shell.tsx",
    "src/presentation/applicant-frame.tsx",
    "src/presentation/account-strip.tsx",
    "src/presentation/notification-bell.tsx",
    "src/presentation/client-talk-now-bar.tsx",
    "src/presentation/public-site.tsx",
    "app/staff/frame.tsx",
    "app/staff/navigation.tsx",
    "app/attorney/presence.tsx",
  ]) {
    assert.doesNotMatch(codeOf(read(file)), /<a\b/, file);
  }
});

test("P17A-2. the shared link is next/link: no prefetch while visible, a prefetch on hover, focus or touch, the pending mark from useLinkStatus, and a plain anchor for anything that is not one of the application's pages", () => {
  const source = read("src/presentation/app-link.tsx");
  const code = codeOf(source);
  assert.match(source, /^"use client";\n/);
  assert.match(code, /^import Link, \{ useLinkStatus \} from "next\/link";$/m);
  assert.match(code, /^import Form from "next\/form";$/m);
  // The App Router link never prefetches because it became visible.
  assert.equal(code.match(/<Link\b/g).length, 1);
  assert.match(code, /<Link\s+\{\.\.\.anchor\}\s+prefetch=\{false\}/);
  // Intent prefetches: pointer, keyboard focus and touch, each also running
  // the caller's own handler.
  for (const handler of ["onMouseEnter", "onFocus", "onTouchStart"]) {
    assert.match(
      code,
      new RegExp(
        `${handler}=\\{\\(event\\) => \\{\\s*${handler}\\?\\.\\(event\\);\\s*intend\\(\\);\\s*\\}\\}`,
      ),
      handler,
    );
  }
  assert.match(code, /router\.prefetch\(href\);/);
  assert.equal(code.match(/router\.prefetch\(/g).length, 1);
  // The pending mark is drawn only while pending.
  assert.match(
    code,
    /const \{ pending \} = useLinkStatus\(\);\s*return pending \? \(\s*<span className="rz-nav-pending" aria-hidden="true"><\/span>\s*\) : null;/,
  );
  assert.match(
    read("app/styles/product.css"),
    /body:has\(\.rz-nav-pending, form\[data-busy\], button\[data-busy\]\)::before \{/,
  );
  // What stays a plain anchor.
  const { isClientRoutable, isSamePageView } = link;
  for (const href of [
    "/",
    "/find-an-attorney?jurisdiction=x",
    "/attorney/dashboard",
    "/attorney/schedule/week?view=month&date=2026-12-01",
    "/staff/verification?stage=all&record=x",
    "/attorneys/0b6e2d1c-0000-4000-8000-000000000001?book=instant#booking",
    "/sign-in?continuation=%2Fclient",
    "/client/intakes",
  ]) {
    assert.equal(isClientRoutable(href), true, href);
  }
  for (const href of [
    "/auth/confirm",
    "/api/payments/stripe",
    "/appearance/theme.css",
    "/appearance/editor",
    "/build-info",
    "/attorneys/x/photo/abc.jpg",
    "/staff/verification/documents/x/preview",
    "/favicon.svg",
    "/robots.txt",
    "/fonts/inter/x.woff2",
    "/images/illustrations/portrait-1.jpg",
    "/_next/static/x.js",
    "#available",
    "https://elsewhere.invalid/",
    "//elsewhere.invalid/",
    "/\\elsewhere.invalid",
    "otpauth://totp/x",
    "mailto:someone@example.invalid",
  ]) {
    assert.equal(isClientRoutable(href), false, href);
  }
  assert.equal(
    isSamePageView(
      "/attorney/schedule/week?view=day",
      "/attorney/schedule/week",
    ),
    true,
  );
  assert.equal(
    isSamePageView("/attorney/schedule/week", "/attorney/schedule/week"),
    true,
  );
  assert.equal(
    isSamePageView(
      "/attorney/dashboard#dashboard-listing",
      "/attorney/dashboard",
    ),
    false,
  );
  assert.equal(
    isSamePageView("/attorney/requests", "/attorney/dashboard"),
    false,
  );
  assert.equal(isSamePageView("/x", null), false);
  // Rendered: an idle link is exactly its anchor (no pending mark), a route
  // handler, a download or a new window stays a plain anchor, and nothing is
  // prefetched by rendering.
  const html = (props, children = "Go") =>
    renderToStaticMarkup(createElement(link.AppLink, props, children));
  assert.equal(
    html({ className: "link sm", href: "/help" }),
    '<a class="link sm" href="/help">Go</a>',
  );
  assert.equal(
    html({ href: "/auth/confirm" }),
    '<a href="/auth/confirm">Go</a>',
  );
  assert.equal(
    html({ href: "/help", target: "_blank", rel: "noopener noreferrer" }),
    '<a href="/help" target="_blank" rel="noopener noreferrer">Go</a>',
  );
  assert.equal(
    html({ href: "/help", download: "" }),
    '<a href="/help" download="">Go</a>',
  );
  assert.deepEqual(prefetched, []);
  // The design system's link primitives render it.
  const ds = codeOf(read("src/presentation/design-system.tsx"));
  assert.match(
    ds,
    /export function ButtonLink\([\s\S]*?<AppLink\b[\s\S]*?<\/AppLink>/,
  );
  assert.match(
    ds,
    /export function TextLink\([\s\S]*?<AppLink\b[\s\S]*?<\/AppLink>/,
  );
  // Tab-like switches keep the scroll position.
  const workspace = codeOf(read("src/presentation/attorney-workspace.tsx"));
  assert.match(
    workspace,
    /export function PageSwitch\([\s\S]*?scroll=\{false\}/,
  );
  // DEV-001 release 6 (pass 17b) re-pin: the profile's Talk now and
  // Schedule tabs are the booking panel's own client state (buttons of the
  // reference's tablist), kept in the address with the history's
  // replaceState: no navigation and no scroll jump at all.
  const profile = codeOf(read("src/presentation/attorney-profile.tsx"));
  assert.doesNotMatch(profile, /rz-book-tabs|book=|scroll=\{false\}/);
  const panel = codeOf(read("src/presentation/booking-panel.tsx"));
  assert.equal(panel.match(/\brole="tab"/g).length, 2);
  assert.equal(panel.match(/window\.history\.replaceState\(/g).length, 1);
  assert.doesNotMatch(panel, /router\.replace\(|<AppLink\b/);
});

// ---------------------------------------------------------------------------
// GET forms, the submit button, window navigations
// ---------------------------------------------------------------------------

test("P17A-3. every GET form is the shared AppForm (next/form, never prefetched, busy until the page is shown) and every server-action form submits through the shared submit button", () => {
  for (const file of TSX) {
    const code = codeOf(read(file));
    assert.doesNotMatch(code, /method="get"/i, file);
  }
  const appLink = codeOf(read("src/presentation/app-link.tsx"));
  assert.match(
    appLink,
    /<Form\s+\{\.\.\.form\}\s+scroll=\{scroll\}\s+replace=\{replace\}\s+prefetch=\{false\}/,
  );
  assert.match(
    appLink,
    /const \[pending, startTransition\] = useTransition\(\);/,
  );
  assert.match(appLink, /const \{ pending \} = useFormStatus\(\);/);
  // The GET forms.
  for (const [file, open] of [
    [
      "app/home-finder.tsx",
      '<AppForm className="finder l-mt40" role="search" aria-label="Find an attorney" action="/find-an-attorney" scroll',
    ],
    [
      "app/staff/verification/page.tsx",
      '<AppForm action="/staff/verification" role="search">',
    ],
    [
      "app/staff/policies/page.tsx",
      '<AppForm className="st-pol-filters" action="/staff/policies"',
    ],
    [
      "app/staff/finance/summary/page.tsx",
      '<AppForm action="/staff/finance/summary">',
    ],
    ["app/staff/audit/page.tsx", '<AppForm action="/staff/audit">'],
    // DEV-001 release 6 (pass 18c): the jurisdiction directory's and the
    // practice-area library's filters // DEV-001
    [
      "app/staff/catalogs.tsx",
      '<AppForm className="st-pol-filters" action="/staff/jurisdictions" role="search" aria-label="Filter jurisdictions" >',
    ],
    [
      "app/staff/catalogs.tsx",
      '<AppForm className="st-pol-filters" action="/staff/catalog" role="search" aria-label="Filter practice areas" >',
    ],
    // DEV-001 release 6 (pass 18d): the attorney and client directories'
    // searches, the payments & fees jurisdiction choice and the staff
    // notifications filter // DEV-001
    [
      "app/staff/attorneys/page.tsx",
      '<AppForm className="st-pol-filters" action="/staff/attorneys" role="search" aria-label="Search attorneys" >',
    ],
    [
      "app/staff/clients/page.tsx",
      '<AppForm className="st-pol-filters" action="/staff/clients" role="search" aria-label="Search clients" >',
    ],
    [
      "app/staff/finance/fees/page.tsx",
      '<AppForm className="st-pol-filters" action="/staff/finance/fees" aria-label="Choose a jurisdiction" >',
    ],
    [
      "app/staff/notifications/page.tsx",
      '<AppForm className="st-pol-filters" action="/staff/notifications" role="search" aria-label="Filter notifications" >',
    ],
    [
      "src/presentation/choice-form.tsx",
      "<AppForm action={action} onChange={choose}>",
    ],
    [
      "src/presentation/directory-filters.tsx",
      '<AppForm ref={form} action="/find-an-attorney"',
    ],
    [
      "src/presentation/home-available.tsx",
      '<AppForm action="/#available" className="rz-seg-scroll">',
    ],
  ]) {
    assert.ok(flat(read(file)).includes(open), file);
  }
  // A submit button outside the GET forms is the shared one: no plain
  // submit Button or button of a server-action form is left.
  const GET_FORM_SUBMITS = Object.freeze({
    "app/home-finder.tsx": 1,
    "app/staff/policies/page.tsx": 1,
    "app/staff/finance/summary/page.tsx": 1,
    "app/staff/audit/page.tsx": 1,
    // DEV-001 release 6 (pass 18c): its two filters' Show // DEV-001
    "app/staff/catalogs.tsx": 2,
    // DEV-001 release 6 (pass 18d): each new GET form's one Show // DEV-001
    "app/staff/attorneys/page.tsx": 1,
    "app/staff/clients/page.tsx": 1,
    "app/staff/finance/fees/page.tsx": 1,
    "app/staff/notifications/page.tsx": 1,
    "src/presentation/directory-filters.tsx": 1,
    "src/presentation/home-available.tsx": 1,
    // The shared submit button itself.
    "src/presentation/app-link.tsx": 1,
  });
  const submits = {};
  for (const file of TSX) {
    const count = (codeOf(read(file)).match(/type="submit"/g) ?? []).length;
    if (count > 0) {
      submits[file] = count;
    }
  }
  assert.deepEqual(submits, GET_FORM_SUBMITS);
  let shared = 0;
  for (const file of TSX) {
    shared += (
      codeOf(read(file)).match(/<(?:SubmitButton|FormSubmit)\b/g) ?? []
    ).length;
  }
  // 134 server-action submits, and the design system's SubmitButton drawing
  // FormSubmit (DEV-001 release 6, pass 17b re-pin: and the booking panel's
  // Continue, a server-action submit; the Review's two GET choice forms are
  // gone: the Review chooses nothing, it shows exactly the choice made).
  // DEV-001 release 6 (pass 17b2) re-pin: and the client shell header's
  // Sign out (the reference's signed-in client header, in place of the
  // account strip's). DEV-001 release 6 (pass 17c1) re-pin: and the staff
  // jurisdiction panel's Add all US states, and the credential option
  // lists' rename, up, down, retire or restore, add and one-click suggestion
  // (seven more server-action submits). DEV-001 release 6 (pass 18a)
  // re-pin: and Go live and the studio's Remove photo; the profile editor's
  // Save and the photo panel's Upload and Remove are gone with them (the
  // studio saves through the section's Continue or its one Save changes).
  // DEV-001 release 6 (pass 18b) re-pin: and the Review's inline legal
  // matter Continue (BookingMatterForm); the account strip's Sign out moved
  // into the account avatar menu (one FormSubmit, as before).
  // DEV-001 release 6 (pass 18c) re-pin: Add all US states is gone; the
  // practice area's and the specialization's Save the name and Rename, the
  // one deletion form (a practice area or a jurisdiction) and the
  // authenticator reset are four more server-action submits // DEV-001
  // DEV-001 release 6 (pass 18d) re-pin: and the identity check's Record the
  // check (RecordRecoveryCheckForm), one more server-action submit // DEV-001
  // DEV-001 release 6 (pass 18f) re-pin: the photo decision is one form
  // with Approve and Reject side by side (two submits in one group, where
  // one submit was drawn twice), one more server-action submit // DEV-001
  // DEV-001 release 6 (pass 18g) re-pin: Record the check is replaced by
  // the phone check's Record, the email check's Send the code and Check the
  // code (two more), and the replacement link's Set up, Confirm code and
  // Finish (three more) // DEV-001
  // DEV-001 release 6 staging fixes (P4) re-pin: the Response hours page's
  // Confirm response hours and Save booking settings (two more), and the
  // preference forms' switch and time zone Save (two more) // DEV-001
  // DEV-001 release 6 staging fixes (P4, F12) re-pin: the publish dialog's
  // Publish changes (one more) // DEV-001
  // DEV-001 release 6 staging fixes (P2) re-pin: the reference consultation's
  // timing command button (TimingButton: join, report, start, stop waiting,
  // recovery choices), the end-by-agreement proposal's Withdraw, Agree and
  // Keep going, Propose ending now, the end dialog's confirmation, and the
  // staff timeline's Show description (seven more) // DEV-001
  // DEV-001 release 6 staging fixes (P3) re-pin: the time change's Withdraw
  // time change, the review's Send request, and the attorney's Accept and
  // Decline request (four more) // DEV-001
  // DEV-001: and the payment methods' Add and Remove (two more).
  // DEV-001 (booking materials): and the documents' Add document and Open,
  // the attorney's Record confirmation and Open, and the disclosure switch
  // (five more).
  // DEV-001 (application identity): the applicant's type, file, correction
  // and open buttons and the staff setting, file and decision buttons (eight
  // more).
  assert.equal(shared, 188);
  assert.doesNotMatch(
    flat(read("app/client/requests/new/page.tsx")),
    /<ChoiceForm\b|type="submit"/,
  );
  assert.match(
    flat(read("src/presentation/booking-panel.tsx")),
    /<form action=\{formAction\} className="rz-bp-continue">[\s\S]*?<FormSubmit\b/,
  );
  // A first-party page is never opened by assigning the window's location
  // (the signed download and the appearance preview bridge remain).
  const assigned = [];
  for (const file of [
    ...TSX,
    ...filesIn("src/presentation/").filter((f) => f.endsWith(".ts")),
  ]) {
    if (
      /window\.location\.(?:assign|replace)\(|window\.location\.href\s*=|location\.href\s*=/.test(
        codeOf(read(file)),
      )
    ) {
      assigned.push(file);
    }
  }
  assert.deepEqual(assigned, [
    "app/staff/verification/forms.tsx",
    "src/presentation/appearance/preview-bridge.ts",
  ]);
});

// ---------------------------------------------------------------------------
// Loading boundaries
// ---------------------------------------------------------------------------

test("P17A-4. each workspace segment whose pages never answer not found has a loading boundary of the one template, and no other loading boundary exists", () => {
  const found = [...filesIn("app/")].filter((file) =>
    file.endsWith("/loading.tsx"),
  );
  assert.deepEqual(found, [...LOADING_BOUNDARIES]);
  for (const file of found) {
    assertLoadingBoundary(file);
  }
  const areas = new Set(found.map((file) => file.split("/")[1]));
  assert.deepEqual([...areas].sort(), ["attorney", "client", "staff"]);
  for (const segment of [
    "app/attorney/dashboard",
    "app/attorney/schedule",
    "app/client/settings",
    "app/staff/verification",
    "app/staff/audit",
  ]) {
    assert.ok(found.includes(`${segment}/loading.tsx`), segment);
  }
  const skeleton = read("src/presentation/loading-skeleton.tsx");
  assert.doesNotMatch(
    skeleton,
    /["']use client["']|import\s|style=|dangerouslySetInnerHTML|await|fetch/,
  );
});

// ---------------------------------------------------------------------------
// The presence: one call per tick
// ---------------------------------------------------------------------------

test("P17A-5. the attorney presence makes one gated call per tick (poll, heartbeat when due, listing status when due), one at a time, yielding to the page's own busy buttons", () => {
  const presence = codeOf(read("app/attorney/presence.tsx"));
  assert.match(
    presence,
    /import \{\s*acceptRequestAction,\s*declineRequestAction,\s*presenceTick,\s*\} from "\.\/requests\/actions\.ts";/,
  );
  assert.match(
    presence,
    /import \{ setInstantMode \} from "\.\/schedule\/actions\.ts";/,
  );
  assert.equal(presence.match(/presenceTick\(/g).length, 1);
  assert.doesNotMatch(
    presence,
    /pollIncomingAction|observeSession|listingStatus\(|useHeartbeat|useListed|useIncoming/,
  );
  assert.match(presence, /const POLL_MS = 10000;/);
  assert.equal(presence.match(/setInterval\(/g).length, 1);
  assert.match(
    presence,
    /setInterval\(\(\) => tick\.current\(true\), POLL_MS\)/,
  );
  // One in flight; what falls due joins the next call.
  assert.match(
    presence,
    /if \(flying\.current\) \{\s*again\.current = true;\s*return;\s*\}/,
  );
  // A scheduled tick waits while one of the page's own buttons is busy.
  assert.match(
    presence,
    /if \(scheduled && busyWithOwnAction\(\)\) \{\s*window\.setTimeout\(\(\) => tick\.current\(true\), YIELD_MS\);/,
  );
  assert.match(
    presence,
    /document\.querySelector\("button\[data-busy\], form\[data-busy\]"\) !== null/,
  );
  // The server side: one gate, the three reads side by side.
  const actions = codeOf(read("app/attorney/requests/actions.ts"));
  assert.match(
    actions,
    /export async function presenceTick\(\n {2}ask: unknown,\n\): Promise<PresenceAnswer \| Refusal> \{\n {2}return gated\(\(\) => presenceAnswerOf\(ask\)\);\n\}/,
  );
  assert.equal(actions.match(/stepUpRefusal\(/g).length, 1);
  const schedule = codeOf(read("app/attorney/schedule/actions.ts"));
  assert.doesNotMatch(
    schedule,
    /observeSession|listingStatus|observeScheduleSession|resolveListingStatus/,
  );
});

// ---------------------------------------------------------------------------
// Server Actions answering with their destination
// ---------------------------------------------------------------------------

test("P17A-6. the converted Server Actions answer with their destination (no same-app redirect) and their forms open it with the App Router; only the payment provider's hosted page and sign-in or sign-out still redirect", () => {
  const redirects = {};
  for (const file of filesIn("app/").filter((f) => f.endsWith("actions.ts"))) {
    const calls = [
      ...codeOf(read(file)).matchAll(/\bredirect\(([^)]*)\)/g),
    ].map((m) => m[1]);
    if (calls.length > 0) {
      redirects[file] = calls;
    }
  }
  assert.deepEqual(redirects, {
    // DEV-001: and the saved payment methods' hosted setup page.
    "app/client/payments/methods/actions.ts": ["state.url"],
    "app/client/requests/actions.ts": ["next.url", "state.url"],
    "app/sign-in/actions.ts": ["continued.destination", '"/"'],
  });
  for (const file of [
    "app/account/actions.ts",
    "app/client/actions.ts",
    "app/attorney/practice-areas/actions.ts",
    "app/attorney/apply/actions.ts",
  ]) {
    assert.doesNotMatch(read(file), /next\/navigation/, file);
  }
  for (const [file, expression] of [
    [
      "app/account/step-up/forms.tsx",
      '<ActionDestination to={state.status === "verified" ? state.destination : null} />',
    ],
    [
      "app/account/security/forms.tsx",
      '<ActionDestination to={code.status === "verified" ? code.destination : null} />',
    ],
    [
      "app/client/forms.tsx",
      "<ActionDestination to={state.destination ?? null} />",
    ],
    [
      "app/client/requests/new/forms.tsx",
      "<ActionDestination to={state.destination ?? null} />",
    ],
    [
      "app/attorney/practice-areas/forms.tsx",
      "<ActionDestination to={destination} />",
    ],
  ]) {
    assert.ok(flat(read(file)).includes(expression), file);
  }
  const appLink = codeOf(read("src/presentation/app-link.tsx"));
  assert.match(
    appLink,
    /if \(to !== null && to !== opened\.current && isClientRoutable\(to\)\) \{\s*opened\.current = to;\s*router\.replace\(to\);/,
  );
});

// ---------------------------------------------------------------------------
// Persistent shells; every page keeps its own gate
// ---------------------------------------------------------------------------

test("P17A-7. the attorney and client layouts hold the shells (presentation only, decided from the gate and the area's own reads) while every attorney and staff page keeps its own step-up gate", () => {
  const attorney = flat(read("app/attorney/layout.tsx"));
  assert.ok(
    attorney.includes('if (!(await steppedUp("attorney"))) { return null; }'),
  );
  assert.ok(
    attorney.includes(
      "const access = await resolveAttorneyWorkspaceAccess({ session: SUPABASE_SERVER_SESSION_SOURCE, attorney: ATTORNEY_PRINCIPAL_SOURCE, });",
    ),
  );
  assert.ok(
    attorney.includes(
      "{shown === null ? ( children ) : ( <AttorneyShell stage={shown}>{children}</AttorneyShell> )}",
    ),
  );
  assert.doesNotMatch(
    attorney,
    /requireSteppedUp|redirect\(|headers\(|cookies\(|searchParams/,
  );
  const client = flat(read("app/client/layout.tsx"));
  // DEV-001 release 6 (pass 17b2) re-pin: the shell also takes the admitted
  // client's account view (from the account standing) and the streamed bell.
  // DEV-001 release 6 (pass 18b) re-pin: and the account avatar menu.
  assert.ok(
    client.includes(
      '<ClientShell session={shell.session} signOut={signOut} navigation={open.status === "ready"} account={ summary === null ? null : clientAccountViewOf(summary.displayName, summary.email) } menu={menu} bell={ <Suspense fallback={null}> <ClientBell /> </Suspense> } >',
    ),
  );
  assert.doesNotMatch(
    client,
    /requireSteppedUp|redirect\(|headers\(|cookies\(|searchParams/,
  );
  // The shells are presentation: no read, no action, only the browser path.
  for (const file of [
    "src/presentation/attorney-shell.tsx",
    "src/presentation/client-shell.tsx",
  ]) {
    const code = codeOf(read(file));
    assert.match(read(file), /^"use client";\n/, file);
    assert.doesNotMatch(
      code,
      /infrastructure|application\/|fetch\(|useEffect|localStorage|style=/,
      file,
    );
    assert.match(code, /usePathname\(\)/, file);
  }
  // A page draws only its column inside a shell and the whole frame
  // anywhere else.
  assert.match(
    codeOf(read("src/presentation/app-link.tsx")),
    /return <>\{held\.includes\(shell\) \? children : frame\}<\/>;/,
  );
  for (const [file, shell] of [
    [
      "src/presentation/attorney-workspace.tsx",
      'shell={applicant === null ? "attorney" : "applicant"}',
    ],
    ["src/presentation/site-chrome.tsx", 'shell="site"'],
    ["src/presentation/client-account.tsx", 'shell="client"'],
  ]) {
    assert.ok(flat(read(file)).includes(shell), file);
  }
  // Every attorney and staff page still asks its own gate first.
  const pages = [...filesIn("app/attorney/"), ...filesIn("app/staff/")].filter(
    (f) => f.endsWith("/page.tsx"),
  );
  assert.ok(pages.length >= 60);
  for (const page of pages) {
    const code = codeOf(read(page));
    assert.equal(code.match(/await requireSteppedUp\(/g)?.length, 1, page);
    assert.ok(
      code.indexOf("await connection();") <
        code.indexOf("await requireSteppedUp("),
      page,
    );
  }
});

// ---------------------------------------------------------------------------
// Per-render identity reads; hashed fonts
// ---------------------------------------------------------------------------

test("P17A-8. the identity reads are cached per server render only (keyed by primitives), the server actions' gate is asked afresh, and the fonts are the build's hashed files", () => {
  const gate = codeOf(read("app/account/gate.ts"));
  assert.equal(gate.match(/\bcache\(/g).length, 1);
  // DEV-001 release 6 (pass 17c1) re-pin (DEC-20261201-MFA-ACTIVATION): the
  // action's gate is still asked afresh (not the render's cache), with the
  // single-factor pages' own scope passed through.
  assert.match(
    gate,
    /export async function stepUpRefusal\(kind: PrincipalKind, scope\?: StepUpScope\) \{\n {2}return stepUpRefusalOf\(\n {4}await resolveStepUpGate\(STEP_UP_SOURCES, kind\),\n {4}scope \?\? null,\n {2}\);\n\}/,
  );
  for (const [file, cached] of [
    [
      "src/infrastructure/identity/server-session-source.ts",
      "currentSubject: cache(() => sessionSource.currentSubject()),",
    ],
    [
      "src/infrastructure/identity/attorney-principal-source.ts",
      "const principalOfThisRender = cache((subject: string) =>",
    ],
    [
      "src/infrastructure/identity/client-principal-source.ts",
      "contextsOf: cache((subject: string) => clientPrincipals.contextsOf(subject)),",
    ],
  ]) {
    const code = codeOf(read(file));
    assert.ok(code.includes(cached), file);
    assert.equal(code.match(/\bcache\(/g).length, 1, file);
  }
  const fonts = codeOf(read("app/styles/fonts.css"));
  assert.equal(fonts.match(/url\("\.\.\/\.\.\/public\/fonts\//g).length, 16);
  assert.doesNotMatch(fonts, /url\("\/fonts\//);
  // The gate and the security headers are untouched by this pass.
  assert.match(read("proxy.ts"), /stagingAccessGate|staging-access-gate/);
  assert.match(read("next.config.ts"), /"style-src 'self'"/);
});
