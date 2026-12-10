// P3-003 route rendering tests (fixture-only).
//
// The professional setup page and the staff review pages are transpiled
// with the installed TypeScript compiler into a temporary directory outside
// the repository and rendered with the installed React server renderer
// against the synthetic M4 world in m4-fixtures.mjs. Only their trusted
// wiring imports, the server actions their forms post to, and the Next.js
// runtime calls they make are replaced by stand-ins. Nothing is written
// anywhere but that temporary directory, which is removed, and every value
// is synthetic test data.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import {
  addAttorney,
  addEvidence,
  addGrant,
  addJurisdiction,
  addLicense,
  addPracticeArea,
  addStaff,
  attorneySources,
  createWorld,
  staffSources,
} from "./m4-fixtures.mjs";
import {
  appLinkNavigation,
  writeAppLink,
  writeStrokeIcon,
} from "./app-link-fixture.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const real = (path) => new URL(path, appRoot).href;

function transpile(source, fileName) {
  const output = ts.transpileModule(source, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  });
  assert.deepEqual(output.diagnostics, [], fileName);
  return output.outputText;
}

// Every import of a transpiled module must have a target, and every target
// must be used, so the module's imports stay exact.
function relink(code, targets) {
  const seen = new Set();
  const linked = code.replace(
    /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
    (_m, keyword, specifier) => {
      assert.ok(Object.hasOwn(targets, specifier), specifier);
      seen.add(specifier);
      return `${keyword}"${targets[specifier]}"`;
    },
  );
  assert.deepEqual([...seen].sort(), Object.keys(targets).sort());
  return linked;
}

// DEV-001 (journey fixes): after approval the professional page also asks
// the public profile read, the offer read and the schedule read; here those
// sources answer nothing usable, so the page shows them as not checked.
const WIRING = `export const wiring = { sources: null, log: [] };
const delegate = new Proxy({}, { get: (_t, key) => wiring.sources[key] });
export const ATTORNEY_PROFESSIONAL_SOURCES = delegate;
export const STAFF_VERIFICATION_SOURCES = delegate;
export const DISCOVERY_SOURCES = Object.freeze({ reads: async () => null });
export const OFFER_SOURCES = Object.freeze({});
export const ATTORNEY_SCHEDULE_SOURCES = Object.freeze({});
export const PRACTICE_AREA_SOURCES = delegate;
export const ATTORNEY_PHOTO_SOURCES = Object.freeze({});
// DEV-001 (application identity): the applicant's identity step and the
// staff record's identity items answer nothing usable here (unavailable).
export const IDENTITY_SOURCES = Object.freeze({});
export const STAFF_IDENTITY_SOURCES = Object.freeze({});
// DEV-001 release 6 (pass 18a): never Staging or development here (no test
// configuration marker).
export const isPreProductionEnvironment = () => false;
// DEV-001 release 5 (pass 16b): the practice-area review the staff record
// decides in place (here it answers nothing usable, so each area says it
// can't be shown here and links to its own review).
export const STAFF_PRACTICE_AREA_SOURCES = Object.freeze({});
// DEV-001 pass 15c: the guided application's account standing read (here
// signed out, so no account name is offered).
export const ACCOUNT_STANDING_SOURCES = Object.freeze({
  session: { currentSubject: async () => null },
  reads: async () => null,
});
`;
const NEXT_SERVER = `import { wiring } from "./wiring.mjs";
export async function connection() { wiring.log.push("connection"); }
`;
// MVP-001 S2: the step-up gate, replaced by stand-ins that let the request
// through and refuse any principal kind but the route's own.
const gateFor = (kind) => `export async function requireSteppedUp(kind) {
  if (kind !== "${kind}") {
    throw new Error("unexpected principal kind");
  }
}
`;
const ACTIONS = `const action = async (state) => state;
export const saveDetails = action, saveLicense = action, saveInsurance = action, requestArea = action, changeAreaRequest = action, submitForReview = action;
export const recordFinding = action, recordUnavailableSource = action, recordDiscipline = action, decideArea = action, changeStage = action, recordDetermination = action;
export const recordEvidence = action, requestInformation = action;
export const openArtifact = action;
export const uploadPhoto = action, removePhoto = action, decidePhoto = action;
export const correctClaim = action;
`;

const directory = mkdtempSync(join(tmpdir(), "rosuno-p3-003-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const target = (name) => pathToFileURL(join(directory, name)).href;
const write = (name, text) => writeFileSync(join(directory, name), text);
const jsxRuntime = import.meta.resolve("react/jsx-runtime");
const react = import.meta.resolve("react");

write("wiring.mjs", WIRING);
write("identity-forms.mjs", "export const IdentityCard = () => null;\n");
write(
  "staff-identity-forms.mjs",
  "export const IdentityFileButton = () => null, IdentityReviewForm = () => null;\n",
);
write("next-server.mjs", NEXT_SERVER);
write("actions.mjs", ACTIONS);
write("attorney-gate.mjs", gateFor("attorney"));
write("staff-gate.mjs", gateFor("staff"));
// DEV-001 release 6 (pass 17a): the interface's first-party link, linked as
// written (./app-link-fixture.mjs).
const appLink = writeAppLink(directory);
// DEV-001 release 6 staging fixes (r6fix-2): the line icon, linked as
// written.
const strokeIcon = writeStrokeIcon(directory);
write(
  "design-system.mjs",
  relink(transpile(read("src/presentation/design-system.tsx"), "design.tsx"), {
    "react/jsx-runtime": jsxRuntime,
    "./app-link.tsx": appLink,
  }),
);
write(
  "sticky-disclosure.mjs",
  relink(
    transpile(
      read("src/presentation/sticky-disclosure.tsx"),
      "sticky-disclosure.tsx",
    ),
    {
      react,
      "react/jsx-runtime": jsxRuntime,
      "./design-system.tsx": target("design-system.mjs"),
    },
  ),
);
// DEV-001 (hosted E2E D7): the staff pages' "Recorded" notice.
write(
  "recorded-notice.mjs",
  relink(
    transpile(
      read("src/presentation/recorded-notice.tsx"),
      "recorded-notice.tsx",
    ),
    {
      react,
      "react/jsx-runtime": jsxRuntime,
      "./design-system.tsx": target("design-system.mjs"),
    },
  ),
);
// DEV-001 release 6 (pass 17c1): the application's compact credential
// fields (the jurisdiction picker, the type selectors, the money fields).
write(
  "credential-fields.mjs",
  relink(
    transpile(
      read("app/attorney/professional/credential-fields.tsx"),
      "credential-fields.tsx",
    ),
    {
      react,
      "react/jsx-runtime": jsxRuntime,
      "../../../src/presentation/design-system.tsx":
        target("design-system.mjs"),
    },
  ),
);
write(
  "attorney-forms.mjs",
  relink(transpile(read("app/attorney/professional/forms.tsx"), "forms.tsx"), {
    react,
    "react/jsx-runtime": jsxRuntime,
    // DEV-001 release 6 (pass 17a): "Save and continue" follows the App
    // Router (the stand-in router).
    "next/navigation": appLinkNavigation(directory),
    "../../../src/application/attorney-professional.ts": real(
      "src/application/attorney-professional.ts",
    ),
    "../../../src/presentation/design-system.tsx": target("design-system.mjs"),
    "./actions.ts": target("actions.mjs"),
    // DEV-001 release 5: the withdrawal of a flagged claim confirms in the
    // design's dialog.
    "../../../src/presentation/confirm-dialog.tsx":
      target("confirm-dialog.mjs"),
    // DEV-001 release 5 (pass 16b): the section's autosave (with the
    // unsaved-changes reading it shares). DEV-001 release 6 (pass 18a): the
    // profile editor and photo panel moved to the profile studio.
    "../../../src/presentation/section-autosave.tsx": target(
      "section-autosave.mjs",
    ),
    "../../../src/presentation/step-continue.tsx": target("step-continue.mjs"),
    "./credential-fields.tsx": target("credential-fields.mjs"),
  }),
);
// DEV-001 release 5 (pass 16b): the section's autosave, linked as written.
write(
  "section-autosave.mjs",
  relink(
    transpile(
      read("src/presentation/section-autosave.tsx"),
      "section-autosave.tsx",
    ),
    {
      react,
      "next/navigation": appLinkNavigation(directory),
      "react/jsx-runtime": jsxRuntime,
      "./app-link.tsx": appLink,
      "./design-system.tsx": target("design-system.mjs"),
      "./step-continue.tsx": target("step-continue.mjs"),
    },
  ),
);
// DEV-001 release 5 (pass 16b): the document tile, linked as written.
write(
  "document-tile.mjs",
  relink(
    transpile(read("src/presentation/document-tile.tsx"), "document-tile.tsx"),
    { "react/jsx-runtime": jsxRuntime, "./stroke-icon.tsx": strokeIcon },
  ),
);
write(
  "attorney-profile.mjs",
  relink(
    transpile(
      read("src/presentation/attorney-profile.tsx"),
      "attorney-profile.tsx",
    ),
    {
      "react/jsx-runtime": jsxRuntime,
      "./app-link.tsx": appLink,
      "./attorney-portrait.tsx": target("attorney-portrait.mjs"),
      "./completion-labels.ts": real("src/presentation/completion-labels.ts"),
      "./discovery-labels.ts": real("src/presentation/discovery-labels.ts"),
      "./local-time.tsx": target("local-time.mjs"),
      // DEV-001 release 6 staging fixes (owner direction 2026-12-07): the
      // next opening in the attorney's own scheduling zone as well.
      "./consultation-labels.ts": real(
        "src/presentation/consultation-labels.ts",
      ),
      "./dual-zone.tsx": target("dual-zone.mjs"),
      "./practice-area-labels.ts": real(
        "src/presentation/practice-area-labels.ts",
      ),
      "./profile-bio.tsx": target("profile-bio.mjs"),
      "./request-labels.ts": real("src/presentation/request-labels.ts"),
    },
  ),
);
write(
  "profile-bio.mjs",
  relink(
    transpile(read("src/presentation/profile-bio.tsx"), "profile-bio.tsx"),
    { react, "react/jsx-runtime": jsxRuntime },
  ),
);
// DEV-001 pass 5 (Feature 4): the attorney portrait, linked as written.
write(
  "attorney-portrait.mjs",
  relink(
    transpile(
      read("src/presentation/attorney-portrait.tsx"),
      "attorney-portrait.tsx",
    ),
    { "react/jsx-runtime": jsxRuntime },
  ),
);
// DEV-001 pass 11 (PASS3 A-PROF-2): the attorney's own card preview (the
// shared directory card and its viewer-zone time), linked as written.
write(
  "local-time.mjs",
  relink(transpile(read("src/presentation/local-time.tsx"), "local-time.tsx"), {
    react,
    "react/jsx-runtime": jsxRuntime,
  }),
);
// DEV-001 release 6 staging fixes (owner direction 2026-12-07): the
// dual-zone line the card and profile show the next opening with, linked as
// written.
write(
  "dual-zone.mjs",
  relink(transpile(read("src/presentation/dual-zone.tsx"), "dual-zone.tsx"), {
    react,
    "react/jsx-runtime": jsxRuntime,
    "./local-time.tsx": target("local-time.mjs"),
  }),
);
// DEV-001 release 6 (pass 17b) re-pin: the card's length choice and actions
// (the reference's radio group and its two actions), linked as written.
write(
  "attorney-card-choice.mjs",
  relink(
    transpile(
      read("src/presentation/attorney-card-choice.tsx"),
      "attorney-card-choice.tsx",
    ),
    { react, "react/jsx-runtime": jsxRuntime, "./app-link.tsx": appLink },
  ),
);
write(
  "attorney-card.mjs",
  relink(
    transpile(read("src/presentation/attorney-card.tsx"), "attorney-card.tsx"),
    {
      "react/jsx-runtime": jsxRuntime,
      "./app-link.tsx": appLink,
      "./attorney-card-choice.tsx": target("attorney-card-choice.mjs"),
      "./attorney-portrait.tsx": target("attorney-portrait.mjs"),
      "./discovery-labels.ts": real("src/presentation/discovery-labels.ts"),
      "./local-time.tsx": target("local-time.mjs"),
      // DEV-001 release 6 staging fixes (owner direction 2026-12-07): the
      // next opening in the attorney's own scheduling zone as well.
      "./consultation-labels.ts": real(
        "src/presentation/consultation-labels.ts",
      ),
      "./dual-zone.tsx": target("dual-zone.mjs"),
      // DEV-001 release 6 (pass 18g; owner decision #56) re-pin: the focus
      // line's label and note // DEV-001
      "./practice-area-labels.ts": real(
        "src/presentation/practice-area-labels.ts",
      ),
      "./request-labels.ts": real("src/presentation/request-labels.ts"),
    },
  ),
);
// DEV-001 release 4: the design's application frame, linked as written.
write(
  "applicant-frame.mjs",
  relink(
    transpile(
      read("src/presentation/applicant-frame.tsx"),
      "applicant-frame.tsx",
    ),
    { "react/jsx-runtime": jsxRuntime, "./app-link.tsx": appLink },
  ),
);
// DEV-001: the owner's UI/UX design's workspace frame, linked as written.
write(
  "attorney-workspace.mjs",
  relink(
    transpile(
      read("src/presentation/attorney-workspace.tsx"),
      "attorney-workspace.tsx",
    ),
    {
      "react/jsx-runtime": jsxRuntime,
      "./app-link.tsx": appLink,
      "./stroke-icon.tsx": strokeIcon,
    },
  ),
);
// DEV-001 release 4 (UX plan WP2): the practice areas forms and cards, with
// the actions replaced by stand-ins.
write(
  "pa-actions.mjs",
  `const action = async (state) => state;
export const startRequest = action, startRequests = action, saveRequest = action, submitRequest = action, withdrawRequest = action, setSubcategory = action, uploadDocument = action, detachDocument = action, openDocument = action;
`,
);
write(
  "submitted-notice.mjs",
  relink(
    transpile(
      read("src/presentation/submitted-notice.tsx"),
      "submitted-notice.tsx",
    ),
    {
      react,
      "react/jsx-runtime": jsxRuntime,
      "./design-system.tsx": target("design-system.mjs"),
    },
  ),
);
write(
  "pa-forms.mjs",
  relink(
    transpile(read("app/attorney/practice-areas/forms.tsx"), "forms.tsx"),
    {
      react,
      "react/jsx-runtime": jsxRuntime,
      "../../../src/application/practice-areas.ts": real(
        "src/application/practice-areas.ts",
      ),
      "../../../src/presentation/design-system.tsx":
        target("design-system.mjs"),
      "../../../src/presentation/practice-area-labels.ts": real(
        "src/presentation/practice-area-labels.ts",
      ),
      "../../../src/presentation/submitted-notice.tsx": target(
        "submitted-notice.mjs",
      ),
      // DEV-001 release 5 (pass 16b): a draft's revision autosaves.
      "../../../src/presentation/section-autosave.tsx": target(
        "section-autosave.mjs",
      ),
      "../../../src/presentation/step-continue.tsx":
        target("step-continue.mjs"),
      // DEV-001 release 6 (pass 18a): test configuration, marked.
      "../../../src/presentation/test-configuration.tsx": target(
        "test-configuration.mjs",
      ),
      // DEV-001 release 6 (pass 18e): the development test policy wording.
      "../../../src/presentation/development-test-policy.ts": real(
        "src/presentation/development-test-policy.ts",
      ),
      "./actions.ts": target("pa-actions.mjs"),
    },
  ),
);
// DEV-001 release 6 (pass 18a): the test-configuration marker, the
// practice-area selector and the profile studio, linked as written.
write(
  "test-configuration.mjs",
  relink(
    transpile(
      read("src/presentation/test-configuration.tsx"),
      "test-configuration.tsx",
    ),
    { "react/jsx-runtime": jsxRuntime },
  ),
);
write(
  "area-selector.mjs",
  relink(
    transpile(
      read("app/attorney/practice-areas/area-selector.tsx"),
      "area-selector.tsx",
    ),
    {
      react,
      "react/jsx-runtime": jsxRuntime,
      "next/navigation": appLinkNavigation(directory),
      "../../../src/application/practice-areas.ts": real(
        "src/application/practice-areas.ts",
      ),
      "../../../src/presentation/design-system.tsx":
        target("design-system.mjs"),
      "../../../src/presentation/test-configuration.tsx": target(
        "test-configuration.mjs",
      ),
      "./actions.ts": target("pa-actions.mjs"),
    },
  ),
);
write(
  "profile-studio.mjs",
  relink(
    transpile(
      read("app/attorney/professional/profile-studio.tsx"),
      "profile-studio.tsx",
    ),
    {
      react,
      "react/jsx-runtime": jsxRuntime,
      "../../../src/application/attorney-professional.ts": real(
        "src/application/attorney-professional.ts",
      ),
      "../../../src/presentation/app-link.tsx": appLink,
      "../../../src/presentation/attorney-card.tsx":
        target("attorney-card.mjs"),
      "../../../src/presentation/attorney-portrait.tsx": target(
        "attorney-portrait.mjs",
      ),
      "../../../src/presentation/attorney-profile.tsx": target(
        "attorney-profile.mjs",
      ),
      "../../../src/presentation/design-system.tsx":
        target("design-system.mjs"),
      "../../../src/presentation/section-autosave.tsx": target(
        "section-autosave.mjs",
      ),
      "../../../src/presentation/test-configuration.tsx": target(
        "test-configuration.mjs",
      ),
      "./actions.ts": target("actions.mjs"),
      // Release 6 staging fixes: the studio's tabs, a plain shared module.
      "./studio-tabs.ts": real("app/attorney/professional/studio-tabs.ts"),
    },
  ),
);
write(
  "pa-cards.mjs",
  relink(
    transpile(read("app/attorney/practice-areas/cards.tsx"), "cards.tsx"),
    {
      "react/jsx-runtime": jsxRuntime,
      // DEV-001 release 6 (pass 17a): the first-party link.
      "../../../src/presentation/app-link.tsx": appLink,
      "../../../src/presentation/applicant-frame.tsx": target(
        "applicant-frame.mjs",
      ),
      "../../../src/presentation/local-time.tsx": target("local-time.mjs"),
      "../../../src/presentation/practice-area-labels.ts": real(
        "src/presentation/practice-area-labels.ts",
      ),
      "../../../src/presentation/sticky-disclosure.tsx": target(
        "sticky-disclosure.mjs",
      ),
      "./forms.tsx": target("pa-forms.mjs"),
    },
  ),
);
write(
  "attorney-page.mjs",
  relink(transpile(read("app/attorney/professional/page.tsx"), "page.tsx"), {
    "react/jsx-runtime": jsxRuntime,
    "next/server": target("next-server.mjs"),
    "../../../src/application/attorney-professional.ts": real(
      "src/application/attorney-professional.ts",
    ),
    // DEV-001 release 5 (pass 16b): the five sections' own rules.
    "../../../src/application/application-sections.ts": real(
      "src/application/application-sections.ts",
    ),
    "../../../src/infrastructure/professional/attorney-professional-adapter.ts":
      target("wiring.mjs"),
    "../../../src/presentation/attorney-workspace.tsx": target(
      "attorney-workspace.mjs",
    ),
    // DEV-001 release 4: the guided application's frame.
    "../../../src/presentation/applicant-frame.tsx": target(
      "applicant-frame.mjs",
    ),
    "../../../src/presentation/design-system.tsx": target("design-system.mjs"),
    "../../account/gate.ts": target("attorney-gate.mjs"),
    "./forms.tsx": target("attorney-forms.mjs"),
    // DEV-001 release 6 (pass 18a): the profile studio (About you and the
    // Public profile), the practice-area selector and whether this is
    // Staging or development; the listing and "To finish" reads moved to
    // the Overview's activation panel.
    "./profile-studio.tsx": target("profile-studio.mjs"),
    // Release 6 staging fixes: the page reads the studio's tabs from the
    // plain shared module, never from the "use client" studio.
    "./studio-tabs.ts": real("app/attorney/professional/studio-tabs.ts"),
    "../practice-areas/area-selector.tsx": target("area-selector.mjs"),
    "../../../src/infrastructure/environment/environment-configuration.ts":
      target("wiring.mjs"),
    // DEV-001 (journey fixes): the public read after approval, and the
    // disclosure that stays open after a form's change.
    "../../../src/application/discovery.ts": real(
      "src/application/discovery.ts",
    ),
    "../../../src/infrastructure/discovery/discovery-adapter.ts":
      target("wiring.mjs"),
    "../../../src/presentation/sticky-disclosure.tsx": target(
      "sticky-disclosure.mjs",
    ),
    // DEV-001 pass 5: the practice-area summary and application rule (here
    // the practice-area read answers nothing usable, so the page falls back
    // to the database's own checks at submission).
    "../../../src/application/practice-areas.ts": real(
      "src/application/practice-areas.ts",
    ),
    "../../../src/infrastructure/professional/practice-area-adapter.ts":
      target("wiring.mjs"),
    // DEV-001 pass 5 (Feature 4): the profile photo card (here the photo
    // sources answer nothing usable, so the card says it could not be read).
    "../../../src/application/attorney-photo.ts": real(
      "src/application/attorney-photo.ts",
    ),
    "../../../src/infrastructure/professional/attorney-photo-adapter.ts":
      target("wiring.mjs"),
    // DEV-001 pass 11 (A-APP-5): the application history's times (here the
    // history read answers nothing usable, so the card says so).
    "../../../src/presentation/local-time.tsx": target("local-time.mjs"),
    // DEV-001 release 4 (UX plan WP2): the practice areas section's catalog
    // picker and cards, linked as written (here the practice-area read
    // answers nothing usable, so the section says so).
    "../practice-areas/cards.tsx": target("pa-cards.mjs"),
    "../practice-areas/forms.tsx": target("pa-forms.mjs"),
    // DEV-001 (application identity): the identity step, here unavailable.
    "../../../src/application/attorney-identity.ts": real(
      "src/application/attorney-identity.ts",
    ),
    "../../../src/infrastructure/professional/identity-adapter.ts":
      target("wiring.mjs"),
    "../identity/forms.tsx": target("identity-forms.mjs"),
    // DEV-001 pass 15c: the account's own name and email address (the
    // centralized account standing), linked as written.
    "../../../src/application/workspace-routing.ts": real(
      "src/application/workspace-routing.ts",
    ),
    "../../../src/infrastructure/identity/account-standing-source.ts":
      target("wiring.mjs"),
    // DEV-001 release 5 (pass 16b): the documents' tiles, the preview facts
    // (moved out of the page) and the section's autosave; the photo panel
    // is the forms module's, and the guarded Continue is gone (leaving a
    // section saves it instead).
    "../../../src/presentation/document-tile.tsx": target("document-tile.mjs"),
    "../../../src/presentation/preview-facts.ts": real(
      "src/presentation/preview-facts.ts",
    ),
    "../../../src/presentation/section-autosave.tsx": target(
      "section-autosave.mjs",
    ),
  }),
);
write(
  "step-continue.mjs",
  relink(
    transpile(read("src/presentation/step-continue.tsx"), "step-continue.tsx"),
    {
      react,
      "react/jsx-runtime": jsxRuntime,
      "./app-link.tsx": appLink,
      "./design-system.tsx": target("design-system.mjs"),
    },
  ),
);
// DEV-001: the owner's UI/UX design's staff workspace presentation, linked
// as written.
write(
  "staff-workspace.mjs",
  relink(
    transpile(
      read("src/presentation/staff-workspace.tsx"),
      "staff-workspace.tsx",
    ),
    {
      "react/jsx-runtime": jsxRuntime,
      "./app-link.tsx": appLink,
      "./stroke-icon.tsx": strokeIcon,
    },
  ),
);
// DEV-001 release 4 (pass 15a): the shared presentation the staff record
// panel uses (the confirmation dialog, the local date-and-time field, the
// record reference, the list-and-record layout and the review's labels),
// linked as written.
write(
  "confirm-dialog.mjs",
  relink(
    transpile(read("src/presentation/confirm-dialog.tsx"), "confirm.tsx"),
    // DEV-001 release 6 (pass 17a): its confirm is the shared submit button.
    { react, "react/jsx-runtime": jsxRuntime, "./app-link.tsx": appLink },
  ),
);
write(
  "local-datetime-field.mjs",
  relink(
    transpile(
      read("src/presentation/local-datetime-field.tsx"),
      "local-datetime-field.tsx",
    ),
    {
      react,
      "react/jsx-runtime": jsxRuntime,
      "./design-system.tsx": target("design-system.mjs"),
      "./local-datetime.ts": real("src/presentation/local-datetime.ts"),
      "./local-time.tsx": target("local-time.mjs"),
    },
  ),
);
write(
  "record-reference.mjs",
  relink(
    transpile(
      read("src/presentation/record-reference.tsx"),
      "record-reference.tsx",
    ),
    {
      react,
      "react/jsx-runtime": jsxRuntime,
      "./code-labels.ts": real("src/presentation/code-labels.ts"),
    },
  ),
);
write(
  "staff-record.mjs",
  relink(
    transpile(read("src/presentation/staff-record.tsx"), "staff-record.tsx"),
    {
      "react/jsx-runtime": jsxRuntime,
      "./app-link.tsx": appLink,
      "./staff-workspace.tsx": target("staff-workspace.mjs"),
      "./stroke-icon.tsx": strokeIcon,
    },
  ),
);
write(
  "staff-forms.mjs",
  relink(transpile(read("app/staff/verification/forms.tsx"), "forms.tsx"), {
    react,
    "react/jsx-runtime": jsxRuntime,
    "../../../src/application/staff-verification.ts": real(
      "src/application/staff-verification.ts",
    ),
    "../../../src/presentation/confirm-dialog.tsx":
      target("confirm-dialog.mjs"),
    "../../../src/presentation/design-system.tsx": target("design-system.mjs"),
    "../../../src/presentation/local-datetime-field.tsx": target(
      "local-datetime-field.mjs",
    ),
    "../../../src/presentation/recorded-notice.tsx": target(
      "recorded-notice.mjs",
    ),
    "../../../src/presentation/staff-review-labels.ts": real(
      "src/presentation/staff-review-labels.ts",
    ),
    "./actions.ts": target("actions.mjs"),
  }),
);
write(
  "labels.mjs",
  relink(
    transpile(read("src/presentation/professional-labels.ts"), "labels.ts"),
    {},
  ),
);
// DEV-001 release 4 (pass 15a): the application record, the review queue's
// record panel and the record's own page.
write(
  "staff-record-panel.mjs",
  relink(transpile(read("app/staff/verification/record.tsx"), "record.tsx"), {
    "react/jsx-runtime": jsxRuntime,
    "../../../src/presentation/design-system.tsx": target("design-system.mjs"),
    "../../../src/presentation/professional-labels.ts": target("labels.mjs"),
    "../../../src/presentation/staff-workspace.tsx": target(
      "staff-workspace.mjs",
    ),
    "../../../src/presentation/staff-record.tsx": target("staff-record.mjs"),
    "../../../src/presentation/staff-review-labels.ts": real(
      "src/presentation/staff-review-labels.ts",
    ),
    "../../../src/presentation/record-reference.tsx": target(
      "record-reference.mjs",
    ),
    "../../../src/presentation/local-time.tsx": target("local-time.mjs"),
    "./forms.tsx": target("staff-forms.mjs"),
    // DEV-001 pass 5 (Feature 4): the profile photo block (here the photo
    // sources answer nothing usable).
    "../../../src/application/attorney-photo.ts": real(
      "src/application/attorney-photo.ts",
    ),
    "../../../src/infrastructure/professional/attorney-photo-adapter.ts":
      target("wiring.mjs"),
    "../../../src/presentation/attorney-portrait.tsx": target(
      "attorney-portrait.mjs",
    ),
    // DEV-001 release 4: "Listed now" from the public profile read (here
    // the discovery sources answer nothing usable).
    "../../../src/application/discovery.ts": real(
      "src/application/discovery.ts",
    ),
    "../../../src/infrastructure/discovery/discovery-adapter.ts":
      target("wiring.mjs"),
    // DEV-001 release 5 (pass 16b): the practice areas decided in place
    // (the practice-area review's read and its actions), the document
    // tiles and the request states' words.
    "../../../src/application/staff-practice-areas.ts": real(
      "src/application/staff-practice-areas.ts",
    ),
    "../../../src/infrastructure/staff/staff-practice-area-adapter.ts":
      target("wiring.mjs"),
    "../../../src/presentation/document-tile.tsx": target("document-tile.mjs"),
    "../../../src/presentation/practice-area-labels.ts": real(
      "src/presentation/practice-area-labels.ts",
    ),
    "./practice-areas/forms.tsx": target("staff-pa-forms.mjs"),
    // DEV-001 (application identity): the applicant's identity items.
    "../../../src/application/staff-identity.ts": real(
      "src/application/staff-identity.ts",
    ),
    "../../../src/infrastructure/staff/staff-identity-adapter.ts":
      target("wiring.mjs"),
    "./identity-forms.tsx": target("staff-identity-forms.mjs"),
    // DEV-001 release 5, pass 16c: a supporting document's same-origin
    // preview address for its tile.
    "../../../src/presentation/staff-document-preview.ts": real(
      "src/presentation/staff-document-preview.ts",
    ),
    // DEV-001 release 6 (pass 18a): the attorney's own Go live state for
    // "What remains before listing" (the staff read, through the wiring).
    "../../../src/application/staff-verification.ts": real(
      "src/application/staff-verification.ts",
    ),
    "../../../src/infrastructure/staff/staff-verification-adapter.ts":
      target("wiring.mjs"),
  }),
);
write(
  "staff-pa-actions.mjs",
  `const action = async (state) => state;
export const reviewAction = action, openDocumentAction = action;
`,
);
write(
  "staff-pa-forms.mjs",
  relink(
    transpile(
      read("app/staff/verification/practice-areas/forms.tsx"),
      "forms.tsx",
    ),
    {
      react,
      "react/jsx-runtime": jsxRuntime,
      "../../../../src/application/staff-practice-areas.ts": real(
        "src/application/staff-practice-areas.ts",
      ),
      "../../../../src/presentation/confirm-dialog.tsx":
        target("confirm-dialog.mjs"),
      "../../../../src/presentation/design-system.tsx":
        target("design-system.mjs"),
      "../../../../src/presentation/practice-area-labels.ts": real(
        "src/presentation/practice-area-labels.ts",
      ),
      "../../../../src/presentation/recorded-notice.tsx": target(
        "recorded-notice.mjs",
      ),
      "./actions.ts": target("staff-pa-actions.mjs"),
    },
  ),
);
write(
  "staff-queue.mjs",
  relink(transpile(read("app/staff/verification/page.tsx"), "page.tsx"), {
    "react/jsx-runtime": jsxRuntime,
    "next/server": target("next-server.mjs"),
    "../../../src/application/staff-verification.ts": real(
      "src/application/staff-verification.ts",
    ),
    "../../../src/infrastructure/staff/staff-verification-adapter.ts":
      target("wiring.mjs"),
    "../../../src/presentation/design-system.tsx": target("design-system.mjs"),
    "../../../src/presentation/staff-workspace.tsx": target(
      "staff-workspace.mjs",
    ),
    "../../../src/presentation/staff-record.tsx": target("staff-record.mjs"),
    "../../../src/presentation/staff-review-labels.ts": real(
      "src/presentation/staff-review-labels.ts",
    ),
    // DEV-001 pass 11 (S-APP-3): the "Submitted" time.
    "../../../src/presentation/local-time.tsx": target("local-time.mjs"),
    "../../account/gate.ts": target("staff-gate.mjs"),
    "./record.tsx": target("staff-record-panel.mjs"),
    "../../../src/presentation/stroke-icon.tsx": strokeIcon,
  }),
);
write(
  "staff-review.mjs",
  relink(
    transpile(read("app/staff/verification/[attorney]/page.tsx"), "page.tsx"),
    {
      "react/jsx-runtime": jsxRuntime,
      // DEV-001 release 6 (pass 17a): the first-party link.
      "../../../../src/presentation/app-link.tsx": appLink,
      "next/server": target("next-server.mjs"),
      "../../../../src/application/staff-verification.ts": real(
        "src/application/staff-verification.ts",
      ),
      "../../../../src/infrastructure/staff/staff-verification-adapter.ts":
        target("wiring.mjs"),
      "../../../../src/presentation/staff-workspace.tsx": target(
        "staff-workspace.mjs",
      ),
      "../../../account/gate.ts": target("staff-gate.mjs"),
      "../record.tsx": target("staff-record-panel.mjs"),
    },
  ),
);

const { wiring } = await import(target("wiring.mjs"));
const attorneyPage = await import(target("attorney-page.mjs"));
const staffQueue = await import(target("staff-queue.mjs"));
const staffReview = await import(target("staff-review.mjs"));

async function render(page, sources, props) {
  wiring.sources = sources;
  wiring.log.length = 0;
  const html = renderToStaticMarkup(await page.default(props));
  return {
    html,
    text: html
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
    log: [...wiring.log],
  };
}

function world() {
  const w = createWorld();
  const a = addJurisdiction(w, 1, "SYN_A");
  addPracticeArea(w, 1);
  return { w, a };
}

// DEV-001 release 4: before approval the page is the guided application in
// the design's application frame, one step at a time (?step=, read strictly
// against its fixed list).
// DEV-001 release 5 (pass 16b) re-pin: five sections (?section=, read
// strictly against its fixed list; the earlier ?step= values still open the
// section that holds them), the first section not done opened by default.
const STEP = (step) => ({ searchParams: Promise.resolve({ step }) });
const SECTION = (section) => ({ searchParams: Promise.resolve({ section }) });
// The page receives its query values, as Next.js always passes them; none
// is given here.
const NO_STEP = { searchParams: Promise.resolve({}) };
const SEPARATE_FACTS =
  "Each of these is a separate step: approval of your application isn&#x27;t a verification, a checked licence isn&#x27;t eligibility, and nothing makes you visible to clients on its own.";

test("M4-R1. the guided application opens the first step still to do, keeps the separate facts in How review works, and offers claim forms only in the applicant stage (DEV-001 release 6, pass 18a: the review names what is missing before Submit)", async () => {
  const { w, a } = world();
  const me = addAttorney(w, 10, "applicant");
  const { html, text, log } = await render(
    attorneyPage,
    attorneySources(w, me.authId),
    NO_STEP,
  );
  assert.deepEqual(log, ["connection"]);
  assert.ok(html.startsWith('<div class="rz l-bgpaper-minh100vh rz-apply">'));
  // DEV-001 release 6 (pass 17c1) re-pin (the owner's directive of
  // 2026-12-01): while the application is being completed it shows the
  // application and its sections only, no workspace navigation.
  assert.equal(
    html.includes('<nav class="rz-apnav" aria-label="Your application">'),
    false,
  );
  assert.equal(html.includes("w-app"), false);
  // The first section still to do: Personal information (the name shown to
  // clients isn't saved yet). DEV-001 release 6 (pass 17c1) re-pin
  // (DEC-20261201-MFA-ACTIVATION): no authenticator gate before the
  // sections.
  assert.ok(text.includes("Section 1 of 5 Personal information"));
  assert.equal(text.includes("Secure your account"), false);
  assert.ok(html.includes('<span class="vstep cur" aria-current="step">'));
  assert.ok(html.includes('name="display_name"'));
  assert.ok(html.includes('name="years_experience"'));
  // The headline, biography and photo are not part of the application.
  assert.equal(html.includes('name="headline"'), false);
  assert.equal(html.includes('name="photo"'), false);
  // A query outside the fixed lists opens the same section.
  for (const query of [
    STEP("elsewhere"),
    STEP(""),
    STEP(["review", "about"]),
    SECTION("elsewhere"),
    SECTION(""),
    SECTION(["review", "credentials"]),
  ]) {
    assert.equal(
      (await render(attorneyPage, attorneySources(w, me.authId), query)).html,
      html,
      JSON.stringify(query),
    );
  }
  // DEV-001 release 6 (pass 18a) re-pin (the owner's directive: Submit
  // only when complete, else the exact missing items): without a licence the
  // review names it, linked, and offers no submission; each section's
  // summary says its state with Edit; no How review works.
  const review = await render(
    attorneyPage,
    attorneySources(w, me.authId),
    SECTION("review"),
  );
  assert.ok(review.text.includes("Section 5 of 5 Review &amp; submit"));
  assert.ok(review.text.includes("Before you submit"));
  assert.ok(review.text.includes("Add at least one licence"));
  assert.ok(review.text.includes("Add the name shown to clients"));
  assert.equal(review.text.includes("Submit application for review"), false);
  assert.equal(review.text.includes("How review works"), false);
  assert.ok(review.text.includes("Licences &amp; credentials To finish"));
  assert.ok(review.text.includes("About you Recommended"));
  assert.ok(
    review.html.includes('href="/attorney/professional?section=credentials"'),
  );
  // The earlier step value opens the section that holds it.
  assert.equal(
    (await render(attorneyPage, attorneySources(w, me.authId), STEP("review")))
      .html,
    review.html,
  );
  addLicense(w, me.attorneyId, a);
  w.attorney_profiles[0].display_name = "Synthetic Name";
  const withLicense = await render(
    attorneyPage,
    attorneySources(w, me.authId),
    SECTION("review"),
  );
  assert.ok(withLicense.text.includes("Submit application for review"));
  assert.ok(!withLicense.text.includes("Add at least one licence"));
  w.attorney_profiles[0].display_name = null;
  // Before submission a claim is added, not yet waiting for review.
  const licences = await render(
    attorneyPage,
    attorneySources(w, me.authId),
    SECTION("credentials"),
  );
  assert.ok(
    licences.text.includes("Section 2 of 5 Licences &amp; credentials"),
  );
  assert.ok(licences.text.includes("Added"));
  assert.ok(licences.text.includes("Add another licence"));
  assert.ok(licences.text.includes("Professional liability insurance"));
  assert.equal(
    (
      await render(
        attorneyPage,
        attorneySources(w, me.authId),
        STEP("insurance"),
      )
    ).html,
    licences.html,
  );
  // With a name saved, the first section still to do moves on: the licence
  // is there but no insurance yet.
  w.attorney_profiles[0].display_name = "Synthetic Name";
  const next = await render(
    attorneyPage,
    attorneySources(w, me.authId),
    NO_STEP,
  );
  assert.ok(next.text.includes("Section 2 of 5 Licences &amp; credentials"));
  assert.ok(metadataIsPrivate(attorneyPage.metadata));
});

test("M4-R2. under review, the application is shown read-only with each claim's recorded check and no form of any kind; after approval the page is the Public profile", async () => {
  const { w, a } = world();
  const me = addAttorney(w, 10, "under_review");
  const license = addLicense(w, me.attorneyId, a, {
    reported_status: "synthetic-active",
  });
  addEvidence(w, "license", license);
  const { html, text } = await render(
    attorneyPage,
    attorneySources(w, me.authId),
    NO_STEP,
  );
  // Submitted: the review opens, and nothing can be changed.
  assert.equal(html.includes("<form"), false);
  assert.ok(text.includes("Your submitted application"));
  assert.ok(text.includes("Section 5 of 5 Review &amp; submit"));
  assert.ok(
    text.includes("Your application is with Rosuno&#x27;s review team"),
  );
  // DEV-001 release 6 (pass 18a) re-pin: the review is the clean summary
  // (no How review works); listing and booking are told apart by the
  // applicant workspace's activation panel.
  assert.equal(text.includes(SEPARATE_FACTS), false);
  assert.ok(text.includes("Practice areas &amp; specializations Sent"));
  const licences = await render(
    attorneyPage,
    attorneySources(w, me.authId),
    SECTION("credentials"),
  );
  assert.equal(licences.html.includes("<form"), false);
  assert.ok(licences.text.includes("Checked"));
  assert.ok(
    licences.text.includes("Licensing authority status: synthetic-active"),
  );
  for (const section of [
    "personal",
    "practice-areas",
    "verification",
    "about",
  ]) {
    const page = await render(
      attorneyPage,
      attorneySources(w, me.authId),
      SECTION(section),
    );
    assert.equal(page.html.includes("<form"), false, section);
  }
  // DEV-001 release 6 (pass 18a) re-pin: the headline, biography and photo
  // are the About you section's (the profile studio, which saves the
  // headline and biography under review with its one Save changes), never
  // Personal information's.
  const personal = await render(
    attorneyPage,
    attorneySources(w, me.authId),
    SECTION("personal"),
  );
  assert.equal(personal.html.includes("studio-headline"), false);
  const about = await render(
    attorneyPage,
    attorneySources(w, me.authId),
    SECTION("about"),
  );
  assert.ok(about.html.includes('id="studio-headline"'));
  assert.ok(about.text.includes("Save changes"));
  assert.ok(
    about.text.includes(
      "Kept as submitted while Rosuno reviews your application.",
    ),
  );
  // An approved stage is labeled as a stage only.
  w.attorney_profiles[0].profile_state = "approved";
  const approved = await render(
    attorneyPage,
    attorneySources(w, me.authId),
    NO_STEP,
  );
  assert.ok(approved.html.includes('data-rz="attorney.workspace"'));
  // DEV-001 release 4 (pass 14b) re-pin: after approval the Public profile
  // keeps its editor; where the application stands, the claims and the
  // separate-facts notes are on Compliance & readiness in plain words.
  assert.equal(approved.text.includes("profile stage only"), false);
  assert.equal(
    approved.text.includes("Each of these is a separate fact"),
    false,
  );
  assert.ok(approved.text.includes("Licences, insurance and your application"));
  assert.ok(approved.html.includes('href="/attorney/compliance"'));
  // DEV-001 release 6 (pass 18a) re-pin: the listing and what's left are
  // the Overview's activation panel, linked from the studio's card.
  assert.ok(approved.html.includes('href="/attorney/dashboard#activation"'));
  assert.equal(approved.text.includes("To finish"), false);
  // The approved page ignores the section query (and the earlier step).
  for (const query of [STEP("licences"), SECTION("credentials")]) {
    assert.equal(
      (await render(attorneyPage, attorneySources(w, me.authId), query)).html,
      approved.html,
    );
  }
});

test("M4-R3. sign-in, no application, denied, and unavailable states show fixed messages and no record or form", async () => {
  const { w } = world();
  const me = addAttorney(w, 10, "applicant");
  const cases = [
    // DEV-001: the sign-in link returns to the professional setup.
    [
      attorneySources(w, null),
      "Sign in to continue",
      ["/sign-in?continuation=%2Fattorney%2Fprofessional"],
    ],
    [
      attorneySources(w, addStaff(w, 30).authId),
      "Start an application first",
      ["/attorney/apply"],
    ],
    [
      attorneySources(w, addAttorney(w, 11, "suspended").authId),
      "Professional setup not available",
      [],
    ],
    [
      attorneySources(w, me.authId, { provisioning: async () => null }),
      "Professional setup unavailable",
      // DEV-001 pass 7 (O1): the workspace link opens the Overview.
      ["/attorney/dashboard"],
    ],
  ];
  for (const [sources, title, hrefs] of cases) {
    const { html, text } = await render(attorneyPage, sources, NO_STEP);
    assert.ok(text.includes(title), title);
    assert.equal(html.includes("<form"), false, title);
    assert.equal(html.includes("<table"), false, title);
    assert.deepEqual(
      [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]),
      hrefs,
      title,
    );
  }
});

test("M4-R4. the staff queue and review render only within the reviewer's scope, and viewing records no evaluation", async () => {
  const { w, a } = world();
  const applicant = addAttorney(w, 10, "under_review", {
    display_name: "Synthetic Applicant",
  });
  addLicense(w, applicant.attorneyId, a);
  const global = addStaff(w, 30);
  addGrant(w, global.userId);
  // MVP-001 D-4: the queue page receives its query values, as Next.js
  // always passes them; none is given here, so the first page is shown.
  const firstPage = { searchParams: Promise.resolve({}) };
  const queue = await render(
    staffQueue,
    staffSources(w, global.authId),
    firstPage,
  );
  assert.ok(queue.text.includes("Synthetic Applicant"));
  // DEV-001 release 4 (pass 15a): the design's columns. DEV-001 release 6
  // pass 18d re-pin: a row opens the full-width application review page (the
  // primary view), and no row link opens the side panel any more.
  assert.ok(
    queue.html.includes(`href="/staff/verification/${applicant.attorneyId}"`),
  );
  assert.ok(
    !queue.html.includes(
      `href="/staff/verification?record=${applicant.attorneyId}"`,
    ),
  );
  assert.ok(
    queue.text.includes(
      "Applicant Jurisdictions Practice areas Submitted Waiting Status Synthetic Applicant Synthetic SYN_A None requested",
    ),
  );
  const review = await render(staffReview, staffSources(w, global.authId), {
    params: Promise.resolve({ attorney: applicant.attorneyId }),
  });
  // DEV-001 release 4 (pass 15a): the status block in plain words, and the
  // assessment still shown, never recorded.
  assert.ok(review.text.includes("Status Application Under review"));
  // DEV-001 (pass 18f): said once, under "How this record works".
  assert.ok(
    review.text.includes(
      "Eligibility is worked out now from the current records, evidence and the approved policy, and never stored by viewing it.",
    ),
  );
  // Under review is a definite "not eligible" on the profile factor, while
  // the policy-dependent factors stay on hold rather than assumed.
  // DEV-001 release 4 (pass 15a): a jurisdiction by its name only.
  // DEV-001 (pass 18f): the result, then the factors in one line, then the
  // time it was worked out.
  assert.match(
    review.text,
    /Synthetic SYN_A Not eligible \d+ of \d+ required factors? met( · \d+ not determined)? · as of /,
  );
  assert.equal(review.text.includes("(SYN_A)"), false);
  assert.ok(
    review.text.includes(
      "Profile stage Not met The profile stage is not approved.",
    ),
  );
  assert.ok(
    review.text.includes(
      "License Not determined Cannot be assessed until an applicable policy is selected.",
    ),
  );
  assert.ok(
    review.text.includes(
      "No approved, active, effective policy applies to this jurisdiction.",
    ),
  );
  assert.ok(review.text.includes("No verification evidence recorded"));
  assert.ok(review.html.includes("<form"));
  assert.equal(w.eligibility_evaluations.length, 0);
  assert.equal(w.audit_events.length, 0);
  // A reviewer without access sees no record data or form.
  const none = addStaff(w, 31);
  for (const [page, props] of [
    [staffQueue, firstPage],
    [
      staffReview,
      { params: Promise.resolve({ attorney: applicant.attorneyId }) },
    ],
  ]) {
    const { html, text } = await render(
      page,
      staffSources(w, none.authId),
      props,
    );
    assert.equal(html.includes("<form"), false);
    assert.equal(text.includes("Synthetic Applicant"), false);
    assert.equal(text.includes("SYN-"), false);
  }
  // A jurisdiction-scoped reviewer sees records but not the profile.
  const scoped = addStaff(w, 32);
  addGrant(w, scoped.userId, { jurisdiction_id: a });
  const scopedReview = await render(
    staffReview,
    staffSources(w, scoped.authId),
    { params: Promise.resolve({ attorney: applicant.attorneyId }) },
  );
  assert.ok(scopedReview.text.includes("Profile not in your scope"));
  assert.equal(scopedReview.text.includes("Synthetic Applicant"), false);
  assert.ok(
    metadataIsPrivate(staffQueue.metadata) &&
      metadataIsPrivate(staffReview.metadata),
  );
});

function metadataIsPrivate(metadata) {
  return metadata.robots.index === false && metadata.robots.follow === false;
}

test("M4-R5. P3-002 limitation correction: a failed or unconfirmed start shows a specific, truthful message with a re-checking retry and no error detail", async () => {
  const source = read("app/attorney/apply/error.tsx");
  assert.match(source, /^"use client";\n/);
  const code = source.replace(/^\s*\/\/.*\n/gm, "");
  assert.deepEqual(
    [
      ...source.matchAll(
        /^\s*import\s+(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/gm,
      ),
    ].map((m) => m[1]),
    ["../../../src/presentation/design-system.tsx"],
  );
  // Only the retry callback is taken; the thrown value is never read.
  assert.match(
    code,
    /export default function AttorneyApplicationError\(\{\n {2}retry,\n\}: SegmentFallbackProps\) \{/,
  );
  assert.doesNotMatch(
    code,
    /props|arguments|digest|\.message|\.stack|console|process|useEffect|setTimeout/,
  );
  write(
    "apply-error.mjs",
    relink(transpile(source, "error.tsx"), {
      "react/jsx-runtime": jsxRuntime,
      "../../../src/presentation/design-system.tsx":
        target("design-system.mjs"),
    }),
  );
  const boundary = await import(target("apply-error.mjs"));
  let retried = 0;
  const html = renderToStaticMarkup(
    boundary.default({
      retry: () => (retried += 1),
      error: new Error("synthetic secret 7f3a"),
    }),
  );
  const text = html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  assert.ok(text.includes("The application could not be confirmed"));
  assert.ok(
    text.includes(
      "We could not confirm whether your attorney application was started.",
    ),
  );
  assert.ok(text.includes("trying again never creates a second one"));
  assert.ok(text.includes("Check again"));
  assert.equal(html.includes("7f3a"), false);
  assert.equal(html.includes("<form"), false);
  assert.deepEqual(
    [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]),
    ["/"],
  );
  assert.equal(retried, 0);
});

test("M4-R6. MVP-001 S3: a finding whose source is an uploaded document shows it as such with one download form naming only that artifact; an ordinary source shows its type and reference; the finding form offers the document field", async () => {
  const { w, a } = world();
  const applicant = addAttorney(w, 10, "under_review", {
    display_name: "Synthetic Applicant",
  });
  const license = addLicense(w, applicant.attorneyId, a);
  const artifact = "00000000-0000-4000-8000-000000000901";
  addEvidence(w, "license", license, {
    source_type: "uploaded_artifact",
    source_reference: artifact,
  });
  addEvidence(w, "license", license);
  const staff = addStaff(w, 30);
  addGrant(w, staff.userId);
  const review = await render(staffReview, staffSources(w, staff.authId), {
    params: Promise.resolve({ attorney: applicant.attorneyId }),
  });
  assert.ok(review.text.includes("Uploaded source document"));
  assert.ok(review.text.includes("Download the source document"));
  assert.ok(!review.text.includes(`uploaded_artifact: ${artifact}`));
  assert.ok(review.text.includes("synthetic register: synthetic entry"));
  assert.deepEqual(
    [
      ...review.html.matchAll(
        /<input type="hidden" name="artifact" value="([^"]*)"\/>/g,
      ),
    ].map((m) => m[1]),
    [artifact],
  );
  // DEV-001 release 4 (pass 15a): the one evidence form offers the
  // uploaded document as a source type; its file field (PDF, PNG or JPEG,
  // named "artifact" as before) appears once that source is chosen, and the
  // server maps it onto the existing finding unchanged
  // (dev-001-release4-staff-review.test.mjs).
  assert.ok(
    review.html.includes(
      '<option value="uploaded_document">Source document — attach it</option>',
    ),
  );
  assert.equal(review.html.match(/<input[^>]*type="file"[^>]*>/g), null);
  assert.match(
    read("app/staff/verification/forms.tsx"),
    /name="artifact"\n\s+type="file"\n\s+accept="application\/pdf,image\/png,image\/jpeg"/,
  );
  // The document's signed URL never appears in the page itself.
  assert.doesNotMatch(review.html, /storage\/v1|token=/);
});
