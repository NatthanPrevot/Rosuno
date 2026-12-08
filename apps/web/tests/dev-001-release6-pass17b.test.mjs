// DEV-001 release 6, pass 17b (the owner's directives: the established
// attorney card, profile and scheduling presentation; decision register row
// 39: the exact date, time, length, type and price kept through the whole
// booking journey, never silently substituted, with the client told and a
// new choice required when anything changed; public listing distinguished
// from booking readiness).
//
// The journey's invariants across modules: the panel's Continue posts the
// exact choice, the sign-in continuation carries it unchanged, the Review
// reads exactly it and checks exactly that start and price, and the request
// is created with exactly that start; a start no longer offered or a price
// that changed is said and nothing is substituted or sent; the card, the
// panel and the Review share one set of price and time formatters; the
// profile opens as a dialog over a list through an intercepting route and as
// a page for a direct link; "Help me find an attorney" keeps a visitor's
// answers in the page only. Every attorney, client, legal matter, Referral,
// option code and amount is synthetic test data.
//
// DEV-001 release 6 (pass 17b2) re-pin: the public pages moved into the
// app/(public) route group (their addresses unchanged); every page path
// pinned here names its file there, exactly as before.

import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

import { appLinkNavigation, writeAppLink } from "./app-link-fixture.mjs";
import { continueBooking } from "../src/application/booking-continuation.ts";
import {
  panelPathOf,
  reviewSelectionPathOf,
} from "../src/application/booking-review.ts";
import {
  createConsultationRequest,
  requestReviewPathFor,
  requestReviewQueryOf,
  resolveRequestReview,
} from "../src/application/consultation-request.ts";
import { bookingChoiceOf, selectionOf } from "../src/application/discovery.ts";
import {
  bookingChoiceQuery,
  continuationOf,
  priceKeyOf,
  slotInstantOf,
} from "../src/application/sign-in-continuation.ts";
import {
  lengthPriceText,
  listPriceText,
  noticeText,
} from "../src/presentation/request-labels.ts";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const flat = (source) => codeOf(source).replace(/\s+/g, " ");

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-17b-"));
after(() => rmSync(directory, { recursive: true, force: true }));

// A client module transpiled with its imports relinked to exactly the given
// targets (each import must be one of them, and each target used).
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
const localTime = await import(
  transpiled("src/presentation/local-time.tsx", "local-time", {
    react,
    "react/jsx-runtime": jsxRuntime,
  })
);
const guided = await import(
  transpiled("src/presentation/guided-finder.tsx", "guided-finder", {
    "./app-link.tsx": writeAppLink(directory),
    "next/navigation": appLinkNavigation(directory),
    react,
    "react/jsx-runtime": jsxRuntime,
  })
);

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ACCOUNT = id(101);
const USER = id(201);
const CLIENT = id(301);
const INTAKE = id(401);
const ATTORNEY = id(501);
const JURISDICTION = id(601);
const REFERRAL = id(801);
const REQUEST = id(901);
const rows = (list) => ({ kind: "rows", rows: list });
const UNREADABLE = Object.freeze({ kind: "unreadable" });
const iso = (text) => new Date(text).toISOString();

// The synthetic attorney's offers and bookable starts: 30 minutes by video
// at 90.00 (USD here, so the shared formatters' text can be read), with
// starts beyond the old bound of 20 a day.
const STARTS = Array.from({ length: 30 }, (_, n) => {
  const start = Date.parse("2026-11-20T14:00:00Z") + n * 30 * 60_000;
  return {
    slot_start: new Date(start).toISOString(),
    slot_end: new Date(start + 30 * 60_000).toISOString(),
  };
});
const CHOSEN = STARTS[24].slot_start;

function previewRow(listed = 9000) {
  return {
    outcome: "priced",
    attorney_listed_price_minor: listed,
    client_fee_minor: 500,
    tax_or_other_required_fee_minor: 0,
    total_client_amount_minor: listed + 500,
    currency_code: "USD",
    quote_validity_seconds: 900,
  };
}

// The Review's and the request creation's sources, answering as the
// database's own functions do (consultation-request.test.mjs holds the full
// matrix; this harness follows one journey).
function harness(overrides = {}) {
  const calls = [];
  const state = {
    starts: STARTS,
    listed: 9000,
    ...overrides,
  };
  const clientIntake = {
    session: { currentSubject: async () => ACCOUNT },
    contexts: { contextsOf: async () => ["client"] },
    account: {
      currentAccount: async () => ({
        kind: "user",
        id: ACCOUNT,
        emailConfirmedAt: "2026-11-01T00:00:00Z",
      }),
    },
    reads: async () => ({
      usersOf: async () =>
        rows([{ id: USER, auth_user_id: ACCOUNT, account_state: "active" }]),
      clientProfilesOf: async () => rows([{ id: CLIENT, user_id: USER }]),
      intakesOf: async () => rows([]),
      intakeOf: async () => rows([]),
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
    session: { currentSubject: async () => ACCOUNT },
    clientIntake,
    reads: async () => ({
      review: async () =>
        rows([
          {
            referral_id: REFERRAL,
            attorney_display_name: "Synthetic Attorney",
            request_path: "scheduled",
            request_id: null,
            requestable: true,
            message_maximum_characters: null,
          },
        ]),
      options: async () =>
        rows([{ modality: "synthetic_video", duration_minutes: 30 }]),
      booking: async () =>
        rows([
          {
            referral_id: REFERRAL,
            attorney_id: ATTORNEY,
            jurisdiction_id: JURISDICTION,
            request_path: "scheduled",
            requestable: true,
          },
        ]),
      bookingStarts: async (input) => {
        calls.push(["bookingStarts", input]);
        return state.starts === null
          ? UNREADABLE
          : rows(
              state.starts.filter(
                (start) =>
                  Date.parse(start.slot_start) >= Date.parse(input.from) &&
                  Date.parse(start.slot_start) < Date.parse(input.to),
              ),
            );
      },
      preview: async (input) => {
        calls.push(["preview", input]);
        return rows([previewRow(state.listed)]);
      },
      request: async () => rows([]),
      intakeRequests: async () => rows([]),
      environmentIdentity: async () =>
        rows([{ environment_class: "development", project_ref: null }]),
    }),
    writes: async () => ({
      createRequest: async (input) => {
        calls.push(["createRequest", input]);
        return {
          kind: "answer",
          outcome: "created",
          requestId: REQUEST,
          problem: null,
        };
      },
      withdrawRequest: async () => ({ kind: "answer", outcome: "withdrawn" }),
    }),
    environment: () => ({
      configuredClass: "development",
      expectedProjectRef: null,
    }),
  };
  return { sources, calls };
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

// The panel's Continue form for the chosen offer and start (the selection's
// own fields, then the option, the price shown and the start as a UTC
// minute, as booking-panel.tsx posts them).
const PANEL_FIELDS = Object.freeze({
  attorney: ATTORNEY,
  jurisdiction: JURISDICTION,
  availability: "any",
  page: "1",
  path: "scheduled",
  option: "synthetic_video-30",
  price: "9000-usd",
  slot: "202611210200",
});

// The query values of an address ("/path?a=1&b=2").
function valuesOf(address) {
  const query = address.slice(address.indexOf("?") + 1);
  return Object.fromEntries(query.split("&").map((pair) => pair.split("=")));
}

test("17B-1. the selection is carried exactly: the panel's Continue posts the option, the start and the price shown; a visitor's sign-in continuation and the Review's address carry exactly those values; the Review reads exactly them and the request is created with exactly that start", async () => {
  // The start the panel chose, as its UTC minute.
  assert.equal(slotInstantOf(PANEL_FIELDS.slot), CHOSEN);
  // A visitor: sign-in, then the exact choice.
  const anonymous = { session: { currentSubject: async () => null } };
  const { destination } = await continueBooking(anonymous, form(PANEL_FIELDS));
  assert.ok(destination.startsWith("/sign-in?continuation="), destination);
  const continuation = decodeURIComponent(
    destination.slice("/sign-in?continuation=".length),
  );
  assert.equal(continuationOf(continuation), continuation);
  const carried = valuesOf(continuation);
  assert.deepEqual(bookingChoiceOf(carried), {
    option: "synthetic_video-30",
    day: null,
    slot: PANEL_FIELDS.slot,
    price: "9000-usd",
  });
  const selection = selectionOf(carried);
  assert.equal(selection.attorneyId, ATTORNEY);
  assert.equal(selection.requestPath, "scheduled");
  // The Review of the choice (no legal matter yet) and the panel's Edit
  // carry exactly the same choice.
  const choice = bookingChoiceOf(carried);
  const review = reviewSelectionPathOf(selection, choice);
  assert.deepEqual(bookingChoiceOf(valuesOf(review)), choice);
  assert.match(
    panelPathOf(selection, choice),
    new RegExp(
      `^/attorneys/${ATTORNEY}\\?jurisdiction=${JURISDICTION}&availability=any&page=1&book=scheduled&length=30&type=synthetic_video&time=${PANEL_FIELDS.slot}$`,
    ),
  );
  // The recorded Referral's Review, with the choice as the selection's next
  // step builds it, reads exactly that option, start and price.
  const address = [
    requestReviewPathFor(REFERRAL),
    ...bookingChoiceQuery(choice),
  ].join("&");
  const query = requestReviewQueryOf(valuesOf(address));
  assert.deepEqual(query, {
    referralId: REFERRAL,
    option: { modality: "synthetic_video", durationMinutes: 30 },
    slotStart: CHOSEN,
    price: { minor: 9000, currency: "USD" },
  });
  const { sources, calls } = harness();
  const view = await resolveRequestReview(sources, query);
  assert.equal(view.status, "ready");
  assert.equal(view.notice, null);
  assert.equal(view.slotStart, CHOSEN);
  assert.deepEqual(view.option, {
    modality: "synthetic_video",
    durationMinutes: 30,
  });
  assert.deepEqual(view.price, { minor: 9000, currency: "USD" });
  // The 25th start of the day (beyond the old bound of 20) is checked by
  // the public starts read around exactly that start.
  const asked = calls.find((call) => call[0] === "bookingStarts")[1];
  assert.equal(asked.attorneyId, ATTORNEY);
  assert.equal(asked.jurisdictionId, JURISDICTION);
  assert.ok(Date.parse(asked.from) <= Date.parse(CHOSEN));
  assert.ok(Date.parse(asked.to) > Date.parse(CHOSEN));
  // Send posts what the Review shows, and the request is created with
  // exactly that start.
  const sent = harness();
  assert.deepEqual(
    await createConsultationRequest(
      sent.sources,
      form({
        referral: REFERRAL,
        path: "scheduled",
        modality: view.option.modality,
        duration: String(view.option.durationMinutes),
        slot: view.slotStart,
        price: priceKeyOf(view.quote.listedPriceMinor, view.quote.currency),
        total: priceKeyOf(view.quote.totalMinor, view.quote.currency),
      }),
    ),
    { status: "created", requestId: REQUEST },
  );
  assert.deepEqual(sent.calls.at(-1), [
    "createRequest",
    {
      referralId: REFERRAL,
      path: "scheduled",
      modality: "synthetic_video",
      durationMinutes: 30,
      slotStart: CHOSEN,
      message: null,
    },
  ]);
  // A choice the continuation could not rebuild exactly leads nowhere: a
  // scheduled choice without its start, a Talk Now choice with one, no
  // price, or a value posted twice.
  for (const fields of [
    { ...PANEL_FIELDS, slot: "" },
    { ...PANEL_FIELDS, path: "instant" },
    { ...PANEL_FIELDS, price: "" },
    { ...PANEL_FIELDS, slot: [PANEL_FIELDS.slot, "202611201430"] },
    { ...PANEL_FIELDS, slot: "2026-11-20T16:00:00Z" },
  ]) {
    assert.deepEqual(await continueBooking(anonymous, form(fields)), {
      destination: null,
    });
  }
});

test("17B-2. no silent substitution: a start no longer offered is said on the Review and on Send with the chosen start kept, no other start is chosen, no quote is asked for and nothing is created; a start that cannot be checked is never assumed", async () => {
  const query = requestReviewQueryOf({
    referral: REFERRAL,
    option: "synthetic_video-30",
    slot: PANEL_FIELDS.slot,
    price: "9000-usd",
  });
  const gone = STARTS.filter((start) => start.slot_start !== CHOSEN);
  for (const [overrides, kind] of [
    [{ starts: gone }, "slot-unavailable"],
    [{ starts: [] }, "slot-unavailable"],
    [{ starts: null }, "unverified"],
  ]) {
    const { sources, calls } = harness(overrides);
    const view = await resolveRequestReview(sources, query);
    assert.deepEqual(view.notice, { kind }, kind);
    assert.equal(view.slotStart, CHOSEN);
    assert.equal(view.quote, null);
    assert.equal(
      calls.some((call) => call[0] === "preview"),
      false,
    );
    const sent = harness(overrides);
    const state = await createConsultationRequest(
      sent.sources,
      form({
        referral: REFERRAL,
        path: "scheduled",
        modality: "synthetic_video",
        duration: "30",
        slot: CHOSEN,
        price: "9000-usd",
        total: "9500-usd",
      }),
    );
    assert.deepEqual(
      state,
      { status: kind === "unverified" ? "unavailable" : "slot-unavailable" },
      kind,
    );
    assert.equal(
      sent.calls.some((call) => call[0] === "createRequest"),
      false,
    );
  }
  // The sources hold no path that picks a start for the client: the bound
  // list of 20 starts and its read are gone from the Review and its adapter.
  for (const file of [
    "src/application/consultation-request.ts",
    "src/infrastructure/requests/consultation-request-adapter.ts",
    "app/client/requests/new/page.tsx",
    "app/client/requests/new/forms.tsx",
  ]) {
    const code = codeOf(read(file));
    assert.doesNotMatch(code, /request_slot_starts|slotStarts\b/, file);
    assert.doesNotMatch(code, /starts\[0\]|slots\[0\]|\.slice\(0, 20\)/, file);
  }
  // The panel never replaces a time that is no longer open: it clears it
  // and says so (the reference's T4 rule), and its month's starts are read
  // once per option and month without a read cancelling itself.
  const panel = flat(read("src/presentation/booking-panel.tsx"));
  assert.match(
    panel,
    /if \(slot !== null && !daySlots\.includes\(slot\)\) \{ const time = zonedText\(slot, "slot-plain", zone\); setSlot\(null\); setSlotNote\( `The \$\{time\} time is no longer open for \$\{length\} min\. Your length, type and date are kept — please choose another time\.`, \);/,
  );
  assert.doesNotMatch(panel, /setSlot\((?!null\)|start\))/);
  // DEV-001 release 6 staging fixes (P3) re-pin: the read also follows the
  // panel's time-change mode (its own route for the client's starts).
  assert.match(
    panel,
    /\}, \[ startsKey, zoneReady, attempt, attorneyId, jurisdictionId, changing, timeChange, \]\);/,
  );
});

test("17B-3. a change is said: a price that changed since it was shown is a notice from the shown price to the new one, on the Review and on Send, and nothing is sent; every notice says that nothing has been sent", async () => {
  const query = requestReviewQueryOf({
    referral: REFERRAL,
    option: "synthetic_video-30",
    slot: PANEL_FIELDS.slot,
    price: "9000-usd",
  });
  const { sources } = harness({ listed: 9500 });
  const view = await resolveRequestReview(sources, query);
  assert.deepEqual(view.notice, {
    kind: "price-changed",
    from: { minor: 9000, currency: "USD" },
    to: { minor: 9500, currency: "USD" },
  });
  assert.equal(view.slotStart, CHOSEN);
  assert.equal(
    noticeText(view.notice),
    "The price for this consultation changed from $90 to $95. Nothing has been sent. Review the new price and choose again.",
  );
  const sent = harness({ listed: 9500 });
  assert.deepEqual(
    await createConsultationRequest(
      sent.sources,
      form({
        referral: REFERRAL,
        path: "scheduled",
        modality: "synthetic_video",
        duration: "30",
        slot: CHOSEN,
        price: "9000-usd",
        total: "9500-usd",
      }),
    ),
    { status: "price-changed" },
  );
  assert.equal(
    sent.calls.some((call) => call[0] === "createRequest"),
    false,
  );
  for (const notice of [
    { kind: "incomplete" },
    { kind: "option-unavailable" },
    { kind: "slot-unavailable" },
    { kind: "unverified" },
    view.notice,
  ]) {
    assert.match(noticeText(notice), /Nothing has been sent\./, notice.kind);
  }
  assert.equal(
    noticeText({ kind: "slot-unavailable" }),
    "This time is no longer available. Nothing has been sent. Your length and type are kept — choose another time.",
  );
  // The Review shows the notice with the panel to choose again, and Send
  // refreshes the Review after a change (router.refresh), never retrying.
  const page = flat(read("app/client/requests/new/page.tsx"));
  assert.match(page, /\{noticeText\(notice\)\}/);
  const forms = flat(read("app/client/requests/new/forms.tsx"));
  assert.match(forms, /slot-unavailable/);
  assert.match(forms, /price-changed/);
  assert.match(forms, /router\.refresh\(\)/);
});

test("17B-4. the card, the panel, the profile and the Review share one set of formatters: the listed price ('$90', 'from $X'), the consultation time ('Thu, Dec 3 · 9:30 AM PST') and the named zone; no page says 'Times are in UTC'", () => {
  assert.equal(listPriceText(9000, "USD"), "$90");
  assert.equal(listPriceText(9250, "USD"), "$92.50");
  assert.equal(
    lengthPriceText([
      { minor: 7500, currency: "USD" },
      { minor: 7500, currency: "USD" },
    ]),
    "$75",
  );
  assert.equal(
    lengthPriceText([
      { minor: 7500, currency: "USD" },
      { minor: 7000, currency: "USD" },
    ]),
    "from $70",
  );
  assert.equal(lengthPriceText([]), null);
  const at = "2026-12-03T17:30:00Z";
  const zone = "America/Los_Angeles";
  assert.equal(
    localTime.zonedText(at, "slot", zone),
    "Thu, Dec 3 · 9:30 AM PST",
  );
  assert.equal(
    localTime.zonedText(at, "slot-plain", zone),
    "Thu, Dec 3 · 9:30 AM",
  );
  assert.equal(
    localTime.zonedText(at, "slot-short", zone),
    "Thu Dec 3 · 9:30 AM PST",
  );
  assert.equal(
    localTime.utcFallbackText(at, "slot"),
    "Thu, Dec 3 · 5:30 PM UTC",
  );
  // Each surface takes the shared formatters and formats no price itself.
  const card = codeOf(read("src/presentation/attorney-card.tsx"));
  assert.match(
    card,
    /import \{ lengthPriceText, modalityText \} from "\.\/request-labels\.ts";/,
  );
  assert.match(card, /<LocalTime at=\{next\} style="slot-short" \/>/);
  const panel = codeOf(read("src/presentation/booking-panel.tsx"));
  assert.match(
    panel,
    /import \{ zonedText, zoneLabelText \} from "\.\/local-time\.tsx";/,
  );
  assert.match(
    flat(panel),
    // DEV-001 release 6 staging fixes (P4): also the hold period's words.
    /import \{ lengthPriceText, listPriceText, modalityText, responseWindowText, \} from "\.\/request-labels\.ts";/,
  );
  const profile = codeOf(read("src/presentation/attorney-profile.tsx"));
  assert.match(
    profile,
    /price: listPriceText\(offer\.listedPriceMinor, offer\.currency\)/,
  );
  const review = codeOf(read("app/client/requests/new/page.tsx"));
  // DEV-001 release 6 staging fixes (P4 4.6) re-pin: the same "slot"
  // formatter, through the dual-zone line.
  assert.match(
    review,
    /<DualZoneTime\s+at=\{slotStart\}\s+otherZone=\{attorneyZone\}\s+otherName=\{attorneyFirst\}\s+style="slot"\s+\/>/,
  );
  assert.match(review, /<LocalZoneLabel named \/>/);
  for (const [file, code] of [
    ["attorney-card.tsx", card],
    ["booking-panel.tsx", panel],
    ["attorney-profile.tsx", profile],
    ["requests/new/page.tsx", review],
  ]) {
    assert.doesNotMatch(code, /Intl\.NumberFormat|toLocaleString/, file);
  }
  for (const file of [
    "src/presentation/attorney-card.tsx",
    "src/presentation/attorney-card-choice.tsx",
    "src/presentation/booking-panel.tsx",
    "src/presentation/attorney-profile.tsx",
    "app/client/requests/new/page.tsx",
    "app/client/requests/new/forms.tsx",
    "app/(public)/attorneys/[attorney]/profile-screen.tsx",
  ]) {
    assert.doesNotMatch(read(file), /Times are in UTC/, file);
  }
});

test("17B-5. the profile opens as a dialog over the list through an intercepting route (Escape and the scrim close it, focus stays inside and returns) and as a fixed-height page for a direct link; both draw the same profile screen", () => {
  for (const file of [
    "app/@modal/default.tsx",
    "app/@modal/page.tsx",
    "app/@modal/[...rest]/page.tsx",
    "app/@modal/(.)attorneys/[attorney]/page.tsx",
    "app/(public)/attorneys/[attorney]/page.tsx",
    "app/(public)/attorneys/[attorney]/profile-screen.tsx",
  ]) {
    assert.ok(existsSync(new URL(file, appRoot)), file);
  }
  for (const file of [
    "app/@modal/default.tsx",
    "app/@modal/page.tsx",
    "app/@modal/[...rest]/page.tsx",
  ]) {
    assert.match(flat(read(file)), /return null;/, file);
  }
  const layout = flat(read("app/layout.tsx"));
  assert.match(layout, /<main>\{children\}<\/main> ?\{modal\}/);
  const modalPage = flat(read("app/@modal/(.)attorneys/[attorney]/page.tsx"));
  assert.match(modalPage, /<ProfileModal/);
  assert.match(modalPage, /frame="modal"/);
  const page = flat(read("app/(public)/attorneys/[attorney]/page.tsx"));
  assert.match(page, /<ProfileScreen/);
  assert.match(page, /frame="page"/);
  const modal = flat(read("src/presentation/profile-modal.tsx"));
  assert.match(modal, /event\.key === "Escape"/);
  assert.match(modal, /router\.back\(\)/);
  assert.match(modal, /event\.key !== "Tab"/);
  assert.match(modal, /classList\.add\("rz-modal-open"\)/);
  assert.match(modal, /classList\.remove\("rz-modal-open"\)/);
  const profile = flat(read("src/presentation/attorney-profile.tsx"));
  assert.match(
    profile,
    /\{\.\.\.\(frame === "modal" \? \{ id: "pm-dialog", role: "dialog", "aria-modal": true, "aria-label": `\$\{name\} — attorney profile and booking`, \}/,
  );
  const css = read("app/styles/booking.css");
  assert.match(
    css,
    /\.rz \.rz-profile \.pm2\.rz-pfv-page \{\n {2}width: 100%;\n {2}margin-top: 14px;\n {2}height: min\(860px, calc\(100vh - 160px\)\);/,
  );
  assert.match(css, /html\.rz-modal-open \{\n {2}overflow: hidden;\n\}/);
});

test("17B-6. 'Help me find an attorney' works for a visitor as a pre-filter of the directory that is not saved: the answers stay in the page, open the directory with only what was answered, and are saved as a legal matter only after sign-in", () => {
  assert.equal(
    guided.guidedDirectoryHref({
      area: null,
      jurisdiction: null,
      timing: null,
    }),
    "/find-an-attorney",
  );
  assert.equal(
    guided.guidedDirectoryHref({
      area: id(203),
      jurisdiction: JURISDICTION,
      timing: "asap",
    }),
    `/find-an-attorney?jurisdiction=${JURISDICTION}&practice_area=${id(203)}&availability=instant`,
  );
  assert.equal(
    guided.guidedDirectoryHref({
      area: null,
      jurisdiction: JURISDICTION,
      timing: "schedule",
    }),
    `/find-an-attorney?jurisdiction=${JURISDICTION}&availability=scheduled`,
  );
  assert.equal(
    guided.guidedDirectoryHref({
      area: id(203),
      jurisdiction: null,
      timing: "either",
    }),
    `/find-an-attorney?practice_area=${id(203)}`,
  );
  // Nothing is stored, sent or posted from the page.
  const finder = codeOf(read("src/presentation/guided-finder.tsx"));
  assert.doesNotMatch(
    finder,
    /fetch\(|localStorage|sessionStorage|document\.cookie|"use server"|<form|FormSubmit|action=/,
  );
  assert.match(
    finder,
    /const finish = \(\) => router\.push\(guidedDirectoryHref\(answers\)\);/,
  );
  assert.match(finder, /: "\/sign-in\?continuation=%2Fclient%2Fintakes"/);
  const help = codeOf(read("app/(public)/find-an-attorney/help/page.tsx"));
  assert.doesNotMatch(help, /writes|createIntake|insert|\.rpc\(/);
  assert.match(help, /<GuidedFinder/);
});
