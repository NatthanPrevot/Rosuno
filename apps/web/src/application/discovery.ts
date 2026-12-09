// Discovery, client selection and Referral attempts (MVP-001 S5; MBS
// sections 10, 17, 18.1 and 18.6; TA sections 8, 28, 29, 55 and 58; DM
// section 7).
//
// Provider-neutral and injectable: each request hands in its own ports.
//
// Public discovery reads only the database's three public functions, which
// derive everything on every read and persist nothing; this module never
// ranks, recommends or reorders: it shows the database's own order
// (display_name_then_id) and its own allowlisted fields, and reads each row
// strictly, so an unexpected column or value makes the whole answer
// unavailable rather than partly shown. The filters are objective only:
// jurisdiction (required), practice area and availability. An unknown or
// manipulated value never broadens a search: the page asks for a listed
// choice instead. A profile that is not listed and an unknown id are the
// same not-found answer.
//
// Selection is the client's own choice. The selection page decides, on the
// server, whether the request is anonymous (it then offers the sign-in
// handoff to exactly this selection), a verified client (the client's own
// open Intakes are offered), or anything else (a fixed refusal). The
// Referral itself is one database function called through the request's own
// authenticated session: the database decides the client, the Intake, the
// fresh eligibility and Bookability, the pool and the presented set again,
// on locked rows, and only its fixed outcome is reported. Before that call
// the environment binding is checked (PS-A2 section 6; Packet rule 7), and a
// mismatched or unrecorded environment refuses the selection. Nothing here
// changes an Intake, and nothing chooses an attorney for the client.
// MVP-001 S6: a recorded selection answers its Referral id, so the page can
// offer the request review for exactly that Referral. MVP-001 S6 PS-A3: a
// profile also carries the attorney's current public offers (PS-A3 section
// 6: modality, duration, listed price and currency, only pairs the platform
// permits and, for a chosen jurisdiction, only the offers priced there), read
// from the database's own public offer function as strictly as the profile.

import {
  bindEnvironment,
  type EnvironmentConfiguration,
} from "./environment-binding.ts";
import {
  resolveClientWorkspace,
  verifiedClientIntakeOf,
  verifiedClientOf,
  type ClientIntakeSources,
} from "./client-intake.ts";
import {
  attempt,
  portFrom,
  rowsOf,
  type Refusal,
  type RowsResult,
} from "./professional-identity.ts";
import {
  isOneOf,
  isTimestamp,
  isUuid,
  readExact,
  readRows,
} from "./professional-records.ts";
import { isTimeZone } from "./attorney-schedule.ts";
import { resolveSession, type ServerSessionSource } from "./session.ts";
import {
  AVAILABILITY_FILTERS,
  bookingChoiceFrom,
  directoryPageOf,
  hasRefinements,
  NO_BOOKING_CHOICE,
  NO_REFINEMENTS,
  refinementQuery,
  refinementsFrom,
  selectionFrom,
  selectionPath,
  signInPathFor,
  type AvailabilityFilter,
  type BookingChoice,
  type Refinements,
  type Selection,
} from "./sign-in-continuation.ts";

export {
  AVAILABILITY_FILTERS,
  bookingChoiceQuery,
  hasRefinements,
  NO_BOOKING_CHOICE,
  NO_REFINEMENTS,
  selectionFields,
  type AvailabilityFilter,
  type BookingChoice,
  type Refinements,
  type Selection,
} from "./sign-in-continuation.ts";

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

export const FILTER_COLUMNS = Object.freeze([
  "filter_kind",
  "id",
  "code",
  "name",
]);
export const DIRECTORY_COLUMNS = Object.freeze([
  "display_position",
  "attorney_id",
  "display_name",
  "headline",
  "years_experience",
  "practice_areas",
  "available_now",
  "has_scheduled_availability",
  "more_after",
]);
export const PROFILE_COLUMNS = Object.freeze([
  "attorney_id",
  "display_name",
  "headline",
  "bio",
  "years_experience",
  "jurisdictions",
  "practice_areas",
  "available_now",
  "upcoming_windows",
  // DEV-001 release 6 staging fixes (owner direction 2026-12-07): the
  // attorney's scheduling zone name only.
  "scheduling_timezone_name",
]);
// MVP-001 S6 PS-A3: public_attorney_offers.
export const PUBLIC_OFFER_COLUMNS = Object.freeze([
  "modality",
  "duration_minutes",
  "listed_price_minor",
  "currency_code",
]);
export const REFERRAL_ATTEMPT_COLUMNS = Object.freeze([
  "attempt_ordinal",
  "created_at",
  "attorney_display_name",
  "request_path",
  "outcome_code",
]);

export const REQUEST_PATHS = Object.freeze(["instant", "scheduled"] as const);
export type RequestPath = (typeof REQUEST_PATHS)[number];

// The database's own fixed outcomes of referral_create.
export const REFERRAL_OUTCOMES = Object.freeze([
  "created",
  "invalid",
  "not_found",
  "intake_not_ready",
  "not_available",
  "rate_limited",
] as const);

// The database's page size and the most attempts it lists for one Intake.
export const DIRECTORY_PAGE_SIZE = 20;
export const MAX_REFERRAL_ATTEMPTS = 50;
// The most windows and jurisdictions a public profile carries.
const MAX_PROFILE_WINDOWS = 5;
const MAX_PROFILE_JURISDICTIONS = 20;
// The most public offers the database answers for one profile.
const MAX_PUBLIC_OFFERS = 100;

// DEV-001 release 6 (pass 17b): one offer's bookable start times over a
// range ([from, to), at most 32 days; the database's own bounds).
export type BookingStartsInput = {
  readonly attorneyId: string;
  readonly jurisdictionId: string;
  readonly modality: string;
  readonly durationMinutes: number;
  readonly from: string;
  readonly to: string;
};

export type DirectoryQueryInput = {
  readonly jurisdictionId: string;
  readonly practiceAreaId: string | null;
  readonly availability: AvailabilityFilter;
  readonly page: number;
  // DEV-001 pass 6: the client's offer refinements (public_attorney_
  // directory_filtered).
  readonly refinements: Refinements;
};

export type ReferralInput = {
  readonly intakeId: string;
  readonly attorneyId: string;
  readonly jurisdictionId: string;
  readonly practiceAreaId: string | null;
  readonly path: RequestPath;
  readonly availability: AvailabilityFilter;
  readonly page: number;
  // DEV-001 pass 6: the refinements of the page the attorney was chosen
  // from (referral_create_filtered).
  readonly refinements: Refinements;
};

export type DiscoveryReads = {
  // public_discovery_filters()
  readonly filters: () => Promise<RowsResult>;
  // public_attorney_directory_filtered(...) (DEV-001 pass 6)
  readonly directory: (query: DirectoryQueryInput) => Promise<RowsResult>;
  // DEV-001 pass 6: the menus' choices for one jurisdiction
  // (public_discovery_offer_options) and one page's card facts
  // (public_directory_card_details: offers and the next window).
  readonly offerOptions?: (jurisdictionId: string) => Promise<RowsResult>;
  readonly cardDetails?: (
    jurisdictionId: string,
    attorneyIds: readonly string[],
  ) => Promise<RowsResult>;
  // DEV-001 release 6 (pass 17b): one page's published-review ratings
  // (public_directory_card_ratings) and one offer's bookable start times
  // (public_attorney_booking_starts).
  readonly cardRatings?: (
    jurisdictionId: string,
    attorneyIds: readonly string[],
  ) => Promise<RowsResult>;
  readonly bookingStarts?: (input: BookingStartsInput) => Promise<RowsResult>;
  // DEV-001 release 6 staging fixes (P4): per length, whether Talk Now fits
  // now and whether a start is bookable (public_attorney_talk_now_lengths),
  // and the jurisdiction's hold period (public_jurisdiction_hold_period).
  readonly talkNowLengths?: (
    attorneyId: string,
    jurisdictionId: string,
  ) => Promise<RowsResult>;
  readonly holdPeriod?: (jurisdictionId: string) => Promise<RowsResult>;
  // public_attorney_profile(...)
  readonly profile: (
    attorneyId: string,
    jurisdictionId: string | null,
  ) => Promise<RowsResult>;
  // public_attorney_offers(...) (MVP-001 S6 PS-A3)
  readonly offers: (
    attorneyId: string,
    jurisdictionId: string | null,
  ) => Promise<RowsResult>;
  // public_attorney_practice_areas(...) (DEV-001 pass 5): the practice areas
  // offered on Rosuno in one jurisdiction with the specializations held.
  readonly practiceAreas?: (
    attorneyId: string,
    jurisdictionId: string,
  ) => Promise<RowsResult>;
  // DEV-001 pass 7: public_practice_area_presentations(), the active
  // practice areas' home page copy (PASS6-SPEC §1.3).
  readonly areaPresentations?: () => Promise<RowsResult>;
  // client_referrals(intake), the caller's own Intake only.
  readonly clientReferrals: (intakeId: string) => Promise<RowsResult>;
  // DEV-001 release 6 staging fixes (D-B, the owner's decision: a booking
  // needs a matching legal matter): client_booking_matter_matches(...), which
  // of the caller's own open legal matters (1 to 50) are in a practice area
  // the attorney is approved for in the jurisdiction now.
  readonly bookingMatters?: (
    attorneyId: string,
    jurisdictionId: string,
    intakeIds: readonly string[],
  ) => Promise<RowsResult>;
  // deployment_environment_identity()
  readonly environmentIdentity: () => Promise<RowsResult>;
};

export type CallAnswer =
  | {
      readonly kind: "answer";
      readonly outcome: string;
      readonly value: string | null;
    }
  | { readonly kind: "rejected" }
  | { readonly kind: "unreadable" };

export type DiscoveryWrites = {
  readonly createReferral: (input: ReferralInput) => Promise<CallAnswer>;
};

export type DiscoverySources = {
  readonly session: ServerSessionSource;
  // The client intake sources decide the verified client and its Intakes.
  readonly clientIntake: ClientIntakeSources;
  readonly reads: () => Promise<DiscoveryReads | null>;
  readonly writes: () => Promise<DiscoveryWrites | null>;
  // The server-side environment setting compared with the database's own
  // record before a selection (PS-A2 section 6).
  readonly environment: () => EnvironmentConfiguration;
};

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

export type FilterOption = {
  readonly id: string;
  readonly code: string;
  readonly name: string;
};

export function isText(value: unknown, max: number): value is string {
  return (
    typeof value === "string" &&
    value.trim() !== "" &&
    value.length <= max &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

function isLongText(value: unknown, max: number): value is string {
  return (
    typeof value === "string" &&
    value.trim() !== "" &&
    value.length <= max &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
  );
}

export function isYears(value: unknown): value is number | null {
  return (
    value === null ||
    (Number.isSafeInteger(value) &&
      (value as number) >= 0 &&
      (value as number) <= 200)
  );
}

export function isNameList(value: unknown, max: number): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= max &&
    value.every((name) => isText(name, 200))
  );
}

function readOption(value: unknown): FilterOption | null {
  const fields = readExact(value, ["id", "code", "name"]);
  const id = fields?.get("id");
  const code = fields?.get("code");
  const name = fields?.get("name");
  return isUuid(id) && isText(code, 64) && isText(name, 200)
    ? Object.freeze({ id, code, name })
    : null;
}

type FilterRow = FilterOption & {
  readonly kind: "jurisdiction" | "practice_area";
};

function readFilterRow(row: unknown): FilterRow | null {
  const fields = readExact(row, FILTER_COLUMNS);
  const kind = fields?.get("filter_kind");
  if (kind !== "jurisdiction" && kind !== "practice_area") {
    return null;
  }
  const option = readOption({
    id: fields?.get("id"),
    code: fields?.get("code"),
    name: fields?.get("name"),
  });
  return option === null ? null : Object.freeze({ kind, ...option });
}

export type DirectoryEntry = {
  readonly position: number;
  readonly attorneyId: string;
  readonly displayName: string;
  readonly headline: string | null;
  readonly yearsExperience: number | null;
  readonly practiceAreas: readonly string[];
  readonly availableNow: boolean;
  readonly scheduledAvailability: boolean;
  readonly moreAfter: boolean;
};

function readDirectoryRow(row: unknown): DirectoryEntry | null {
  const fields = readExact(row, DIRECTORY_COLUMNS);
  if (fields === null) {
    return null;
  }
  const position = fields.get("display_position");
  const attorneyId = fields.get("attorney_id");
  const displayName = fields.get("display_name");
  const headline = fields.get("headline");
  const years = fields.get("years_experience");
  const areas = fields.get("practice_areas");
  const now = fields.get("available_now");
  const scheduled = fields.get("has_scheduled_availability");
  const more = fields.get("more_after");
  if (
    !Number.isSafeInteger(position) ||
    (position as number) < 1 ||
    !isUuid(attorneyId) ||
    !isText(displayName, 200) ||
    !(headline === null || isText(headline, 300)) ||
    !isYears(years) ||
    !isNameList(areas, 50) ||
    typeof now !== "boolean" ||
    typeof scheduled !== "boolean" ||
    typeof more !== "boolean"
  ) {
    return null;
  }
  return Object.freeze({
    position: position as number,
    attorneyId,
    displayName,
    headline,
    yearsExperience: years,
    practiceAreas: Object.freeze([...areas]),
    availableNow: now,
    scheduledAvailability: scheduled,
    moreAfter: more,
  });
}

export type OfferedWindow = {
  readonly startsAt: string;
  readonly endsAt: string;
};

function readWindow(value: unknown): OfferedWindow | null {
  const fields = readExact(value, ["starts_at", "ends_at"]);
  const startsAt = fields?.get("starts_at");
  const endsAt = fields?.get("ends_at");
  return isTimestamp(startsAt) &&
    isTimestamp(endsAt) &&
    Date.parse(startsAt) < Date.parse(endsAt)
    ? Object.freeze({ startsAt, endsAt })
    : null;
}

export type AttorneyProfile = {
  readonly attorneyId: string;
  readonly displayName: string;
  readonly headline: string | null;
  readonly bio: string | null;
  readonly yearsExperience: number | null;
  readonly jurisdictions: readonly FilterOption[];
  readonly practiceAreas: readonly string[];
  readonly availableNow: boolean;
  readonly windows: readonly OfferedWindow[];
  // DEV-001 release 6 staging fixes (owner direction 2026-12-07: show the
  // attorney's scheduling time zone to clients): the IANA name of the
  // attorney's scheduling zone, for the client's dual-zone line; null when
  // none is set or it is not a zone this runtime can use. Display only.
  readonly schedulingZone: string | null;
};

// The scheduling zone a public read answers: null or text (anything else is
// a malformed row); text that is not a usable zone is shown as no zone.
function readSchedulingZone(value: unknown): string | null | undefined {
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    return undefined;
  }
  return isTimeZone(value) ? value : null;
}

function readProfileRow(row: unknown): AttorneyProfile | null {
  const fields = readExact(row, PROFILE_COLUMNS);
  if (fields === null) {
    return null;
  }
  const attorneyId = fields.get("attorney_id");
  const displayName = fields.get("display_name");
  const headline = fields.get("headline");
  const bio = fields.get("bio");
  const years = fields.get("years_experience");
  const jurisdictions = fields.get("jurisdictions");
  const areas = fields.get("practice_areas");
  const now = fields.get("available_now");
  const windows = fields.get("upcoming_windows");
  const zone = readSchedulingZone(fields.get("scheduling_timezone_name"));
  if (
    !isUuid(attorneyId) ||
    !isText(displayName, 200) ||
    !(headline === null || isText(headline, 300)) ||
    !(bio === null || isLongText(bio, 4000)) ||
    !isYears(years) ||
    !Array.isArray(jurisdictions) ||
    jurisdictions.length < 1 ||
    jurisdictions.length > MAX_PROFILE_JURISDICTIONS ||
    !isNameList(areas, 200) ||
    typeof now !== "boolean" ||
    !Array.isArray(windows) ||
    windows.length > MAX_PROFILE_WINDOWS ||
    zone === undefined
  ) {
    return null;
  }
  const listed = readRows(jurisdictions, readOption);
  const offered = readRows(windows, readWindow);
  if (listed === null || offered === null) {
    return null;
  }
  return Object.freeze({
    attorneyId,
    displayName,
    headline,
    bio,
    yearsExperience: years,
    jurisdictions: listed,
    practiceAreas: Object.freeze([...areas]),
    availableNow: now,
    windows: offered,
    schedulingZone: zone,
  });
}

// ---------------------------------------------------------------------------
// The query a request asks for
// ---------------------------------------------------------------------------

export type DiscoveryQuery = {
  readonly jurisdictionId: string | null;
  readonly practiceAreaId: string | null;
  readonly availability: AvailabilityFilter;
  readonly page: number;
  // DEV-001 pass 6: the client's offer refinements (none when absent).
  readonly refinements: Refinements;
  // Whether a value was present but not one the server accepts.
  readonly malformed: boolean;
};

type QueryValue = string | readonly string[] | undefined;

function single(value: QueryValue): string | undefined | null {
  if (value === undefined) {
    return undefined;
  }
  return typeof value === "string" ? value : null;
}

// The directory query from the request's own query values: a jurisdiction
// and practice-area id, an availability filter and a page. A missing value
// takes its neutral form (no jurisdiction, any practice area, any
// availability, the first page); a present but malformed value is reported so
// the page shows no result for it rather than a broader one.
export function discoveryQueryOf(values: {
  readonly jurisdiction?: QueryValue;
  readonly practice_area?: QueryValue;
  readonly availability?: QueryValue;
  readonly page?: QueryValue;
  readonly modality?: QueryValue;
  readonly duration?: QueryValue;
  readonly max_price?: QueryValue;
}): DiscoveryQuery {
  const jurisdiction = single(values.jurisdiction);
  const practiceArea = single(values.practice_area);
  const availability = single(values.availability);
  const page = single(values.page);
  let malformed = false;
  const jurisdictionId =
    jurisdiction === undefined || jurisdiction === ""
      ? null
      : isUuid(jurisdiction)
        ? jurisdiction
        : ((malformed = true), null);
  const practiceAreaId =
    practiceArea === undefined || practiceArea === ""
      ? null
      : isUuid(practiceArea)
        ? practiceArea
        : ((malformed = true), null);
  const filter =
    availability === undefined
      ? "any"
      : isOneOf(AVAILABILITY_FILTERS, availability)
        ? availability
        : ((malformed = true), "any");
  const pageNumber =
    page === undefined ? 1 : (directoryPageOf(page) ?? ((malformed = true), 1));
  const refinements =
    refinementsFrom({
      modality: single(values.modality),
      duration: single(values.duration),
      max_price: single(values.max_price),
    }) ?? ((malformed = true), NO_REFINEMENTS);
  return Object.freeze({
    jurisdictionId,
    practiceAreaId,
    availability: filter,
    page: pageNumber,
    refinements,
    malformed,
  });
}

// ---------------------------------------------------------------------------
// The directory
// ---------------------------------------------------------------------------

export type DirectoryView =
  | { readonly status: "unavailable" }
  | {
      readonly status: "ready";
      readonly jurisdictions: readonly FilterOption[];
      readonly practiceAreas: readonly FilterOption[];
      readonly query: DiscoveryQuery;
      // Why no result is shown: no jurisdiction chosen yet, or a value that
      // is not one of the listed choices.
      readonly prompt: "choose" | "invalid" | null;
      readonly results: {
        readonly entries: readonly DirectoryEntry[];
        readonly page: number;
        readonly previousPage: number | null;
        readonly nextPage: number | null;
      } | null;
      // DEV-001 pass 6: the refinement menus' choices for the chosen
      // jurisdiction (none without one, or when not configured or not
      // readable), each listed attorney's card facts (offers and the next
      // window; empty when not readable), and, for an empty first page of
      // the "available now" filter, how many can be scheduled instead.
      readonly options: OfferOptions | null;
      readonly details: ReadonlyMap<string, CardDetails>;
      // DEV-001 release 6 (pass 17b): each listed attorney's published-review
      // rating, where one exists (empty when not readable).
      readonly ratings: ReadonlyMap<string, CardRating>;
      readonly scheduledAlternative: {
        readonly count: number;
        readonly more: boolean;
      } | null;
    };

// DEV-001 pass 6: the refinement menus' choices: the jurisdiction's fee
// currency, and the modalities and durations the platform permits (the
// database's own configuration, read strictly).
export type OfferOptions = {
  readonly currency: string;
  readonly modalities: readonly string[];
  readonly durations: readonly number[];
};

// DEV-001 pass 6: one listed attorney's card facts (public offers and the
// first offered window's start).
export type CardOffer = {
  readonly modality: string;
  readonly durationMinutes: number;
  readonly listedPriceMinor: number;
  readonly currency: string;
};

export type CardDetails = {
  // DEV-001 release 6 (pass 17b): the first bookable start (the database's
  // public_directory_card_details: of the shortest offer shown, on the
  // half-hour grid), or null when none is bookable in the horizon.
  readonly nextWindowStart: string | null;
  readonly offers: readonly CardOffer[];
  // DEV-001 release 6 (pass 17b2): the attorney's approved practice areas
  // offered in the jurisdiction, each with the specializations held (the
  // card's focus line), by name; empty when none.
  readonly focus: readonly CardFocus[];
  // DEV-001 release 6 staging fixes (P4 4.3): for an attorney available
  // now, the Talk Now lengths (public_attorney_talk_now_lengths); null when
  // not available now or not read.
  readonly talkLengths?: readonly TalkLength[] | null;
  // DEV-001 release 6 staging fixes (owner direction 2026-12-07): the
  // attorney's scheduling zone name (the card's next opening for the
  // attorney); null when none. Display only.
  readonly schedulingZone?: string | null;
};

export type CardFocus = {
  readonly practiceArea: string;
  readonly specializations: readonly string[];
};

// DEV-001 release 6 (pass 17b): one listed attorney's published-review
// rating, the database's own count and average (only where published
// reviews exist).
export type CardRating = {
  readonly count: number;
  readonly average: number;
};

export const CARD_RATING_COLUMNS = Object.freeze([
  "attorney_id",
  "review_count",
  "average_rating",
]);

// The design's price-ceiling presets of the filter bar (user-interface
// choices, not policy), by currency; another currency offers none.
export const PRICE_CEILINGS: Readonly<Record<string, readonly number[]>> =
  Object.freeze({ USD: Object.freeze([10000, 15000, 20000]) });

export const OFFER_OPTION_COLUMNS = Object.freeze(["option_kind", "value"]);
export const CARD_DETAIL_COLUMNS = Object.freeze([
  "attorney_id",
  "next_window_start",
  "offers",
  // DEV-001 release 6 (pass 17b2).
  "focus",
  // DEV-001 release 6 staging fixes (owner direction 2026-12-07).
  "scheduling_timezone_name",
]);

// The most practice areas a card's focus holds (the database's own bound),
// and the most specializations read for one of them.
const MAX_CARD_FOCUS = 50;
const MAX_CARD_SPECIALIZATIONS = 100;

// DEV-001 release 6 (pass 17b2): one practice area of a card's focus, read
// strictly (its name and its specializations' names, each non-empty text).
function readCardFocus(value: unknown): CardFocus | null {
  const fields = readExact(value, ["practice_area", "specializations"]);
  const area = fields?.get("practice_area");
  const names = fields?.get("specializations");
  if (
    typeof area !== "string" ||
    area.trim() === "" ||
    !Array.isArray(names) ||
    names.length > MAX_CARD_SPECIALIZATIONS ||
    !names.every((name) => typeof name === "string" && name.trim() !== "")
  ) {
    return null;
  }
  return Object.freeze({
    practiceArea: area,
    specializations: Object.freeze([...(names as string[])]),
  });
}

function readOfferOptions(rows: readonly unknown[]): OfferOptions | null {
  let currency: string | null = null;
  const modalities: string[] = [];
  const durations: number[] = [];
  for (const [index, row] of rows.entries()) {
    const fields = readExact(row, OFFER_OPTION_COLUMNS);
    const kind = fields?.get("option_kind");
    const value = fields?.get("value");
    if (typeof value !== "string") {
      return null;
    }
    if (kind === "currency" && index === 0 && /^[A-Z]{3}$/.test(value)) {
      currency = value;
    } else if (
      kind === "modality" &&
      currency !== null &&
      durations.length === 0 &&
      /^[a-z][a-z0-9_]{1,31}$/.test(value) &&
      !modalities.includes(value)
    ) {
      modalities.push(value);
    } else if (
      kind === "duration" &&
      currency !== null &&
      /^[1-9][0-9]{0,3}$/.test(value) &&
      Number(value) <= 1440 &&
      !durations.includes(Number(value))
    ) {
      durations.push(Number(value));
    } else {
      return null;
    }
  }
  return currency === null
    ? null
    : Object.freeze({
        currency,
        modalities: Object.freeze(modalities),
        durations: Object.freeze(durations),
      });
}

function readCardOffer(value: unknown): CardOffer | null {
  const fields = readExact(value, [
    "modality",
    "duration_minutes",
    "listed_price_minor",
    "currency_code",
  ]);
  const modality = fields?.get("modality");
  const duration = fields?.get("duration_minutes");
  const price = fields?.get("listed_price_minor");
  const currency = fields?.get("currency_code");
  if (
    typeof modality !== "string" ||
    !/^[a-z][a-z0-9_]{1,31}$/.test(modality) ||
    !Number.isSafeInteger(duration) ||
    (duration as number) < 1 ||
    (duration as number) > 1440 ||
    !Number.isSafeInteger(price) ||
    (price as number) < 1 ||
    (price as number) > 1_000_000_000_000 ||
    typeof currency !== "string" ||
    !/^[A-Z]{3}$/.test(currency)
  ) {
    return null;
  }
  return Object.freeze({
    modality,
    durationMinutes: duration as number,
    listedPriceMinor: price as number,
    currency,
  });
}

function readCardDetails(
  row: unknown,
): (CardDetails & { readonly attorneyId: string }) | null {
  const fields = readExact(row, CARD_DETAIL_COLUMNS);
  const attorneyId = fields?.get("attorney_id");
  const next = fields?.get("next_window_start");
  const offers = fields?.get("offers");
  const focus = fields?.get("focus");
  const zone = readSchedulingZone(fields?.get("scheduling_timezone_name"));
  if (
    zone === undefined ||
    !isUuid(attorneyId) ||
    !(next === null || isTimestamp(next)) ||
    !Array.isArray(offers) ||
    offers.length > MAX_PUBLIC_OFFERS ||
    !Array.isArray(focus) ||
    focus.length > MAX_CARD_FOCUS
  ) {
    return null;
  }
  const read = offers.map(readCardOffer);
  const areas = focus.map(readCardFocus);
  if (
    read.some((offer) => offer === null) ||
    areas.some((area) => area === null)
  ) {
    return null;
  }
  return Object.freeze({
    attorneyId,
    nextWindowStart: next,
    offers: Object.freeze(read as CardOffer[]),
    focus: Object.freeze(areas as CardFocus[]),
    schedulingZone: zone,
  });
}

const UNAVAILABLE_VIEW = Object.freeze({ status: "unavailable" } as const);

async function filtersOf(reads: DiscoveryReads): Promise<{
  readonly jurisdictions: readonly FilterOption[];
  readonly practiceAreas: readonly FilterOption[];
} | null> {
  const rows = rowsOf(await attempt(() => reads.filters()));
  if (rows === null || rows.length > 300) {
    return null;
  }
  const read = readRows(rows, readFilterRow);
  if (read === null) {
    return null;
  }
  const strip = ({ id, code, name }: FilterRow): FilterOption =>
    Object.freeze({ id, code, name });
  return {
    jurisdictions: Object.freeze(
      read.filter((r) => r.kind === "jurisdiction").map(strip),
    ),
    practiceAreas: Object.freeze(
      read.filter((r) => r.kind === "practice_area").map(strip),
    ),
  };
}

// One page of the directory, read strictly: positions contiguous from the
// page's first, no attorney twice; null when unreadable.
async function directoryPage(
  reads: DiscoveryReads,
  input: DirectoryQueryInput,
): Promise<{ readonly entries: readonly DirectoryEntry[] } | null> {
  const rows = rowsOf(await attempt(() => reads.directory(input)));
  if (rows === null || rows.length > DIRECTORY_PAGE_SIZE) {
    return null;
  }
  const entries = readRows(rows, readDirectoryRow);
  const first = (input.page - 1) * DIRECTORY_PAGE_SIZE + 1;
  if (
    entries === null ||
    entries.some((entry, index) => entry.position !== first + index) ||
    new Set(entries.map((entry) => entry.attorneyId)).size !== entries.length
  ) {
    return null;
  }
  return { entries: Object.freeze(entries) };
}

export async function offerOptionsOf(
  reads: DiscoveryReads,
  jurisdictionId: string,
): Promise<OfferOptions | null> {
  const read = reads.offerOptions;
  if (read === undefined) {
    return null;
  }
  const rows = rowsOf(await attempt(() => read(jurisdictionId)));
  return rows === null || rows.length > 200 ? null : readOfferOptions(rows);
}

// Whether every given refinement is one of the menus' choices.
function refinementsOffered(
  refinements: Refinements,
  options: OfferOptions | null,
): boolean {
  if (!hasRefinements(refinements)) {
    return true;
  }
  if (options === null) {
    return false;
  }
  const ceilings = PRICE_CEILINGS[options.currency] ?? [];
  return (
    (refinements.modality === null ||
      options.modalities.includes(refinements.modality)) &&
    (refinements.durationMinutes === null ||
      options.durations.includes(refinements.durationMinutes)) &&
    (refinements.maxPriceMinor === null ||
      ceilings.includes(refinements.maxPriceMinor))
  );
}

export async function cardDetailsOf(
  reads: DiscoveryReads,
  jurisdictionId: string,
  attorneyIds: readonly string[],
): Promise<ReadonlyMap<string, CardDetails>> {
  const none = new Map<string, CardDetails>();
  const read = reads.cardDetails;
  if (read === undefined || attorneyIds.length === 0) {
    return none;
  }
  const rows = rowsOf(await attempt(() => read(jurisdictionId, attorneyIds)));
  if (rows === null || rows.length > attorneyIds.length) {
    return none;
  }
  const details = readRows(rows, readCardDetails);
  if (
    details === null ||
    details.some((d) => !attorneyIds.includes(d.attorneyId)) ||
    new Set(details.map((d) => d.attorneyId)).size !== details.length
  ) {
    return none;
  }
  return new Map(
    details.map((d) => [
      d.attorneyId,
      Object.freeze({
        nextWindowStart: d.nextWindowStart,
        offers: d.offers,
        focus: d.focus,
        schedulingZone: d.schedulingZone,
      }),
    ]),
  );
}

// DEV-001 release 6 staging fixes (P4 4.3): the card facts of each attorney
// available now with their Talk Now lengths (one public read each, in
// parallel); a length read that fails leaves that card's lengths unread
// (null), never invented.
export async function withTalkLengths(
  reads: DiscoveryReads,
  jurisdictionId: string,
  entries: readonly {
    readonly attorneyId: string;
    readonly availableNow: boolean;
  }[],
  details: ReadonlyMap<string, CardDetails>,
): Promise<ReadonlyMap<string, CardDetails>> {
  const now = entries.filter(
    (entry) => entry.availableNow && details.has(entry.attorneyId),
  );
  if (now.length === 0 || reads.talkNowLengths === undefined) {
    return details;
  }
  const read = await Promise.all(
    now.map((entry) =>
      talkLengthsOf(reads, entry.attorneyId, jurisdictionId).catch(() => null),
    ),
  );
  const merged = new Map(details);
  now.forEach((entry, index) => {
    const card = details.get(entry.attorneyId);
    if (card !== undefined) {
      merged.set(
        entry.attorneyId,
        Object.freeze({ ...card, talkLengths: read[index] }),
      );
    }
  });
  return merged;
}

function readCardRating(
  row: unknown,
): (CardRating & { readonly attorneyId: string }) | null {
  const fields = readExact(row, CARD_RATING_COLUMNS);
  const attorneyId = fields?.get("attorney_id");
  const count = fields?.get("review_count");
  const average = fields?.get("average_rating");
  if (
    !isUuid(attorneyId) ||
    !Number.isSafeInteger(count) ||
    (count as number) < 1 ||
    typeof average !== "number" ||
    !Number.isFinite(average) ||
    average < 1 ||
    average > 5
  ) {
    return null;
  }
  return Object.freeze({ attorneyId, count: count as number, average });
}

export async function cardRatingsOf(
  reads: DiscoveryReads,
  jurisdictionId: string,
  attorneyIds: readonly string[],
): Promise<ReadonlyMap<string, CardRating>> {
  const none = new Map<string, CardRating>();
  const read = reads.cardRatings;
  if (read === undefined || attorneyIds.length === 0) {
    return none;
  }
  const rows = rowsOf(await attempt(() => read(jurisdictionId, attorneyIds)));
  if (rows === null || rows.length > attorneyIds.length) {
    return none;
  }
  const ratings = readRows(rows, readCardRating);
  if (
    ratings === null ||
    ratings.some((r) => !attorneyIds.includes(r.attorneyId)) ||
    new Set(ratings.map((r) => r.attorneyId)).size !== ratings.length
  ) {
    return none;
  }
  return new Map(
    ratings.map((r) => [
      r.attorneyId,
      Object.freeze({ count: r.count, average: r.average }),
    ]),
  );
}

// ---------------------------------------------------------------------------
// DEV-001 release 6 (pass 17b): one offer's bookable start times
// ---------------------------------------------------------------------------

export const BOOKING_START_COLUMNS = Object.freeze(["slot_start", "slot_end"]);
// The database's own bounds: at most 1000 starts over at most 32 days.
export const MAX_BOOKING_STARTS = 1000;
const MAX_BOOKING_RANGE_MS = 32 * 86_400_000;
const OPTION_VALUE = /^([a-z][a-z0-9_]{1,31})-([1-9][0-9]{0,3})$/;

export type BookingStart = { readonly start: string; readonly end: string };

export type BookingStartsView =
  | { readonly status: "invalid" }
  | { readonly status: "unavailable" }
  | {
      readonly status: "ready";
      readonly starts: readonly BookingStart[];
    };

function readBookingStart(row: unknown): BookingStart | null {
  const fields = readExact(row, BOOKING_START_COLUMNS);
  const start = fields?.get("slot_start");
  const end = fields?.get("slot_end");
  return isTimestamp(start) &&
    isTimestamp(end) &&
    Date.parse(start) < Date.parse(end)
    ? Object.freeze({ start, end })
    : null;
}

// The checked range of a start-times request: two instants, from before to,
// at most 32 days apart; null otherwise.
export function bookingRangeOf(
  from: unknown,
  to: unknown,
): { readonly from: string; readonly to: string } | null {
  if (!isTimestamp(from) || !isTimestamp(to)) {
    return null;
  }
  const start = Date.parse(from);
  const end = Date.parse(to);
  return start < end && end - start <= MAX_BOOKING_RANGE_MS
    ? Object.freeze({
        from: new Date(start).toISOString(),
        to: new Date(end).toISOString(),
      })
    : null;
}

// The bookable start times of one listed attorney's offer (the option value
// "modality-duration") over a range, read strictly: each a start before its
// end, inside the range, strictly increasing, the end the start plus the
// offer's length. An attorney who is not listed, an offer that is not
// priced and an unknown id all answer no start (the database's own answer).
export async function resolveBookingStarts(
  sources: Pick<DiscoverySources, "reads">,
  attorneyId: unknown,
  jurisdictionId: unknown,
  option: unknown,
  from: unknown,
  to: unknown,
): Promise<BookingStartsView> {
  try {
    const reads = await portFrom(sources.reads);
    return await bookingStartsVia(
      reads?.bookingStarts,
      attorneyId,
      jurisdictionId,
      option,
      from,
      to,
    );
  } catch {
    return UNAVAILABLE_VIEW;
  }
}

// The same through one read of public_attorney_booking_starts (the
// discovery port's, or the request review's own).
export async function bookingStartsVia(
  read: ((input: BookingStartsInput) => Promise<RowsResult>) | undefined,
  attorneyId: unknown,
  jurisdictionId: unknown,
  option: unknown,
  from: unknown,
  to: unknown,
): Promise<BookingStartsView> {
  try {
    const match = typeof option === "string" ? OPTION_VALUE.exec(option) : null;
    const range = bookingRangeOf(from, to);
    const duration = match === null ? 0 : Number(match[2]);
    if (
      !isUuid(attorneyId) ||
      !isUuid(jurisdictionId) ||
      match === null ||
      duration < 1 ||
      duration > 1440 ||
      range === null
    ) {
      return Object.freeze({ status: "invalid" });
    }
    if (read === undefined) {
      return UNAVAILABLE_VIEW;
    }
    const rows = rowsOf(
      await attempt(() =>
        read({
          attorneyId,
          jurisdictionId,
          modality: match[1],
          durationMinutes: duration,
          from: range.from,
          to: range.to,
        }),
      ),
    );
    if (rows === null || rows.length > MAX_BOOKING_STARTS) {
      return UNAVAILABLE_VIEW;
    }
    const starts = readRows(rows, readBookingStart);
    const low = Date.parse(range.from);
    const high = Date.parse(range.to);
    if (
      starts === null ||
      starts.some(
        (entry, index) =>
          Date.parse(entry.start) < low ||
          Date.parse(entry.start) >= high ||
          Date.parse(entry.end) - Date.parse(entry.start) !==
            duration * 60_000 ||
          (index > 0 &&
            Date.parse(entry.start) <= Date.parse(starts[index - 1].start)),
      )
    ) {
      return UNAVAILABLE_VIEW;
    }
    return Object.freeze({ status: "ready", starts: Object.freeze(starts) });
  } catch {
    return UNAVAILABLE_VIEW;
  }
}

// Whether one exact start is bookable now for a listed attorney's offer (the
// same read over the minute that starts there): true, false, or null when
// it cannot be told.
export async function bookingStartOffered(
  read: ((input: BookingStartsInput) => Promise<RowsResult>) | undefined,
  attorneyId: string,
  jurisdictionId: string,
  option: string,
  start: string,
): Promise<boolean | null> {
  const at = Date.parse(start);
  if (Number.isNaN(at)) {
    return false;
  }
  const view = await bookingStartsVia(
    read,
    attorneyId,
    jurisdictionId,
    option,
    new Date(at).toISOString(),
    new Date(at + 60_000).toISOString(),
  );
  if (view.status === "invalid") {
    return false;
  }
  if (view.status !== "ready") {
    return null;
  }
  return view.starts.some((entry) => Date.parse(entry.start) === at);
}

// ---------------------------------------------------------------------------
// DEV-001 pass 7: the practice areas' home page copy (PASS6-SPEC §1.3)
// ---------------------------------------------------------------------------

// One active practice area's summary and example situations, as the owner
// entered them on the staff catalogue (the database withholds a banned
// claim). Nothing is ever written here: with no copy an area has none.
export type AreaPresentation = {
  readonly summary: string | null;
  readonly examples: readonly string[];
};

export const AREA_PRESENTATION_COLUMNS = Object.freeze([
  "practice_area_id",
  "summary",
  "examples",
]);
// The database's own bounds.
export const MAX_AREA_PRESENTATIONS = 200;
const MAX_AREA_EXAMPLES = 4;
const AREA_TEXT_MAX = 120;

function readAreaPresentation(
  row: unknown,
): { readonly id: string; readonly value: AreaPresentation } | null {
  const fields = readExact(row, AREA_PRESENTATION_COLUMNS);
  if (fields === null) {
    return null;
  }
  const id = fields.get("practice_area_id");
  const summary = fields.get("summary");
  const examples = fields.get("examples");
  if (
    !isUuid(id) ||
    !(summary === null || isText(summary, AREA_TEXT_MAX)) ||
    !Array.isArray(examples) ||
    examples.length > MAX_AREA_EXAMPLES ||
    !examples.every((example) => isText(example, AREA_TEXT_MAX)) ||
    new Set(examples).size !== examples.length ||
    (summary === null && examples.length === 0)
  ) {
    return null;
  }
  return Object.freeze({
    id,
    value: Object.freeze({
      summary: summary as string | null,
      examples: Object.freeze([...(examples as string[])]),
    }),
  });
}

// The active practice areas' home page copy by area id, read strictly: an
// unreadable or unexpected answer is no copy at all (the explorer still shows
// every area with its links). It never throws.
export async function resolveAreaPresentations(
  sources: Pick<DiscoverySources, "reads">,
): Promise<ReadonlyMap<string, AreaPresentation>> {
  const none: ReadonlyMap<string, AreaPresentation> = new Map();
  try {
    const reads = await portFrom(sources.reads);
    const read = reads?.areaPresentations;
    if (read === undefined) {
      return none;
    }
    const rows = rowsOf(await attempt(() => read()));
    if (rows === null || rows.length > MAX_AREA_PRESENTATIONS) {
      return none;
    }
    const items = readRows(rows, readAreaPresentation);
    if (
      items === null ||
      new Set(items.map((item) => item.id)).size !== items.length
    ) {
      return none;
    }
    return new Map(items.map((item) => [item.id, item.value]));
  } catch {
    return none;
  }
}

// DEV-001 pass 10 (PASS3 C-DISC-2; PASS6 "Licensed in"): with
// chooseOnlyJurisdiction, a well-formed query that names no jurisdiction
// while the database lists exactly one is answered for that one, as the
// home page does; the view's query then names it. Anything else is answered
// as asked.
export async function resolveDirectory(
  sources: Pick<DiscoverySources, "reads">,
  asked: DiscoveryQuery,
  settings: { readonly chooseOnlyJurisdiction?: boolean } = {},
): Promise<DirectoryView> {
  try {
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE_VIEW;
    }
    const catalog = await filtersOf(reads);
    if (catalog === null) {
      return UNAVAILABLE_VIEW;
    }
    const query: DiscoveryQuery =
      settings.chooseOnlyJurisdiction === true &&
      !asked.malformed &&
      asked.jurisdictionId === null &&
      catalog.jurisdictions.length === 1
        ? Object.freeze({
            ...asked,
            jurisdictionId: catalog.jurisdictions[0].id,
          })
        : asked;
    const known = (list: readonly FilterOption[], id: string | null) =>
      id === null || list.some((option) => option.id === id);
    const base = {
      status: "ready" as const,
      jurisdictions: catalog.jurisdictions,
      practiceAreas: catalog.practiceAreas,
      query,
    };
    const empty = {
      options: null,
      details: new Map<string, CardDetails>(),
      ratings: new Map<string, CardRating>(),
      scheduledAlternative: null,
    };
    if (
      query.malformed ||
      !known(catalog.jurisdictions, query.jurisdictionId) ||
      !known(catalog.practiceAreas, query.practiceAreaId)
    ) {
      return Object.freeze({
        ...base,
        ...empty,
        prompt: "invalid",
        results: null,
      });
    }
    if (query.jurisdictionId === null) {
      return Object.freeze({
        ...base,
        ...empty,
        prompt: "choose",
        results: null,
      });
    }
    const jurisdictionId = query.jurisdictionId;
    // DEV-001 pass 6: the menus' choices for the jurisdiction; a refinement
    // that is not one of them (or a price that is not one of the currency's
    // presets) is not a listed choice and shows no result, never a broader
    // one.
    const options = await offerOptionsOf(reads, jurisdictionId);
    if (!refinementsOffered(query.refinements, options)) {
      return Object.freeze({
        ...base,
        ...empty,
        options,
        prompt: "invalid",
        results: null,
      });
    }
    const page = await directoryPage(reads, {
      jurisdictionId,
      practiceAreaId: query.practiceAreaId,
      availability: query.availability,
      page: query.page,
      refinements: query.refinements,
    });
    if (page === null) {
      return UNAVAILABLE_VIEW;
    }
    const { entries } = page;
    const more =
      entries.length > 0 && entries.every((entry) => entry.moreAfter);
    // DEV-001 pass 6: an empty first page of the "available now" filter
    // says how many can be scheduled instead (one more read, the same
    // filters).
    let scheduledAlternative: { count: number; more: boolean } | null = null;
    if (
      query.availability === "instant" &&
      query.page === 1 &&
      entries.length === 0
    ) {
      const scheduled = await directoryPage(reads, {
        jurisdictionId,
        practiceAreaId: query.practiceAreaId,
        availability: "scheduled",
        page: 1,
        refinements: query.refinements,
      });
      scheduledAlternative =
        scheduled === null
          ? null
          : Object.freeze({
              count: scheduled.entries.length,
              more:
                scheduled.entries.length > 0 &&
                scheduled.entries.every((entry) => entry.moreAfter),
            });
    }
    return Object.freeze({
      ...base,
      prompt: null,
      results: Object.freeze({
        entries,
        page: query.page,
        previousPage: query.page > 1 ? query.page - 1 : null,
        nextPage: more ? query.page + 1 : null,
      }),
      options,
      details: await withTalkLengths(
        reads,
        jurisdictionId,
        entries,
        await cardDetailsOf(
          reads,
          jurisdictionId,
          entries.map((entry) => entry.attorneyId),
        ),
      ),
      ratings: await cardRatingsOf(
        reads,
        jurisdictionId,
        entries.map((entry) => entry.attorneyId),
      ),
      scheduledAlternative,
    });
  } catch {
    return UNAVAILABLE_VIEW;
  }
}

// ---------------------------------------------------------------------------
// A public profile
// ---------------------------------------------------------------------------

// One public offer (MVP-001 S6 PS-A3).
export type PublicOffer = {
  readonly modality: string;
  readonly durationMinutes: number;
  readonly listedPriceMinor: number;
  readonly currency: string;
};

function readPublicOffer(row: unknown): PublicOffer | null {
  const fields = readExact(row, PUBLIC_OFFER_COLUMNS);
  const modality = fields?.get("modality");
  const duration = fields?.get("duration_minutes");
  const price = fields?.get("listed_price_minor");
  const currency = fields?.get("currency_code");
  if (
    typeof modality !== "string" ||
    !/^[a-z][a-z0-9_]{1,31}$/.test(modality) ||
    !Number.isSafeInteger(duration) ||
    (duration as number) < 1 ||
    (duration as number) > 1440 ||
    !Number.isSafeInteger(price) ||
    (price as number) < 1 ||
    (price as number) > 1_000_000_000_000 ||
    typeof currency !== "string" ||
    !/^[A-Z]{3}$/.test(currency)
  ) {
    return null;
  }
  return Object.freeze({
    modality,
    durationMinutes: duration as number,
    listedPriceMinor: price as number,
    currency,
  });
}

export type ProfileView =
  | { readonly status: "not-found" }
  | { readonly status: "unavailable" }
  | {
      readonly status: "ready";
      readonly profile: AttorneyProfile;
      readonly jurisdictionId: string | null;
      readonly offers: readonly PublicOffer[];
      // DEV-001 pass 5: each practice area offered on Rosuno in the chosen
      // jurisdiction with its specializations (empty when none is chosen or
      // the read is unavailable; the page then shows the plain area names).
      readonly areaDetails: readonly AreaDetail[];
      // DEV-001 release 6 (pass 17b): for a chosen jurisdiction, the
      // platform's lengths and types there (the panel's "Not offered"
      // choices; null when not readable) and the first bookable start (the
      // card's next opening; null when none is bookable or it cannot be
      // read, so the panel never offers to schedule then).
      readonly options: OfferOptions | null;
      readonly nextStart: string | null;
      // DEV-001 release 6 staging fixes (P4): for a chosen jurisdiction, the
      // Talk Now lengths and the hold period (null when not readable: the
      // panel then shows today's choices and an honest "per policy" line).
      readonly talkLengths: readonly TalkLength[] | null;
      readonly holdPeriod: HoldPeriod | null;
    };

export type TalkLength = {
  readonly minutes: number;
  readonly fitsNow: boolean;
  readonly schedulable: boolean;
};

export type HoldPeriod = {
  readonly responseWindowSeconds: number | null;
  readonly reservationSeconds: number | null;
};

const MAX_TALK_LENGTHS = 50;

function readTalkLength(row: unknown): TalkLength | null {
  const fields = readExact(row, [
    "duration_minutes",
    "fits_now",
    "schedulable",
  ]);
  const minutes = fields?.get("duration_minutes");
  const fitsNow = fields?.get("fits_now");
  const schedulable = fields?.get("schedulable");
  return Number.isSafeInteger(minutes) &&
    (minutes as number) >= 1 &&
    (minutes as number) <= 1440 &&
    typeof fitsNow === "boolean" &&
    typeof schedulable === "boolean"
    ? Object.freeze({ minutes: minutes as number, fitsNow, schedulable })
    : null;
}

const holdSeconds = (value: unknown): number | null | undefined =>
  value === null
    ? null
    : Number.isSafeInteger(value) &&
        (value as number) >= 1 &&
        (value as number) <= 2592000
      ? (value as number)
      : undefined;

async function talkLengthsOf(
  reads: DiscoveryReads,
  attorneyId: string,
  jurisdictionId: string,
): Promise<readonly TalkLength[] | null> {
  const read = reads.talkNowLengths;
  if (read === undefined) {
    return null;
  }
  const rows = rowsOf(await attempt(() => read(attorneyId, jurisdictionId)));
  if (rows === null || rows.length > MAX_TALK_LENGTHS) {
    return null;
  }
  const lengths = readRows(rows, readTalkLength);
  return lengths === null ||
    new Set(lengths.map((l) => l.minutes)).size !== lengths.length
    ? null
    : Object.freeze(lengths);
}

async function holdPeriodOf(
  reads: DiscoveryReads,
  jurisdictionId: string,
): Promise<HoldPeriod | null> {
  const read = reads.holdPeriod;
  if (read === undefined) {
    return null;
  }
  const rows = rowsOf(await attempt(() => read(jurisdictionId)));
  if (rows === null || rows.length !== 1) {
    return null;
  }
  const fields = readExact(rows[0], [
    "response_window_seconds",
    "payment_reservation_seconds",
  ]);
  const response = holdSeconds(fields?.get("response_window_seconds"));
  const reservation = holdSeconds(fields?.get("payment_reservation_seconds"));
  return fields === null || response === undefined || reservation === undefined
    ? null
    : Object.freeze({
        responseWindowSeconds: response,
        reservationSeconds: reservation,
      });
}

export type AreaDetail = {
  readonly name: string;
  readonly subcategories: readonly string[];
};

// DEV-001 release 6 staging fixes (L1): a profile opened with no
// jurisdiction (a direct /attorneys/<id> link) where the attorney is listed
// in exactly one jurisdiction is the profile for that jurisdiction (its
// prices, open times and booking), read the same way; listed in several,
// the profile stays jurisdiction-neutral and the page asks which one. A
// second read that cannot be completed leaves the neutral profile.
export async function resolveAttorneyProfileForLink(
  sources: Pick<DiscoverySources, "reads">,
  attorneyId: unknown,
  jurisdiction: QueryValue,
): Promise<ProfileView> {
  // DEV-001: no jurisdiction named and exactly one listed: the profile read
  // alone says so, and that jurisdiction's profile is then read in full,
  // instead of the full read being done twice (once without the jurisdiction).
  try {
    const head = await profileHeadOf(sources, attorneyId, jurisdiction);
    if ("status" in head) {
      return head;
    }
    if (
      head.jurisdictionId !== null ||
      head.profile.jurisdictions.length !== 1
    ) {
      return await profileTailOf(head.reads, head.profile, head.jurisdictionId);
    }
    const only = await resolveAttorneyProfile(
      sources,
      attorneyId,
      head.profile.jurisdictions[0].id,
    );
    return only.status === "ready"
      ? only
      : await profileTailOf(head.reads, head.profile, null);
  } catch {
    return UNAVAILABLE_VIEW;
  }
}

const NOT_FOUND = Object.freeze({ status: "not-found" } as const);

const MAX_AREA_DETAILS = 50;

function readAreaDetail(row: unknown): AreaDetail | null {
  const fields = readExact(row, ["practice_area_name", "subcategory_names"]);
  const name = fields?.get("practice_area_name");
  const subs = fields?.get("subcategory_names");
  return typeof name === "string" &&
    name !== "" &&
    Array.isArray(subs) &&
    subs.every((s) => typeof s === "string" && s !== "")
    ? Object.freeze({ name, subcategories: Object.freeze([...subs]) })
    : null;
}

// One listed attorney's profile. A malformed id or jurisdiction, an unknown
// id and an attorney who is not listed are all the same not-found answer.
export async function resolveAttorneyProfile(
  sources: Pick<DiscoverySources, "reads">,
  attorneyId: unknown,
  jurisdiction: QueryValue,
): Promise<ProfileView> {
  try {
    const head = await profileHeadOf(sources, attorneyId, jurisdiction);
    return "status" in head
      ? head
      : await profileTailOf(head.reads, head.profile, head.jurisdictionId);
  } catch {
    return UNAVAILABLE_VIEW;
  }
}

type ProfileHead =
  | {
      readonly reads: DiscoveryReads;
      readonly profile: AttorneyProfile;
      readonly jurisdictionId: string | null;
    }
  | { readonly status: "not-found" | "unavailable" };

// The profile read alone, judged: the attorney's profile (in the named
// jurisdiction when one is named) or the not-found / unavailable answer.
async function profileHeadOf(
  sources: Pick<DiscoverySources, "reads">,
  attorneyId: unknown,
  jurisdiction: QueryValue,
): Promise<ProfileHead> {
  const value = single(jurisdiction);
  const jurisdictionId =
    value === undefined || value === "" ? null : isUuid(value) ? value : "";
  if (!isUuid(attorneyId) || jurisdictionId === "") {
    return NOT_FOUND;
  }
  const reads = await portFrom(sources.reads);
  if (reads === null) {
    return UNAVAILABLE_VIEW;
  }
  const rows = rowsOf(
    await attempt(() => reads.profile(attorneyId, jurisdictionId)),
  );
  if (rows === null || rows.length > 1) {
    return UNAVAILABLE_VIEW;
  }
  if (rows.length === 0) {
    return NOT_FOUND;
  }
  const profile = readProfileRow(rows[0]);
  if (
    profile === null ||
    profile.attorneyId !== attorneyId ||
    (jurisdictionId !== null &&
      !profile.jurisdictions.some((j) => j.id === jurisdictionId)) ||
    (jurisdictionId === null && profile.windows.length > 0)
  ) {
    return UNAVAILABLE_VIEW;
  }
  return { reads, profile, jurisdictionId };
}

async function profileTailOf(
  reads: DiscoveryReads,
  profile: AttorneyProfile,
  jurisdictionId: string | null,
): Promise<ProfileView> {
  const attorneyId = profile.attorneyId;
  try {
    // DEV-001: the profile's independent reads (offers, practice areas, the
    // jurisdiction's lengths and types, the attorney's first bookable start,
    // the Talk Now lengths and the hold period) depend only on the attorney
    // and the jurisdiction, so they are asked together, not one after another
    // (about six round trips became one). Each answer is judged exactly as
    // before; only the offers are required.
    const areaRead = reads.practiceAreas;
    const [offerRows, areaRows, jurisdictionReads] = await Promise.all([
      attempt(() => reads.offers(attorneyId, jurisdictionId)).then(rowsOf),
      jurisdictionId !== null && areaRead !== undefined
        ? attempt(() => areaRead(attorneyId, jurisdictionId)).then(rowsOf)
        : Promise.resolve(undefined),
      jurisdictionId === null
        ? Promise.resolve(null)
        : Promise.all([
            offerOptionsOf(reads, jurisdictionId),
            cardDetailsOf(reads, jurisdictionId, [attorneyId]),
            talkLengthsOf(reads, attorneyId, jurisdictionId),
            holdPeriodOf(reads, jurisdictionId),
          ]),
    ]);
    if (offerRows === null || offerRows.length > MAX_PUBLIC_OFFERS) {
      return UNAVAILABLE_VIEW;
    }
    const offers = readRows(offerRows, readPublicOffer);
    if (
      offers === null ||
      new Set(
        offers.map((o) => `${o.modality}|${o.durationMinutes}|${o.currency}`),
      ).size !== offers.length ||
      (jurisdictionId !== null &&
        new Set(offers.map((o) => o.currency)).size > 1)
    ) {
      return UNAVAILABLE_VIEW;
    }
    let areaDetails: readonly AreaDetail[] = Object.freeze([]);
    if (areaRows !== undefined) {
      const details =
        areaRows === null || areaRows.length > MAX_AREA_DETAILS
          ? null
          : readRows(areaRows, readAreaDetail);
      areaDetails = details === null ? areaDetails : Object.freeze(details);
    }
    // DEV-001 release 6 (pass 17b): the jurisdiction's lengths and types and
    // the attorney's first bookable start there (the card's own read).
    const options: OfferOptions | null = jurisdictionReads?.[0] ?? null;
    const nextStart: string | null =
      jurisdictionReads?.[1].get(attorneyId)?.nextWindowStart ?? null;
    const talkLengths: readonly TalkLength[] | null =
      jurisdictionReads?.[2] ?? null;
    const holdPeriod: HoldPeriod | null = jurisdictionReads?.[3] ?? null;
    return Object.freeze({
      status: "ready",
      profile,
      jurisdictionId,
      offers,
      areaDetails,
      options,
      nextStart,
      talkLengths,
      holdPeriod,
    });
  } catch {
    return UNAVAILABLE_VIEW;
  }
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

export function selectionOf(values: {
  readonly attorney?: QueryValue;
  readonly jurisdiction?: QueryValue;
  readonly practice_area?: QueryValue;
  readonly availability?: QueryValue;
  readonly page?: QueryValue;
  readonly path?: QueryValue;
  readonly modality?: QueryValue;
  readonly duration?: QueryValue;
  readonly max_price?: QueryValue;
}): Selection | null {
  return selectionFrom({
    attorney: single(values.attorney),
    jurisdiction: single(values.jurisdiction),
    practice_area: single(values.practice_area),
    availability: single(values.availability),
    page: single(values.page),
    path: single(values.path),
    modality: single(values.modality),
    duration: single(values.duration),
    max_price: single(values.max_price),
  });
}

// DEV-001 pass 10 (PASS3 C-PROF-1): the profile booking panel's choice a
// selection request carries (option and day; DEV-001 release 6, pass 17b:
// and the exact start and the price shown), checked; null when any is
// present but malformed (the selection is then invalid, never broadened).
export function bookingChoiceOf(values: {
  readonly option?: QueryValue;
  readonly day?: QueryValue;
  readonly slot?: QueryValue;
  readonly price?: QueryValue;
}): BookingChoice | null {
  const option = single(values.option);
  const day = single(values.day);
  const slot = single(values.slot);
  const price = single(values.price);
  return option === null || day === null || slot === null || price === null
    ? null
    : bookingChoiceFrom({ option, day, slot, price });
}

export type SelectableIntake = {
  readonly id: string;
  readonly state: "submitted" | "active";
  readonly createdAt: string;
  // DEV-001 pass 10 (PASS3 C-INT-2): the practice area's public name of the
  // Intake's latest saved version, or null (the date titles it then).
  readonly practiceArea: string | null;
};

export type SelectionView =
  | { readonly status: "invalid" }
  | { readonly status: "unavailable" }
  | { readonly status: "denied" }
  | { readonly status: "not-available" }
  | { readonly status: "sign-in-required"; readonly signInHref: string }
  | {
      readonly status: "ready";
      readonly selection: Selection;
      // DEV-001 pass 10: the booking panel's choice, carried to Review.
      readonly choice: BookingChoice;
      readonly attorneyName: string;
      // DEV-001 release 6 staging fixes (D-B): the client's open legal
      // matters that can be booked with this attorney here (every open
      // matter shown when that cannot be read: matterMatch "unknown"; the
      // database refuses a matter that does not match either way), and how
      // many open matters were left out because they do not match.
      readonly intakes: readonly SelectableIntake[];
      readonly matterMatch: "known" | "unknown";
      readonly unmatchedIntakes: number;
      // Whether the client has more Intakes than the newest page shown.
      readonly moreIntakes: boolean;
      // The directory page the selection came from.
      readonly backHref: string;
    };

// DEV-001 pass 6: the directory context a result was seen in (the filters
// and page of the directory or home list), carried to the attorney's profile
// so a selection made there records the filters the client actually saw.
export type DirectoryContext = {
  readonly jurisdictionId: string;
  readonly practiceAreaId: string | null;
  readonly availability: AvailabilityFilter;
  readonly page: number;
  // DEV-001 pass 6: and the offer refinements of that list.
  readonly refinements: Refinements;
};

function directoryContextQuery(context: DirectoryContext): string {
  return [
    `jurisdiction=${context.jurisdictionId}`,
    ...(context.practiceAreaId === null
      ? []
      : [`practice_area=${context.practiceAreaId}`]),
    `availability=${context.availability}`,
    `page=${context.page}`,
    ...refinementQuery(context.refinements),
  ].join("&");
}

// The directory address of a context.
export function directoryPathOf(context: DirectoryContext): string {
  return `/find-an-attorney?${directoryContextQuery(context)}`;
}

// The directory address a selection came from.
export function directoryPathFor(selection: Selection): string {
  return directoryPathOf(selection);
}

// A listed attorney's profile address carrying the context it was seen in.
export function profilePathFor(
  attorneyId: string,
  context: DirectoryContext,
): string {
  return `/attorneys/${attorneyId}?${directoryContextQuery(context)}`;
}

// The context a profile request carries, or null when it carries none (a
// direct link: only a jurisdiction, or nothing) or any value is malformed or
// names another jurisdiction than the profile's. Without a context, a
// selection from the profile records the request path as the filter, on the
// first page (the interim of owner decision D1).
export function profileContextOf(
  values: {
    readonly practice_area?: QueryValue;
    readonly availability?: QueryValue;
    readonly page?: QueryValue;
    readonly modality?: QueryValue;
    readonly duration?: QueryValue;
    readonly max_price?: QueryValue;
  },
  jurisdictionId: string | null,
): DirectoryContext | null {
  if (
    jurisdictionId === null ||
    (values.practice_area === undefined &&
      values.availability === undefined &&
      values.page === undefined &&
      values.modality === undefined &&
      values.duration === undefined &&
      values.max_price === undefined)
  ) {
    return null;
  }
  const query = discoveryQueryOf({ jurisdiction: jurisdictionId, ...values });
  if (query.malformed || query.jurisdictionId !== jurisdictionId) {
    return null;
  }
  return Object.freeze({
    jurisdictionId,
    practiceAreaId: query.practiceAreaId,
    availability: query.availability,
    page: query.page,
    refinements: query.refinements,
  });
}

// The selection for one request path from a profile: the context's filters
// and page when the profile carries one, else the path as the filter on the
// first page.
export function profileSelectionOf(
  attorneyId: string,
  jurisdictionId: string,
  context: DirectoryContext | null,
  requestPath: RequestPath,
): Selection {
  return Object.freeze({
    attorneyId,
    jurisdictionId,
    practiceAreaId: context?.practiceAreaId ?? null,
    availability: context?.availability ?? requestPath,
    page: context?.page ?? 1,
    requestPath,
    refinements: context?.refinements ?? NO_REFINEMENTS,
  });
}

const OPEN_STATES = Object.freeze(["submitted", "active"] as const);

export async function resolveSelection(
  sources: DiscoverySources,
  selection: Selection | null,
  // DEV-001 pass 10: the booking panel's choice (none by default); null
  // when malformed.
  choice: BookingChoice | null = NO_BOOKING_CHOICE,
): Promise<SelectionView> {
  try {
    if (selection === null || choice === null) {
      return Object.freeze({ status: "invalid" });
    }
    const session = await resolveSession(sources.session);
    if (session.status !== "authenticated") {
      return Object.freeze({
        status: "sign-in-required",
        signInHref: signInPathFor(selection, choice),
      });
    }
    const client = await verifiedClientOf(sources.clientIntake);
    if (!("clientId" in client)) {
      return refusalView(client, selection, choice);
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE_VIEW;
    }
    const rows = rowsOf(
      await attempt(() =>
        reads.profile(selection.attorneyId, selection.jurisdictionId),
      ),
    );
    if (rows === null || rows.length > 1) {
      return UNAVAILABLE_VIEW;
    }
    const profile = rows.length === 1 ? readProfileRow(rows[0]) : null;
    if (rows.length === 1 && profile === null) {
      return UNAVAILABLE_VIEW;
    }
    if (profile === null || profile.attorneyId !== selection.attorneyId) {
      return Object.freeze({ status: "not-available" });
    }
    const workspace = await resolveClientWorkspace(sources.clientIntake, "1");
    if (workspace.status !== "ready") {
      return refusalView(workspace, selection, choice);
    }
    const intakes = workspace.intakes
      .filter(
        (intake): intake is typeof intake & { state: "submitted" | "active" } =>
          isOneOf(OPEN_STATES, intake.state),
      )
      .map((intake) =>
        Object.freeze({
          id: intake.id,
          state: intake.state,
          createdAt: intake.createdAt,
          practiceArea: intake.practiceArea,
        }),
      );
    // DEV-001 release 6 staging fixes (D-B): only a matter in a practice
    // area the attorney is approved for in this jurisdiction is offered.
    const matching = await matchingIntakesOf(
      reads,
      selection,
      intakes.map((intake) => intake.id),
    );
    const offered =
      matching === null
        ? intakes
        : intakes.filter((intake) => matching.has(intake.id));
    return Object.freeze({
      status: "ready",
      selection,
      choice,
      attorneyName: profile.displayName,
      intakes: Object.freeze(offered),
      matterMatch: matching === null ? "unknown" : "known",
      unmatchedIntakes: intakes.length - offered.length,
      moreIntakes: workspace.olderPage !== null,
      backHref: directoryPathFor(selection),
    });
  } catch {
    return UNAVAILABLE_VIEW;
  }
}

// DEV-001 release 6 staging fixes (D-B): the ids, among the given open
// legal matters, that the database says can be booked with the selection's
// attorney in its jurisdiction; null when that cannot be read (no port, a
// failed read, or an answer naming any other id).
async function matchingIntakesOf(
  reads: DiscoveryReads,
  selection: Selection,
  intakeIds: readonly string[],
): Promise<ReadonlySet<string> | null> {
  if (intakeIds.length === 0) {
    return new Set();
  }
  const read = reads.bookingMatters;
  if (read === undefined) {
    return null;
  }
  const rows = rowsOf(
    await attempt(() =>
      read(selection.attorneyId, selection.jurisdictionId, intakeIds),
    ),
  );
  if (rows === null) {
    return null;
  }
  const matching = new Set<string>();
  for (const row of rows) {
    const id = readExact(row, ["intake_id"])?.get("intake_id");
    if (typeof id !== "string" || !intakeIds.includes(id)) {
      return null;
    }
    matching.add(id);
  }
  return matching;
}

function refusalView(
  refusal: Refusal,
  selection: Selection,
  choice: BookingChoice,
): SelectionView {
  if (refusal.status === "sign-in-required") {
    return Object.freeze({
      status: "sign-in-required",
      signInHref: signInPathFor(selection, choice),
    });
  }
  return refusal.status === "denied"
    ? Object.freeze({ status: "denied" })
    : UNAVAILABLE_VIEW;
}

// ---------------------------------------------------------------------------
// The selection's server action
// ---------------------------------------------------------------------------

export type SelectionActionState =
  | { readonly status: "idle" }
  | { readonly status: "created"; readonly referralId: string }
  | { readonly status: "invalid" }
  | { readonly status: "not-found" }
  | { readonly status: "intake-not-ready" }
  | { readonly status: "not-available" }
  | { readonly status: "rate-limited" }
  | { readonly status: "outcome-unknown" }
  | { readonly status: "sign-in-required" }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" };

export const INITIAL_SELECTION_STATE: SelectionActionState = Object.freeze({
  status: "idle",
});

const STATE = (status: Exclude<SelectionActionState["status"], "created">) =>
  Object.freeze({ status }) as SelectionActionState;

const SELECTION_FIELDS = Object.freeze([
  "intake",
  "path",
  "attorney",
  "jurisdiction",
  "practice_area",
  "availability",
  "page",
  // DEV-001 pass 6: the optional offer refinements.
  "modality",
  "duration",
  "max_price",
]);

const OPTIONAL_FIELDS = Object.freeze([
  "practice_area",
  "modality",
  "duration",
  "max_price",
]);

// Each selection field at most once and as text (practice_area and the
// refinements may be absent); a repeated or non-text field is null. Other
// names are not read.
function strictFields(formData: FormData): ReadonlyMap<string, string> | null {
  const fields = new Map<string, string>();
  for (const name of SELECTION_FIELDS) {
    const values = formData.getAll(name);
    if (values.length === 0 && OPTIONAL_FIELDS.includes(name)) {
      continue;
    }
    const [value] = values;
    if (values.length !== 1 || typeof value !== "string") {
      return null;
    }
    fields.set(name, value);
  }
  return fields;
}

function answerOf(answer: unknown): CallAnswer {
  const kind = readExact(answer, ["kind"])?.get("kind");
  if (kind === "rejected" || kind === "unreadable") {
    return Object.freeze({ kind });
  }
  const fields = readExact(answer, ["kind", "outcome", "value"]);
  const outcome = fields?.get("outcome");
  const value = fields?.get("value");
  if (
    fields?.get("kind") !== "answer" ||
    !isOneOf(REFERRAL_OUTCOMES, outcome) ||
    !(value === null || typeof value === "string")
  ) {
    return Object.freeze({ kind: "unreadable" });
  }
  return Object.freeze({ kind: "answer", outcome, value });
}

// Records the client's selection as a Referral of one of the client's own
// Intakes, through the database's own function, and reports only its fixed
// outcome. The submitted values are checked first (each once, of its own
// form); the database decides everything again.
export async function createReferral(
  sources: DiscoverySources,
  formData: unknown,
): Promise<SelectionActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return STATE("unavailable");
    }
    const fields = strictFields(formData);
    if (fields === null) {
      return STATE("invalid");
    }
    const selection = selectionFrom({
      attorney: fields.get("attorney"),
      jurisdiction: fields.get("jurisdiction"),
      practice_area: fields.get("practice_area") ?? "",
      availability: fields.get("availability"),
      page: fields.get("page"),
      modality: fields.get("modality") ?? "",
      duration: fields.get("duration") ?? "",
      max_price: fields.get("max_price") ?? "",
    });
    const intakeId = fields.get("intake");
    const path = fields.get("path");
    if (
      selection === null ||
      !isUuid(intakeId) ||
      !isOneOf(REQUEST_PATHS, path)
    ) {
      return STATE("invalid");
    }
    const client = await verifiedClientIntakeOf(sources.clientIntake, intakeId);
    if (!("client" in client)) {
      if (client.status === "not-found") {
        return STATE("not-found");
      }
      return STATE(client.status);
    }
    const reads = await portFrom(sources.reads);
    const writes = await portFrom(sources.writes);
    if (reads === null || writes === null) {
      return STATE("unavailable");
    }
    const environment = bindEnvironment(
      rowsOf(await attempt(() => reads.environmentIdentity())),
      sources.environment(),
    );
    if (environment === "unrecorded" || environment === "mismatch") {
      return STATE("unavailable");
    }
    const answer = answerOf(
      await attempt(() =>
        writes.createReferral({
          intakeId,
          attorneyId: selection.attorneyId,
          jurisdictionId: selection.jurisdictionId,
          practiceAreaId: selection.practiceAreaId,
          path,
          availability: selection.availability,
          page: selection.page,
          refinements: selection.refinements,
        }),
      ),
    );
    if (answer.kind === "rejected") {
      return STATE("unavailable");
    }
    if (answer.kind === "unreadable") {
      return STATE("outcome-unknown");
    }
    switch (answer.outcome) {
      case "created":
        return isUuid(answer.value)
          ? Object.freeze({ status: "created", referralId: answer.value })
          : STATE("outcome-unknown");
      case "invalid":
        return STATE("invalid");
      case "not_found":
        return STATE("not-found");
      case "intake_not_ready":
        return STATE("intake-not-ready");
      case "not_available":
        return STATE("not-available");
      case "rate_limited":
        return STATE("rate-limited");
      default:
        return STATE("outcome-unknown");
    }
  } catch {
    return STATE("unavailable");
  }
}

// ---------------------------------------------------------------------------
// The client's attempts on one Intake
// ---------------------------------------------------------------------------

export type ReferralAttempt = {
  readonly ordinal: number;
  readonly createdAt: string;
  readonly attorneyName: string | null;
  readonly path: RequestPath | null;
  // Whether an outcome has been recorded. The outcome taxonomy is gated
  // configuration, so its codes are never shown as wording.
  readonly outcomeRecorded: boolean;
};

export type IntakeReferralsView =
  | { readonly status: "unavailable" }
  | { readonly status: "not-found" }
  | {
      readonly status: "ready";
      readonly attempts: readonly ReferralAttempt[];
      readonly canSelect: boolean;
    };

function readAttempt(row: unknown): ReferralAttempt | null {
  const fields = readExact(row, REFERRAL_ATTEMPT_COLUMNS);
  if (fields === null) {
    return null;
  }
  const ordinal = fields.get("attempt_ordinal");
  const createdAt = fields.get("created_at");
  const name = fields.get("attorney_display_name");
  const path = fields.get("request_path");
  const outcome = fields.get("outcome_code");
  if (
    !Number.isSafeInteger(ordinal) ||
    (ordinal as number) < 1 ||
    !isTimestamp(createdAt) ||
    !(name === null || isText(name, 200)) ||
    !(path === null || isOneOf(REQUEST_PATHS, path)) ||
    !(
      outcome === null ||
      (typeof outcome === "string" && /^[a-z][a-z0-9_]{1,63}$/.test(outcome))
    )
  ) {
    return null;
  }
  return Object.freeze({
    ordinal: ordinal as number,
    createdAt,
    attorneyName: name,
    path,
    outcomeRecorded: outcome !== null,
  });
}

// The Referral attempts of one of the verified client's own Intakes, in
// order, and whether the client may make another selection for it.
export async function resolveIntakeReferrals(
  sources: Pick<DiscoverySources, "clientIntake" | "reads">,
  intakeId: unknown,
): Promise<IntakeReferralsView> {
  try {
    const intake = await verifiedClientIntakeOf(sources.clientIntake, intakeId);
    if (!("client" in intake)) {
      return intake.status === "not-found" ? NOT_FOUND : UNAVAILABLE_VIEW;
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE_VIEW;
    }
    const rows = rowsOf(
      await attempt(() => reads.clientReferrals(intake.intakeId)),
    );
    if (rows === null || rows.length > MAX_REFERRAL_ATTEMPTS) {
      return UNAVAILABLE_VIEW;
    }
    const attempts = readRows(rows, readAttempt);
    if (
      attempts === null ||
      attempts.some((entry, index) => entry.ordinal !== index + 1)
    ) {
      return UNAVAILABLE_VIEW;
    }
    return Object.freeze({
      status: "ready",
      attempts,
      canSelect: isOneOf(OPEN_STATES, intake.state),
    });
  } catch {
    return UNAVAILABLE_VIEW;
  }
}

export { selectionPath };

// ---------------------------------------------------------------------------
// DEV-001: the listed attorneys' public profile paths (the sitemap)
// ---------------------------------------------------------------------------

export const SITEMAP_MAX_PAGES = 5;
export const SITEMAP_MAX_PATHS = 1000;

// Every listed attorney's public profile path, one per attorney and
// jurisdiction, in directory order, read through the same public directory
// reads the page uses (so exactly the attorneys the directory lists, no
// more). At most five pages of each jurisdiction and 1000 paths are read; a
// read that cannot be completed ends the list there, never invents a path.
export async function resolveListedProfilePaths(
  sources: Pick<DiscoverySources, "reads">,
): Promise<readonly string[]> {
  try {
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return Object.freeze([]);
    }
    const catalog = await filtersOf(reads);
    if (catalog === null) {
      return Object.freeze([]);
    }
    const paths: string[] = [];
    for (const jurisdiction of catalog.jurisdictions) {
      for (let page = 1; page <= SITEMAP_MAX_PAGES; page += 1) {
        const read = await directoryPage(reads, {
          jurisdictionId: jurisdiction.id,
          practiceAreaId: null,
          availability: "any",
          page,
          refinements: NO_REFINEMENTS,
        });
        if (read === null) {
          break;
        }
        for (const entry of read.entries) {
          paths.push(
            `/attorneys/${entry.attorneyId}?jurisdiction=${jurisdiction.id}`,
          );
        }
        if (read.entries.length < DIRECTORY_PAGE_SIZE) {
          break;
        }
      }
      if (paths.length >= SITEMAP_MAX_PATHS) {
        break;
      }
    }
    return Object.freeze(paths.slice(0, SITEMAP_MAX_PATHS));
  } catch {
    return Object.freeze([]);
  }
}
