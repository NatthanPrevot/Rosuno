// Discovery to sign-in handoff (MVP-001 S5; MBS section 18.1: discovery moves
// into the authenticated workflow without operator intervention; MBS section
// 18.6: manipulated state is refused).
//
// Pure and dependency-light, so the sign-in page can use it as well as the
// server. A continuation is never a free destination: one that exists is the
// attorney selection page, and only with its own parameters (an attorney id,
// a jurisdiction id, an optional practice-area id, one of three availability
// filters and a page number). Every value is checked and the path is rebuilt
// from the checked values, so nothing the browser sends is ever echoed into
// a redirect. Anything else answers null, and sign-in then goes to the fixed
// workspace route.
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

export type Selection = {
  readonly attorneyId: string;
  readonly jurisdictionId: string;
  readonly practiceAreaId: string | null;
  readonly availability: AvailabilityFilter;
  readonly page: number;
};

const SELECTION_KEYS = Object.freeze([
  "attorney",
  "jurisdiction",
  "practice_area",
  "availability",
  "page",
]);

// A page number written plainly: 1 to 25, no sign, no leading zero.
export function directoryPageOf(value: unknown): number | null {
  if (typeof value !== "string" || !/^[1-9][0-9]?$/.test(value)) {
    return null;
  }
  const page = Number(value);
  return page <= MAX_DIRECTORY_PAGE ? page : null;
}

// One selection from already-separated values, or null unless every value is
// valid: practice_area may be absent or empty, everything else is required.
export function selectionFrom(values: {
  readonly attorney?: unknown;
  readonly jurisdiction?: unknown;
  readonly practice_area?: unknown;
  readonly availability?: unknown;
  readonly page?: unknown;
}): Selection | null {
  const practiceArea =
    values.practice_area === undefined || values.practice_area === ""
      ? null
      : values.practice_area;
  const page = directoryPageOf(values.page);
  if (
    !isUuid(values.attorney) ||
    !isUuid(values.jurisdiction) ||
    !(practiceArea === null || isUuid(practiceArea)) ||
    !isOneOf(AVAILABILITY_FILTERS, values.availability) ||
    page === null
  ) {
    return null;
  }
  return Object.freeze({
    attorneyId: values.attorney,
    jurisdictionId: values.jurisdiction,
    practiceAreaId: practiceArea,
    availability: values.availability,
    page,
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
  ];
  return `${SELECTION_PATH}?${query.join("&")}`;
}

// DEV-001 (journey fixes): a selection carried through starting a legal
// matter. A client without a submitted Intake who chose an attorney starts
// one and comes back to exactly that selection: the selection travels as
// "next=select" and its own checked values (the directory page as dpage, so
// it never meets the Legal matters page's own page value), and is rebuilt
// from the checked values only, never echoed. Anything else is no
// continuation.
export const INTAKE_CONTINUATION_NEXT = "select";

export type IntakeContinuationValues = {
  readonly next?: unknown;
  readonly attorney?: unknown;
  readonly jurisdiction?: unknown;
  readonly practice_area?: unknown;
  readonly availability?: unknown;
  readonly dpage?: unknown;
};

// One string value, or undefined (absent, repeated or not a string).
function oneString(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    return value.length === 1 && typeof value[0] === "string"
      ? value[0]
      : undefined;
  }
  return typeof value === "string" ? value : undefined;
}

export function intakeContinuationOf(
  values: IntakeContinuationValues,
): Selection | null {
  if (oneString(values.next) !== INTAKE_CONTINUATION_NEXT) {
    return null;
  }
  return selectionFrom({
    attorney: oneString(values.attorney),
    jurisdiction: oneString(values.jurisdiction),
    practice_area: oneString(values.practice_area),
    availability: oneString(values.availability),
    page: oneString(values.dpage),
  });
}

// The continuation's query, rebuilt from the checked selection.
export function intakeContinuationQuery(selection: Selection): string {
  return [
    `next=${INTAKE_CONTINUATION_NEXT}`,
    `attorney=${selection.attorneyId}`,
    `jurisdiction=${selection.jurisdictionId}`,
    ...(selection.practiceAreaId === null
      ? []
      : [`practice_area=${selection.practiceAreaId}`]),
    `availability=${selection.availability}`,
    `dpage=${selection.page}`,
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
  });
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
  if (typeof value !== "string" || value.length > 300) {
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
      !SELECTION_KEYS.includes(key) ||
      Object.hasOwn(values, key)
    ) {
      return null;
    }
    values[key] = entry;
  }
  const selection = selectionFrom(values);
  return selection === null ? null : selectionPath(selection);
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

// The sign-in address that continues to a selection afterwards.
export function signInPathFor(selection: Selection): string {
  return `/sign-in?${CONTINUATION_FIELD}=${encodeURIComponent(selectionPath(selection))}`;
}
