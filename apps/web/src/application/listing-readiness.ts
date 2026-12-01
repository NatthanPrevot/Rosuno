// The attorney's own listing readiness (DEV-001 release 4: approved
// attorneys who could switch Talk Now on but were not listed).
//
// The database's own read, attorney_listing_readiness (20261209010000;
// DEV-001 release 5, 20261210040000: and whether Rosuno is paused there, and
// withdrawn licence claims left out), answers per licensed jurisdiction
// whether the profile is listed now (discovery_attorney_listed, the
// directory's own rule), the waitlist state,
// whether the display name is presentable, the live eligibility result with
// each factor's and record's outcome and reason code, each membership's
// status and whether the practice-area filter shows it, how many current
// offers a visitor would see and whether a window is offered. Never a policy
// value, version or evidence id. This module reads each row strictly and
// derives, from those facts only, what keeps the profile from being listed
// (the gaps); the words are the presentation's.

import { isOneOf, isUuid, readExact } from "./professional-records.ts";

export const READINESS_COLUMNS = Object.freeze([
  "jurisdiction_id",
  "waitlist",
  // DEV-001 release 5: restricted or suspended (closed to the marketplace,
  // not the waitlist).
  "paused",
  "listed",
  "name_presentable",
  "assessment",
  "factors",
  "practice_areas",
  "public_offers",
  "offered_window",
]);

// The read's own bound.
export const MAX_READINESS_ROWS = 20;

export const READINESS_RESULTS = Object.freeze([
  "eligible",
  "not_eligible",
  "undetermined",
  "unverifiable",
] as const);
export type ReadinessResult = (typeof READINESS_RESULTS)[number];

export const READINESS_FACTORS = Object.freeze([
  "account",
  "profile",
  "policy",
  "license",
  "insurance",
  "discipline",
  "practice_area",
] as const);
export type ReadinessFactorName = (typeof READINESS_FACTORS)[number];

export const FACTOR_OUTCOMES = Object.freeze([
  "pass",
  "fail",
  "undetermined",
  "not_required",
  "not_applicable",
] as const);
export type FactorOutcome = (typeof FACTOR_OUTCOMES)[number];

const REASON = /^[a-z][a-z0-9_]{1,63}$/;

export type ReadinessRecord = {
  readonly id: string;
  readonly outcome: FactorOutcome;
  readonly reason: string;
};

export type ReadinessFactor = {
  readonly factor: ReadinessFactorName;
  readonly outcome: FactorOutcome;
  readonly reason: string;
  readonly records: readonly ReadinessRecord[];
};

export type ReadinessArea = {
  readonly practiceAreaId: string;
  readonly status: string;
  readonly shownInAreaFilter: boolean;
};

export type JurisdictionReadiness = {
  readonly jurisdictionId: string;
  readonly waitlist: boolean;
  // DEV-001 release 5: Rosuno is paused there (restricted or suspended).
  readonly paused: boolean;
  readonly listed: boolean;
  readonly namePresentable: boolean;
  readonly assessment: ReadinessResult;
  readonly factors: readonly ReadinessFactor[];
  readonly practiceAreas: readonly ReadinessArea[];
  readonly publicOffers: number;
  readonly offeredWindow: boolean;
};

function readRecord(value: unknown): ReadinessRecord | null {
  const f = readExact(value, ["id", "outcome", "reason"]);
  const id = f?.get("id");
  const outcome = f?.get("outcome");
  const reason = f?.get("reason");
  if (
    f === null ||
    !isUuid(id) ||
    !isOneOf(FACTOR_OUTCOMES, outcome) ||
    typeof reason !== "string" ||
    !REASON.test(reason)
  ) {
    return null;
  }
  return Object.freeze({ id, outcome, reason });
}

function readFactor(value: unknown): ReadinessFactor | null {
  const f = readExact(value, ["factor", "outcome", "reason", "records"]);
  const factor = f?.get("factor");
  const outcome = f?.get("outcome");
  const reason = f?.get("reason");
  const records = f?.get("records");
  if (
    f === null ||
    !isOneOf(READINESS_FACTORS, factor) ||
    !isOneOf(FACTOR_OUTCOMES, outcome) ||
    typeof reason !== "string" ||
    !REASON.test(reason) ||
    !Array.isArray(records) ||
    records.length > 500
  ) {
    return null;
  }
  const read: ReadinessRecord[] = [];
  for (const record of records) {
    const r = readRecord(record);
    if (r === null) {
      return null;
    }
    read.push(r);
  }
  return Object.freeze({
    factor,
    outcome,
    reason,
    records: Object.freeze(read),
  });
}

function readArea(value: unknown): ReadinessArea | null {
  const f = readExact(value, [
    "practice_area_id",
    "status",
    "shown_in_area_filter",
  ]);
  const id = f?.get("practice_area_id");
  const status = f?.get("status");
  const shown = f?.get("shown_in_area_filter");
  if (
    f === null ||
    !isUuid(id) ||
    typeof status !== "string" ||
    status.trim() === "" ||
    status.length > 64 ||
    typeof shown !== "boolean"
  ) {
    return null;
  }
  return Object.freeze({
    practiceAreaId: id,
    status,
    shownInAreaFilter: shown,
  });
}

// One row of the read, strictly (exactly its ten columns, each checked), or
// null.
export function readReadinessRow(row: unknown): JurisdictionReadiness | null {
  const f = readExact(row, READINESS_COLUMNS);
  if (f === null) {
    return null;
  }
  const jurisdictionId = f.get("jurisdiction_id");
  const waitlist = f.get("waitlist");
  const paused = f.get("paused");
  const listed = f.get("listed");
  const namePresentable = f.get("name_presentable");
  const assessment = f.get("assessment");
  const factors = f.get("factors");
  const areas = f.get("practice_areas");
  const publicOffers = f.get("public_offers");
  const offeredWindow = f.get("offered_window");
  if (
    !isUuid(jurisdictionId) ||
    typeof waitlist !== "boolean" ||
    typeof paused !== "boolean" ||
    typeof listed !== "boolean" ||
    typeof namePresentable !== "boolean" ||
    !isOneOf(READINESS_RESULTS, assessment) ||
    !Array.isArray(factors) ||
    factors.length > READINESS_FACTORS.length ||
    !Array.isArray(areas) ||
    areas.length > 50 ||
    !Number.isSafeInteger(publicOffers) ||
    (publicOffers as number) < 0 ||
    (publicOffers as number) > 100 ||
    typeof offeredWindow !== "boolean"
  ) {
    return null;
  }
  const readFactors: ReadinessFactor[] = [];
  for (const factor of factors) {
    const r = readFactor(factor);
    if (r === null || readFactors.some((x) => x.factor === r.factor)) {
      return null;
    }
    readFactors.push(r);
  }
  const readAreas: ReadinessArea[] = [];
  for (const area of areas) {
    const r = readArea(area);
    if (r === null) {
      return null;
    }
    readAreas.push(r);
  }
  return Object.freeze({
    jurisdictionId,
    waitlist,
    paused,
    listed,
    namePresentable,
    assessment,
    factors: Object.freeze(readFactors),
    practiceAreas: Object.freeze(readAreas),
    publicOffers: publicOffers as number,
    offeredWindow,
  });
}

// What keeps a profile from being listed in one jurisdiction, from the row's
// own facts, in the order an attorney can act on them. A factor that passes
// (or is not required here) is never a gap; a licence or insurance record
// gap names the record and its own reason.
export type ListingGap =
  | { readonly kind: "waitlist" }
  // DEV-001 release 5: Rosuno is paused there (the jurisdiction is
  // restricted or suspended, which closes it like the waitlist).
  | { readonly kind: "paused" }
  | { readonly kind: "account" }
  | { readonly kind: "profile"; readonly reason: string }
  | { readonly kind: "name" }
  | { readonly kind: "policy" }
  | { readonly kind: "unverifiable" }
  | {
      readonly kind: "license" | "insurance" | "discipline";
      readonly reason: string;
      readonly recordId: string | null;
    }
  // Every listing requirement passes and the profile is still not listed
  // (the directory's own bound, or a change since the read).
  | { readonly kind: "pending" };

const BLOCKING: readonly FactorOutcome[] = Object.freeze([
  "fail",
  "undetermined",
]);

export function listingGapsOf(
  row: JurisdictionReadiness,
): readonly ListingGap[] {
  if (row.listed) {
    return Object.freeze([]);
  }
  const gaps: ListingGap[] = [];
  if (row.waitlist) {
    gaps.push({ kind: "waitlist" });
  }
  // DEV-001 release 5: the read's own paused fact (restricted or suspended),
  // never the waitlist's words.
  if (row.paused === true && !row.waitlist) {
    gaps.push({ kind: "paused" });
  }
  if (row.assessment === "unverifiable") {
    gaps.push({ kind: "unverifiable" });
  }
  const factor = (name: ReadinessFactorName) =>
    row.factors.find((entry) => entry.factor === name);
  const blocks = (entry: ReadinessFactor | undefined) =>
    entry !== undefined && BLOCKING.includes(entry.outcome);
  if (blocks(factor("account"))) {
    gaps.push({ kind: "account" });
  }
  const profile = factor("profile");
  if (profile !== undefined && blocks(profile)) {
    gaps.push({ kind: "profile", reason: profile.reason });
  }
  if (!row.namePresentable) {
    gaps.push({ kind: "name" });
  }
  if (blocks(factor("policy"))) {
    gaps.push({ kind: "policy" });
  }
  for (const name of ["license", "insurance", "discipline"] as const) {
    const entry = factor(name);
    if (entry === undefined || !blocks(entry)) {
      continue;
    }
    // Without a policy every dependent factor says so; the policy gap
    // already explains it.
    if (entry.reason === "policy_undetermined") {
      continue;
    }
    const failing = entry.records.filter((record) =>
      BLOCKING.includes(record.outcome),
    );
    if (failing.length === 0 || name === "discipline") {
      gaps.push({ kind: name, reason: entry.reason, recordId: null });
      continue;
    }
    for (const record of failing) {
      gaps.push({ kind: name, reason: record.reason, recordId: record.id });
    }
  }
  if (gaps.length === 0) {
    gaps.push({ kind: "pending" });
  }
  return Object.freeze(gaps.map((gap) => Object.freeze(gap)));
}

// Whether the profile is listed in at least one jurisdiction.
export function listedAnywhere(
  rows: readonly JurisdictionReadiness[],
): boolean {
  return rows.some((row) => row.listed);
}
