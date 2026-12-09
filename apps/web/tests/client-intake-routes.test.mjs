// P5-001: client workspace routes, module boundaries, configurability and
// suggestion wording.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import test from "node:test";

import { INTAKE_STATES } from "../src/application/client-intake.ts";
import {
  jurisdictionSuggestion,
  outcomeMessage,
  SUGGESTION_NOTE,
} from "../src/presentation/client-intake-labels.ts";
import { withoutLoadingBoundaries } from "./loading-boundaries.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (file) => readFileSync(new URL(file, appRoot), "utf8");

// DEV-001 release 6 (pass 17a): without the workspaces' loading boundaries,
// each checked against its one template (./loading-boundaries.mjs).
function filesIn(directory) {
  return withoutLoadingBoundaries(
    readdirSync(new URL(directory, appRoot), { recursive: true })
      .map((file) => `${directory}${file.replaceAll("\\", "/")}`)
      .filter((file) => statSync(new URL(file, appRoot)).isFile())
      .sort(),
  );
}

function importsOf(source) {
  return [
    ...source.matchAll(
      /^\s*import\s+(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/gm,
    ),
  ].map((match) => match[1]);
}

// Source without comments, so a rule cannot hide in or be met by prose.
function codeOf(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

const P5_MODULES = Object.freeze([
  "src/application/client-intake.ts",
  "src/application/intake-question-set.ts",
  "src/infrastructure/client/client-intake-adapter.ts",
  "src/presentation/client-intake-labels.ts",
  "app/client/actions.ts",
  "app/client/forms.tsx",
  "app/client/page.tsx",
  // DEV-001: the owner's UI/UX design lists the Intakes on the Legal matters
  // page, which is held to every rule of the workspace page it took them from.
  "app/client/intakes/page.tsx",
  "app/client/intakes/[intake]/forms.tsx",
  "app/client/intakes/[intake]/page.tsx",
]);

test("1. the client routes are exactly the workspace, the Intake page, their forms and the server actions", () => {
  // MVP-001 S6: plus exactly the request review page, the request page,
  // their two forms and the request actions (MBS section 11), each server or
  // client module as declared. MVP-001 S7: plus exactly the payment receipt
  // page, a server page. MVP-001 S9: plus exactly the consultation page (a
  // server page), its form (a client module) and the consultation action (a
  // server action module). MVP-001 S10: plus exactly the notification center
  // page (a server page), its acknowledgement form (a client module) and its
  // action (a server action module). MVP-001 S11: plus exactly the
  // consultation list (a server page), the reviews page and the reported
  // problems page (server pages), each with its form (a client module) and
  // its action (a server action module). MVP-001 S11 pass 2B: plus exactly
  // the message inbox, the payment history, the privacy and data page and
  // the profile and settings page, four read-only server pages (no form and
  // no action). MVP-001 S11 PS-A6: plus exactly the privacy and data page's
  // data request form (a client module) and action (a server action module).
  // DEV-001: the owner's UI/UX design adds exactly the Legal matters page, a
  // server page that lists the Intakes (no form or action of its own: it
  // renders the existing start form), and the Account security page, a
  // read-only server page (no form and no action). DEV-001 registration and
  // routing: plus exactly the client area's layout, a server layout that
  // draws the signed-in account strip above each page and decides nothing.
  // DEV-001 pass 9 (PASS3 REC-5): plus exactly the documents page, a
  // read-only server page (no form and no action).
  assert.deepEqual(filesIn("app/client/"), [
    "app/client/actions.ts",
    "app/client/complaints/actions.ts",
    "app/client/complaints/forms.tsx",
    "app/client/complaints/page.tsx",
    "app/client/consultations/[consultation]/forms.tsx",
    "app/client/consultations/[consultation]/page.tsx",
    // DEV-001 release 6 staging fixes (P3): the reschedule page (a server
    // page), its review form (a client module) and the client's own time
    // change starts (a GET route handler).
    "app/client/consultations/[consultation]/reschedule/forms.tsx",
    "app/client/consultations/[consultation]/reschedule/page.tsx",
    "app/client/consultations/[consultation]/reschedule/starts/route.ts",
    "app/client/consultations/actions.ts",
    "app/client/consultations/page.tsx",
    "app/client/documents/page.tsx",
    "app/client/forms.tsx",
    "app/client/intakes/[intake]/forms.tsx",
    "app/client/intakes/[intake]/page.tsx",
    "app/client/intakes/page.tsx",
    "app/client/layout.tsx",
    "app/client/messages/page.tsx",
    "app/client/notifications/actions.ts",
    "app/client/notifications/forms.tsx",
    "app/client/notifications/page.tsx",
    "app/client/page.tsx",
    "app/client/payments/[payment]/page.tsx",
    // DEV-001 (saved payment methods): the cards the client keeps with the provider.
    "app/client/payments/methods/actions.ts",
    "app/client/payments/methods/forms.tsx",
    "app/client/payments/methods/page.tsx",
    "app/client/payments/page.tsx",
    "app/client/privacy/actions.ts",
    "app/client/privacy/forms.tsx",
    "app/client/privacy/page.tsx",
    "app/client/requests/[request]/forms.tsx",
    "app/client/requests/[request]/page.tsx",
    "app/client/requests/actions.ts",
    "app/client/requests/new/forms.tsx",
    // DEV-001 (booking materials): the review's documents.
    "app/client/requests/new/materials-actions.ts",
    "app/client/requests/new/materials-forms.tsx",
    "app/client/requests/new/page.tsx",
    "app/client/requests/new/saved-methods-note.tsx",
    "app/client/reviews/actions.ts",
    "app/client/reviews/forms.tsx",
    "app/client/reviews/page.tsx",
    // DEV-001 (Saved attorneys): the client's saved list, its bookmark
    // action and control.
    "app/client/saved/actions.ts",
    "app/client/saved/page.tsx",
    "app/client/saved/save-button.tsx",
    // DEV-001 release 6 staging fixes (P4): the client's own time zone
    // actions (a server action module) and chooser (a client module).
    "app/client/settings/actions.ts",
    "app/client/settings/forms.tsx",
    "app/client/settings/page.tsx",
    // DEV-001 pass 10: Account security's "Send reset link" form.
    "app/client/settings/security/forms.tsx",
    "app/client/settings/security/page.tsx",
  ]);
  assert.match(read("app/client/actions.ts"), /^"use server";\n/);
  for (const file of [
    "app/client/complaints/actions.ts",
    "app/client/reviews/actions.ts",
    // MVP-001 S11 PS-A6.
    "app/client/privacy/actions.ts",
  ]) {
    assert.match(read(file), /^"use server";\n/, file);
  }
  assert.match(read("app/client/requests/actions.ts"), /^"use server";\n/);
  assert.match(read("app/client/consultations/actions.ts"), /^"use server";\n/);
  assert.match(read("app/client/notifications/actions.ts"), /^"use server";\n/);
  // DEV-001 release 6 staging fixes (P4).
  assert.match(read("app/client/settings/actions.ts"), /^"use server";\n/);
  for (const file of [
    "app/client/consultations/[consultation]/forms.tsx",
    // DEV-001 release 6 staging fixes (P3).
    "app/client/consultations/[consultation]/reschedule/forms.tsx",
    "app/client/notifications/forms.tsx",
    "app/client/forms.tsx",
    "app/client/intakes/[intake]/forms.tsx",
    "app/client/requests/[request]/forms.tsx",
    "app/client/requests/new/forms.tsx",
    "app/client/complaints/forms.tsx",
    "app/client/reviews/forms.tsx",
    // DEV-001 (Saved attorneys): the bookmark control.
    "app/client/saved/save-button.tsx",
    // DEV-001 (saved payment methods): the add and remove forms.
    "app/client/payments/methods/forms.tsx",
    // MVP-001 S11 PS-A6.
    "app/client/privacy/forms.tsx",
    // DEV-001 pass 10.
    "app/client/settings/security/forms.tsx",
    // DEV-001 release 6 staging fixes (P4).
    "app/client/settings/forms.tsx",
  ]) {
    assert.match(read(file), /^"use client";\n/, file);
  }
  for (const file of [
    "app/client/requests/[request]/page.tsx",
    "app/client/requests/new/page.tsx",
    "app/client/payments/[payment]/page.tsx",
    "app/client/consultations/[consultation]/page.tsx",
    "app/client/notifications/page.tsx",
    "app/client/consultations/page.tsx",
    "app/client/complaints/page.tsx",
    "app/client/reviews/page.tsx",
    "app/client/saved/page.tsx",
    "app/client/messages/page.tsx",
    "app/client/payments/page.tsx",
    "app/client/payments/methods/page.tsx",
    "app/client/privacy/page.tsx",
    "app/client/settings/page.tsx",
    // DEV-001.
    "app/client/intakes/page.tsx",
    "app/client/settings/security/page.tsx",
    // DEV-001 pass 9.
    "app/client/documents/page.tsx",
    // DEV-001 release 6 staging fixes (P3).
    "app/client/consultations/[consultation]/reschedule/page.tsx",
    "app/client/consultations/[consultation]/reschedule/starts/route.ts",
  ]) {
    assert.doesNotMatch(read(file), /["']use (?:client|server)["']/, file);
  }
});

test("2. pages decide access on the server for every request through the client intake use cases and the production sources", () => {
  // DEV-001: the owner's UI/UX design lists the Intakes, their paging and the
  // start form on the Legal matters page, which keeps every pin the
  // workspace page had.
  const workspace = codeOf(read("app/client/intakes/page.tsx"));
  assert.match(workspace, /await connection\(\);/);
  // MVP-001 D-3: the workspace shows one page of the client's own Intakes.
  // The only request value it reads is the page query value, which it hands
  // to the use case unread; the use case checks it on the server.
  assert.match(workspace, /const \{ page \} = await searchParams;/);
  assert.match(
    workspace,
    /await resolveClientWorkspace\(CLIENT_INTAKE_SOURCES, page\);/,
  );
  // DEV-001 (journey fixes): and an attorney selection to return to once a
  // new legal matter is submitted, handed whole to the continuation check,
  // which rebuilds it from checked values.
  assert.ok(
    workspace.includes(
      "const continuation = intakeContinuationOf(await searchParams);",
    ),
  );
  // DEV-001 release 6 (pass 17b2) re-pin: and the booking panel's exact
  // choice carried with that selection, handed whole to its own check.
  assert.ok(
    workspace.includes(
      "const choice = intakeChoiceOf(await searchParams) ?? NO_BOOKING_CHOICE;",
    ),
  );
  assert.equal(workspace.match(/\bsearchParams\b/g).length, 5);
  assert.doesNotMatch(workspace, /\bheaders\s*\(|\bcookies\s*\(|\bparams\b/);
  assert.ok(
    workspace.indexOf("await connection();") <
      workspace.indexOf("await resolveClientWorkspace("),
  );
  // DEV-001: the overview reads no request value at all, and decides access
  // for every request through the client's own Consultation list (the S11
  // use case, which re-verifies the client through the client intake
  // sources before anything is read) and its production sources.
  const overview = codeOf(read("app/client/page.tsx"));
  assert.match(overview, /await connection\(\);/);
  assert.match(
    overview,
    /const view = await resolveClientConsultations\(CLIENT_OUTCOME_SOURCES\);/,
  );
  assert.ok(
    overview.indexOf("await connection();") <
      overview.indexOf("await resolveClientConsultations("),
  );
  assert.doesNotMatch(
    overview,
    /\bsearchParams\b|\bheaders\s*\(|\bcookies\s*\(|\bparams\b/,
  );
  // DEV-001: the owner's UI/UX design's "Awaiting attorney response" adds
  // exactly one read, after the Consultation list: the first page of the
  // client's own open Requests, through the participant workspace sources
  // (whose use case re-verifies the client through the same client intake
  // sources before anything is read). Its query values are fixed: the page
  // still reads no request value.
  assert.match(
    overview,
    /const requests = await resolveClientRequests\(\s*CLIENT_WORKSPACE_SOURCES,\s*"open",\s*"1",\s*\);/,
  );
  assert.equal(overview.match(/resolveClientRequests\(/g).length, 1);
  assert.ok(
    overview.indexOf("await resolveClientConsultations(") <
      overview.indexOf("await resolveClientRequests("),
  );
  const intake = codeOf(read("app/client/intakes/[intake]/page.tsx"));
  assert.match(intake, /await connection\(\);/);
  assert.match(
    intake,
    /await resolveIntake\(\s*CLIENT_INTAKE_SOURCES,\s*intake,\s*questions === "current",\s*\);/,
  );
  const actions = codeOf(read("app/client/actions.ts"));
  for (const call of [
    "startIntake(CLIENT_INTAKE_SOURCES)",
    "saveIntakeRevision(CLIENT_INTAKE_SOURCES, formData)",
    "submitIntake(CLIENT_INTAKE_SOURCES, formData)",
    "closeIntake(CLIENT_INTAKE_SOURCES, formData)",
    // MVP-001 S3: the voice memo upload and playback use cases, with their
    // own production sources.
    "uploadVoiceMemo(VOICE_MEMO_SOURCES, formData)",
    "voiceMemoPlayback(VOICE_MEMO_SOURCES, formData)",
    // MVP-001 S3 part 2: the suggestion request with its own production
    // sources, and the decision and change use cases with the client
    // intake sources.
    "requestIntakeSuggestions( INTAKE_SUGGESTION_SOURCES, formData, )",
    "decideSuggestion(CLIENT_INTAKE_SOURCES, formData)",
    "requestIntakeChange(CLIENT_INTAKE_SOURCES, formData)",
  ]) {
    assert.ok(actions.replace(/\s+/g, " ").includes(call), call);
  }
  // MVP-001 S3: the Intake page decides the voice memo section on the server
  // for the same route segment, after the Intake itself is ready, and only
  // the use case reads it.
  assert.match(
    intake,
    /const memo = await resolveVoiceMemo\(VOICE_MEMO_SOURCES, intake\);/,
  );
  assert.equal(intake.match(/resolveVoiceMemo\(/g).length, 1);
  assert.ok(
    intake.indexOf('if (view.status === "ready") {') <
      intake.indexOf("await resolveVoiceMemo("),
  );
  // MVP-001 S3 part 2: exactly three more actions (the suggestion request,
  // the suggestion decision, and the post-submission change request).
  assert.equal(actions.match(/export async function \w+\(/g).length, 9);
  assert.equal(actions.match(/INTAKE_SUGGESTION_SOURCES/g).length, 2);
});

test("3. no client intake module reaches a privileged credential, client or provisioning module", () => {
  for (const file of P5_MODULES) {
    const code = codeOf(read(file));
    for (const specifier of importsOf(code)) {
      assert.doesNotMatch(
        specifier,
        /registration-provisioning|attorney-application-provisioning|supabase-js$/,
        `${file}: ${specifier}`,
      );
    }
    assert.doesNotMatch(
      code,
      /createClient\b|ADMIN_KEY|service_role|SERVICE_ROLE|sb_secret/,
      file,
    );
  }
  // MVP-001 D-8 adds only the dependency-free logger and its request-scoped
  // correlation reader, which record a failed call's name, kind, error code
  // and HTTP status and nothing the call carried or answered.
  assert.deepEqual(
    importsOf(read("src/infrastructure/client/client-intake-adapter.ts")),
    [
      "../../application/client-intake.ts",
      "../../application/professional-identity.ts",
      "../identity/client-principal-source.ts",
      "../identity/server-session-source.ts",
      "../observability/log.ts",
      "../observability/request-log.ts",
      "../professional/professional-request-client.ts",
    ],
  );
});

test("4. question wording, choices, limits and launch jurisdictions are configuration, not code", () => {
  const configured = [
    "What do you need help with?",
    "Where did this happen?",
    "Is there already a court case?",
    "What kind of help are you looking for?",
    "Understand my options",
    "Help with a document",
    "Someone to represent me",
    "Tell us in your own words",
    "court_case",
    "assistance_type",
    "4000",
    "4096",
  ];
  for (const file of P5_MODULES) {
    const code = codeOf(read(file));
    for (const value of configured) {
      assert.ok(!code.includes(value), `${file} hard-codes ${value}`);
    }
    assert.doesNotMatch(code, /california|arizona/i, file);
  }
});

test("5. jurisdiction wording says attorneys may be relevant, never that a law applies, and shows unresolved answers as unresolved", () => {
  assert.equal(
    jurisdictionSuggestion({ kind: "stated", names: ["State A"] }),
    "Based on what you told us, attorneys in State A may be relevant.",
  );
  const several = jurisdictionSuggestion({
    kind: "stated",
    names: ["State A", "State B", "State C"],
  });
  assert.match(
    several,
    /attorneys in State A, State B, or State C may be relevant/,
  );
  assert.match(several, /not decided here/);
  assert.match(
    jurisdictionSuggestion({ kind: "not_sure" }),
    /not sure.*We have not guessed one/,
  );
  for (const text of [
    jurisdictionSuggestion({ kind: "stated", names: ["State A"] }),
    several,
    jurisdictionSuggestion({ kind: "not_sure" }),
    jurisdictionSuggestion({ kind: "unanswered" }),
  ]) {
    assert.doesNotMatch(text, /law (definitely )?applies|governing law/i);
  }
  assert.match(SUGGESTION_NOTE, /not a decision about which law applies/);
});

test("6. every action state has a fixed message, and every Intake state has a label", () => {
  const states = [
    "idle",
    "saved",
    "unchanged",
    "invalid",
    "conflict",
    "version-not-allowed",
    "not-editable",
    "rate-limited",
    "submitted",
    "already-submitted",
    "incomplete",
    "needs-update",
    "closed",
    "already-closed",
    "not-found",
    "outcome-unknown",
    "sign-in-required",
    "denied",
    "unavailable",
  ];
  for (const status of states) {
    const message = outcomeMessage(
      status === "invalid"
        ? { status, fieldErrors: {} }
        : status === "saved"
          ? { status, revision: 1 }
          : { status },
    );
    if (status === "idle") {
      assert.equal(message, null);
    } else {
      assert.ok(message?.title && message.body, status);
    }
  }
  const labels = read("src/presentation/client-intake-labels.ts");
  for (const state of INTAKE_STATES) {
    assert.match(labels, new RegExp(`\\b${state}: \\{ label:`), state);
  }
});
