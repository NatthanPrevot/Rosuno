// DEV-001 hosted end-to-end report r116 (Staging at owner main cc02a16,
// "MVP release 2"): the defects found there, each with the test that would
// have caught it. R1 (published attorney photos never served) is proved in
// tests/attorney-photo.test.mjs AP-10, tests/site-appearance-image.test.mjs
// IMG-9 and the photo proof's PH-8. Every account, id and value here is
// synthetic test data.
//
// DEV-001 release 6 (pass 17b2) re-pin: the public pages moved into the
// app/(public) route group (their addresses unchanged); every page path
// pinned here names its file there, exactly as before.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

import nextConfig from "../next.config.ts";
import { MAX_ASSET_BYTES } from "../src/application/appearance-image.ts";
import { PHOTO_MAX_BYTES } from "../src/application/attorney-photo.ts";
import { resolveProfessionalSetup } from "../src/application/attorney-professional.ts";
import {
  startableAreas,
  startBlockedPairs,
} from "../src/application/practice-areas.ts";
import { resolveSuspendedAttorneyNotifications } from "../src/application/notification-center.ts";
import {
  DEFAULT_START_ROW,
  GRID_HOURS,
  initialRowOf,
  weekGridOf,
} from "../src/presentation/week-grid.ts";
import {
  bytesOf,
  RESOURCE_BYTE_CEILING,
} from "../src/application/protected-resources.ts";
import {
  addAttorney,
  addJurisdiction,
  addPracticeArea,
  attorneySources,
  createWorld,
} from "./m4-fixtures.mjs";
import { writeAppLink } from "./app-link-fixture.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const requireHere = createRequire(import.meta.url);

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-e2e-r116-"));
after(() => rmSync(directory, { recursive: true, force: true }));

// A presentation module, transpiled with its imports relinked: React to the
// installed package, another .tsx module to its own transpiled copy, any
// other module to its source file. DEV-001 release 6 (pass 17a): the
// first-party link to its copy linked to the stand-ins of next/link and
// next/navigation (./app-link-fixture.mjs).
const appLink = writeAppLink(directory);
const loaded = new Map();
async function loadPresentation(path) {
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
      if (specifier === "react" || specifier === "react/jsx-runtime") {
        return `${keyword}"${import.meta.resolve(specifier)}"`;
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
    await loadPresentation(dependency);
  }
  const target = join(directory, `${path.replace(/[/[\]]/g, "_")}.mjs`);
  writeFileSync(target, code);
  const module = await import(pathToFileURL(target).href);
  loaded.set(path, module);
  return module;
}

// ---------------------------------------------------------------------------
// R2: a document over 1 MB gave HTTP 500 instead of the field message
// ---------------------------------------------------------------------------

test("R2. the Server Action body limit admits every upload's own ceiling plus multipart room, and no more than 2 MB, so an over-ceiling file reaches its action and gets the field's message", () => {
  const limit = nextConfig.experimental?.serverActions?.bodySizeLimit;
  assert.equal(limit, "2mb");
  // Parsed exactly as Next.js parses it for the action handler.
  const bytes = requireHere("next/dist/compiled/bytes").parse(limit);
  assert.equal(bytes, 2 * 1024 * 1024);
  const ROOM = 64 * 1024;
  for (const ceiling of [
    RESOURCE_BYTE_CEILING,
    MAX_ASSET_BYTES,
    PHOTO_MAX_BYTES,
  ]) {
    assert.ok(bytes >= ceiling + ROOM, String(ceiling));
  }
  // A file a little over the ceiling, with its multipart framing, fits.
  assert.ok(bytes > RESOURCE_BYTE_CEILING * 1.5 + ROOM);
  assert.equal(RESOURCE_BYTE_CEILING, 1_000_000);
});

test("R2. every upload still refuses a file over its own ceiling before reading it", async () => {
  // The shared reader: the size is checked before any byte is read.
  const unread = (size) => ({
    size,
    arrayBuffer: () => {
      throw new Error("read");
    },
  });
  assert.equal(await bytesOf(unread(RESOURCE_BYTE_CEILING + 1)), "too-large");
  assert.equal(await bytesOf(unread(1_500_000)), "too-large");
  assert.equal(await bytesOf(unread(0)), "empty");
  // Every document, evidence and voice memo action reads its file only
  // through it.
  for (const [file, count] of [
    ["src/application/practice-areas.ts", 1],
    ["src/application/consultation-communication.ts", 2],
    ["src/application/staff-verification.ts", 1],
    ["src/application/voice-memo.ts", 1],
  ]) {
    const code = codeOf(read(file));
    assert.equal(
      code.match(/await bytesOf\(field\.file\)/g)?.length ?? 0,
      count,
      file,
    );
    assert.doesNotMatch(code, /\.arrayBuffer\(\)/, file);
  }
  // The photo and the appearance image check their size before reading.
  const photo = codeOf(read("src/application/attorney-photo.ts"));
  assert.ok(
    photo.indexOf("file.size > PHOTO_MAX_BYTES") > -1 &&
      photo.indexOf("file.size > PHOTO_MAX_BYTES") <
        photo.indexOf("await file.arrayBuffer()"),
  );
  const appearance = codeOf(read("app/staff/appearance/actions.ts"));
  assert.match(
    appearance,
    /file\.size < 1 \|\| file\.size > MAX_ASSET_BYTES\n\s*\? Promise\.resolve\(TOO_LARGE\)\n\s*: file\n\s*\.arrayBuffer\(\)/,
  );
});

// ---------------------------------------------------------------------------
// R3: the suspension notification was a dead end
// ---------------------------------------------------------------------------

const rows = (list) => ({ kind: "rows", rows: list });
const SUBJECT = "00000000-0000-4000-8000-0000000000e1";
const USER_ID = "00000000-0000-4000-8000-0000000010e1";
const ATTORNEY_ID = "00000000-0000-4000-8000-0000000030e1";
const NOTE_ID = "00000000-0000-4000-8000-0000000060e1";
const CENTER_ROW = Object.freeze({
  notification_id: NOTE_ID,
  notification_type: "application_status_changed",
  state: "delivered",
  critical: false,
  ack_required: false,
  created_at: "2026-11-30T05:00:00+00:00",
  link_path: "/attorney/application",
  email_state: "delivered",
});

// The account standing ports and the center read of one synthetic account.
function suspendedWorld({
  subject = SUBJECT,
  accountState = "active",
  profileState = "suspended",
  attorney = true,
} = {}) {
  const calls = [];
  const reads = {
    currentAccount: async () => {
      calls.push("currentAccount");
      return {
        kind: "user",
        id: SUBJECT,
        email: "suspended@synthetic.invalid",
        emailConfirmedAt: "2026-11-20T00:00:00Z",
        registrationPath: undefined,
      };
    },
    usersOf: async () => {
      calls.push("usersOf");
      return rows([
        {
          id: USER_ID,
          auth_user_id: SUBJECT,
          display_name: "Synthetic Suspended",
          account_state: accountState,
        },
      ]);
    },
    staffProfilesOf: async () => rows([]),
    attorneyProfilesOf: async () =>
      rows(
        attorney
          ? [{ id: ATTORNEY_ID, user_id: USER_ID, profile_state: profileState }]
          : [],
      ),
    clientProfilesOf: async () => rows([]),
  };
  return {
    calls,
    sources: {
      standing: {
        session: { currentSubject: async () => subject },
        reads: async () => reads,
      },
      reads: async () => ({
        center: async () => {
          calls.push("center");
          return rows([CENTER_ROW]);
        },
        unreadCount: async () => {
          calls.push("unreadCount");
          return rows([{ unread_count: 0 }]);
        },
      }),
    },
  };
}

test("R3. a suspended attorney reads their own notification center, read only; every other standing is refused before the center is read", async () => {
  const suspended = suspendedWorld();
  const view = await resolveSuspendedAttorneyNotifications(suspended.sources);
  assert.equal(view.status, "ready");
  assert.deepEqual(
    view.entries.map((entry) => [entry.type, entry.linkPath]),
    [["application_status_changed", "/attorney/application"]],
  );
  assert.deepEqual(suspended.calls.slice(-1), ["center"]);
  for (const [options, status] of [
    [{ profileState: "removed" }, "denied"],
    [{ profileState: "approved" }, "denied"],
    [{ profileState: "applicant" }, "denied"],
    [{ profileState: "under_review" }, "denied"],
    [{ attorney: false }, "denied"],
    [{ accountState: "suspended" }, "denied"],
    [{ accountState: "closed" }, "denied"],
    [{ subject: null }, "sign-in-required"],
  ]) {
    const w = suspendedWorld(options);
    const answer = await resolveSuspendedAttorneyNotifications(w.sources);
    assert.equal(answer.status, status, JSON.stringify(options));
    assert.ok(!w.calls.includes("center"), JSON.stringify(options));
  }
  // Unreadable standing: unavailable, nothing read.
  const broken = suspendedWorld();
  const answer = await resolveSuspendedAttorneyNotifications({
    ...broken.sources,
    standing: { ...broken.sources.standing, reads: async () => null },
  });
  assert.equal(answer.status, "unavailable");
  assert.ok(!broken.calls.includes("center"));
});

test("R3. the center page keeps the step-up gate first, tries the suspended read only after the workspace refuses, and shows it without acknowledgement, marking read or workspace navigation, linking only to the application status page", () => {
  const page = codeOf(read("app/attorney/notifications/page.tsx"));
  const gate = page.indexOf(
    'await requireSteppedUp("attorney", "/attorney/notifications");',
  );
  const workspace = page.indexOf(
    "await resolveAttorneyNotifications(ATTORNEY_CENTER_SOURCES)",
  );
  const denied = page.indexOf('if (view.status === "denied") {');
  const suspended = page.indexOf(
    "await resolveSuspendedAttorneyNotifications(\n      SUSPENDED_ATTORNEY_CENTER_SOURCES,\n    )",
  );
  assert.ok(gate > -1 && gate < workspace, "gate first");
  assert.ok(workspace < denied && denied < suspended, "suspended read after");
  const block = page.slice(
    suspended,
    page.indexOf("return (", suspended + 1) + 900,
  );
  assert.match(block, /<GateFrame title=\{CENTER_TITLE\}>/);
  assert.match(block, /<CenterRows entries=\{own\.entries\} readOnly \/>/);
  assert.match(block, /href=\{SUSPENDED_LINK\}/);
  assert.doesNotMatch(
    block,
    /MarkShownRead|AcknowledgeForm|AttorneyWorkspace|TalkNowReadiness/,
  );
  assert.match(page, /const SUSPENDED_LINK = "\/attorney\/application";/);
  // Read only rows: no acknowledgement and no other link.
  assert.match(
    page,
    /\{entry\.linkPath === null \|\|\n\s*\(readOnly && entry\.linkPath !== SUSPENDED_LINK\) \? null : \(/,
  );
  assert.match(
    page,
    /\{!readOnly &&\n\s*entry\.acknowledgementRequired &&\n\s*entry\.state !== "acknowledged" \? \(\n\s*<AcknowledgeForm/,
  );
  // The suspended sources carry the center read and the account standing
  // only: no write port.
  const adapter = codeOf(
    read("src/infrastructure/communications/communication-adapter.ts"),
  );
  assert.match(
    adapter,
    /export const SUSPENDED_ATTORNEY_CENTER_SOURCES: SuspendedAttorneyCenterSources =\n\s*Object\.freeze\(\{\n\s*reads: CENTER_SHARED\.reads,\n\s*standing: ACCOUNT_STANDING_SOURCES,\n\s*\}\);/,
  );
  // The mark-read and acknowledge actions still admit the workspace only.
  const center = codeOf(read("src/application/notification-center.ts"));
  assert.equal(center.match(/admittedSuspendedAttorney\(/g).length, 2);
  assert.match(
    center,
    /return centerView\(\(\) => admittedSuspendedAttorney\(sources\), sources\.reads\);/,
  );
});

// ---------------------------------------------------------------------------
// R4: approved attorneys still saw "Review staff asked for more information"
// ---------------------------------------------------------------------------

test("R4. the staff requests for more information are shown only while the profile is in the applicant stage (the information requested state), never once resubmitted, approved or decided", async () => {
  const ask = (world, attorneyId, at, message) =>
    world.audit_events.push({
      id: world.nextId(),
      resource_type: "attorney_profile",
      resource_id: attorneyId,
      action_code: "attorney_information_requested",
      occurred_at: at,
      after_snapshot: { message_to_applicant: message },
    });
  for (const [stage, shown] of [
    ["applicant", true],
    ["under_review", false],
    ["approved", false],
  ]) {
    const world = createWorld();
    addJurisdiction(world, 1, "SYN_A");
    addPracticeArea(world, 1);
    const me = addAttorney(world, 10, stage);
    ask(
      world,
      me.attorneyId,
      "2026-11-20T10:00:00.000000+00:00",
      "Older synthetic question.",
    );
    ask(
      world,
      me.attorneyId,
      "2026-11-25T10:00:00.000000+00:00",
      "Newer synthetic question.",
    );
    const view = await resolveProfessionalSetup(
      attorneySources(world, me.authId),
    );
    assert.equal(view.status, "ready", stage);
    assert.deepEqual(
      view.informationRequests.map((r) => r.message),
      shown ? ["Newer synthetic question.", "Older synthetic question."] : [],
      stage,
    );
  }
  // A malformed request row still makes the whole view unavailable, in
  // every stage (the read stays strict).
  for (const stage of ["applicant", "approved"]) {
    const world = createWorld();
    addJurisdiction(world, 1, "SYN_A");
    addPracticeArea(world, 1);
    const me = addAttorney(world, 10, stage);
    world.audit_events.push({
      id: "not-a-uuid",
      resource_type: "attorney_profile",
      resource_id: me.attorneyId,
      action_code: "attorney_information_requested",
      occurred_at: "2026-11-25T10:00:00.000000+00:00",
      after_snapshot: { message_to_applicant: "Synthetic." },
    });
    assert.equal(
      (await resolveProfessionalSetup(attorneySources(world, me.authId)))
        .status,
      "unavailable",
      stage,
    );
  }
});

// ---------------------------------------------------------------------------
// R10: no confirmation after submitting or resubmitting a practice-area
// request
// ---------------------------------------------------------------------------

test("R10. an applied practice-area submission or resubmission is announced to the request page's notice when the answer arrives; a refused one is not", async () => {
  const source = read("src/presentation/submitted-notice.tsx");
  assert.match(source, /^"use client";\n/);
  assert.doesNotMatch(
    codeOf(source),
    /\bstyle=|dangerouslySetInnerHTML|localStorage|sessionStorage|fetch\(/,
  );
  const events = [];
  globalThis.window = {
    dispatchEvent: (event) => {
      events.push([event.type, event.detail]);
      return true;
    },
  };
  try {
    const { announcingSubmission } = await loadPresentation(
      "src/presentation/submitted-notice.tsx",
    );
    const applied = { status: "outcome", outcome: "applied" };
    const refused = { status: "outcome", outcome: "incomplete" };
    for (const submission of ["submitted", "resubmitted"]) {
      const wrapped = announcingSubmission(
        async (_previous, form) => (form === "ok" ? applied : refused),
        (state) => state.status === "outcome" && state.outcome === "applied",
        submission,
      );
      assert.equal(await wrapped({ status: "idle" }, "ok"), applied);
      assert.equal(await wrapped({ status: "idle" }, "no"), refused);
    }
    assert.deepEqual(events, [
      ["rosuno:practice-area-submitted", "submitted"],
      ["rosuno:practice-area-submitted", "resubmitted"],
    ]);
  } finally {
    delete globalThis.window;
  }
  // The notice names only the two fixed submissions.
  assert.match(source, /title: "Submitted for review"/);
  assert.match(source, /title: "Resubmitted"/);
  assert.match(
    codeOf(source),
    /event instanceof CustomEvent && event\.detail === "resubmitted"\n\s*\? "resubmitted"\n\s*: "submitted"/,
  );
  // The attorney's submit form announces an applied submission, and the
  // request page shows the notice above the status.
  const forms = codeOf(read("app/attorney/practice-areas/forms.tsx"));
  assert.match(
    forms,
    /const applied = \(state: PracticeAreaActionState\) =>\n\s*state\.status === "outcome" && state\.outcome === "applied";/,
  );
  assert.match(
    forms,
    /const announcedSubmit = announcingSubmission\(\n\s*submitRequest,\n\s*applied,\n\s*"submitted",\n\s*\);/,
  );
  assert.match(
    forms,
    /const announcedResubmit = announcingSubmission\(\n\s*submitRequest,\n\s*applied,\n\s*"resubmitted",\n\s*\);/,
  );
  assert.match(
    forms,
    /useForm\(\n\s*resubmit \? announcedResubmit : announcedSubmit,\n\s*\)/,
  );
  assert.doesNotMatch(forms, /useForm\(submitRequest\)/);
  const page = codeOf(
    read("app/attorney/practice-areas/requests/[request]/page.tsx"),
  );
  assert.ok(
    page.indexOf("<SubmittedNotice />") > -1 &&
      page.indexOf("<SubmittedNotice />") <
        page.indexOf('<Card id="practice-area-request-status-title"'),
  );
});

// ---------------------------------------------------------------------------
// R11: /client/intakes/<unknown> answered 200
// ---------------------------------------------------------------------------

test("R11. an Intake that is not the caller's, or a malformed id, is a real 404 (notFound) right after the read, as on the other client record pages", () => {
  const page = codeOf(read("app/client/intakes/[intake]/page.tsx"));
  assert.match(page, /^import \{ notFound \} from "next\/navigation";$/m);
  assert.match(
    page,
    /const view = await resolveIntake\(\n\s*CLIENT_INTAKE_SOURCES,\n\s*intake,\n\s*questions === "current",\n\s*\);\n\s*if \(view\.status === "not-found"\) \{\n\s*notFound\(\);\n\s*\}\n\s*if \(view\.status === "ready"\) \{/,
  );
  assert.equal(page.match(/notFound\(\)/g).length, 1);
  assert.doesNotMatch(page, /Legal matter not found/);
  for (const file of [
    "app/client/requests/[request]/page.tsx",
    "app/client/consultations/[consultation]/page.tsx",
    "app/client/payments/[payment]/page.tsx",
  ]) {
    assert.match(
      codeOf(read(file)),
      /if \(view\.status === "not-found"\) \{\n\s*notFound\(\);\n\s*\}/,
      file,
    );
  }
});

// ---------------------------------------------------------------------------
// R9: raw ISO times on the staff verification record
// ---------------------------------------------------------------------------

// DEV-001 release 4 (pass 15a): the owner asked for every staff time in the
// viewer's own zone; the exact UTC instant the record keeps is kept, but
// only under the record's collapsed "Technical details". R9 now pins that:
// each instant on the record is drawn through LocalTime (the viewer's zone,
// UTC labelled until the browser knows it), and the only other use of an
// instant is a React key, the Technical details' exact value or the instant
// the "Time waiting" text is measured to.
test("R9. the staff verification record shows every time in the viewer's zone (the assessment's as-of, the recorded determinations, the history and the evidence), keeps the exact UTC instant only under Technical details, and renders no raw instant elsewhere", async () => {
  const { instantShown } =
    await import("../src/application/staff-verification.ts");
  assert.equal(
    instantShown("2026-11-30T04:07:12.286912+00:00"),
    "2026-11-30 04:07 UTC",
  );
  const page = codeOf(read("app/staff/verification/record.tsx"));
  assert.match(page, /<LocalTime at=\{entry\.assessment\.asOf\} \/>/);
  assert.match(page, /<LocalTime at=\{evaluation\.evaluatedAt\} \/>/);
  assert.match(
    page,
    /at: <LocalTime at=\{entry\.occurredAt\} style="day-time" \/>,/,
  );
  assert.match(
    page,
    /<LocalTime\n\s+at=\{evidence\.retrievedAt\}\n\s+style="day-time"\n\s+\/>/,
  );
  assert.match(page, /`retrieved \$\{evidence\.retrievedAt\}\$\{/);
  assert.match(page, /<TechnicalDetails\n/);
  for (const field of [
    "asOf",
    "evaluatedAt",
    "occurredAt",
    "retrievedAt",
    "recordedAt",
    "createdAt",
    "decidedAt",
  ]) {
    for (const match of page.matchAll(
      new RegExp(`[.\\w]*\\.${field}\\b`, "g"),
    )) {
      const before = page.slice(Math.max(0, match.index - 32), match.index);
      assert.ok(
        /at=\{$/.test(before) ||
          /at=\{\s*$/.test(before) ||
          /key: `\$\{$/.test(before) ||
          /retrieved \$\{$/.test(before) ||
          // The instant "Time waiting" is measured to (computed, not shown).
          /waitingText\(submittedAt, $/.test(before),
        `${field}: ${page.slice(match.index - 30, match.index + 30)}`,
      );
    }
  }
});

// ---------------------------------------------------------------------------
// R5, R6, R7: overflow at 390 px
// ---------------------------------------------------------------------------

// The body of the one @media block with this condition that holds the
// selector, or null.
function mediaBlockWith(css, condition, selector) {
  const head = `@media ${condition} {`;
  let from = 0;
  for (;;) {
    const at = css.indexOf(head, from);
    if (at === -1) {
      return null;
    }
    let depth = 0;
    for (let i = at + head.length - 1; i < css.length; i += 1) {
      if (css[i] === "{") depth += 1;
      if (css[i] === "}") depth -= 1;
      if (depth === 0) {
        const body = css.slice(at + head.length, i);
        if (body.includes(selector)) {
          return body;
        }
        from = i;
        break;
      }
    }
  }
}

test("R5, R6, R7. phone widths: the explorer's button wraps a long area name, an open filter menu spans the filter bar, the 'no one available' panel stacks, and the staff ribbon's hidden table is clipped by a hidden block", () => {
  const css = read("app/styles/product.css");
  // R5: up to 980 px the button wraps and its row wraps.
  const explorer = mediaBlockWith(
    css,
    "(max-width: 980px)",
    ".rz #legal-issues .row.l-g16 > .btn",
  );
  assert.ok(explorer !== null);
  assert.match(
    explorer,
    /\.rz #legal-issues \.row\.l-g16 \{\n\s*flex-wrap: wrap;\n\s*min-width: 0;\n\s*\}/,
  );
  assert.match(
    explorer,
    /\.rz #legal-issues \.row\.l-g16 > \.btn \{[^}]*max-width: 100%;[^}]*white-space: normal;[^}]*\}/,
  );
  // The markup the rule targets. DEV-001 release 6 (pass 17a) re-pin: the
  // first-party link (it renders the same anchor).
  assert.match(
    codeOf(read("src/presentation/home-issues.tsx")),
    /<div className="row l-g16">\n\s*<AppLink className="btn btn-ink" href=\{current\.directoryHref\}>/,
  );
  // R6: on a phone the menus are positioned by the bar and span it.
  const phone = mediaBlockWith(
    css,
    "(max-width: 700px)",
    ".rz .rz-fbar .fmenu",
  );
  assert.ok(phone !== null);
  assert.match(
    phone,
    /\.rz \.rz-fbar \.rz-fmenu-wrap,\n\s*\.rz \.rz-fbar \.rz-fmenu \{\n\s*position: static;\n\s*\}/,
  );
  assert.match(
    phone,
    /\.rz \.rz-fbar \.fmenu \{\n\s*top: auto;\n\s*left: 10px;\n\s*right: 10px;\n\s*min-width: 0;/,
  );
  assert.match(
    phone,
    /\.rz \.panel\.l-mt18-p36-40-g40-jcspace-between \{\n\s*flex-direction: column;/,
  );
  assert.match(
    phone,
    /\.rz \.panel\.l-mt18-p36-40-g40-jcspace-between > \.row \{\n\s*flex-wrap: wrap;/,
  );
  // The bar is the menus' positioned ancestor.
  assert.match(
    codeOf(read("src/presentation/directory-filters.tsx")),
    /<div className="fbar l-mt24-posrelative-z20 rz-fbar">/,
  );
  assert.match(
    read("app/styles/layout.css"),
    /\.rz \.l-mt24-posrelative-z20,\n\.rzw \.l-mt24-posrelative-z20 \{\n {2}margin-top: 24px !important;\n {2}position: relative !important;/,
  );
  // R7: the visually hidden table is inside a visually hidden block.
  const ribbon = codeOf(read("src/presentation/staff-schedule-ribbon.tsx"));
  assert.match(ribbon, /<div className="st-sr">\n\s*<table>\n\s*<caption>/);
  assert.doesNotMatch(ribbon, /<table className=/);
  assert.match(
    read("app/styles/staff.css"),
    /\.W\.st \.st-sr \{\n {2}position: absolute !important;\n {2}width: 1px;\n {2}height: 1px;\n {2}padding: 0;\n {2}margin: -1px;\n {2}overflow: hidden;/,
  );
});

// ---------------------------------------------------------------------------
// R8: week-grid hour lines drifted from the labels; the grid opened at 00:00
// ---------------------------------------------------------------------------

test("R8. the hour lines, the hour labels and the entries share one 56 px-per-hour scale at every window height, and the grid opens one hour before the week's first entry (08:00 without one), in the schedule's zone", () => {
  const css = read("app/styles/product-attorney.css");
  // One scale: lines every 56 px, a quarter row 14 px, the day 24 x 56 px.
  assert.match(
    css,
    /\.aw \.aw-grid \.w-cgi \{\n\s*background: repeating-linear-gradient\(\n\s*to bottom,\n\s*var\(--line\) 0 1px,\n\s*transparent 1px 56px\n\s*\);\n\}/,
  );
  assert.match(css, /\.aw \.aw-cgi24 \{\n\s*height: 1344px;\n\}/);
  for (let row = 0; row < 96; row += 1) {
    assert.match(
      css,
      new RegExp(
        `\\.aw \\.aw-grid \\.q-t${row} \\{\\n\\s*top: ${row * 14}px;\\n\\}`,
      ),
      String(row),
    );
  }
  // The rule that scales lines with the window height (attorney.css) is
  // overridden for this grid by a more specific selector.
  assert.match(
    read("app/styles/attorney.css"),
    /\.W \.w-cgi \{\n\s*background: repeating-linear-gradient\(\n\s*to bottom,\n\s*var\(--line\) 0 1px,\n\s*transparent 1px calc\(56px \* var\(--hk\)\)/,
  );
  // Every hour label sits on its line (row = hour x 4).
  const page = codeOf(read("app/attorney/schedule/week/page.tsx"));
  assert.match(page, /<span className=\{`q-t\$\{hour \* 4\}`\} key=\{hour\}>/);
  assert.deepEqual(GRID_HOURS.slice(0, 2), [1, 2]);
  // The opening row: the CSS initial scroll target, no script or style.
  assert.match(
    css,
    /\.aw \.aw-grid \.aw-wkstart \{[^}]*position: absolute;[^}]*scroll-initial-target: nearest;[^}]*\}/,
  );
  // DEV-001 release 4 (pass 14b) re-pin: the Day view's one column and the
  // Week view's seven share the grid; the opening marker sits 16 px above its
  // row so the hour label there shows whole (the clipped first label).
  assert.match(
    page,
    /\? "w-cgi aw-cg1 aw-cgi24"\n\s*: "w-cgi aw-cg7 aw-cgi24"\n\s*\}\n\s*>\n\s*\{\}\n\s*<span\n\s*className=\{`aw-wkstart q-t\$\{initialRowOf\(grid\)\}`\}\n\s*aria-hidden="true"\n\s*><\/span>/,
  );
  assert.match(
    css,
    /\.aw \.aw-grid \.aw-wkstart \{\n\s*margin-top: -16px;\n\}/,
  );
  assert.doesNotMatch(page, /\bstyle=|scrollTo|scrollTop/);
  const dates = [
    "2026-11-30",
    "2026-12-01",
    "2026-12-02",
    "2026-12-03",
    "2026-12-04",
    "2026-12-05",
    "2026-12-06",
  ];
  assert.equal(initialRowOf(weekGridOf(dates, [])), DEFAULT_START_ROW);
  assert.equal(DEFAULT_START_ROW, 32);
  const entries = [
    {
      kind: "window",
      id: "w",
      startsAt: "2026-11-30T14:00:00Z",
      endsAt: "2026-11-30T22:00:00Z",
    },
    {
      kind: "booking",
      id: "b",
      startsAt: "2026-12-02T12:15:00Z",
      endsAt: "2026-12-02T12:45:00Z",
    },
  ];
  // UTC: the booking at 12:15 is the earliest (row 49), so 11:15 (row 45).
  assert.equal(initialRowOf(weekGridOf(dates, entries)), 45);
  // In the schedule's zone (pass 11): New York, the booking at 07:15 local
  // is the earliest (row 29), so 06:15 (row 25).
  assert.equal(
    initialRowOf(weekGridOf(dates, entries, "America/New_York")),
    25,
  );
  // An entry from midnight opens at the top.
  assert.equal(
    initialRowOf(
      weekGridOf(dates, [
        {
          kind: "hold",
          id: "h",
          startsAt: "2026-12-01T00:00:00Z",
          endsAt: "2026-12-01T01:00:00Z",
        },
      ]),
    ),
    0,
  );
});

// ---------------------------------------------------------------------------
// D4 residual: the Availability card alone on its row of the Overview
// ---------------------------------------------------------------------------

test("D4 residual. with nothing waiting, the Overview's Availability (To finish) card shares the last row with the updates, as the design's layout with that card pairs them (7 and 5 columns); Up next and Coming up stack beside Performance", () => {
  const css = read("app/styles/product-attorney.css");
  const at = css.indexOf(
    ".W .w-ov:has(> .w-att .w-calm):has(> .w-todo) {\n  grid-template-areas:",
  );
  assert.ok(at > -1);
  const rule = css.slice(at, css.indexOf("}", at));
  const rows = [...rule.matchAll(/"([a-z ]+)"/g)].map((m) => m[1].split(" "));
  assert.equal(rows.length, 4);
  for (const row of rows) {
    assert.equal(row.length, 12);
  }
  const count = (row, area) => row.filter((cell) => cell === area).length;
  assert.equal(count(rows[0], "att"), 12);
  assert.deepEqual([count(rows[1], "today"), count(rows[1], "perf")], [5, 7]);
  assert.deepEqual([count(rows[2], "up"), count(rows[2], "perf")], [5, 7]);
  assert.deepEqual([count(rows[3], "rec"), count(rows[3], "todo")], [7, 5]);
  // The same pairing as the design's own layout with the card.
  assert.match(
    read("app/styles/attorney.css"),
    /\.W \.w-ov:has\(> \.w-todo\) \{\n\s*grid-template-areas:\n\s*"att att att att att att att today today today today today"\n\s*"perf perf perf perf perf perf perf up up up up up"\n\s*"rec rec rec rec rec rec rec todo todo todo todo todo";/,
  );
  // No row holds the card alone.
  for (const row of rows) {
    assert.ok(!row.every((cell) => cell === "todo"));
  }
});

// ---------------------------------------------------------------------------
// R12: the signed-out continuation dropped the record id
// ---------------------------------------------------------------------------

test("R12. a signed-out record page's sign-in link returns to the record itself, rebuilt from its checked route value and the protected-continuation allow-list; anything else falls back, never to another origin", async () => {
  const { routePathOf } =
    await import("../src/application/session-assurance.ts");
  const { protectedContinuationOf, signInPathTo } =
    await import("../src/application/sign-in-continuation.ts");
  const ID = "0202de09-47f7-420e-92a0-0e4d149c95ab";
  // The staff frame's composition.
  const staffContinuation = (route, values) =>
    protectedContinuationOf(routePathOf(route, values)) ?? "/staff";
  assert.equal(
    staffContinuation("/staff/finance/[payment]", { payment: ID }),
    `/staff/finance/${ID}`,
  );
  assert.equal(
    staffContinuation("/staff/catalog", undefined),
    "/staff/catalog",
  );
  assert.equal(
    staffContinuation("/staff/finance/[payment]", undefined),
    "/staff",
  );
  // The attorney request page's composition.
  const requestLink = (request) =>
    signInPathTo(
      protectedContinuationOf(
        routePathOf("/attorney/practice-areas/requests/[request]", {
          request,
        }),
      ) ?? "/attorney/practice-areas",
    );
  assert.equal(
    requestLink(ID),
    `/sign-in?continuation=${encodeURIComponent(`/attorney/practice-areas/requests/${ID}`)}`,
  );
  for (const hostile of [
    "../../staff",
    "..",
    "%2F%2Fevil.test",
    "a/b",
    "//evil.test",
    "https://evil.test",
    ID.toUpperCase(),
    `${ID}?x=1`,
    `${ID}#x`,
    "x".repeat(81),
    "",
    undefined,
    ["a"],
  ]) {
    assert.equal(
      requestLink(hostile),
      "/sign-in?continuation=%2Fattorney%2Fpractice-areas",
      String(hostile),
    );
    assert.equal(
      staffContinuation("/staff/finance/[payment]", { payment: hostile }),
      "/staff",
      String(hostile),
    );
  }
  // The sources.
  const frame = codeOf(read("app/staff/frame.tsx"));
  assert.match(
    frame,
    /routeValues\?: Promise<Readonly<Record<string, string>>>,\n\): Promise<ReactNode> \{\n\s*if \(view\.status === "sign-in-required"\) \{\n\s*const continuation =\n\s*protectedContinuationOf\(routePathOf\(route, await routeValues\)\) \?\?\n\s*"\/staff";/,
  );
  assert.match(
    frame,
    /href=\{`\/sign-in\?continuation=\$\{encodeURIComponent\(continuation\)\}`\}/,
  );
  const dynamicStaff = [
    "attorneys/[attorney]",
    "audit/[event]",
    "break-glass/[grant]",
    "capabilities/[member]",
    "clients/[client]",
    "complaints/[case]",
    "consultations/[consultation]",
    "data-requests/[request]",
    "finance/[payment]",
    "jurisdictions/[jurisdiction]",
    "launch/[jurisdiction]",
    "policies/[version]",
  ];
  for (const route of dynamicStaff) {
    const code = codeOf(read(`app/staff/${route}/page.tsx`)).replace(
      /\s+/g,
      " ",
    );
    const escaped = route.replace(/[[\]]/g, "\\$&");
    assert.match(
      code,
      new RegExp(
        `return refusalPage\\( ?view, "\\/staff\\/${escaped}", "[^"]+", params,? ?\\);`,
      ),
      route,
    );
  }
  const page = codeOf(
    read("app/attorney/practice-areas/requests/[request]/page.tsx"),
  );
  assert.doesNotMatch(page, /continuation=%2Fattorney%2Fpractice-areas"/);
  assert.match(
    page.replace(/\s+/g, " "),
    /href=\{signInPathTo\( protectedContinuationOf\( routePathOf\("\/attorney\/practice-areas\/requests\/\[request\]", \{ request: requestId, \}\), \) \?\? "\/attorney\/practice-areas", \)\}/,
  );
});

// ---------------------------------------------------------------------------
// Copy and logic observations O-b, O-d, O-e, O-f
// ---------------------------------------------------------------------------

test("O-b. the empty states name the practice area as written, never lower-cased", () => {
  for (const file of [
    "app/(public)/page.tsx",
    "app/(public)/find-an-attorney/page.tsx",
  ]) {
    const code = codeOf(read(file));
    assert.match(
      code,
      /`No \$\{area\.name\} attorneys are available right now`/,
      file,
    );
    assert.doesNotMatch(code, /\.name\.toLowerCase\(\)/, file);
  }
});

test("O-d. a card in a list filtered to a legal issue names that issue when the attorney practises it, else the attorney's first; the home carousel and the directory pass the filter", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const card = await loadPresentation("src/presentation/attorney-card.tsx");
  assert.equal(
    card.cardAreaOf(["Area One", "Area Two"], "Area Two"),
    "Area Two",
  );
  assert.equal(card.cardAreaOf(["Area One", "Area Two"], null), "Area One");
  assert.equal(card.cardAreaOf(["Area One"], "Area Three"), "Area One");
  assert.equal(card.cardAreaOf([], "Area Two"), null);
  const html = (filteredArea) =>
    renderToStaticMarkup(
      createElement(card.AttorneyCard, {
        entry: {
          attorneyId: "00000000-0000-4000-8000-0000000000a1",
          displayName: "Synthetic Attorney",
          headline: null,
          yearsExperience: null,
          practiceAreas: ["Area One", "Area Two"],
          availableNow: true,
          scheduledAvailability: false,
        },
        jurisdictionName: "Synthetic State",
        profileHref: "/attorneys/x",
        talkNowHref: null,
        scheduleHref: null,
        filteredArea,
      }),
    );
  assert.match(html("Area Two"), /<p class="area">Area Two<\/p>/);
  assert.match(html(undefined), /<p class="area">Area One<\/p>/);
  for (const file of [
    "app/(public)/page.tsx",
    "app/(public)/find-an-attorney/page.tsx",
  ]) {
    assert.match(
      codeOf(read(file)),
      /<AttorneyCard[^>]*filteredArea=\{area\?\.name \?\? null\}/,
      file,
    );
  }
});

test("O-e. the Talk Now readiness never says Ready before the profile is approved: both Talk Now checks then say Not yet with the reason", () => {
  const page = codeOf(read("app/attorney/notifications/page.tsx"));
  assert.match(
    page,
    /const approved =\n\s*scheduleReady === null \? null : scheduleReady\.stage === "approved";/,
  );
  assert.match(
    page,
    /approved === true && \(scheduleReady\.instant\?\.configured \?\? false\)/,
  );
  assert.match(
    page,
    /approved === true && \(scheduleReady\.instant\?\.on \?\? false\)/,
  );
  assert.equal(
    page.match(/approved === false\n\s*\? AFTER_APPROVAL/g).length,
    2,
  );
  assert.doesNotMatch(
    page,
    /: \(scheduleReady\.instant\?\.(?:configured|on) \?\? false\)/,
  );
});

test("O-f. Request a practice area offers no pair the database would refuse: approved or suspended memberships and open area requests (draft, submitted, under review, information requested); by jurisdiction once one is chosen", () => {
  const J1 = "00000000-0000-4000-8000-0000000000b1";
  const J2 = "00000000-0000-4000-8000-0000000000b2";
  const A = (n) => `00000000-0000-4000-8000-0000000000c${n}`;
  const blocked = startBlockedPairs(
    [
      { jurisdictionId: J1, practiceAreaId: A(1), status: "authorised" },
      { jurisdictionId: J1, practiceAreaId: A(2), status: "suspended" },
      { jurisdictionId: J1, practiceAreaId: A(3), status: "refused" },
      { jurisdictionId: J1, practiceAreaId: A(4), status: "withdrawn" },
      { jurisdictionId: J1, practiceAreaId: A(5), status: "revoked" },
    ],
    [
      {
        jurisdictionId: J1,
        practiceAreaId: A(6),
        kind: "area",
        state: "submitted",
      },
      {
        jurisdictionId: J1,
        practiceAreaId: A(7),
        kind: "area",
        state: "under_review",
      },
      {
        jurisdictionId: J2,
        practiceAreaId: A(1),
        kind: "area",
        state: "information_requested",
      },
      {
        jurisdictionId: J2,
        practiceAreaId: A(8),
        kind: "area",
        state: "draft",
      },
      {
        jurisdictionId: J2,
        practiceAreaId: A(3),
        kind: "area",
        state: "denied",
      },
      {
        jurisdictionId: J2,
        practiceAreaId: A(4),
        kind: "area",
        state: "withdrawn",
      },
      {
        jurisdictionId: J2,
        practiceAreaId: A(5),
        kind: "subcategories",
        state: "submitted",
      },
      {
        jurisdictionId: J1,
        practiceAreaId: A(6),
        kind: "area",
        state: "submitted",
      },
    ],
  );
  assert.deepEqual(
    blocked
      .map((p) => `${p.jurisdictionId.slice(-2)}:${p.practiceAreaId.slice(-2)}`)
      .sort(),
    ["b1:c1", "b1:c2", "b1:c6", "b1:c7", "b2:c1", "b2:c8"],
  );
  const areas = [1, 2, 3, 6, 8].map((n) => ({
    value: A(n),
    label: `Area ${n}`,
  }));
  const one = [{ value: J1, label: "One" }];
  const both = [...one, { value: J2, label: "Two" }];
  const labels = (list) => list.map((a) => a.label);
  // One jurisdiction: only what can be started there.
  assert.deepEqual(labels(startableAreas(areas, one, blocked, "")), [
    "Area 3",
    "Area 8",
  ]);
  // Two: before choosing, an area startable in at least one of them.
  assert.deepEqual(labels(startableAreas(areas, both, blocked, "")), [
    "Area 2",
    "Area 3",
    "Area 6",
    "Area 8",
  ]);
  assert.deepEqual(labels(startableAreas(areas, both, blocked, J2)), [
    "Area 2",
    "Area 3",
    "Area 6",
  ]);
  // A value that is not one of the attorney's jurisdictions narrows nothing.
  assert.deepEqual(labels(startableAreas(areas, both, blocked, "x")), [
    "Area 2",
    "Area 3",
    "Area 6",
    "Area 8",
  ]);
  // The page hands the pairs to the form, which offers only startable areas
  // and resets the area choice when the jurisdiction changes.
  // DEV-001 release 4 (UX plan WP2): the form is now the catalog picker, one
  // tab per jurisdiction, offering in each tab only the areas startable
  // there (the same helper and pairs), searched within those only; the
  // wizard's practice areas step hands it the same pairs.
  assert.match(
    codeOf(read("app/attorney/practice-areas/page.tsx")),
    /blocked=\{view\.startBlocked\}/,
  );
  assert.match(
    codeOf(read("app/attorney/professional/page.tsx")),
    /blocked=\{areas\.startBlocked\}/,
  );
  const forms = codeOf(read("app/attorney/practice-areas/forms.tsx"));
  assert.match(
    forms,
    /const offered = startableAreas\(\n\s*practiceAreas,\n\s*jurisdictions,\n\s*blocked,\n\s*jurisdiction,\n\s*\);/,
  );
  assert.match(
    forms,
    /onClick=\{\(\) => \{\n\s*setJurisdiction\(j\.value\);\n\s*setQuery\(""\);\n\s*\}\}/,
  );
  assert.match(
    forms,
    /const shown = offered\.filter\(\(a\) => matching\(a\.label, query\)\);/,
  );
  assert.match(forms, /\{shown\.map\(\(a\) => \(/);
  assert.doesNotMatch(forms, /\{practiceAreas\.map\(\(a\) => \(/);
});
