// Discovery to sign-in handoff (MVP-001 S5; MBS section 18.1: discovery moves
// into the authenticated workflow without operator intervention; MBS section
// 18.6: manipulated state is refused).
//
// Pure and dependency-light, so the sign-in page can use it as well as the
// server. A continuation is never a free destination: one that exists is the
// attorney selection page, and only with its own parameters (an attorney id,
// a jurisdiction id, an optional practice-area id, one of three availability
// filters, a page number and, DEV-001 pass 6, the optional request path the
// card chose and the client's optional offer refinements). Every value is checked and the path is rebuilt
// from the checked values, so nothing the browser sends is ever echoed into
// a redirect. Anything else answers null, and sign-in then goes to the fixed
// workspace route.
//
// DEV-001 pass 10 (PASS3 C-PROF-1): a selection made in the profile's
// booking panel also carries the panel's choice (an option, written as the
// Review page's own option value, and an optional calendar date), which
// travels separately from the selection: it is never a filter, the selection
// never records it, and the Review page checks it again (an option only
// ever chooses one of the options the database prices there, a date only
// opens its calendar). Each is checked and rebuilt like the rest.
//
// DEV-001 release 6 (pass 17b; decision register row 39: the exact selected
// date, time, duration, consultation type and applicable pricing stay
// consistent throughout the booking journey): the panel's choice also
// carries the exact start chosen (a UTC instant written as "YYYYMMDDHHMM")
// and the listed price shown with it ("<minor units>-<currency>"), so the
// Review page can show exactly that choice and say so when either changed;
// both are checked and rebuilt like the rest, and the Review page decides
// everything again on the server.
//
// DEV-001: without a continuation, sign-in goes to the fixed workspace route,
// which decides on the server, from existing reads only, which workspace the
// signed-in user lands on (src/application/workspace-routing.ts). The other
// continuation that exists is a protected page's own path (a fixed area and
// plain segments, rebuilt from the checked segments): a signed-out visitor
// of a protected page signs in and returns to it, and that page decides its
// own access again.

import { isOneOf, isUuid } from "./professional-records.ts";

export const SELECTION_PATH = "/find-an-attorney/select";

// DEV-001: the fixed destination of a sign-in without a continuation.
export const WORKSPACE_PATH = "/workspace";

// The sign-in query value and form field that carry a continuation.
export const CONTINUATION_FIELD = "continuation";

export const AVAILABILITY_FILTERS = Object.freeze([
  "any",
  "instant",
  "scheduled",
] as const);
export type AvailabilityFilter = (typeof AVAILABILITY_FILTERS)[number];

// Directory pages run from 1 to 25 (the database's own bound).
export const MAX_DIRECTORY_PAGE = 25;

// DEV-001 pass 6: the request path a card's Talk now or Schedule chose. It
// travels separately from the availability filter (query key "path"): the
// filter is only ever the one the client saw on the page the attorney was
// chosen from, which the database re-derives and records as the client's
// narrowing.
export const SELECTION_REQUEST_PATHS = Object.freeze([
  "instant",
  "scheduled",
] as const);
export type SelectionRequestPath = (typeof SELECTION_REQUEST_PATHS)[number];

// DEV-001 pass 6: the client's offer refinements of the directory (an
// offered type, an offered length in minutes, and a listed-price ceiling in
// minor units), each optional; the database checks each again against the
// platform and fee policies and records them on the presentation rows.
export type Refinements = {
  readonly modality: string | null;
  readonly durationMinutes: number | null;
  readonly maxPriceMinor: number | null;
};

export const NO_REFINEMENTS: Refinements = Object.freeze({
  modality: null,
  durationMinutes: null,
  maxPriceMinor: null,
});

const MODALITY = /^[a-z][a-z0-9_]{1,31}$/;
// A positive integer written plainly (no sign, no leading zero).
const PLAIN_INTEGER = /^[1-9][0-9]{0,12}$/;

// The refinements from separated values (each absent or empty for none), or
// null when any value is present but malformed (never broadened).
export function refinementsFrom(values: {
  readonly modality?: unknown;
  readonly duration?: unknown;
  readonly max_price?: unknown;
}): Refinements | null {
  const absent = (value: unknown) => value === undefined || value === "";
  const modality = absent(values.modality)
    ? null
    : typeof values.modality === "string" && MODALITY.test(values.modality)
      ? values.modality
      : undefined;
  const integer = (value: unknown, max: number) => {
    if (absent(value)) {
      return null;
    }
    if (typeof value !== "string" || !PLAIN_INTEGER.test(value)) {
      return undefined;
    }
    const number = Number(value);
    return number <= max ? number : undefined;
  };
  const duration = integer(values.duration, 1440);
  const price = integer(values.max_price, 1_000_000_000_000);
  if (modality === undefined || duration === undefined || price === undefined) {
    return null;
  }
  return modality === null && duration === null && price === null
    ? NO_REFINEMENTS
    : Object.freeze({
        modality,
        durationMinutes: duration,
        maxPriceMinor: price,
      });
}

// The refinements as query parts (only those given), in a fixed order.
export function refinementQuery(refinements: Refinements): readonly string[] {
  return [
    ...(refinements.modality === null
      ? []
      : [`modality=${refinements.modality}`]),
    ...(refinements.durationMinutes === null
      ? []
      : [`duration=${refinements.durationMinutes}`]),
    ...(refinements.maxPriceMinor === null
      ? []
      : [`max_price=${refinements.maxPriceMinor}`]),
  ];
}

export function hasRefinements(refinements: Refinements): boolean {
  return (
    refinements.modality !== null ||
    refinements.durationMinutes !== null ||
    refinements.maxPriceMinor !== null
  );
}

export type Selection = {
  readonly attorneyId: string;
  readonly jurisdictionId: string;
  readonly practiceAreaId: string | null;
  // The availability filter of the page the attorney was chosen from.
  readonly availability: AvailabilityFilter;
  readonly page: number;
  // The request path the card chose, or null (the selection page asks).
  readonly requestPath: SelectionRequestPath | null;
  // DEV-001 pass 6: the offer refinements of the page the attorney was
  // chosen from.
  readonly refinements: Refinements;
};

const SELECTION_KEYS = Object.freeze([
  "attorney",
  "jurisdiction",
  "practice_area",
  "availability",
  "page",
  "path",
  "modality",
  "duration",
  "max_price",
]);

// DEV-001 pass 10: the booking panel's choice keys a continuation may carry
// (DEV-001 release 6, pass 17b: and the exact start and the price shown).
const CHOICE_KEYS = Object.freeze(["option", "day", "slot", "price"]);

// A page number written plainly: 1 to 25, no sign, no leading zero.
export function directoryPageOf(value: unknown): number | null {
  if (typeof value !== "string" || !/^[1-9][0-9]?$/.test(value)) {
    return null;
  }
  const page = Number(value);
  return page <= MAX_DIRECTORY_PAGE ? page : null;
}

// One selection from already-separated values, or null unless every value is
// valid: practice_area, path and the refinements may be absent or empty,
// everything else is required.
export function selectionFrom(values: {
  readonly attorney?: unknown;
  readonly jurisdiction?: unknown;
  readonly practice_area?: unknown;
  readonly availability?: unknown;
  readonly page?: unknown;
  readonly path?: unknown;
  readonly modality?: unknown;
  readonly duration?: unknown;
  readonly max_price?: unknown;
}): Selection | null {
  // An optional value is absent (undefined or empty) or valid; anything
  // else, null included, makes the whole selection invalid.
  const absent = (value: unknown) => value === undefined || value === "";
  const practiceArea = absent(values.practice_area)
    ? null
    : isUuid(values.practice_area)
      ? values.practice_area
      : undefined;
  const requestPath = absent(values.path)
    ? null
    : isOneOf(SELECTION_REQUEST_PATHS, values.path)
      ? values.path
      : undefined;
  const page = directoryPageOf(values.page);
  const refinements = refinementsFrom(values);
  if (
    !isUuid(values.attorney) ||
    !isUuid(values.jurisdiction) ||
    practiceArea === undefined ||
    !isOneOf(AVAILABILITY_FILTERS, values.availability) ||
    page === null ||
    requestPath === undefined ||
    refinements === null
  ) {
    return null;
  }
  return Object.freeze({
    attorneyId: values.attorney,
    jurisdictionId: values.jurisdiction,
    practiceAreaId: practiceArea,
    availability: values.availability,
    page,
    requestPath,
    refinements,
  });
}

// The canonical selection path, rebuilt from checked values only.
export function selectionPath(selection: Selection): string {
  const query = [
    `attorney=${selection.attorneyId}`,
    `jurisdiction=${selection.jurisdictionId}`,
    ...(selection.practiceAreaId === null
      ? []
      : [`practice_area=${selection.practiceAreaId}`]),
    `availability=${selection.availability}`,
    `page=${selection.page}`,
    ...(selection.requestPath === null
      ? []
      : [`path=${selection.requestPath}`]),
    ...refinementQuery(selection.refinements),
  ];
  return `${SELECTION_PATH}?${query.join("&")}`;
}

// DEV-001 pass 10 (PASS3 C-PROF-1): the profile booking panel's choice.
export type BookingChoice = {
  // The Review page's option value ("modality-duration"), or null.
  readonly option: string | null;
  // A calendar date ("YYYY-MM-DD") the Review page's calendar opens on, or
  // null.
  readonly day: string | null;
  // DEV-001 release 6 (pass 17b): the exact start chosen, a UTC instant
  // written "YYYYMMDDHHMM" (slotKeyOf), or null.
  readonly slot: string | null;
  // DEV-001 release 6 (pass 17b): the listed price shown with the choice,
  // "<minor units>-<currency, lower case>" (priceKeyOf), or null.
  readonly price: string | null;
};

export const NO_BOOKING_CHOICE: BookingChoice = Object.freeze({
  option: null,
  day: null,
  slot: null,
  price: null,
});

const BOOKING_OPTION = /^[a-z][a-z0-9_]{1,31}-[1-9][0-9]{0,3}$/;
const CALENDAR_DAY = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
// DEV-001 release 6 (pass 17b): a UTC minute, digits only (the
// continuation's characters), and a listed price with its currency.
const SLOT_KEY = /^([0-9]{4})([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})$/;
const PRICE_KEY = /^([1-9][0-9]{0,12})-([a-z]{3})$/;
const MAX_PRICE_MINOR = 1_000_000_000_000;

// The instant a slot key names (an ISO 8601 UTC string), or null when the
// value is not a real UTC minute written "YYYYMMDDHHMM".
export function slotInstantOf(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const match = SLOT_KEY.exec(value);
  if (match === null) {
    return null;
  }
  const [year, month, date, hour, minute] = match.slice(1).map(Number);
  const at = new Date(Date.UTC(year, month - 1, date, hour, minute));
  return at.getUTCFullYear() === year &&
    at.getUTCMonth() === month - 1 &&
    at.getUTCDate() === date &&
    at.getUTCHours() === hour &&
    at.getUTCMinutes() === minute
    ? at.toISOString()
    : null;
}

// An instant's slot key ("YYYYMMDDHHMM" in UTC), or null when it is not an
// instant on a whole minute.
export function slotKeyOf(instant: string): string | null {
  const at = new Date(instant);
  const time = at.getTime();
  if (Number.isNaN(time) || time % 60000 !== 0) {
    return null;
  }
  const iso = at.toISOString();
  const key = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}${iso.slice(11, 13)}${iso.slice(14, 16)}`;
  return slotInstantOf(key) === iso ? key : null;
}

export type PriceSnapshot = {
  readonly minor: number;
  readonly currency: string;
};

// The listed price a price key names, or null.
export function priceOf(value: unknown): PriceSnapshot | null {
  if (typeof value !== "string") {
    return null;
  }
  const match = PRICE_KEY.exec(value);
  if (match === null) {
    return null;
  }
  const minor = Number(match[1]);
  return minor <= MAX_PRICE_MINOR
    ? Object.freeze({ minor, currency: match[2].toUpperCase() })
    : null;
}

// A listed price's key, or null when it is not one.
export function priceKeyOf(minor: number, currency: string): string | null {
  if (
    !Number.isSafeInteger(minor) ||
    minor < 1 ||
    minor > MAX_PRICE_MINOR ||
    !/^[A-Z]{3}$/.test(currency)
  ) {
    return null;
  }
  return `${minor}-${currency.toLowerCase()}`;
}

// Whether a value is a real calendar date written as "YYYY-MM-DD".
export function isCalendarDay(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const match = CALENDAR_DAY.exec(value);
  if (match === null) {
    return false;
  }
  const [year, month, date] = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  ];
  const civil = new Date(Date.UTC(year, month - 1, date));
  return (
    civil.getUTCFullYear() === year &&
    civil.getUTCMonth() === month - 1 &&
    civil.getUTCDate() === date
  );
}

// The choice from separated values (each absent or empty for none), or null
// when any value is present but malformed (never broadened).
export function bookingChoiceFrom(values: {
  readonly option?: unknown;
  readonly day?: unknown;
  readonly slot?: unknown;
  readonly price?: unknown;
}): BookingChoice | null {
  const absent = (value: unknown) => value === undefined || value === "";
  const option = absent(values.option)
    ? null
    : typeof values.option === "string" && BOOKING_OPTION.test(values.option)
      ? values.option
      : undefined;
  const day = absent(values.day)
    ? null
    : isCalendarDay(values.day)
      ? values.day
      : undefined;
  // DEV-001 release 6 (pass 17b): the exact start and the price shown, each
  // only with an option (a start or a price of no option is malformed).
  const slot = absent(values.slot)
    ? null
    : slotInstantOf(values.slot) !== null && option !== null
      ? (values.slot as string)
      : undefined;
  const price = absent(values.price)
    ? null
    : priceOf(values.price) !== null && option !== null
      ? (values.price as string)
      : undefined;
  if (
    option === undefined ||
    day === undefined ||
    slot === undefined ||
    price === undefined
  ) {
    return null;
  }
  return option === null && day === null
    ? NO_BOOKING_CHOICE
    : Object.freeze({ option, day, slot, price });
}

// The choice as query parts (only those given), in a fixed order.
export function bookingChoiceQuery(choice: BookingChoice): readonly string[] {
  // DEV-001 release 6 (pass 17b): a choice of an earlier shape (no start or
  // price) carries neither.
  const slot = choice.slot ?? null;
  const price = choice.price ?? null;
  return [
    ...(choice.option === null ? [] : [`option=${choice.option}`]),
    ...(choice.day === null ? [] : [`day=${choice.day}`]),
    ...(slot === null ? [] : [`slot=${slot}`]),
    ...(price === null ? [] : [`price=${price}`]),
  ];
}

// The canonical selection path with the panel's choice, rebuilt from
// checked values only.
export function selectionPathWith(
  selection: Selection,
  choice: BookingChoice,
): string {
  return [selectionPath(selection), ...bookingChoiceQuery(choice)].join("&");
}

// DEV-001 pass 10 (PASS3 C-PROF-1): the selection's own fields as name and
// value pairs, in the canonical path's order: the hidden fields of a GET
// form of the selection page (the profile's booking panel), rebuilt from the
// checked selection only.
export function selectionFields(
  selection: Selection,
): readonly (readonly [string, string])[] {
  return selectionPath(selection)
    .slice(SELECTION_PATH.length + 1)
    .split("&")
    .map((pair) => {
      const [name, value] = pair.split("=");
      return Object.freeze([name, value] as const);
    });
}

// DEV-001 (journey fixes): a selection carried through starting a legal
// matter. A client without a submitted Intake who chose an attorney starts
// one and comes back to exactly that selection: the selection travels as
// "next=select" and its own checked values (the directory page as dpage, so
// it never meets the Legal matters page's own page value), and is rebuilt
// from the checked values only, never echoed. Anything else is no
// continuation.
//
// DEV-001 release 6 (pass 17b2; decision register row 39): the booking
// panel's exact choice (the option, the start as a UTC minute, the listed
// price shown and the calendar date) travels with it, checked and rebuilt
// like the rest (bookingChoiceFrom), so the client who starts a legal matter
// from the Review comes back to the Review of exactly that choice; a
// malformed choice is no continuation at all (never broadened).
export const INTAKE_CONTINUATION_NEXT = "select";

export type IntakeContinuationValues = {
  readonly next?: unknown;
  readonly attorney?: unknown;
  readonly jurisdiction?: unknown;
  readonly practice_area?: unknown;
  readonly availability?: unknown;
  readonly dpage?: unknown;
  readonly path?: unknown;
  readonly modality?: unknown;
  readonly duration?: unknown;
  readonly max_price?: unknown;
  // DEV-001 release 6 (pass 17b2): the booking panel's choice.
  readonly option?: unknown;
  readonly day?: unknown;
  readonly slot?: unknown;
  readonly price?: unknown;
};

// One string value; undefined when absent, null when repeated or not a
// string (DEV-001 pass 6: a repeated optional value is no continuation
// rather than an absent one, so it can never broaden the selection).
function oneString(value: unknown): string | undefined | null {
  if (value === undefined) {
    return undefined;
  }
  if (Array.isArray(value)) {
    return value.length === 1 && typeof value[0] === "string" ? value[0] : null;
  }
  return typeof value === "string" ? value : null;
}

export function intakeContinuationOf(
  values: IntakeContinuationValues,
): Selection | null {
  if (
    oneString(values.next) !== INTAKE_CONTINUATION_NEXT ||
    intakeChoiceOf(values) === null
  ) {
    return null;
  }
  return selectionFrom({
    attorney: oneString(values.attorney),
    jurisdiction: oneString(values.jurisdiction),
    practice_area: oneString(values.practice_area),
    availability: oneString(values.availability),
    page: oneString(values.dpage),
    path: oneString(values.path),
    modality: oneString(values.modality),
    duration: oneString(values.duration),
    max_price: oneString(values.max_price),
  });
}

// DEV-001 release 6 (pass 17b2): the booking panel's choice a continuation
// carries (none when absent), or null when any part of it is malformed.
export function intakeChoiceOf(
  values: IntakeContinuationValues,
): BookingChoice | null {
  const option = oneString(values.option);
  const day = oneString(values.day);
  const slot = oneString(values.slot);
  const price = oneString(values.price);
  if (option === null || day === null || slot === null || price === null) {
    return null;
  }
  return bookingChoiceFrom({ option, day, slot, price });
}

// The continuation's query, rebuilt from the checked selection and (DEV-001
// release 6, pass 17b2) the checked choice, when one is carried.
export function intakeContinuationQuery(
  selection: Selection,
  choice: BookingChoice = NO_BOOKING_CHOICE,
): string {
  return [
    `next=${INTAKE_CONTINUATION_NEXT}`,
    `attorney=${selection.attorneyId}`,
    `jurisdiction=${selection.jurisdictionId}`,
    ...(selection.practiceAreaId === null
      ? []
      : [`practice_area=${selection.practiceAreaId}`]),
    `availability=${selection.availability}`,
    `dpage=${selection.page}`,
    ...(selection.requestPath === null
      ? []
      : [`path=${selection.requestPath}`]),
    ...refinementQuery(selection.refinements),
    ...bookingChoiceQuery(choice),
  ].join("&");
}

// The continuation a submitted form carries (each field exactly once).
export function intakeContinuationOfForm(formData: FormData): Selection | null {
  const one = (name: string): string | undefined => {
    const all = formData.getAll(name);
    return all.length === 1 && typeof all[0] === "string" ? all[0] : undefined;
  };
  return intakeContinuationOf({
    next: one("next"),
    attorney: one("attorney"),
    jurisdiction: one("jurisdiction"),
    practice_area: one("practice_area"),
    availability: one("availability"),
    dpage: one("dpage"),
    path: one("path"),
    modality: one("modality"),
    duration: one("duration"),
    max_price: one("max_price"),
    option: one("option"),
    day: one("day"),
    slot: one("slot"),
    price: one("price"),
  });
}

// DEV-001 release 6 (pass 17b2): the choice a submitted form carries (each
// field at most once; a repeated one is malformed), or null.
export function intakeChoiceOfForm(formData: FormData): BookingChoice | null {
  const one = (name: string): string | null | undefined => {
    const all = formData.getAll(name);
    return all.length === 0
      ? undefined
      : all.length === 1 && typeof all[0] === "string"
        ? all[0]
        : null;
  };
  const values = {
    option: one("option"),
    day: one("day"),
    slot: one("slot"),
    price: one("price"),
  };
  return Object.values(values).includes(null)
    ? null
    : bookingChoiceFrom(values);
}

// DEV-001: the protected areas a signed-out visitor is sent back to after
// signing in. A protected page's sign-in link names its own path, and only a
// path inside one of these areas, written plainly, is ever continued to.
export const PROTECTED_AREAS = Object.freeze([
  "/workspace",
  "/client",
  "/attorney",
  "/staff",
  "/account",
] as const);

// One path segment: a lowercase word with hyphens, or a canonical lowercase
// UUID (the record pages' own identifiers).
const PATH_WORD = /^[a-z][a-z-]{0,39}$/;
const PATH_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_PROTECTED_SEGMENTS = 4;

// The protected path a continuation names, rebuilt from its checked
// segments, or null. The value must be one string: one of the protected
// areas, then at most three more segments, each a plain word or a canonical
// UUID, with no query, fragment, trailing slash, empty segment, dot segment,
// encoding trick or other character. Every target page decides its own
// access again; the continuation only says where to go.
export function protectedContinuationOf(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 160) {
    return null;
  }
  const area = PROTECTED_AREAS.find(
    (candidate) => value === candidate || value.startsWith(`${candidate}/`),
  );
  if (area === undefined) {
    return null;
  }
  const segments = value.slice(1).split("/");
  if (
    segments.length > MAX_PROTECTED_SEGMENTS ||
    !segments.every(
      (segment) => PATH_WORD.test(segment) || PATH_UUID.test(segment),
    ) ||
    !PATH_WORD.test(segments[0])
  ) {
    return null;
  }
  return `/${segments.join("/")}`;
}

// The sign-in address that continues to a protected page afterwards, or the
// plain sign-in page when the path is not one of them.
export function signInPathTo(path: string): string {
  const continuation = protectedContinuationOf(path);
  return continuation === null
    ? "/sign-in"
    : `/sign-in?${CONTINUATION_FIELD}=${encodeURIComponent(continuation)}`;
}

// The canonical selection path or protected path a continuation names, or
// null. The value must be one string: the selection path, "?", and only the
// selection keys, each at most once, with no fragment, encoding trick or
// other character; or a protected path (DEV-001, protectedContinuationOf).
export function continuationOf(value: unknown): string | null {
  // DEV-001 pass 6: the longest canonical selection (with a path and every
  // refinement) is under 300 characters; 400 keeps a margin (DEV-001 pass
  // 10: with the booking choice, under 360; DEV-001 release 6, pass 17b:
  // with the exact start and the price shown as well, at most 399).
  if (typeof value !== "string" || value.length > 400) {
    return null;
  }
  const prefix = `${SELECTION_PATH}?`;
  if (!value.startsWith(prefix)) {
    return protectedContinuationOf(value);
  }
  const query = value.slice(prefix.length);
  if (!/^[a-z0-9_=&-]+$/.test(query)) {
    return null;
  }
  const values: Record<string, string> = {};
  for (const pair of query.split("&")) {
    const parts = pair.split("=");
    const [key, entry] = parts;
    if (
      parts.length !== 2 ||
      key === undefined ||
      entry === undefined ||
      !(SELECTION_KEYS.includes(key) || CHOICE_KEYS.includes(key)) ||
      Object.hasOwn(values, key)
    ) {
      return null;
    }
    values[key] = entry;
  }
  const selection = selectionFrom(values);
  // DEV-001 pass 10: and the booking panel's choice, checked the same way
  // (DEV-001 release 6, pass 17b: with the exact start and the price shown).
  const choice = bookingChoiceFrom({
    option: values.option,
    day: values.day,
    slot: values.slot,
    price: values.price,
  });
  return selection === null || choice === null
    ? null
    : selectionPathWith(selection, choice);
}

// Where a successful sign-in goes: the canonical selection path the submitted
// form names in exactly one continuation field, or the fixed workspace route.
export function signInDestinationOf(formData: unknown): string {
  if (!(formData instanceof FormData)) {
    return WORKSPACE_PATH;
  }
  const values = formData.getAll(CONTINUATION_FIELD);
  if (values.length !== 1) {
    return WORKSPACE_PATH;
  }
  return continuationOf(values[0]) ?? WORKSPACE_PATH;
}

// DEV-001 release 4 (pass 15c): a booking continuation carried through
// creating an account. Only the attorney selection page (the booking
// continuation) is carried to the sign-up page and back, as continuationOf
// rebuilds it from its checked parts; a protected page's path, or anything
// else, is no booking continuation (null). Nothing the browser sends is ever
// echoed: every address below is built from the rebuilt path only.
export function selectionContinuationOf(value: unknown): string | null {
  const continuation =
    typeof value === "string" && value.startsWith(`${SELECTION_PATH}?`)
      ? continuationOf(value)
      : null;
  return continuation !== null && continuation.startsWith(`${SELECTION_PATH}?`)
    ? continuation
    : null;
}

// The sign-up address that keeps a booking continuation (the plain sign-up
// page for anything else).
export function signUpPathWith(value: unknown): string {
  const continuation = selectionContinuationOf(value);
  return continuation === null
    ? "/sign-up"
    : `/sign-up?${CONTINUATION_FIELD}=${encodeURIComponent(continuation)}`;
}

// The sign-in address that keeps a booking continuation (the plain sign-in
// page for anything else).
export function signInPathWith(value: unknown): string {
  const continuation = selectionContinuationOf(value);
  return continuation === null
    ? "/sign-in"
    : `/sign-in?${CONTINUATION_FIELD}=${encodeURIComponent(continuation)}`;
}

// The sign-in address that continues to a selection afterwards (DEV-001
// pass 10: with the booking panel's choice, if any).
export function signInPathFor(
  selection: Selection,
  choice: BookingChoice = NO_BOOKING_CHOICE,
): string {
  return `/sign-in?${CONTINUATION_FIELD}=${encodeURIComponent(selectionPathWith(selection, choice))}`;
}
