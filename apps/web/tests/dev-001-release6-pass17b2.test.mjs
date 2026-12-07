// DEV-001 release 6, pass 17b2 (decision register row 39: the exact date,
// time, length, type and price stay consistent through the whole booking
// journey, never silently substituted, a change notified with a new choice
// required; decision register row 37: the reference's marketing copy where
// accurate and supported; the owner's directive: workspace shells stay in
// place between views).
//
// The pass's invariants across modules: the public booking starts apply
// every refusal of request creation that does not depend on the client (the
// migration's own rules, proven against request_create by the disposable
// database proof), the directory's scheduled availability is a bookable
// start, the card's focus line is the specializations the attorney holds,
// the chosen appointment survives starting a legal matter, the directory's
// filters apply at once without a visible Search button, no app module reads
// request_slot_starts, the public pages share one persistent shell in a
// route group with every address unchanged, the client workspace shows the
// reference's header and account block in place of the account strip, and
// the footer's "Help & FAQ" names a Help page that holds questions and
// answers. Every attorney, area, specialization, option code and amount is
// synthetic test data.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import {
  appLinkNavigation,
  writeAppLink,
  writeStrokeIcon,
} from "./app-link-fixture.mjs";
import {
  bookingChoiceFrom,
  intakeChoiceOf,
  intakeChoiceOfForm,
  intakeContinuationOf,
  intakeContinuationQuery,
  NO_BOOKING_CHOICE,
  selectionFrom,
  selectionPathWith,
} from "../src/application/sign-in-continuation.ts";

const appRoot = new URL("../", import.meta.url);
const repositoryRoot = new URL("../../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const flat = (source) => codeOf(source).replace(/\s+/g, " ");

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-17b2-"));
after(() => rmSync(directory, { recursive: true, force: true }));

// A module transpiled with its imports relinked to exactly the given targets
// (each import must be one of them, and each target used).
function transpiled(source, name, targets) {
  const output = ts.transpileModule(read(source), {
    fileName: `${name}.tsx`,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  });
  assert.equal(output.diagnostics?.length ?? 0, 0, source);
  const seen = new Set();
  const code = output.outputText.replace(
    /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
    (_m, keyword, specifier) => {
      assert.ok(Object.hasOwn(targets, specifier), `${source}: ${specifier}`);
      seen.add(specifier);
      return `${keyword}"${targets[specifier]}"`;
    },
  );
  assert.deepEqual([...seen].sort(), Object.keys(targets).sort(), source);
  const file = join(directory, `${name}.mjs`);
  writeFileSync(file, code);
  return pathToFileURL(file).href;
}

const react = import.meta.resolve("react");
const jsxRuntime = import.meta.resolve("react/jsx-runtime");
const appLink = writeAppLink(directory);
const navigation = appLinkNavigation(directory);
// DEV-001 release 6 staging fixes (r6fix-2): the line icon, linked as
// written.
const strokeIcon = writeStrokeIcon(directory);
const source = (path) => new URL(path, appRoot).href;
const localTimeUrl = transpiled(
  "src/presentation/local-time.tsx",
  "local-time",
  {
    react,
    "react/jsx-runtime": jsxRuntime,
  },
);
const choiceUrl = transpiled(
  "src/presentation/attorney-card-choice.tsx",
  "attorney-card-choice",
  { "./app-link.tsx": appLink, react, "react/jsx-runtime": jsxRuntime },
);
const portraitUrl = transpiled(
  "src/presentation/attorney-portrait.tsx",
  "attorney-portrait",
  { "react/jsx-runtime": jsxRuntime },
);
// DEV-001 release 6 staging fixes (owner direction 2026-12-07): the dual-zone
// line the card shows the next opening with, linked as written.
const dualZoneUrl = transpiled("src/presentation/dual-zone.tsx", "dual-zone", {
  react,
  "react/jsx-runtime": jsxRuntime,
  "./local-time.tsx": localTimeUrl,
});
const card = await import(
  transpiled("src/presentation/attorney-card.tsx", "attorney-card", {
    "./attorney-card-choice.tsx": choiceUrl,
    "./attorney-portrait.tsx": portraitUrl,
    "./app-link.tsx": appLink,
    "./consultation-labels.ts": source(
      "src/presentation/consultation-labels.ts",
    ),
    "./discovery-labels.ts": source("src/presentation/discovery-labels.ts"),
    "./dual-zone.tsx": dualZoneUrl,
    "./local-time.tsx": localTimeUrl,
    // DEV-001 release 6 (pass 18g; owner decision #56) re-pin: the focus
    // line's label and note // DEV-001
    "./practice-area-labels.ts": source(
      "src/presentation/practice-area-labels.ts",
    ),
    "./request-labels.ts": source("src/presentation/request-labels.ts"),
    "react/jsx-runtime": jsxRuntime,
  })
);
const countUrl = transpiled(
  "src/presentation/client-navigation-count.tsx",
  "client-navigation-count",
  { react, "react/jsx-runtime": jsxRuntime },
);
const count = await import(countUrl);
const accountUrl = transpiled(
  "src/presentation/client-account.tsx",
  "client-account",
  {
    "./app-link.tsx": appLink,
    "./client-navigation-count.tsx": countUrl,
    "./local-time.tsx": localTimeUrl,
    "./request-labels.ts": source("src/presentation/request-labels.ts"),
    "./stroke-icon.tsx": strokeIcon,
    "react/jsx-runtime": jsxRuntime,
  },
);
const account = await import(accountUrl);
const chromeUrl = transpiled(
  "src/presentation/site-chrome.tsx",
  "site-chrome",
  {
    "./app-link.tsx": appLink,
    "react/jsx-runtime": jsxRuntime,
  },
);
const chrome = await import(chromeUrl);
const shell = await import(
  transpiled("src/presentation/client-shell.tsx", "client-shell", {
    "next/navigation": navigation,
    "./app-link.tsx": appLink,
    "./client-account.tsx": accountUrl,
    "./client-navigation-count.tsx": countUrl,
    "./site-chrome.tsx": chromeUrl,
    "react/jsx-runtime": jsxRuntime,
  })
);

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const textOf = (html) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

// ---------------------------------------------------------------------------
// A1, A2, A5: the migration corrected in place
// ---------------------------------------------------------------------------

const MIGRATION =
  "supabase/migrations/20261212010000_dev_001_public_booking_starts.sql";
const migration = readFileSync(new URL(MIGRATION, repositoryRoot), "utf8");
const bodyOf = (signature) => {
  const start = migration.indexOf(signature);
  assert.ok(start >= 0, signature);
  const end = migration.indexOf("$function$;", start);
  return migration
    .slice(start, end)
    .split("\n")
    .filter((line) => !/^\s*--/.test(line))
    .join("\n");
};

test("17B2-1. the bookable starts apply request creation's own refusals that do not depend on the client: the scheduling policy, the referral policy and the scheduled response window selected, the attorney's active Holds below the pending Hold cap, and each start minus the pre-slot interval after now (too_late); the public read and the card read both go through them", () => {
  const starts = bodyOf("create function public.booking_slot_starts(");
  for (const rule of [
    "from public.scheduling_policy('scheduling', p_jurisdiction, v_now) as p\n  where p.outcome = 'selected';",
    "from public.policy_select_version('referral', p_jurisdiction, null, v_now) as s\n       where s.policy_version_id is not null\n     ) is distinct from 'selected'",
    "from public.request_response_window(p_jurisdiction, 'scheduled', v_now) as w\n     ) is distinct from 'selected'",
    "where h.attorney_id = p_attorney\n         and h.released_at is null\n         and h.expires_at > v_now\n     ) >= (v_parameters ->> 'pending_hold_cap')::bigint then\n    return;",
    "v_pre_slot := make_interval(secs => (v_parameters ->> 'hold_pre_slot_interval_seconds')::bigint);",
    "and s.start_at - v_pre_slot > v_now",
  ]) {
    assert.ok(starts.includes(rule), rule);
  }
  // request_create's own refusals, which these mirror (20261210040000 and
  // 20261120030000, byte for byte as applied).
  const create = readFileSync(
    new URL(
      "supabase/migrations/20261210040000_dev_001_jurisdiction_marketplace_states.sql",
      repositoryRoot,
    ),
    "utf8",
  );
  for (const refusal of [
    "from public.policy_select_version('referral', v_referral.jurisdiction_id, null, v_now) as s;",
    "from public.request_response_window(v_referral.jurisdiction_id, p_path, v_now) as w;",
    "when v_hold_outcome in ('not_available', 'cap_reached', 'too_late', 'policy_unavailable')",
  ]) {
    assert.ok(create.includes(refusal), refusal);
  }
  const hold = readFileSync(
    new URL(
      "supabase/migrations/20261120030000_mvp_001_s4_holds_bookability.sql",
      repositoryRoot,
    ),
    "utf8",
  );
  assert.ok(
    hold.includes(
      "p_slot_start - make_interval(secs => (v_parameters ->> 'hold_pre_slot_interval_seconds')::bigint),",
    ),
  );
  assert.ok(
    hold.includes(">= (v_parameters ->> 'pending_hold_cap')::bigint then"),
  );
  // The public read and the first start (card, directory) both use them.
  assert.ok(
    bodyOf("create function public.public_attorney_booking_starts(").includes(
      "from public.booking_slot_starts(p_attorney_id, p_jurisdiction_id, p_duration_minutes, p_from, p_to, 1000) as s",
    ),
  );
  assert.ok(
    bodyOf("create function public.booking_first_start(").includes(
      "from public.booking_slot_starts(p_attorney, p_jurisdiction, m.duration_minutes, '-infinity', 'infinity', 1) as s",
    ),
  );
});

test("17B2-2. the directory's scheduled availability is a bookable start (discovery_presented_set_filtered replaced forward with booking_first_start, its platform and fee policies read for every call), and the card read gains the approved practice areas with the specializations held (focus), for listed attorneys only", () => {
  const presented = bodyOf(
    "create or replace function public.discovery_presented_set_filtered(",
  );
  assert.ok(
    presented.includes(
      "public.booking_first_start(e.id, p_jurisdiction, v_platform, v_currency, v_now) is not null as has_scheduled,",
    ),
  );
  assert.doesNotMatch(presented, /scheduling_offered_windows/);
  assert.ok(
    presented.includes(
      "(p_availability = 'scheduled' and f.has_scheduled)) as passes_availability",
    ),
  );
  // The platform and fee policies, then the refinements read them as before.
  assert.ok(
    presented.indexOf("from public.pricing_platform_policy(v_now) as x") <
      presented.indexOf("if v_refined then"),
  );
  assert.ok(
    migration.includes(
      "drop function public.public_directory_card_details(uuid, uuid[]);\n\ncreate function public.public_directory_card_details(p_jurisdiction_id uuid, p_attorney_ids uuid[])\nreturns table (attorney_id uuid, next_window_start timestamptz, offers jsonb, focus jsonb)",
    ),
  );
  const details = bodyOf(
    "create function public.public_directory_card_details(",
  );
  for (const fragment of [
    "jsonb_build_object('practice_area', z.name, 'specializations', to_jsonb(z.held))",
    "public.practice_subcategories_held(m.id) as held",
    "and public.practice_area_membership_current(a.id, p_jurisdiction_id, pa.id, v_now)",
    "and (public.eligibility_assessment(a.id, p_jurisdiction_id, pa.id, v_now) ->> 'result') = 'eligible'",
    "where public.discovery_attorney_listed(a.id, p_jurisdiction_id)",
  ]) {
    assert.ok(details.includes(fragment), fragment);
  }
  assert.ok(
    migration.includes(
      "grant execute on function public.public_directory_card_details(uuid, uuid[]) to anon, authenticated;",
    ),
  );
  // The disposable-database proof pins exactly these bytes and proves the
  // rules against request_create itself.
  const proof = read("tests/dev-001-release6-db-proof.mjs");
  const digest = createHash("sha256").update(migration).digest("hex");
  assert.ok(proof.includes(`"${digest}"`), digest);
  for (const name of [
    '"RC-1 ',
    '"RC-2 ',
    '"RC-3 ',
    '"RC-4 ',
    '"RC-5 ',
    '"CARD-3 ',
  ]) {
    assert.ok(proof.includes(name), name);
  }
  assert.ok(
    proof.includes(
      "function verdicts(client, referral, modality, duration, starts)",
    ),
  );
  assert.ok(proof.includes('"rollback;",'));
});

test("17B2-3. the card's focus line is the specializations the attorney holds in the practice area the card names (the filtered one when held, else the first), joined as the reference joins them, in place of the headline; none held draws no focus line", () => {
  const focus = [
    {
      practiceArea: "Synthetic Employment",
      specializations: ["Synthetic wages", "Synthetic severance"],
    },
    { practiceArea: "Synthetic Housing", specializations: [] },
  ];
  assert.equal(
    card.cardFocusOf("Synthetic Employment", focus),
    "Synthetic wages · Synthetic severance",
  );
  assert.equal(card.cardFocusOf("Synthetic Housing", focus), null);
  assert.equal(card.cardFocusOf(null, focus), null);
  assert.equal(card.cardFocusOf("Synthetic Employment", null), null);
  const render = (props) =>
    renderToStaticMarkup(
      createElement(card.AttorneyCard, {
        entry: {
          attorneyId: id(501),
          displayName: "Synthetic Attorney",
          headline: "A synthetic headline that is not drawn",
          yearsExperience: 4,
          practiceAreas: ["Synthetic Employment", "Synthetic Housing"],
          availableNow: false,
          scheduledAvailability: true,
        },
        jurisdictionName: "Synthetic State",
        profileHref: `/attorneys/${id(501)}`,
        details: {
          nextWindowStart: null,
          offers: [],
          focus,
        },
        ...props,
      }),
    );
  const html = render({});
  // DEV-001 release 6 (pass 18g; owner decision #56) re-pin: the focus line
  // is labelled as focus areas the attorney chose, never a certification,
  // with the same specializations in the same order // DEV-001
  assert.ok(
    html.includes(
      '<p class="area">Synthetic Employment</p><p class="spec" title="Focus areas: Synthetic wages · Synthetic severance. Focus areas are chosen by the attorney. They are not verified certifications.">Focus areas: Synthetic wages · Synthetic severance</p>',
    ),
  );
  assert.doesNotMatch(html, /certified|verified speciali[sz]/i);
  assert.doesNotMatch(html, /synthetic headline/i);
  const housing = render({ filteredArea: "Synthetic Housing" });
  assert.ok(housing.includes('<p class="area">Synthetic Housing</p>'));
  assert.doesNotMatch(housing, /class="spec"/);
  // The attorney's own preview passes its focus beside the card read's.
  const preview = render({
    details: null,
    focus: [
      {
        practiceArea: "Synthetic Employment",
        specializations: ["Synthetic overtime"],
      },
    ],
  });
  // DEV-001 release 6 (pass 18g) re-pin: labelled the same way // DEV-001
  assert.ok(
    preview.includes(
      'title="Focus areas: Synthetic overtime. Focus areas are chosen by the attorney. They are not verified certifications."',
    ),
  );
  // DEV-001 release 6 (pass 18a) re-pin: the editor is the profile studio.
  assert.ok(
    flat(read("app/attorney/professional/profile-studio.tsx")).includes(
      "details={facts.details} focus={facts.focus ?? null} interactive={false}",
    ),
  );
  assert.ok(
    flat(read("src/presentation/preview-facts.ts")).includes(
      "practiceArea: m.practiceArea, specializations: m.heldSubcategories,",
    ),
  );
});

// ---------------------------------------------------------------------------
// A3: the chosen appointment carried through starting a legal matter
// ---------------------------------------------------------------------------

const SELECTION = selectionFrom({
  attorney: id(501),
  jurisdiction: id(601),
  availability: "any",
  page: "1",
  path: "scheduled",
});
const CHOICE = bookingChoiceFrom({
  option: "synthetic_video-30",
  slot: "202612031730",
  price: "7500-usd",
});

test("17B2-4. the legal-matter continuation carries the exact choice (option, start, price) beside the selection, checked and rebuilt; a malformed or repeated part is no continuation at all; without a choice it is exactly the earlier continuation", () => {
  assert.notEqual(SELECTION, null);
  assert.notEqual(CHOICE, null);
  const query = intakeContinuationQuery(SELECTION, CHOICE);
  assert.equal(
    query,
    `next=select&attorney=${id(501)}&jurisdiction=${id(601)}&availability=any&dpage=1&path=scheduled&option=synthetic_video-30&slot=202612031730&price=7500-usd`,
  );
  assert.equal(
    intakeContinuationQuery(SELECTION),
    `next=select&attorney=${id(501)}&jurisdiction=${id(601)}&availability=any&dpage=1&path=scheduled`,
  );
  const values = Object.fromEntries(new URLSearchParams(query));
  assert.deepEqual(intakeContinuationOf(values), SELECTION);
  assert.deepEqual(intakeChoiceOf(values), CHOICE);
  assert.deepEqual(intakeChoiceOf({ next: "select" }), NO_BOOKING_CHOICE);
  for (const broken of [
    { slot: "202612031730" },
    { option: "synthetic_video-30", slot: "202613011730" },
    { option: "synthetic_video-30", price: "75.00-usd" },
    { option: ["synthetic_video-30", "synthetic_audio-60"] },
  ]) {
    const value = {
      ...values,
      option: undefined,
      slot: undefined,
      price: undefined,
      ...broken,
    };
    assert.equal(intakeContinuationOf(value), null, JSON.stringify(broken));
    assert.equal(intakeChoiceOf(value), null, JSON.stringify(broken));
  }
  const form = new FormData();
  for (const [name, value] of new URLSearchParams(query)) {
    form.append(name, value);
  }
  assert.deepEqual(intakeChoiceOfForm(form), CHOICE);
  form.append("slot", "202612031800");
  assert.equal(intakeChoiceOfForm(form), null);
  // The way back is the selection path with the same choice.
  assert.equal(
    selectionPathWith(SELECTION, CHOICE),
    `/find-an-attorney/select?attorney=${id(501)}&jurisdiction=${id(601)}&availability=any&page=1&path=scheduled&option=synthetic_video-30&slot=202612031730&price=7500-usd`,
  );
});

test("17B2-5. every step of that route keeps the choice: the Review's 'Start a legal matter', the Legal matters start form's hidden fields, the start action's destination and the new legal matter's way back to the Review", () => {
  // DEV-001 release 6 (pass 18b) re-pin (the owner's direction: one booking
  // flow, no detour into the Legal matters area): the Review's legal matter
  // is answered inline, with the booking's checked selection and choice as
  // the form's hidden fields, and the action's destination is the Review of
  // exactly that selection and choice; the Legal matters route below still
  // keeps the choice for a matter started there.
  const review = flat(read("app/client/requests/new/page.tsx"));
  assert.doesNotMatch(review, /href=\{`\/client\/intakes\?/);
  assert.ok(
    review.includes(
      "<BookingMatterForm selectionFields={selectionFields(view.selection)} choiceFields={choiceFields} draft={matter.draft}",
    ),
  );
  assert.ok(
    review.includes(
      'const choiceFields = bookingChoiceQuery(view.choice).map((pair) => { const [name, value] = pair.split("="); return [name, value] as const; });',
    ),
  );
  const matterForm = flat(read("app/client/requests/new/forms.tsx"));
  assert.ok(
    matterForm.includes(
      '{selectionFields.map(([name, value]) => ( <input key={name} type="hidden" name={name} value={value} /> ))} {choiceFields.map(([name, value]) => ( <input key={name} type="hidden" name={name} value={value} /> ))}',
    ),
  );
  assert.match(
    flat(read("src/application/booking-matter.ts")),
    /destination: bookingReviewDestinationOf\(/,
  );
  const list = flat(read("app/client/intakes/page.tsx"));
  assert.ok(
    list.includes(
      "const choice = intakeChoiceOf(await searchParams) ?? NO_BOOKING_CHOICE;",
    ),
  );
  assert.ok(
    list.includes(
      "<StartIntakeForm prominent continuation={continuation} choice={choice} />",
    ),
  );
  const forms = flat(read("app/client/forms.tsx"));
  assert.ok(
    forms.includes(
      '{bookingChoiceQuery(choice).map((pair) => { const [name, value] = pair.split("="); return <input key={name} type="hidden" name={name} value={value} />; })}',
    ),
  );
  const actions = flat(read("app/client/actions.ts"));
  assert.ok(
    actions.includes(
      "const continuation = intakeContinuationOfForm(formData); const choice = intakeChoiceOfForm(formData);",
    ),
  );
  assert.ok(
    actions.includes(
      "continuation === null || choice === null ? `/client/intakes/${state.intakeId}` : `/client/intakes/${state.intakeId}?${intakeContinuationQuery(continuation, choice)}`,",
    ),
  );
  const intake = flat(read("app/client/intakes/[intake]/page.tsx"));
  assert.ok(
    intake.includes(
      "const choice = intakeChoiceOf(await searchParams) ?? NO_BOOKING_CHOICE;",
    ),
  );
  assert.ok(intake.includes("href={selectionPathWith(continuation, choice)}"));
  // The selection page goes on to the Review of exactly that choice.
  assert.ok(
    flat(read("app/(public)/find-an-attorney/select/page.tsx")).includes(
      "redirect(reviewSelectionPathOf(view.selection, view.choice));",
    ),
  );
});

// ---------------------------------------------------------------------------
// A4, A6: the filters apply at once; no request_slot_starts in the app
// ---------------------------------------------------------------------------

test("17B2-6. the directory's filters apply at once through the App Router (a radio change submits the AppForm, whose address is the filters' own) and the Search button is drawn only without script; the home page's legal-issue buttons each submit at once", () => {
  const filters = codeOf(read("src/presentation/directory-filters.tsx"));
  assert.ok(
    filters.includes(
      '<AppForm\n      ref={form}\n      action="/find-an-attorney"',
    ),
  );
  assert.ok(filters.includes("event.currentTarget.requestSubmit();"));
  assert.equal(filters.match(/type="submit"/g).length, 1);
  assert.match(
    filters,
    /<noscript>\s*<button className="btn btn-ink btn-sm" type="submit">\s*Search\s*<\/button>\s*<\/noscript>/,
  );
  const home = codeOf(read("src/presentation/home-available.tsx"));
  assert.ok(
    home.includes('<AppForm action="/#available" className="rz-seg-scroll">'),
  );
  assert.ok(home.includes('type="submit"\n              name="practice_area"'));
});

function filesUnder(path) {
  const root = new URL(path, appRoot);
  const out = [];
  for (const entry of readdirSync(root)) {
    const full = join(root.pathname, entry);
    if (statSync(full).isDirectory()) {
      out.push(...filesUnder(`${path}${entry}/`));
    } else {
      out.push(`${path}${entry}`);
    }
  }
  return out.sort();
}

test("17B2-7. no module of the app reads request_slot_starts any more (the Review checks the public booking starts); the database function stays for the proofs that read it", () => {
  for (const file of [...filesUnder("app/"), ...filesUnder("src/")].filter(
    (f) => /\.(?:ts|tsx)$/.test(f),
  )) {
    assert.doesNotMatch(
      codeOf(read(file)),
      /request_slot_starts|slotStarts\b/,
      file,
    );
  }
});

// ---------------------------------------------------------------------------
// B7: the public pages' persistent shell
// ---------------------------------------------------------------------------

const PUBLIC_PAGES = Object.freeze([
  "app/(public)/about/page.tsx",
  "app/(public)/attorneys/[attorney]/page.tsx",
  "app/(public)/contact/page.tsx",
  "app/(public)/disclosures/page.tsx",
  "app/(public)/find-an-attorney/help/page.tsx",
  "app/(public)/find-an-attorney/page.tsx",
  "app/(public)/find-an-attorney/select/page.tsx",
  "app/(public)/for-attorneys/page.tsx",
  "app/(public)/help/page.tsx",
  "app/(public)/how-it-works/page.tsx",
  "app/(public)/page.tsx",
  "app/(public)/privacy/page.tsx",
  "app/(public)/terms/page.tsx",
]);

test("17B2-8. the public pages live in the app/(public) route group, whose layout draws the persistent site frame once (the session from the trusted source, the header and the footer) and decides nothing; every public address is unchanged", () => {
  assert.deepEqual(
    filesUnder("app/(public)/").filter((f) => f.endsWith("/page.tsx")),
    PUBLIC_PAGES,
  );
  // The addresses: the group adds nothing to any of them.
  const url = (file) =>
    file
      .slice("app/(public)".length)
      .replace(/\/page\.tsx$/, "")
      .replace(/^$/, "/");
  assert.deepEqual(PUBLIC_PAGES.map(url), [
    "/about",
    "/attorneys/[attorney]",
    "/contact",
    "/disclosures",
    "/find-an-attorney/help",
    "/find-an-attorney",
    "/find-an-attorney/select",
    "/for-attorneys",
    "/help",
    "/how-it-works",
    "/",
    "/privacy",
    "/terms",
  ]);
  for (const file of PUBLIC_PAGES) {
    assert.equal(
      existsSync(new URL(file.replace("(public)/", ""), appRoot)),
      false,
      file,
    );
  }
  for (const route of [
    "app/(public)/attorneys/[attorney]/starts/route.ts",
    "app/(public)/attorneys/[attorney]/photo/[asset]/route.ts",
  ]) {
    assert.ok(existsSync(new URL(route, appRoot)), route);
  }
  // The dialog over the list still intercepts the profile's address.
  assert.ok(
    read("app/@modal/(.)attorneys/[attorney]/page.tsx").includes(
      'from "../../../(public)/attorneys/[attorney]/profile-screen.tsx";',
    ),
  );
  const layout = flat(read("app/(public)/layout.tsx"));
  for (const fragment of [
    "await connection();",
    "const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);",
    // DEV-001 release 6 (pass 18b) re-pin: the session, the account avatar
    // menu and the bell from one read of the standing (siteAccountFor, which
    // answers the same session siteSessionFor does); the bell streams in on
    // its own.
    "const account = await siteAccountFor(shell);",
    '<PublicShell session={account.session} signOut={signOut} account={ account.menu === null ? null : ( <AccountMenu view={account.menu} signOut={signOut} /> ) } bell={ account.bell === null ? null : ( <Suspense fallback={null}> {account.bell === "client" ? ( <ClientBell /> ) : ( <AttorneyBell variant="header" /> )} </Suspense> ) } > {children} </PublicShell>',
  ]) {
    assert.ok(layout.includes(fragment), fragment);
  }
  const siteSession = flat(read("app/site-session.ts"));
  assert.ok(
    siteSession.includes(
      'if (shell.session !== "authenticated") { return Object.freeze({ session: "anonymous", menu: null, bell: null }); } const standing = await resolveAccountStanding(ACCOUNT_STANDING_SOURCES); const session = siteSessionOf(standing);',
    ),
  );
  assert.doesNotMatch(
    layout,
    /redirect\(|notFound\(|searchParams|params|headers\(|cookies\(|\.rpc\(|process\.env/,
  );
});

test("17B2-9. inside the public shell a page's SitePage draws only its own sections: one header and one footer for the whole frame, and the page alone draws the whole frame outside it", () => {
  const page = createElement(
    chrome.SitePage,
    { session: "anonymous" },
    createElement("section", { id: "own" }, "Synthetic section"),
  );
  const inside = renderToStaticMarkup(
    createElement(chrome.PublicShell, { session: "anonymous" }, page),
  );
  assert.equal(inside.match(/<header\b/g).length, 1);
  assert.equal(inside.match(/<footer\b/g).length, 1);
  assert.equal(inside.match(/class="rz rz-site"/g).length, 1);
  assert.ok(inside.includes('<section id="own">Synthetic section</section>'));
  const alone = renderToStaticMarkup(page);
  assert.equal(alone.match(/<header\b/g).length, 1);
  assert.equal(alone.match(/<footer\b/g).length, 1);
});

// ---------------------------------------------------------------------------
// B9: the client workspace header and account block
// ---------------------------------------------------------------------------

test("17B2-10. the client workspace header (Main.dc.html, CX-01): for the admitted client My consultations with the pending count, the notification bell, the account's initials (the account page) and sign-out, in place of the account strip; anyone the layout's read does not admit sees the signed-in defaults", async () => {
  const view = account.clientAccountViewOf(
    "Synthetic Client Person",
    "client@example.invalid",
  );
  assert.deepEqual(view, {
    initials: "SC",
    name: "Synthetic Client Person",
    detail: "client@example.invalid",
  });
  assert.deepEqual(
    account.clientAccountViewOf(null, "client@example.invalid"),
    {
      initials: "C",
      name: "client@example.invalid",
      detail: "Client account",
    },
  );
  const signOut = async () => {};
  const render = (props) =>
    renderToStaticMarkup(
      createElement(
        count.ClientPendingCount,
        { pending: "2" },
        createElement(
          shell.ClientShell,
          {
            session: "authenticated",
            signOut,
            navigation: true,
            account: view,
            bell: createElement(
              "a",
              { className: "cx-bell", href: "/client/notifications" },
              "bell",
            ),
            ...props,
          },
          createElement("section", null, "Synthetic page"),
        ),
      ),
    );
  const html = render({});
  const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
  assert.ok(
    header.includes(
      '<a class="btn btn-quiet btn-sm" href="/client/consultations"><span>My consultations</span><span class="pill pending rz-hdr-pend">2 pending</span></a><a class="cx-bell" href="/client/notifications">bell</a><a class="btn btn-quiet btn-sm rz-hdr-me" href="/account" aria-label="Your account"><span class="ini rz-hdr-ini">SC</span></a>',
    ),
  );
  assert.match(
    header,
    /<form class="rz-hdr-out" action="[^"]*"><button[^>]*>Sign out<\/button><\/form>/,
  );
  assert.doesNotMatch(header, /Your workspace|>Account</);
  assert.doesNotMatch(html, /rz-acct/);
  // Not admitted: the signed-in defaults, no client controls.
  const other = render({ navigation: false });
  const otherHeader = other.slice(
    other.indexOf("<header"),
    other.indexOf("</header>"),
  );
  assert.ok(otherHeader.includes(">Your workspace</a>"));
  assert.doesNotMatch(otherHeader, /My consultations|rz-hdr-ini/);
  // The layout: no strip; the standing read only for the admitted client.
  const layout = flat(read("app/client/layout.tsx"));
  assert.doesNotMatch(layout, /SignedInStrip/);
  // DEV-001 release 6 (pass 18b) re-pin: the same one standing read, held
  // for the account avatar menu's destinations too.
  assert.ok(
    layout.includes(
      'const standing = open.status === "ready" ? await resolveAccountStanding(ACCOUNT_STANDING_SOURCES) : null; const summary = standing === null ? null : accountSummaryOf(standing, "client");',
    ),
  );
  assert.equal(layout.match(/resolveAccountStanding\(/g).length, 1);
  assert.doesNotMatch(
    layout,
    /redirect\(|requireSteppedUp|searchParams|cookies\(|headers\(/,
  );
  // DEV-001 release 6 (pass 18b): with the layout's account avatar menu, the
  // menu takes the place of the initials link and the sign-out form, after
  // the bell; the pending count is unchanged.
  const withMenu = render({
    menu: createElement("div", { className: "rz-am" }, "menu"),
  });
  const menuHeader = withMenu.slice(
    withMenu.indexOf("<header"),
    withMenu.indexOf("</header>"),
  );
  assert.ok(
    menuHeader.includes(
      '<span class="pill pending rz-hdr-pend">2 pending</span></a><a class="cx-bell" href="/client/notifications">bell</a><div class="rz-am">menu</div>',
    ),
  );
  assert.doesNotMatch(menuHeader, /rz-hdr-out|rz-hdr-me|>Sign out</);
});

test("17B2-11. the account block heads the client navigation (Client.dc.html cx-me): the initials, the name and the email address, from the layout's own read; without an account nothing is drawn there", () => {
  const view = account.clientAccountViewOf(
    "Synthetic Client Person",
    "client@example.invalid",
  );
  const html = renderToStaticMarkup(
    createElement(account.ClientNavigation, {
      area: "overview",
      account: view,
    }),
  );
  assert.ok(
    html.startsWith(
      '<nav class="cx-nav" data-rz="client.nav" aria-label="Your account"><div class="cx-me"><span class="cx-av" aria-hidden="true">SC</span><span class="rz-cx-me"><span class="sm l-fw600">Synthetic Client Person</span><span class="xs subtle">client@example.invalid</span></span></div>',
    ),
  );
  const bare = renderToStaticMarkup(
    createElement(account.ClientNavigation, { area: "overview" }),
  );
  assert.doesNotMatch(bare, /cx-me/);
  // Every client page still decides its own access on the server.
  for (const file of filesUnder("app/client/").filter((f) =>
    f.endsWith("/page.tsx"),
  )) {
    assert.match(read(file), /await connection\(\);/, file);
  }
});

// ---------------------------------------------------------------------------
// B10: the footer's Help link
// ---------------------------------------------------------------------------

test("17B2-12. the footer keeps 'Help & FAQ': the Help page now holds the reference's questions and answers (decision register row 37)", async () => {
  const help = chrome.SITE_FOOTER.find(
    (column) => column.heading === "Rosuno",
  ).links.find((link) => link.href === "/help");
  assert.equal(help.label, "Help & FAQ");
  const pages = codeOf(read("src/presentation/public-pages.tsx"));
  assert.ok(
    pages.includes(
      "<HelpTopics categories={HELP_CATEGORIES} topics={HELP_TOPICS} />",
    ),
  );
  assert.ok((pages.match(/question: "/g) ?? []).length >= 8);
  assert.ok(
    read("app/(public)/help/page.tsx").includes("return <HelpContent />;"),
  );
  // And the questions' accordion opens one answer at a time.
  const faq = codeOf(read("src/presentation/faq-list.tsx"));
  assert.ok(faq.includes("const [open, setOpen] = useState<number>(0);"));
  assert.ok(faq.includes("{on ? ("));
});
