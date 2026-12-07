// DEV-001 release 4: approved attorneys who could switch Talk Now on but were
// not listed. The attorney's own listing readiness read (20261209010000) is
// read strictly; what keeps a jurisdiction unlisted is derived from its facts
// only and worded plainly with the next action; the dashboard, the Talk Now
// readiness, the public profile's listing card and the workspace switch use
// it; the staff record's "What remains before listing" follows the
// directory's own rule; and a licence finding's reported status is chosen
// from the eligibility policy's own lists. CSP holds throughout.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  listedAnywhere,
  listingGapsOf,
  readReadinessRow,
} from "../src/application/listing-readiness.ts";
import { gapText } from "../src/presentation/listing-labels.ts";
import {
  addAttorney,
  attorneySources,
  createWorld as createProfessionalWorld,
} from "./m4-fixtures.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const factor = (name, outcome, reason, records = []) => ({
  factor: name,
  outcome,
  reason,
  records,
});
const PASSING = Object.freeze([
  factor("account", "pass", "account_active"),
  factor("profile", "pass", "profile_approved"),
  factor("policy", "pass", "policy_selected"),
  factor("license", "pass", "license_verified", [
    { id: ID(7), outcome: "pass", reason: "license_verified" },
  ]),
  factor("insurance", "not_required", "insurance_not_required"),
  factor("discipline", "pass", "no_disqualifying_record_on_file"),
  factor("practice_area", "not_applicable", "jurisdiction_context"),
]);
const row = (overrides = {}) => ({
  jurisdiction_id: ID(1),
  waitlist: false,
  // DEV-001 release 5 (20261210040000): the paused column.
  paused: false,
  listed: false,
  name_presentable: true,
  assessment: "eligible",
  factors: PASSING.map((f) => ({ ...f, records: [...f.records] })),
  practice_areas: [
    {
      practice_area_id: ID(5),
      status: "authorised",
      shown_in_area_filter: false,
    },
  ],
  public_offers: 1,
  offered_window: true,
  ...overrides,
});
const withFactor = (name, replacement) =>
  row({
    assessment: "undetermined",
    factors: PASSING.map((f) => (f.factor === name ? replacement : f)),
  });

// DEV-001 release 5: ten columns (the paused column, a boolean like the
// others).
test("R4-L1. a readiness row is read strictly: exactly its ten columns, each factor and record with known codes, each factor once, the read's own bounds; anything else is unreadable", () => {
  const read = readReadinessRow(row());
  assert.equal(read.jurisdictionId, ID(1));
  assert.equal(read.namePresentable, true);
  assert.equal(read.publicOffers, 1);
  assert.deepEqual(read.practiceAreas, [
    { practiceAreaId: ID(5), status: "authorised", shownInAreaFilter: false },
  ]);
  assert.deepEqual(read.factors[3].records, [
    { id: ID(7), outcome: "pass", reason: "license_verified" },
  ]);
  for (const [label, broken] of [
    ["extra column", { ...row(), policy_version_id: ID(9) }],
    ["missing column", (({ listed, ...rest }) => rest)(row())],
    ["unknown result", row({ assessment: "maybe" })],
    ["bad id", row({ jurisdiction_id: "SYN" })],
    ["offers bound", row({ public_offers: 101 })],
    ["negative offers", row({ public_offers: -1 })],
    ["listed not boolean", row({ listed: "yes" })],
    // DEV-001 release 5.
    ["paused not boolean", row({ paused: null })],
    ["paused missing", (({ paused, ...rest }) => rest)(row())],
    [
      "duplicate factor",
      row({
        factors: [...PASSING, factor("account", "pass", "account_active")],
      }),
    ],
    ["unknown factor", row({ factors: [factor("fee", "pass", "x_y")] })],
    [
      "unknown outcome",
      row({ factors: [factor("account", "ok", "account_active")] }),
    ],
    [
      "record with an extra key",
      row({
        factors: [
          factor("license", "pass", "license_verified", [
            {
              id: ID(7),
              outcome: "pass",
              reason: "license_verified",
              status: "synthetic-active",
            },
          ]),
        ],
      }),
    ],
    [
      "area with an extra key",
      row({
        practice_areas: [
          {
            practice_area_id: ID(5),
            status: "authorised",
            shown_in_area_filter: true,
            name: "Synthetic",
          },
        ],
      }),
    ],
  ]) {
    assert.equal(readReadinessRow(broken), null, label);
  }
});

test("R4-L2. what keeps a jurisdiction unlisted comes from the row's own facts only: nothing when listed; the waitlist; each licence record that is not met with its own reason (the defect: no reported status recorded); a refused name; an unapproved profile; no policy (its dependent factors not repeated); a disciplinary record; and 'being prepared' when everything is met", () => {
  const gaps = (r) => listingGapsOf(readReadinessRow(r));
  assert.deepEqual(gaps(row({ listed: true })), []);
  assert.deepEqual(gaps(row({ waitlist: true })), [{ kind: "waitlist" }]);
  assert.deepEqual(
    gaps(
      withFactor(
        "license",
        factor("license", "undetermined", "no_record_determined", [
          {
            id: ID(7),
            outcome: "undetermined",
            reason: "no_source_observation",
          },
          { id: ID(8), outcome: "fail", reason: "license_expired" },
        ]),
      ),
    ),
    [
      { kind: "license", reason: "no_source_observation", recordId: ID(7) },
      { kind: "license", reason: "license_expired", recordId: ID(8) },
    ],
  );
  assert.deepEqual(gaps(row({ name_presentable: false })), [{ kind: "name" }]);
  assert.deepEqual(
    gaps(
      withFactor("profile", factor("profile", "fail", "profile_not_approved")),
    ),
    [{ kind: "profile", reason: "profile_not_approved" }],
  );
  const noPolicy = row({
    assessment: "undetermined",
    factors: [
      factor("account", "pass", "account_active"),
      factor("profile", "pass", "profile_approved"),
      factor("policy", "undetermined", "no_applicable_policy"),
      factor("license", "undetermined", "policy_undetermined"),
      factor("insurance", "undetermined", "policy_undetermined"),
      factor("discipline", "undetermined", "policy_undetermined"),
      factor("practice_area", "not_applicable", "jurisdiction_context"),
    ],
  });
  assert.deepEqual(gaps(noPolicy), [{ kind: "policy" }]);
  assert.deepEqual(
    gaps(
      withFactor(
        "discipline",
        factor("discipline", "fail", "disqualifying_record", [
          { id: ID(9), outcome: "fail", reason: "disqualifying_record" },
        ]),
      ),
    ),
    [{ kind: "discipline", reason: "disqualifying_record", recordId: null }],
  );
  assert.deepEqual(gaps(row({ assessment: "unverifiable", factors: [] })), [
    { kind: "unverifiable" },
  ]);
  assert.deepEqual(gaps(row()), [{ kind: "pending" }]);
  assert.equal(listedAnywhere([readReadinessRow(row())]), false);
  assert.equal(
    listedAnywhere([
      readReadinessRow(row()),
      readReadinessRow(row({ listed: true })),
    ]),
    true,
  );
});

test("R4-L3. each gap is worded plainly with its next action: the licence by its own number, support where only Rosuno can act, the setup page where the attorney can; no policy value, no promise of timing, and the practice-area line says it matters for filters only", async () => {
  const context = {
    jurisdiction: "Synthetic One",
    approved: true,
    licenseNumber: (id) => (id === ID(7) ? "SYN-0007" : null),
  };
  const missing = gapText(
    { kind: "license", reason: "no_source_observation", recordId: ID(7) },
    context,
  );
  assert.equal(
    missing.title,
    "Licence SYN-0007: the licensing authority’s status isn’t recorded yet",
  );
  // DEV-001 release 6 (pass 18a) re-pin (LIFECYCLE 1.6 item 1): a status
  // only Rosuno can record is Rosuno's to do, never a support errand.
  assert.equal(missing.href, null);
  assert.equal(missing.action, null);
  assert.match(missing.detail, /Nothing to do unless they ask/);
  for (const reason of ["reported_status_not_qualifying", "something_else"]) {
    assert.equal(
      gapText({ kind: "license", reason, recordId: ID(7) }, context).href,
      null,
      reason,
    );
  }
  const expired = gapText(
    { kind: "license", reason: "license_expired", recordId: ID(8) },
    context,
  );
  assert.equal(expired.title, "Your licence has passed its end date");
  // DEV-001 release 4 (pass 14b) re-pin: an approved attorney's licences
  // are on Compliance & readiness.
  assert.equal(expired.href, "/attorney/compliance#licences");
  assert.equal(
    gapText(
      { kind: "license", reason: "license_expired", recordId: null },
      { ...context, approved: false },
    ).href,
    // DEV-001 release 5 (pass 16b) re-pin: the application's Licences &
    // credentials section.
    "/attorney/professional?section=credentials",
  );
  assert.equal(gapText({ kind: "name" }, context).action, "Edit name");
  assert.equal(gapText({ kind: "waitlist" }, context).href, null);
  const labels = await import("../src/presentation/listing-labels.ts");
  assert.match(labels.AREA_FILTER_NOTE, /practice-area filters only/);
  const source = codeOf(read("src/presentation/listing-labels.ts"));
  assert.doesNotMatch(
    source,
    /synthetic|qualifying_reported|evidence_max_age|\b\d+ days?\b|within \d|guarantee/i,
  );
});

test("R4-L4. the readiness use case: admitted as the professional setup admits, then the database's own read with no argument; every row strict, each jurisdiction once, within the read's bound of 20; the listing status says whether the profile is listed anywhere", async () => {
  const { resolveListingReadiness } =
    await import("../src/application/attorney-professional.ts");
  const { resolveListingStatus } =
    await import("../src/application/attorney-listing.ts");
  const world = createProfessionalWorld();
  const me = addAttorney(world, 10, "approved");
  const calls = [];
  const sourcesWith = (answer, authId = me.authId) => {
    const base = attorneySources(world, authId);
    return {
      ...base,
      reads: async () => ({
        ...(await base.reads()),
        listingReadiness: async (...args) => {
          calls.push(args);
          return { kind: "rows", rows: answer };
        },
      }),
    };
  };
  const view = await resolveListingReadiness(sourcesWith([row()]));
  assert.equal(view.status, "ready");
  assert.equal(view.stage, "approved");
  assert.deepEqual(calls, [[]]);
  assert.equal(view.rows[0].jurisdictionId, ID(1));
  for (const broken of [
    [row(), row()],
    [{ ...row(), extra: true }],
    Array.from({ length: 21 }, (_, n) => row({ jurisdiction_id: ID(100 + n) })),
  ]) {
    assert.equal(
      (await resolveListingReadiness(sourcesWith(broken))).status,
      "unavailable",
    );
  }
  assert.deepEqual(await resolveListingStatus(sourcesWith([row()])), {
    status: "ready",
    approved: true,
    listed: false,
  });
  assert.deepEqual(
    await resolveListingStatus(
      sourcesWith([row(), row({ jurisdiction_id: ID(2), listed: true })]),
    ),
    { status: "ready", approved: true, listed: true },
  );
  // Refused before the read.
  calls.length = 0;
  assert.equal(
    (await resolveListingReadiness(sourcesWith([row()], ID(999)))).status !==
      "ready",
    true,
  );
  assert.deepEqual(calls, []);
});

test("R4-L5. the attorney side uses the readiness read: the dashboard's to-dos word each gap with its action and the area-filter line (never a recorded determination), the Talk Now readiness checks the listing, the public profile's listing card shows the gaps instead of the old wording, and the switch cannot be turned on (only off) while listed nowhere, asking the server through the step-up gate", () => {
  const dashboard = codeOf(read("app/attorney/dashboard/page.tsx"));
  // DEV-001 release 6 (pass 18a) re-pin, equally strict: the gaps of each
  // jurisdiction not listable come from the same readiness read (the
  // dashboard's own resolveListingReadiness) through the activation facts,
  // which word each with gapText and split them by who acts.
  assert.ok(
    dashboard.includes(
      "resolveListingReadiness(ATTORNEY_PROFESSIONAL_SOURCES),",
    ),
  );
  assert.ok(dashboard.includes("checklistFromReads({"));
  const facts = codeOf(read("src/presentation/activation-facts.ts"));
  assert.ok(facts.includes("for (const gap of listingGapsOf(row)) {"));
  assert.ok(facts.includes("const text = gapText(gap, {"));
  assert.ok(
    facts.includes(
      "text.href !== null &&\n        text.action !== null &&\n        text.href !== SUPPORT_HREF",
    ),
  );
  assert.doesNotMatch(
    dashboard,
    /recorded eligibility|notListedFactOf|No eligibility determination/,
  );
  const notifications = codeOf(read("app/attorney/notifications/page.tsx"));
  assert.ok(
    notifications.includes(
      "resolveListingReadiness(ATTORNEY_PROFESSIONAL_SOURCES),",
    ),
  );
  assert.ok(
    notifications.includes('"You’re listed in at least one jurisdiction",'),
  );
  const professional = codeOf(read("app/attorney/professional/page.tsx"));
  assert.doesNotMatch(
    professional,
    /Listing needs fees, weekly hours or Talk Now/,
  );
  // DEV-001 release 6 (pass 18a) re-pin: the Public profile links to the
  // Overview's activation panel instead of its own listing card.
  assert.doesNotMatch(professional, /<ListingGaps/);
  assert.ok(professional.includes('href="/attorney/dashboard#activation"'));
  // DEV-001 release 6 (pass 17a) re-pin: the listing status is asked
  // within the presence's one call per tick, through the same gate and the
  // same use case (resolveListingStatus), when the presence starts, with
  // the next tick after a page opens, and after the switch changes.
  const actions = codeOf(read("app/attorney/requests/actions.ts"));
  assert.ok(
    actions.includes(
      "    fields.listing === true\n      ? resolveListingStatus(ATTORNEY_PROFESSIONAL_SOURCES)\n      : null,",
    ),
  );
  assert.doesNotMatch(
    codeOf(read("app/attorney/schedule/actions.ts")),
    /listingStatus|resolveListingStatus/,
  );
  const presence = codeOf(read("app/attorney/presence.tsx"));
  assert.ok(
    presence.includes(
      'import { setInstantMode } from "./schedule/actions.ts";',
    ),
  );
  assert.ok(presence.includes("ask({ heartbeat: true, listing: true });"));
  assert.ok(
    presence.includes("due.current = { ...due.current, listing: true };"),
  );
  assert.ok(
    presence.includes(
      "const disabled =\n    pending ||\n    approved !== true ||\n    (listed === false && !on) ||\n    (!configured && !on);",
    ),
  );
  assert.ok(presence.includes('"Available once your profile is listed"'));
  assert.equal(presence.match(/presenceTick\(/g).length, 1);
  // The server function attorney_set_instant_intent is not touched here:
  // the switch still posts the existing Instant mode action.
  assert.ok(
    presence.includes("await setInstantMode(INITIAL_SCHEDULE_STATE, form)"),
  );
  for (const file of [
    "app/attorney/dashboard/page.tsx",
    "app/attorney/notifications/page.tsx",
    "app/attorney/professional/page.tsx",
    "app/attorney/presence.tsx",
  ]) {
    assert.doesNotMatch(
      codeOf(read(file)),
      /style=\{|dangerouslySetInnerHTML/,
      file,
    );
  }
});

test("R4-L6. the staff record follows the directory's own rule: the licence line from the current assessment's licence factor with each record's reason and a link to that licence's finding form, the practice-area line for filters only, a 'Listed now' line from the public profile read, the corrected note, record reasons in the factor tables; and a licence finding's status is chosen from the policy's lists (qualifying first, no status kept possible with a warning, no free text unless no policy applies)", () => {
  // DEV-001 release 4 (pass 15a): the record is drawn by record.tsx (the
  // queue's record panel and the record's own page); a licence's line links
  // to that licence's claim row, which the one evidence form then names.
  const page = codeOf(read("app/staff/verification/record.tsx"));
  assert.doesNotMatch(
    page,
    /Listing also needs a\s+recorded eligibility determination|licenceChecked/,
  );
  assert.ok(page.includes('const licence = line("license");'));
  assert.ok(page.includes(": `#finding-${licence.first}`,"));
  assert.ok(
    page.includes(
      '"Practice area authorised (needed for practice-area filters only)",',
    ),
  );
  assert.ok(page.includes("<b>Listed now</b>"));
  assert.ok(
    page.includes("Listing follows the current assessment, never a recorded"),
  );
  assert.ok(page.includes("id={`finding-${record.id}`}"));
  assert.ok(page.includes("titleOf={titleOf}"));
  // DEV-001 (pass 18f): the statuses ride on each record's own evidence
  // form, from the same policy assessment.
  assert.ok(
    page.includes(
      "? (assessmentOf(record.jurisdictionId)?.licenceStatuses ?? null)",
    ),
  );
  const forms = codeOf(read("app/staff/verification/forms.tsx"));
  assert.ok(
    forms.includes('<option value="">No status stated by the source</option>'),
  );
  assert.ok(forms.includes('<optgroup label="Qualifies for listing">'));
  assert.ok(
    forms.includes(
      '"Without a qualifying status, the attorney stays unlisted in this jurisdiction."',
    ),
  );
  assert.equal(forms.match(/name="observed_status"/g).length, 2);
  assert.ok(forms.includes("if (statuses === null) {"));
  assert.doesNotMatch(forms, /Other \(type it\)/);
  const staff = codeOf(read("src/application/staff-verification.ts"));
  assert.ok(
    staff.includes(
      "const qualifying = [...selection.policy.license.qualifyingReportedStatuses];",
    ),
  );
  assert.ok(staff.includes("licenceStatuses: assessed.licenceStatuses,"));
  for (const file of [
    "app/staff/verification/[attorney]/page.tsx",
    "app/staff/verification/record.tsx",
    "app/staff/verification/forms.tsx",
  ]) {
    assert.doesNotMatch(
      codeOf(read(file)),
      /style=\{|dangerouslySetInnerHTML/,
      file,
    );
  }
});

test("R4-L7. the applicant status cards: each licence's own live verification state from the readiness read (its own record, by licence and jurisdiction), each practice area's own outcome in plain words, and no claim that listing needs fees or hours", () => {
  const page = codeOf(read("app/attorney/application/page.tsx"));
  assert.ok(
    page.includes("resolveListingReadiness(ATTORNEY_PROFESSIONAL_SOURCES),"),
  );
  assert.ok(page.includes("licenceRecord(license.id, license.jurisdictionId)"));
  assert.ok(
    page.includes('?.factors.find((factor) => factor.factor === "license")'),
  );
  assert.ok(
    page.includes("${membership.jurisdiction} · ${areaShownText(membership)}"),
  );
  assert.doesNotMatch(page, /listed only once your fees and hours are set/);
  assert.doesNotMatch(page, /style=\{|dangerouslySetInnerHTML/);
});
