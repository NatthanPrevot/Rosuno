// Attorney professional setup (P3-003).
//
// Provider-neutral and injectable: each request hands in its own ports. For
// every read and every change it establishes afresh, on the server, the
// trusted session subject, a fresh Auth read of that account with a confirmed
// email, the account's one active Rosuno User, and that User's own Attorney
// Profile. Nothing the browser sends chooses an identity, User, profile,
// lifecycle stage, verification status, or authority: a submitted record id
// only names which of the attorney's own records to change, and every write
// is keyed by the verified profile as well.
//
// What an attorney submits here are claims and requests, never findings.
// Claims are kept apart from verification evidence and from the
// source-observed license status, which only review staff record. Claims can
// be added or revised only while the profile is in the applicant stage and
// only while no verification evidence is linked to the record, so a
// relied-upon record is never rewritten. Submitting asks for review
// (applicant to under_review) and approves nothing. The readiness view keeps
// account access, the profile lifecycle stage, verification evidence status,
// recorded Eligibility determinations, and marketplace and scheduling
// readiness apart; this page becomes the source of none of them.
//
// DEV-001 release 5 (the owner's directive of 2026-11-30): an under-review
// profile may change its headline and biography (its display name and years
// of experience stay as submitted); an approved profile may add a licence
// or insurance claim, which review staff then verify, and revise one only
// while staff have not checked it (the applicant stage's own rule for an
// unreviewed claim; never a claim with staff evidence); a new claim may be
// refused as rate limited (the database's fixed abuse bounds); an
// applicant whose claim review staff flagged (its latest evidence records a
// discrepancy) may withdraw it or replace it with a corrected claim, and the
// flagged claim, its evidence and its withdrawal stay on the record; and one
// insurance policy may be added for several licensed jurisdictions at once,
// one claim per jurisdiction through the same write.
//
// DEV-001 release 5, pass 16b (the five-section application): the setup
// also reads the account's own first and last name (its own User row, under
// its own row policy), so the application's Personal information starts
// from them; and a profile-details form that doesn't carry a field (the
// application's Personal information carries the name and years, the
// workspace's "Prepare your profile" the headline and biography) keeps that
// field as recorded instead of clearing it. A field the form carries,
// empty included, is saved as before.
//
// DEV-001 release 5, pass 16d (the owner's decision of 2026-12-01): a
// corrected licence may keep the flagged licence's jurisdiction and number;
// it is a new claim review staff verify again, and the flagged claim stays
// on the record as withdrawn (20261211010000).
//
// Every change is one call of one attorney write function through the
// request's own authenticated session (P3-904). The checks below decide what
// the page tells the attorney before anything is sent; the database function
// decides again, on locked rows and for the session's own identity, whether
// the change happens, and writes it together with its audit event in one
// transaction. Only its "applied" answer is reported as saved.

import {
  AUDIT_ACTIONS,
  writeOnce,
  type WriteAnswer,
  type WriteResult,
} from "./professional-audit.ts";
import {
  activeUserOf,
  attempt,
  confirmedAccountOf,
  DENIED,
  portFrom,
  rowsOf,
  SIGN_IN_REQUIRED,
  textField,
  UNAVAILABLE,
  type AccountSource,
  type Refusal,
  type RowsResult,
} from "./professional-identity.ts";
import {
  isDate,
  isOneOf,
  isTimestamp,
  PROFILE_STATES,
  isUuid,
  readClaimWithdrawal,
  readExact,
  readInsurance,
  readJurisdiction,
  readLicense,
  readPracticeArea,
  readPracticeAuthorisation,
  readProfile,
  readRows,
  type InsuranceRecord,
  type LicenseRecord,
  type PracticeAuthorisationRecord,
  type ProfileRecord,
  type ProfileState,
  type SubjectKind,
} from "./professional-records.ts";
import {
  MAX_READINESS_ROWS,
  readReadinessRow,
  type JurisdictionReadiness,
} from "./listing-readiness.ts";
import type { StepUpRequired } from "./session-assurance.ts";
import type { ServerSessionSource } from "./session.ts";

// Request-scoped, unprivileged reads under the database's own-row policies,
// keyed only by the verified account, User, and profile.
export type AttorneyProfessionalReads = {
  readonly usersOf: (accountId: string) => Promise<RowsResult>;
  readonly profilesOf: (userId: string) => Promise<RowsResult>;
  readonly licensesOf: (attorneyId: string) => Promise<RowsResult>;
  readonly insuranceOf: (attorneyId: string) => Promise<RowsResult>;
  readonly authorisationsOf: (attorneyId: string) => Promise<RowsResult>;
  readonly practiceAreas: () => Promise<RowsResult>;
  // DEV-001 pass 11 (20261208030000): attorney_application_history()
  readonly applicationHistory: () => Promise<RowsResult>;
  // DEV-001 release 4 (20261209010000): attorney_listing_readiness()
  readonly listingReadiness: () => Promise<RowsResult>;
  // DEV-001 release 5 (20261210020000): the caller's own claim withdrawals,
  // under their own row policy.
  readonly claimWithdrawalsOf?: (attorneyId: string) => Promise<RowsResult>;
  // DEV-001 release 5, pass 16b (20261210050000): the account's own first
  // and last name, from its own User row (users_select_own).
  readonly accountNamesOf?: (userId: string) => Promise<RowsResult>;
  // DEV-001 release 6, pass 17c1 (20261213020000): the active options of one
  // credential list (credential_type_options; any active account).
  readonly credentialOptions?: (
    kind: "license_type" | "coverage_type",
  ) => Promise<RowsResult>;
};

// DEV-001 release 6 (pass 17c1; the owner's directive of 2026-12-01:
// applicable licence-type and insurance-type selectors, "Configurable license
// types, insurance types"): the active licence types and types of cover staff
// configured, as labels in their order. A list that can't be read, or reads
// as anything else, is empty: the form then offers the free text alone, as
// before; the claim always stores the text chosen or typed.
export type CredentialChoices = {
  readonly licenseTypes: readonly string[];
  readonly coverageTypes: readonly string[];
};

const NO_CHOICES: CredentialChoices = Object.freeze({
  licenseTypes: Object.freeze([]),
  coverageTypes: Object.freeze([]),
});

function choiceLabelsOf(result: unknown): readonly string[] {
  const rows = rowsOf(result);
  if (rows === null || rows.length > 50) {
    return Object.freeze([]);
  }
  const labels: string[] = [];
  for (const row of rows) {
    const fields = readExact(row, ["option_id", "label", "sort_position"]);
    const label = fields?.get("label");
    if (
      fields === null ||
      !isUuid(fields.get("option_id")) ||
      typeof label !== "string" ||
      label.length < 1 ||
      label.length > 80 ||
      labels.includes(label)
    ) {
      return Object.freeze([]);
    }
    labels.push(label);
  }
  return Object.freeze(labels);
}

export async function resolveCredentialChoices(
  sources: Pick<AttorneyProfessionalSources, "reads">,
): Promise<CredentialChoices> {
  try {
    const reads = await portFrom(sources.reads);
    const read = reads?.credentialOptions;
    if (reads === null || read === undefined) {
      return NO_CHOICES;
    }
    const [licenseTypes, coverageTypes] = await Promise.all([
      attempt(() => read("license_type")),
      attempt(() => read("coverage_type")),
    ]);
    return Object.freeze({
      licenseTypes: choiceLabelsOf(licenseTypes),
      coverageTypes: choiceLabelsOf(coverageTypes),
    });
  } catch {
    return NO_CHOICES;
  }
}

export const ACCOUNT_NAME_COLUMNS = Object.freeze([
  "id",
  "first_name",
  "last_name",
]);

// The account's first and last name as registered (both, or neither for an
// account registered before they were kept apart).
export type AccountNamesView = {
  readonly firstName: string | null;
  readonly lastName: string | null;
};

const NAME_PART_MAX = 60;

// The one row of the account's own names, read strictly: its own User id,
// each part null or 1 to 60 characters, both or neither; null when the read
// failed or answered anything else (the names are then not shown).
export function accountNamesOf(
  result: unknown,
  userId: string,
): AccountNamesView | null {
  const rows = rowsOf(result);
  if (rows === null || rows.length !== 1) {
    return null;
  }
  const f = readExact(rows[0], ACCOUNT_NAME_COLUMNS);
  const first = f?.get("first_name");
  const last = f?.get("last_name");
  const part = (value: unknown) =>
    value === null ||
    (typeof value === "string" &&
      value.trim() !== "" &&
      value.length <= NAME_PART_MAX);
  if (
    f === null ||
    f.get("id") !== userId ||
    !part(first) ||
    !part(last) ||
    (first === null) !== (last === null)
  ) {
    return null;
  }
  return Object.freeze({
    firstName: first as string | null,
    lastName: last as string | null,
  });
}

export type ProfileDetails = {
  readonly display_name: string | null;
  readonly headline: string | null;
  readonly bio: string | null;
  readonly years_experience: number | null;
};

export type PresentationDetails = Omit<ProfileDetails, "years_experience">;

export type LicenseClaim = {
  readonly jurisdiction_id: string;
  readonly license_number: string;
  readonly license_type: string | null;
  readonly effective_from: string | null;
  readonly effective_until: string | null;
};

export type InsuranceClaim = {
  readonly jurisdiction_id: string;
  readonly carrier_name: string;
  readonly policy_reference: string | null;
  readonly coverage_type: string | null;
  readonly per_occurrence_limit_minor: number | null;
  readonly aggregate_limit_minor: number | null;
  readonly currency_code: string | null;
  readonly coverage_from: string | null;
  readonly coverage_until: string | null;
};

// Server-only, privileged port with narrow, exact-key reads only (P3-904:
// it no longer writes anything).
export type AttorneyProfessionalProvisioning = {
  readonly jurisdictions: () => Promise<RowsResult>;
  readonly evidenceSubjectsOf: (
    kind: SubjectKind,
    recordIds: readonly string[],
  ) => Promise<RowsResult>;
  readonly evidenceFlagsOf: (
    evidenceIds: readonly string[],
  ) => Promise<RowsResult>;
  readonly evaluationsOf: (attorneyId: string) => Promise<RowsResult>;
  readonly informationRequestsOf: (attorneyId: string) => Promise<RowsResult>;
  // DEV-001 release 5: the decline of the applicant's own application (its
  // audit event), for the declined application status.
  readonly declinesOf?: (attorneyId: string) => Promise<RowsResult>;
};

// Request-scoped write port: each call is one attorney write function run
// for the request's own authenticated session. None takes an actor, User,
// profile, lifecycle stage, observed status, or decision; the database
// derives the caller and the caller's own profile itself. A version string is
// the updated_at value exactly as read, so a changed record is a conflict.
export type AttorneyProfessionalWrites = {
  // In the applicant stage all four fields change; in the approved stage
  // only the presentation fields do, and years of experience must be the
  // reviewed value unchanged.
  // DEV-001 release 5: and under_review, where only the headline and
  // biography change (the display name and years must be as recorded).
  readonly saveProfileDetails: (
    expectedStage: "applicant" | "under_review" | "approved",
    details: ProfileDetails,
  ) => Promise<WriteAnswer>;
  // A null id and null version add a claim (the database generates its id,
  // PS section 2.2; MVP-001 S1 SCH-1); an id and version revise that claim.
  readonly saveLicense: (
    licenseId: string | null,
    expectedUpdatedAt: string | null,
    claim: LicenseClaim,
  ) => Promise<WriteAnswer>;
  readonly saveInsurance: (
    recordId: string | null,
    expectedUpdatedAt: string | null,
    claim: InsuranceClaim,
  ) => Promise<WriteAnswer>;
  // The database generates the new request's id (SCH-1).
  readonly requestPracticeArea: (
    jurisdictionId: string,
    practiceAreaId: string,
  ) => Promise<WriteAnswer>;
  readonly changePracticeAreaRequest: (
    authorisationId: string,
    intent: "withdraw" | "renew",
    expectedUpdatedAt: string,
  ) => Promise<WriteAnswer>;
  readonly submitApplication: () => Promise<WriteAnswer>;
  // DEV-001 release 5 (20261210020000): withdraw one of the applicant's own
  // flagged claims, or replace it with a corrected one, at the version read.
  readonly withdrawFlaggedClaim?: (
    kind: "license" | "insurance",
    recordId: string,
    expectedUpdatedAt: string,
  ) => Promise<WriteAnswer>;
  readonly replaceFlaggedLicense?: (
    licenseId: string,
    expectedUpdatedAt: string,
    claim: LicenseClaim,
  ) => Promise<WriteAnswer>;
  readonly replaceFlaggedInsurance?: (
    recordId: string,
    expectedUpdatedAt: string,
    claim: InsuranceClaim,
  ) => Promise<WriteAnswer>;
};

export type AttorneyProfessionalSources = {
  readonly session: ServerSessionSource;
  readonly account: AccountSource;
  readonly reads: () => Promise<AttorneyProfessionalReads | null>;
  readonly provisioning: () => Promise<AttorneyProfessionalProvisioning | null>;
  readonly writes: () => Promise<AttorneyProfessionalWrites | null>;
  readonly clock: () => number;
};

// ---------------------------------------------------------------------------
// Read model
// ---------------------------------------------------------------------------

export type ClaimVerification =
  "awaiting_review" | "source_checked" | "needs_attention";

// DEV-001 release 5: a claim the applicant withdrew after a flag (and the
// corrected claim that replaced it, if any).
export type ClaimWithdrawalView = {
  readonly withdrawnAt: string;
  readonly replacementId: string | null;
};

export type LicenseView = {
  readonly id: string;
  readonly jurisdictionId: string;
  readonly jurisdiction: string;
  readonly licenseNumber: string;
  readonly licenseType: string;
  readonly effectiveFrom: string;
  readonly effectiveUntil: string;
  // The status the licensing source reported to review staff, if any.
  readonly observedStatus: string | null;
  readonly verification: ClaimVerification;
  readonly editable: boolean;
  // MVP-001 S11 (MB section 22): the licence's jurisdiction is on the
  // waitlist (not open yet; no marketplace visibility there).
  readonly waitlist: boolean;
  // DEV-001 release 5: the jurisdiction is restricted or suspended (closed
  // to the marketplace like the waitlist, but not "not open yet").
  readonly paused?: boolean;
  // DEV-001 release 5: withdrawn after a flag; the claim it corrected; and
  // whether the applicant may correct or withdraw it now.
  readonly withdrawal?: ClaimWithdrawalView | null;
  readonly replacesId?: string | null;
  readonly correctable?: boolean;
  // The record's version as read (a correction names it).
  readonly updatedAt?: string;
};

export type InsuranceView = {
  readonly id: string;
  readonly jurisdictionId: string;
  readonly jurisdiction: string;
  readonly carrierName: string;
  readonly policyReference: string;
  readonly coverageType: string;
  readonly perOccurrenceLimitMinor: string;
  readonly aggregateLimitMinor: string;
  // DEV-001 release 4: the same limits as ordinary amounts in the policy's
  // currency (for example "1000000" or "2500.50"), as the form shows them.
  readonly perOccurrenceLimit: string;
  readonly aggregateLimit: string;
  readonly currencyCode: string;
  readonly coverageFrom: string;
  readonly coverageUntil: string;
  readonly verification: ClaimVerification;
  readonly editable: boolean;
  // DEV-001 release 5 (see LicenseView).
  readonly withdrawal?: ClaimWithdrawalView | null;
  readonly replacesId?: string | null;
  readonly correctable?: boolean;
  readonly updatedAt?: string;
};

export type AuthorisationView = {
  readonly id: string;
  readonly jurisdiction: string;
  readonly practiceArea: string;
  readonly status:
    | "requested"
    | "withdrawn"
    | "authorised"
    | "refused"
    | "suspended"
    | "revoked"
    | "other";
  readonly canWithdraw: boolean;
  readonly canRenew: boolean;
};

export type EligibilityView = {
  readonly jurisdiction: string;
  readonly context: string;
  readonly result: "eligible" | "not_eligible" | "undetermined" | "other";
  readonly evaluatedAt: string;
};

export type InformationRequestView = {
  readonly requestedAt: string;
  readonly message: string;
};

export type Option = { readonly value: string; readonly label: string };

export type ProfessionalSetupView =
  | typeof SIGN_IN_REQUIRED
  | typeof DENIED
  | typeof UNAVAILABLE
  | { readonly status: "no-application" }
  | {
      readonly status: "ready";
      // DEV-001: the caller's own Attorney Profile, to link its public
      // profile and ask whether it is listed.
      readonly attorneyId: string;
      readonly stage: ProfileState;
      readonly editable: boolean;
      readonly canSubmit: boolean;
      // Ordinary presentation fields stay editable once approved; years of
      // experience is a reviewed claim and changes only before submission.
      // DEV-001 release 5: under review the headline and biography are
      // editable too, the display name is not.
      readonly detailsEditable: boolean;
      readonly yearsEditable: boolean;
      readonly nameEditable?: boolean;
      // DEV-001 release 5: a new licence or insurance claim may be added
      // (the applicant stage, or approved).
      readonly canAddClaims?: boolean;
      readonly hasLicenseClaim: boolean;
      readonly details: {
        readonly displayName: string;
        readonly headline: string;
        readonly bio: string;
        readonly yearsExperience: string;
      };
      readonly licenses: readonly LicenseView[];
      readonly insurance: readonly InsuranceView[];
      readonly authorisations: readonly AuthorisationView[];
      readonly eligibility: readonly EligibilityView[];
      readonly informationRequests: readonly InformationRequestView[];
      readonly jurisdictions: readonly Option[];
      // DEV-001 release 6 (pass 17c1): where Rosuno's state in a jurisdiction
      // matters to a licence recorded there (its waitlist, or paused), by id.
      readonly jurisdictionNotes?: Readonly<
        Record<string, "waitlist" | "paused">
      >;
      readonly practiceAreas: readonly Option[];
      // DEV-001 pass 16b: the account's own first and last name, or null
      // when they were not read.
      readonly accountNames?: AccountNamesView | null;
    };

const NO_APPLICATION = Object.freeze({ status: "no-application" } as const);

type AttorneyContext = {
  readonly userId: string;
  readonly profile: ProfileRecord;
};

// The verified attorney context of the request, or a fixed refusal. The
// profile is read only by the verified User id; a suspended or removed
// profile is denied here and never revived.
async function attorneyContextOf(
  sources: AttorneyProfessionalSources,
  reads: AttorneyProfessionalReads,
): Promise<AttorneyContext | Refusal | typeof NO_APPLICATION> {
  const account = await confirmedAccountOf(sources.session, sources.account);
  if (!("accountId" in account)) {
    return account;
  }
  const user = await activeUserOf(reads.usersOf, account.accountId);
  if (!("userId" in user)) {
    return user;
  }
  const profiles = rowsOf(await attempt(() => reads.profilesOf(user.userId)));
  if (profiles === null || profiles.length > 1) {
    return UNAVAILABLE;
  }
  if (profiles.length === 0) {
    return NO_APPLICATION;
  }
  const profile = readProfile(profiles[0]);
  if (profile === null || profile.userId !== user.userId) {
    return UNAVAILABLE;
  }
  if (profile.state === "suspended" || profile.state === "removed") {
    return DENIED;
  }
  return { userId: user.userId, profile };
}

// Every row of a read, each owned by exactly this profile, or null.
function ownedRows<T extends { readonly attorneyId: string }>(
  result: unknown,
  reader: (row: unknown) => T | null,
  attorneyId: string,
): readonly T[] | null {
  const rows = rowsOf(result);
  if (rows === null) {
    return null;
  }
  const read = readRows(rows, reader);
  if (read === null || read.some((row) => row.attorneyId !== attorneyId)) {
    return null;
  }
  return read;
}

type EvidenceFlags = ReadonlyMap<string, ClaimVerification>;

// The verification status of each record from its linked evidence: none is
// awaiting review; the latest without a discrepancy is source checked; the
// latest with one needs attention. Only flags and times are read, never the
// evidence content or reviewer notes.
async function evidenceStatusOf(
  provisioning: AttorneyProfessionalProvisioning,
  kind: SubjectKind,
  recordIds: readonly string[],
): Promise<EvidenceFlags | null> {
  if (recordIds.length === 0) {
    return new Map();
  }
  const subjects = rowsOf(
    await attempt(() => provisioning.evidenceSubjectsOf(kind, recordIds)),
  );
  if (subjects === null) {
    return null;
  }
  const column = {
    license: "license_id",
    insurance: "insurance_record_id",
    discipline: "discipline_record_id",
    practice_area_authorisation: "practice_area_authorisation_id",
  }[kind];
  const links: { readonly evidenceId: string; readonly recordId: string }[] =
    [];
  for (const row of subjects) {
    const fields = readExact(row, ["verification_evidence_id", column]);
    const evidenceId = fields?.get("verification_evidence_id");
    const recordId = fields?.get(column);
    if (
      !isUuid(evidenceId) ||
      !isUuid(recordId) ||
      !recordIds.includes(recordId)
    ) {
      return null;
    }
    links.push({ evidenceId, recordId });
  }
  const statuses = new Map<string, ClaimVerification>();
  if (links.length === 0) {
    return statuses;
  }
  const flags = rowsOf(
    await attempt(() =>
      provisioning.evidenceFlagsOf([
        ...new Set(links.map((link) => link.evidenceId)),
      ]),
    ),
  );
  if (flags === null) {
    return null;
  }
  const byId = new Map<string, { at: number; discrepancy: boolean }>();
  for (const row of flags) {
    const fields = readExact(row, ["id", "discrepancy_flag", "retrieved_at"]);
    const id = fields?.get("id");
    const discrepancy = fields?.get("discrepancy_flag");
    const at = fields?.get("retrieved_at");
    if (!isUuid(id) || typeof discrepancy !== "boolean" || !isTimestamp(at)) {
      return null;
    }
    byId.set(id, { at: Date.parse(at), discrepancy });
  }
  const latest = new Map<string, { at: number; discrepancy: boolean }>();
  for (const link of links) {
    const flag = byId.get(link.evidenceId);
    if (flag === undefined) {
      return null;
    }
    const current = latest.get(link.recordId);
    if (current === undefined || flag.at >= current.at) {
      latest.set(link.recordId, flag);
    }
  }
  for (const [recordId, flag] of latest) {
    statuses.set(
      recordId,
      flag.discrepancy ? "needs_attention" : "source_checked",
    );
  }
  return statuses;
}

function labelOf(
  options: ReadonlyMap<string, string>,
  id: string | null,
): string {
  if (id === null) {
    return "Not stated";
  }
  return options.get(id) ?? "Unavailable";
}

function shown(value: string | number | null): string {
  return value === null ? "" : String(value);
}

// ---------------------------------------------------------------------------
// DEV-001 release 4: insurance limits as ordinary amounts
// ---------------------------------------------------------------------------

const CURRENCY_CODE = /^[A-Z]{3}$/;
const MAX_LIMIT_MINOR = 9_000_000_000_000;

// How many digits after the decimal point a currency's amounts have (two
// for most, none for some, three or four for a few), from the runtime's own
// currency data; two for a code it does not know.
export function currencyDigitsOf(code: string): number {
  try {
    if (!CURRENCY_CODE.test(code)) {
      return 2;
    }
    const digits: unknown = new Intl.NumberFormat("en", {
      style: "currency",
      currency: code,
    }).resolvedOptions().maximumFractionDigits;
    return typeof digits === "number" &&
      Number.isInteger(digits) &&
      digits >= 0 &&
      digits <= 4
      ? digits
      : 2;
  } catch {
    return 2;
  }
}

// An amount in minor units as the plain amount a person types: the whole
// part, and the fraction only when it is not zero ("" for none).
export function amountTextOf(
  minor: number | null,
  currency: string | null,
): string {
  if (minor === null || !Number.isSafeInteger(minor) || minor < 0) {
    return "";
  }
  const digits = currencyDigitsOf(currency ?? "");
  if (digits === 0) {
    return String(minor);
  }
  const text = String(minor).padStart(digits + 1, "0");
  const whole = text.slice(0, -digits);
  const fraction = text.slice(-digits).replace(/0+$/, "");
  return fraction === "" ? whole : `${whole}.${fraction}`;
}

// An ordinary amount as typed ("1000000", "1,000,000", "2 500.50") in the
// currency's minor units: digits with optional thousands separators (commas
// or spaces) and at most the currency's own decimal places. It is converted
// exactly, with no rounding, and bounded as the minor-unit limit always
// was. Empty is "not stated".
function optionalAmount(
  collected: Collected,
  formData: FormData,
  field: string,
  label: string,
  digits: number,
): number | null | undefined {
  const raw = single(formData, field);
  if (raw === "") {
    return null;
  }
  const text = (raw ?? "").trim().replace(/[ ,\u00a0\u202f]/g, "");
  const match = /^(\d{1,13})(?:\.(\d+))?$/.exec(text);
  const fraction = match?.[2] ?? "";
  if (match === null || fraction.length > digits) {
    fail(
      collected,
      field,
      digits === 0
        ? `${label} must be a whole amount, such as 1000000.`
        : `${label} must be an amount, such as 1000000 or 1,000,000.00.`,
    );
    return undefined;
  }
  const minor = Number(match[1] + fraction.padEnd(digits, "0"));
  if (!Number.isSafeInteger(minor) || minor > MAX_LIMIT_MINOR) {
    fail(collected, field, `${label} is too large.`);
    return undefined;
  }
  return minor;
}

const EVALUATION_COLUMNS_SHOWN = [
  "id",
  "jurisdiction_id",
  "context_type",
  "context_id",
  "result",
  "evaluated_at",
];

// The latest recorded determination per jurisdiction and context, as a
// coarse result only.
function eligibilityViewsOf(
  rows: readonly unknown[],
  jurisdictions: ReadonlyMap<string, string>,
  practiceAreas: ReadonlyMap<string, string>,
): readonly EligibilityView[] | null {
  const latest = new Map<string, { at: number; view: EligibilityView }>();
  for (const row of rows) {
    const fields = readExact(row, EVALUATION_COLUMNS_SHOWN);
    const jurisdictionId = fields?.get("jurisdiction_id");
    const contextType = fields?.get("context_type");
    const contextId = fields?.get("context_id");
    const result = fields?.get("result");
    const at = fields?.get("evaluated_at");
    if (
      !isUuid(fields?.get("id")) ||
      !isUuid(jurisdictionId) ||
      typeof contextType !== "string" ||
      !(contextId === null || isUuid(contextId)) ||
      typeof result !== "string" ||
      !isTimestamp(at)
    ) {
      return null;
    }
    const key = `${jurisdictionId}|${contextType}|${contextId ?? ""}`;
    const view: EligibilityView = Object.freeze({
      jurisdiction: labelOf(jurisdictions, jurisdictionId),
      context:
        contextType === "practice_area" && contextId !== null
          ? labelOf(practiceAreas, contextId)
          : "Jurisdiction",
      result: isOneOf(
        ["eligible", "not_eligible", "undetermined"] as const,
        result,
      )
        ? result
        : "other",
      evaluatedAt: at,
    });
    const current = latest.get(key);
    if (current === undefined || Date.parse(at) >= current.at) {
      latest.set(key, { at: Date.parse(at), view });
    }
  }
  return Object.freeze([...latest.values()].map((entry) => entry.view));
}

// One own data field of a snapshot object, or undefined.
function snapshotField(snapshot: unknown, key: string): unknown {
  if (
    snapshot === null ||
    typeof snapshot !== "object" ||
    Array.isArray(snapshot)
  ) {
    return undefined;
  }
  const descriptor = Object.getOwnPropertyDescriptor(snapshot, key);
  return descriptor !== undefined && "value" in descriptor
    ? descriptor.value
    : undefined;
}

// The staff messages asking this applicant for more information, newest
// first. Each audit row is written in the same transaction as the return to
// the applicant stage it records, so every row read is a change that
// happened. Only the message written for the applicant is ever read.
const NO_REQUESTS: readonly InformationRequestView[] = Object.freeze([]);

function informationRequestsOf(
  rows: readonly unknown[],
): readonly InformationRequestView[] | null {
  const requests: {
    readonly at: number;
    readonly view: InformationRequestView;
  }[] = [];
  for (const row of rows) {
    const fields = readExact(row, [
      "id",
      "occurred_at",
      "action_code",
      "after_snapshot",
    ]);
    const at = fields?.get("occurred_at");
    if (
      fields === null ||
      !isUuid(fields.get("id")) ||
      !isTimestamp(at) ||
      fields.get("action_code") !== AUDIT_ACTIONS.informationRequested
    ) {
      return null;
    }
    const message = snapshotField(
      fields.get("after_snapshot"),
      "message_to_applicant",
    );
    if (typeof message !== "string" || message.trim() === "") {
      continue;
    }
    requests.push({
      at: Date.parse(at),
      view: Object.freeze({ requestedAt: at, message }),
    });
  }
  requests.sort((a, b) => b.at - a.at);
  return Object.freeze(requests.map((entry) => entry.view));
}

function authorisationStatusOf(status: string): AuthorisationView["status"] {
  // DEV-001 pass 5: and a suspended or revoked approval.
  return isOneOf(
    [
      "requested",
      "withdrawn",
      "authorised",
      "refused",
      "suspended",
      "revoked",
    ] as const,
    status,
  )
    ? status
    : "other";
}

// ---------------------------------------------------------------------------
// The attorney's own application history (DEV-001 pass 11; PASS3 A-APP-5)
// ---------------------------------------------------------------------------

export const APPLICATION_HISTORY_COLUMNS = Object.freeze([
  "occurred_at",
  "event_kind",
  "stage_before",
  "stage_after",
]);
export const APPLICATION_EVENT_KINDS = Object.freeze([
  "submitted",
  "information_requested",
  "stage_changed",
] as const);
// The page shows the newest 50; the read answers one more to say older
// steps exist.
export const APPLICATION_HISTORY_SHOWN = 50;

export type ApplicationEvent = {
  readonly occurredAt: string;
  readonly kind: (typeof APPLICATION_EVENT_KINDS)[number];
  readonly stageBefore: ProfileState | null;
  readonly stageAfter: ProfileState | null;
};

export type ApplicationHistoryView =
  | typeof SIGN_IN_REQUIRED
  | typeof DENIED
  | typeof UNAVAILABLE
  | { readonly status: "no-application" }
  | {
      readonly status: "ready";
      readonly events: readonly ApplicationEvent[];
      readonly more: boolean;
    };

const nullableStage = (value: unknown): value is ProfileState | null =>
  value === null || isOneOf(PROFILE_STATES, value);

function readApplicationEvent(row: unknown): ApplicationEvent | null {
  const f = readExact(row, APPLICATION_HISTORY_COLUMNS);
  const occurredAt = f?.get("occurred_at");
  const kind = f?.get("event_kind");
  const stageBefore = f?.get("stage_before");
  const stageAfter = f?.get("stage_after");
  if (
    f === null ||
    !isTimestamp(occurredAt) ||
    !isOneOf(APPLICATION_EVENT_KINDS, kind) ||
    !nullableStage(stageBefore) ||
    !nullableStage(stageAfter)
  ) {
    return null;
  }
  return Object.freeze({
    occurredAt,
    kind,
    stageBefore: stageBefore ?? null,
    stageAfter: stageAfter ?? null,
  });
}

// The caller's own application steps, newest first: admitted as the
// professional setup admits (the verified account, its active User and its
// own Attorney Profile, never a suspended or removed one), then the
// database's own read (which decides again at aal2). Never an actor, a note
// or a message. It never throws.
export async function resolveApplicationHistory(
  sources: AttorneyProfessionalSources,
): Promise<ApplicationHistoryView> {
  try {
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE;
    }
    const context = await attorneyContextOf(sources, reads);
    if (!("profile" in context)) {
      return context;
    }
    const rows = rowsOf(await attempt(() => reads.applicationHistory()));
    if (rows === null || rows.length > APPLICATION_HISTORY_SHOWN + 1) {
      return UNAVAILABLE;
    }
    const events = readRows(rows, readApplicationEvent);
    if (
      events === null ||
      events.some(
        (event, index) =>
          index > 0 &&
          Date.parse(event.occurredAt) >
            Date.parse(events[index - 1].occurredAt),
      )
    ) {
      return UNAVAILABLE;
    }
    return Object.freeze({
      status: "ready",
      events: Object.freeze(events.slice(0, APPLICATION_HISTORY_SHOWN)),
      more: events.length > APPLICATION_HISTORY_SHOWN,
    });
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// The attorney's own listing readiness (DEV-001 release 4)
// ---------------------------------------------------------------------------

export type ListingReadinessView =
  | typeof SIGN_IN_REQUIRED
  | typeof DENIED
  | typeof UNAVAILABLE
  | { readonly status: "no-application" }
  | {
      readonly status: "ready";
      readonly stage: ProfileState;
      readonly rows: readonly JurisdictionReadiness[];
    };

// The caller's own listing readiness per licensed jurisdiction: admitted as
// the professional setup admits (the verified account, its active User and
// its own Attorney Profile, never a suspended or removed one), then the
// database's own read (which decides again at aal2). Every row strict, each
// jurisdiction once, within the read's own bound. It never throws.
export async function resolveListingReadiness(
  sources: AttorneyProfessionalSources,
): Promise<ListingReadinessView> {
  try {
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE;
    }
    const context = await attorneyContextOf(sources, reads);
    if (!("profile" in context)) {
      return context;
    }
    const rows = rowsOf(await attempt(() => reads.listingReadiness()));
    if (rows === null || rows.length > MAX_READINESS_ROWS) {
      return UNAVAILABLE;
    }
    const read = readRows(rows, readReadinessRow);
    if (
      read === null ||
      new Set(read.map((row) => row.jurisdictionId)).size !== read.length
    ) {
      return UNAVAILABLE;
    }
    return Object.freeze({
      status: "ready",
      stage: context.profile.state,
      rows: read,
    });
  } catch {
    return UNAVAILABLE;
  }
}

// Resolves the professional setup page for the current request. It only
// reads, never persists an evaluation, and never throws.
export async function resolveProfessionalSetup(
  sources: AttorneyProfessionalSources,
): Promise<ProfessionalSetupView> {
  try {
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE;
    }
    const context = await attorneyContextOf(sources, reads);
    if (!("profile" in context)) {
      return context;
    }
    // Without the trusted read and write boundaries nothing on this page
    // could be saved, so no form is offered at all.
    const provisioning = await portFrom(sources.provisioning);
    const writes = await portFrom(sources.writes);
    if (provisioning === null || writes === null) {
      return UNAVAILABLE;
    }
    const profile = context.profile;
    const [licenseRows, insuranceRows, authorisationRows, areaRows, jurRows] =
      await Promise.all([
        attempt(() => reads.licensesOf(profile.id)),
        attempt(() => reads.insuranceOf(profile.id)),
        attempt(() => reads.authorisationsOf(profile.id)),
        attempt(() => reads.practiceAreas()),
        attempt(() => provisioning.jurisdictions()),
      ]);
    const licenses = ownedRows(licenseRows, readLicense, profile.id);
    const insurance = ownedRows(insuranceRows, readInsurance, profile.id);
    const authorisations = ownedRows(
      authorisationRows,
      readPracticeAuthorisation,
      profile.id,
    );
    const areaList = rowsOf(areaRows);
    const jurList = rowsOf(jurRows);
    const areas =
      areaList === null ? null : readRows(areaList, readPracticeArea);
    const jurisdictions =
      jurList === null ? null : readRows(jurList, readJurisdiction);
    if (
      licenses === null ||
      insurance === null ||
      authorisations === null ||
      areas === null ||
      jurisdictions === null
    ) {
      return UNAVAILABLE;
    }
    const [licenseFlags, insuranceFlags, evaluationRows, requestRows] =
      await Promise.all([
        evidenceStatusOf(
          provisioning,
          "license",
          licenses.map((r) => r.id),
        ),
        evidenceStatusOf(
          provisioning,
          "insurance",
          insurance.map((r) => r.id),
        ),
        attempt(() => provisioning.evaluationsOf(profile.id)),
        attempt(() => provisioning.informationRequestsOf(profile.id)),
      ]);
    const evaluations = rowsOf(evaluationRows);
    const requests = rowsOf(requestRows);
    if (
      licenseFlags === null ||
      insuranceFlags === null ||
      evaluations === null ||
      requests === null
    ) {
      return UNAVAILABLE;
    }
    // DEV-001 release 5: the claims withdrawn after a flag (own row policy).
    const withdrawals =
      reads.claimWithdrawalsOf === undefined
        ? []
        : ownedRows(
            await attempt(() => reads.claimWithdrawalsOf!(profile.id)),
            readClaimWithdrawal,
            profile.id,
          );
    if (withdrawals === null) {
      return UNAVAILABLE;
    }
    const withdrawalOf = (recordId: string): ClaimWithdrawalView | null => {
      const found = withdrawals.find((entry) => entry.recordId === recordId);
      return found === undefined
        ? null
        : Object.freeze({
            withdrawnAt: found.withdrawnAt,
            replacementId: found.replacementId,
          });
    };
    const replacedBy = (recordId: string) =>
      withdrawals.find((entry) => entry.replacementId === recordId)?.recordId ??
      null;
    // DEV-001 release 4 (pass 15c): jurisdictions by the name people read.
    const jurisdictionNames = new Map(jurisdictions.map((j) => [j.id, j.name]));
    // MVP-001 S11 (MB section 22): the jurisdictions on the waitlist, from
    // the lifecycle state each row already carries (read strictly above).
    const waitlisted = new Set(
      (jurList ?? []).flatMap((row) => {
        const fields = readExact(row, [
          "id",
          "code",
          "name",
          "lifecycle_state",
        ]);
        const id = fields?.get("id");
        return fields?.get("lifecycle_state") === "waitlist" && isUuid(id)
          ? [id]
          : [];
      }),
    );
    // DEV-001 release 5: restricted or suspended jurisdictions (closed to
    // the marketplace, from the same lifecycle state).
    const paused = new Set(
      (jurList ?? []).flatMap((row) => {
        const fields = readExact(row, [
          "id",
          "code",
          "name",
          "lifecycle_state",
        ]);
        const id = fields?.get("id");
        const state = fields?.get("lifecycle_state");
        return (state === "restricted" || state === "suspended") && isUuid(id)
          ? [id]
          : [];
      }),
    );
    const areaNames = new Map(areas.map((a) => [a.id, a.name]));
    const eligibility = eligibilityViewsOf(
      evaluations,
      jurisdictionNames,
      areaNames,
    );
    const informationRequests = informationRequestsOf(requests);
    if (eligibility === null || informationRequests === null) {
      return UNAVAILABLE;
    }
    // DEV-001 pass 16b: the account's own names (shown, never required).
    const accountNames =
      reads.accountNamesOf === undefined
        ? null
        : accountNamesOf(
            await attempt(() => reads.accountNamesOf!(context.userId)),
            context.userId,
          );
    const editable = profile.state === "applicant";
    // DEV-001 release 5: an approved attorney revises a claim staff have not
    // checked yet, exactly as an applicant does.
    const claimsEditable = editable || profile.state === "approved";
    return Object.freeze({
      status: "ready",
      attorneyId: profile.id,
      stage: profile.state,
      editable,
      canSubmit: editable,
      // DEV-001 release 5: and under review (headline and biography only).
      detailsEditable:
        editable ||
        profile.state === "approved" ||
        profile.state === "under_review",
      yearsEditable: editable,
      nameEditable: profile.state !== "under_review",
      canAddClaims: editable || profile.state === "approved",
      // DEV-001 release 5: a withdrawn claim no longer counts as on file.
      hasLicenseClaim: licenses.some(
        (license) => withdrawalOf(license.id) === null,
      ),
      details: Object.freeze({
        displayName: shown(profile.displayName),
        headline: shown(profile.headline),
        bio: shown(profile.bio),
        yearsExperience: shown(profile.yearsExperience),
      }),
      licenses: Object.freeze(
        licenses.map((license) => {
          const verification =
            licenseFlags.get(license.id) ?? "awaiting_review";
          const withdrawal = withdrawalOf(license.id);
          return Object.freeze({
            id: license.id,
            jurisdictionId: license.jurisdictionId,
            jurisdiction: labelOf(jurisdictionNames, license.jurisdictionId),
            licenseNumber: license.licenseNumber,
            licenseType: shown(license.licenseType),
            effectiveFrom: shown(license.effectiveFrom),
            effectiveUntil: shown(license.effectiveUntil),
            observedStatus: license.reportedStatus,
            verification,
            editable:
              claimsEditable &&
              verification === "awaiting_review" &&
              license.reportedStatus === null &&
              withdrawal === null,
            waitlist: waitlisted.has(license.jurisdictionId),
            paused: paused.has(license.jurisdictionId),
            withdrawal,
            replacesId: replacedBy(license.id),
            correctable:
              editable &&
              withdrawal === null &&
              verification === "needs_attention",
            updatedAt: license.updatedAt,
          });
        }),
      ),
      insurance: Object.freeze(
        insurance.map((record) => {
          const verification =
            insuranceFlags.get(record.id) ?? "awaiting_review";
          return Object.freeze({
            id: record.id,
            jurisdictionId: record.jurisdictionId ?? "",
            jurisdiction: labelOf(jurisdictionNames, record.jurisdictionId),
            carrierName: shown(record.carrierName),
            policyReference: shown(record.policyReference),
            coverageType: shown(record.coverageType),
            perOccurrenceLimitMinor: shown(record.perOccurrenceLimitMinor),
            aggregateLimitMinor: shown(record.aggregateLimitMinor),
            perOccurrenceLimit: amountTextOf(
              record.perOccurrenceLimitMinor,
              record.currencyCode,
            ),
            aggregateLimit: amountTextOf(
              record.aggregateLimitMinor,
              record.currencyCode,
            ),
            currencyCode: shown(record.currencyCode),
            coverageFrom: shown(record.coverageFrom),
            coverageUntil: shown(record.coverageUntil),
            verification,
            editable:
              claimsEditable &&
              verification === "awaiting_review" &&
              withdrawalOf(record.id) === null,
            // DEV-001 release 5 (see the licences above).
            withdrawal: withdrawalOf(record.id),
            replacesId: replacedBy(record.id),
            correctable:
              editable &&
              withdrawalOf(record.id) === null &&
              verification === "needs_attention",
            updatedAt: record.updatedAt,
          });
        }),
      ),
      authorisations: Object.freeze(
        authorisations.map((entry) => {
          const status = authorisationStatusOf(entry.status);
          return Object.freeze({
            id: entry.id,
            jurisdiction: labelOf(jurisdictionNames, entry.jurisdictionId),
            practiceArea: labelOf(areaNames, entry.practiceAreaId),
            status,
            canWithdraw: editable && status === "requested",
            canRenew: editable && status === "withdrawn",
          });
        }),
      ),
      eligibility,
      // Hosted E2E r116 R4: the staff requests for more information only
      // while the profile is back in the applicant stage, the information
      // requested state; once resubmitted (under review) or decided they are
      // history (the application history card), not an open request.
      informationRequests: editable ? informationRequests : NO_REQUESTS,
      jurisdictions: Object.freeze(
        jurisdictions.map((j) => Object.freeze({ value: j.id, label: j.name })),
      ),
      jurisdictionNotes: Object.freeze(
        Object.fromEntries([
          ...[...waitlisted].map((id) => [id, "waitlist" as const]),
          ...[...paused].map((id) => [id, "paused" as const]),
        ]),
      ),
      practiceAreas: Object.freeze(
        areas
          .filter((area) => area.active)
          .map((area) => Object.freeze({ value: area.id, label: area.name })),
      ),
      accountNames,
    });
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

export type FieldErrors = Readonly<Record<string, readonly string[]>>;

// "saved": a fresh read shows the change. "locked": the profile stage or
// the record's review status no longer allows it. "not-saved": nothing was
// changed. "unconfirmed": a write was attempted and could not be shown
// complete, so nothing is claimed. "step-up-required" (MVP-001 S2): the
// session is not stepped up, so nothing was sent. "rate-limited" (DEV-001
// release 5): a new claim would pass the database's fixed abuse bounds, so
// nothing was saved.
export type ProfessionalActionState =
  | { readonly status: "idle" }
  | { readonly status: "saved" }
  | { readonly status: "invalid"; readonly fieldErrors: FieldErrors }
  | { readonly status: "locked" }
  | { readonly status: "not-saved" }
  | { readonly status: "rate-limited" }
  | { readonly status: "unconfirmed" }
  | typeof SIGN_IN_REQUIRED
  | typeof DENIED
  | typeof UNAVAILABLE
  | StepUpRequired;

export const INITIAL_PROFESSIONAL_STATE: ProfessionalActionState =
  Object.freeze({ status: "idle" });

const SAVED = Object.freeze({ status: "saved" } as const);
const LOCKED = Object.freeze({ status: "locked" } as const);
const NOT_SAVED = Object.freeze({ status: "not-saved" } as const);
const UNCONFIRMED = Object.freeze({ status: "unconfirmed" } as const);
const RATE_LIMITED = Object.freeze({ status: "rate-limited" } as const);

function invalid(
  fieldErrors: Record<string, string[]>,
): ProfessionalActionState {
  const copy: Record<string, readonly string[]> = {};
  for (const [field, messages] of Object.entries(fieldErrors)) {
    copy[field] = Object.freeze([...messages]);
  }
  return Object.freeze({ status: "invalid", fieldErrors: Object.freeze(copy) });
}

// One string field submitted exactly once, "" when absent, or null when it
// is repeated or a file.
function single(formData: FormData, name: string): string | null {
  const values = formData.getAll(name);
  if (values.length === 0) {
    return "";
  }
  return values.length === 1 && typeof values[0] === "string"
    ? values[0]
    : null;
}

type Collected = { readonly errors: Record<string, string[]> };

function fail(collected: Collected, field: string, message: string): null {
  (collected.errors[field] ??= []).push(message);
  return null;
}

function required(
  collected: Collected,
  formData: FormData,
  field: string,
  label: string,
  maxLength: number,
): string | null {
  const raw = single(formData, field);
  const value = raw === null ? null : textField(raw, maxLength);
  if (value === null) {
    return fail(
      collected,
      field,
      `${label} must be ${maxLength} characters or fewer.`,
    );
  }
  if (value === "") {
    return fail(collected, field, `Enter ${label.toLowerCase()}.`);
  }
  return value;
}

function optional(
  collected: Collected,
  formData: FormData,
  field: string,
  label: string,
  maxLength: number,
): string | null | undefined {
  const raw = single(formData, field);
  const value = raw === null ? null : textField(raw, maxLength);
  if (value === null) {
    fail(
      collected,
      field,
      `${label} must be ${maxLength} characters or fewer.`,
    );
    return undefined;
  }
  return value === "" ? null : value;
}

function optionalDate(
  collected: Collected,
  formData: FormData,
  field: string,
  label: string,
): string | null | undefined {
  const raw = single(formData, field);
  if (raw === "") {
    return null;
  }
  if (raw === null || !isDate(raw.trim())) {
    fail(collected, field, `${label} must be a real date.`);
    return undefined;
  }
  return raw.trim();
}

function optionalCount(
  collected: Collected,
  formData: FormData,
  field: string,
  label: string,
  max: number,
): number | null | undefined {
  const raw = single(formData, field);
  if (raw === "") {
    return null;
  }
  const trimmed = raw?.trim() ?? "";
  if (!/^\d{1,15}$/.test(trimmed) || Number(trimmed) > max) {
    fail(collected, field, `${label} must be a whole number from 0 to ${max}.`);
    return undefined;
  }
  return Number(trimmed);
}

function choice(
  collected: Collected,
  formData: FormData,
  field: string,
  label: string,
  allowed: readonly string[],
): string | null {
  const raw = single(formData, field);
  if (raw === null || !allowed.includes(raw)) {
    return fail(collected, field, `Choose ${label.toLowerCase()}.`);
  }
  return raw;
}

function recordIdOf(formData: FormData): string | null {
  const raw = single(formData, "record");
  return raw !== null && isUuid(raw) ? raw : null;
}

type Writable = {
  readonly context: AttorneyContext;
  readonly reads: AttorneyProfessionalReads;
  readonly provisioning: AttorneyProfessionalProvisioning;
  readonly writes: AttorneyProfessionalWrites;
};

// The verified context of a change: the attorney's own profile, in one of
// the stages the change allows (the applicant stage unless stated), and the
// three ports. Anything else refuses before any write is sent.
async function writableOf(
  sources: AttorneyProfessionalSources,
  stages: readonly ProfileState[] = ["applicant"],
): Promise<Writable | ProfessionalActionState> {
  const reads = await portFrom(sources.reads);
  if (reads === null) {
    return UNAVAILABLE;
  }
  const context = await attorneyContextOf(sources, reads);
  if (!("profile" in context)) {
    return context.status === "no-application" ? DENIED : context;
  }
  if (!stages.includes(context.profile.state)) {
    return LOCKED;
  }
  const provisioning = await portFrom(sources.provisioning);
  const writes = await portFrom(sources.writes);
  if (provisioning === null || writes === null) {
    return UNAVAILABLE;
  }
  return { context, reads, provisioning, writes };
}

// The jurisdiction and practice-area options a submission may name, read
// afresh from the trusted configuration.
async function jurisdictionIdsOf(
  provisioning: AttorneyProfessionalProvisioning,
): Promise<readonly string[] | null> {
  const rows = rowsOf(await attempt(() => provisioning.jurisdictions()));
  const read = rows === null ? null : readRows(rows, readJurisdiction);
  return read === null ? null : read.map((j) => j.id);
}

async function activePracticeAreaIdsOf(
  reads: AttorneyProfessionalReads,
): Promise<readonly string[] | null> {
  const rows = rowsOf(await attempt(() => reads.practiceAreas()));
  const read = rows === null ? null : readRows(rows, readPracticeArea);
  return read === null
    ? null
    : read.filter((area) => area.active).map((area) => area.id);
}

// The fixed state shown for one write call. Only the database's own
// "applied" answer, given after the change and its audit row committed
// together, is reported saved. A refusal by the database committed nothing.
// An unknown outcome is never claimed either way.
function stateOf(result: WriteResult): ProfessionalActionState {
  switch (result) {
    case "applied":
      return SAVED;
    case "denied":
      return DENIED;
    case "locked":
      return LOCKED;
    case "conflict":
    case "invalid":
    case "rejected":
      return NOT_SAVED;
    // DEV-001 release 5: the claim writes' fixed abuse bounds.
    case "rate_limited":
      return RATE_LIMITED;
    default:
      return UNCONFIRMED;
  }
}

// Saves the attorney's own ordinary profile details. In the applicant stage
// display name, headline, biography, and years of experience can change; once
// approved, only the presentation fields (display name, headline, biography)
// can, and years of experience, a reviewed claim, stays as it was. Nothing
// changes while the application is under review or after suspension.
export async function saveProfileDetails(
  sources: AttorneyProfessionalSources,
  formData: unknown,
): Promise<ProfessionalActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const collected: Collected = { errors: {} };
    const displayName = optional(
      collected,
      formData,
      "display_name",
      "Display name",
      120,
    );
    const headline = optional(collected, formData, "headline", "Headline", 160);
    const bio = optional(collected, formData, "bio", "Biography", 2000);
    const years = optionalCount(
      collected,
      formData,
      "years_experience",
      "Years of experience",
      80,
    );
    if (
      Object.keys(collected.errors).length > 0 ||
      displayName === undefined ||
      headline === undefined ||
      bio === undefined ||
      years === undefined
    ) {
      return invalid(collected.errors);
    }
    // DEV-001 release 5: and under review (headline and biography only).
    const writable = await writableOf(sources, [
      "applicant",
      "under_review",
      "approved",
    ]);
    if (!("context" in writable)) {
      return writable;
    }
    const { context, writes } = writable;
    const underReview = context.profile.state === "under_review";
    const presentationOnly =
      context.profile.state === "approved" || underReview;
    if (
      underReview &&
      formData.getAll("display_name").length > 0 &&
      displayName !== context.profile.displayName
    ) {
      return invalid({
        display_name: [
          "Your name can't be changed while Rosuno reviews your application.",
        ],
      });
    }
    const yearsSubmitted = formData.getAll("years_experience").length > 0;
    if (
      presentationOnly &&
      yearsSubmitted &&
      years !== context.profile.yearsExperience
    ) {
      return invalid({
        years_experience: [
          "Years of experience was reviewed and cannot be changed after approval.",
        ],
      });
    }
    // DEV-001 pass 16b: a field the form doesn't carry keeps its recorded
    // value (a form carrying it, empty included, saves it as before).
    const carried = (field: string) => formData.getAll(field).length > 0;
    const details: ProfileDetails = Object.freeze({
      // DEV-001 release 5: under review the recorded name, unchanged.
      display_name:
        underReview || !carried("display_name")
          ? context.profile.displayName
          : displayName,
      headline: carried("headline") ? headline : context.profile.headline,
      bio: carried("bio") ? bio : context.profile.bio,
      years_experience:
        presentationOnly || !yearsSubmitted
          ? context.profile.yearsExperience
          : years,
    });
    return stateOf(
      await writeOnce(() =>
        writes.saveProfileDetails(
          underReview
            ? "under_review"
            : presentationOnly
              ? "approved"
              : "applicant",
          details,
        ),
      ),
    );
  } catch {
    return UNAVAILABLE;
  }
}

function licenseClaimOf(
  formData: FormData,
  jurisdictions: readonly string[],
): LicenseClaim | ProfessionalActionState {
  const collected: Collected = { errors: {} };
  const jurisdiction = choice(
    collected,
    formData,
    "jurisdiction_id",
    "Licensing jurisdiction",
    jurisdictions,
  );
  const number = required(
    collected,
    formData,
    "license_number",
    "License number",
    64,
  );
  const type = optional(
    collected,
    formData,
    "license_type",
    "License type",
    80,
  );
  const from = optionalDate(
    collected,
    formData,
    "effective_from",
    "Admission or effective date",
  );
  const until = optionalDate(
    collected,
    formData,
    "effective_until",
    "Expiry date",
  );
  if (typeof from === "string" && typeof until === "string" && until < from) {
    fail(
      collected,
      "effective_until",
      "Expiry date cannot be before the effective date.",
    );
  }
  if (
    Object.keys(collected.errors).length > 0 ||
    jurisdiction === null ||
    number === null ||
    type === undefined ||
    from === undefined ||
    until === undefined
  ) {
    return invalid(collected.errors);
  }
  return Object.freeze({
    jurisdiction_id: jurisdiction,
    license_number: number,
    license_type: type,
    effective_from: from,
    effective_until: until,
  });
}

// Whether a record still has no linked verification evidence, read afresh.
function stillUnreviewed(
  provisioning: AttorneyProfessionalProvisioning,
  kind: SubjectKind,
  recordId: string,
): () => Promise<boolean | null> {
  return async () => {
    const flags = await evidenceStatusOf(provisioning, kind, [recordId]);
    return flags === null ? null : flags.size === 0;
  };
}

// Adds a license claim (record omitted) or revises one of the attorney's own
// unreviewed license claims (record names it). The source-observed status is
// never set here. DEV-001 release 5: an approved attorney may do both (a
// revision only of a claim staff have not checked yet).
export async function saveLicenseClaim(
  sources: AttorneyProfessionalSources,
  formData: unknown,
): Promise<ProfessionalActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const recordField = single(formData, "record");
    const recordId = recordField === "" ? null : recordIdOf(formData);
    if (recordField !== "" && recordId === null) {
      return UNAVAILABLE;
    }
    // DEV-001 release 5: an approved attorney may add a licence, and revise
    // one staff have not checked yet (checked below, then by the database).
    const writable = await writableOf(sources, ["applicant", "approved"]);
    if (!("context" in writable)) {
      return writable;
    }
    const { context, reads, provisioning } = writable;
    const jurisdictions = await jurisdictionIdsOf(provisioning);
    if (jurisdictions === null) {
      return UNAVAILABLE;
    }
    const claim = licenseClaimOf(formData, jurisdictions);
    if ("status" in claim) {
      return claim;
    }
    const attorneyId = context.profile.id;
    let before: LicenseRecord | null = null;
    if (recordId !== null) {
      const own = ownedRows(
        await attempt(() => reads.licensesOf(attorneyId)),
        readLicense,
        attorneyId,
      );
      if (own === null) {
        return UNAVAILABLE;
      }
      before = own.find((record) => record.id === recordId) ?? null;
      if (before === null) {
        return DENIED;
      }
      const unreviewed = await stillUnreviewed(
        provisioning,
        "license",
        recordId,
      )();
      if (unreviewed === null) {
        return UNAVAILABLE;
      }
      if (!unreviewed || before.reportedStatus !== null) {
        return LOCKED;
      }
    }
    const expectedUpdatedAt = before?.updatedAt ?? null;
    return stateOf(
      await writeOnce(() =>
        writable.writes.saveLicense(recordId, expectedUpdatedAt, claim),
      ),
    );
  } catch {
    return UNAVAILABLE;
  }
}

function insuranceClaimOf(
  formData: FormData,
  jurisdictions: readonly string[],
): InsuranceClaim | ProfessionalActionState {
  const collected: Collected = { errors: {} };
  const jurisdiction = choice(
    collected,
    formData,
    "jurisdiction_id",
    "Jurisdiction",
    jurisdictions,
  );
  const carrier = required(collected, formData, "carrier_name", "Insurer", 120);
  const reference = optional(
    collected,
    formData,
    "policy_reference",
    "Policy reference",
    80,
  );
  const type = optional(
    collected,
    formData,
    "coverage_type",
    "Coverage type",
    80,
  );
  const currencyRaw = single(formData, "currency_code");
  const currency =
    currencyRaw === ""
      ? null
      : (currencyRaw?.trim().toUpperCase() ?? undefined);
  if (
    currency !== null &&
    (currency === undefined || !CURRENCY_CODE.test(currency))
  ) {
    fail(
      collected,
      "currency_code",
      "Choose the currency the policy states its limits in.",
    );
  }
  // DEV-001 release 4: the limits are typed as ordinary amounts in that
  // currency and converted here to its minor units, exactly.
  const digits = currencyDigitsOf(typeof currency === "string" ? currency : "");
  const perOccurrence = optionalAmount(
    collected,
    formData,
    "per_occurrence_limit",
    "Per-claim limit",
    digits,
  );
  const aggregate = optionalAmount(
    collected,
    formData,
    "aggregate_limit",
    "Total limit",
    digits,
  );
  if ((perOccurrence !== null || aggregate !== null) && currency === null) {
    fail(
      collected,
      "currency_code",
      "Enter the currency of the stated limits.",
    );
  }
  const from = optionalDate(
    collected,
    formData,
    "coverage_from",
    "Coverage start",
  );
  const until = optionalDate(
    collected,
    formData,
    "coverage_until",
    "Coverage end",
  );
  if (typeof from === "string" && typeof until === "string" && until < from) {
    fail(
      collected,
      "coverage_until",
      "Coverage end cannot be before coverage start.",
    );
  }
  if (
    Object.keys(collected.errors).length > 0 ||
    jurisdiction === null ||
    carrier === null ||
    reference === undefined ||
    type === undefined ||
    perOccurrence === undefined ||
    aggregate === undefined ||
    currency === undefined ||
    from === undefined ||
    until === undefined
  ) {
    return invalid(collected.errors);
  }
  return Object.freeze({
    jurisdiction_id: jurisdiction,
    carrier_name: carrier,
    policy_reference: reference,
    coverage_type: type,
    per_occurrence_limit_minor: perOccurrence,
    aggregate_limit_minor: aggregate,
    currency_code: currency,
    coverage_from: from,
    coverage_until: until,
  });
}

// DEV-001 release 5: one new policy for several jurisdictions at once: at
// most this many, each chosen once.
export const INSURANCE_JURISDICTIONS_AT_ONCE = 20;

// The jurisdictions one new policy is added for (one or more of the allowed
// ones, each once), or a field error.
function insuranceJurisdictionsOf(
  formData: FormData,
  allowed: readonly string[],
): readonly string[] | ProfessionalActionState {
  const chosen = formData.getAll("jurisdiction_id");
  const message = "Choose where the cover applies.";
  if (
    chosen.length === 0 ||
    chosen.length > INSURANCE_JURISDICTIONS_AT_ONCE ||
    chosen.some(
      (value) => typeof value !== "string" || !allowed.includes(value),
    )
  ) {
    return invalid({ jurisdiction_id: [message] });
  }
  const ids = chosen as string[];
  if (new Set(ids).size !== ids.length) {
    return invalid({ jurisdiction_id: [message] });
  }
  return Object.freeze([...ids]);
}

// Adds an insurance claim or revises one of the attorney's own unreviewed
// insurance claims. DEV-001 release 5: a new policy may name several of the
// attorney's jurisdictions; each becomes its own claim through the same
// write, in the order chosen, stopping at the first that is not saved (the
// claims already saved are kept and say so); an approved attorney may add a
// policy, and revise one staff have not checked yet.
export async function saveInsuranceClaim(
  sources: AttorneyProfessionalSources,
  formData: unknown,
): Promise<ProfessionalActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const recordField = single(formData, "record");
    const recordId = recordField === "" ? null : recordIdOf(formData);
    if (recordField !== "" && recordId === null) {
      return UNAVAILABLE;
    }
    const writable = await writableOf(sources, ["applicant", "approved"]);
    if (!("context" in writable)) {
      return writable;
    }
    const { context, reads, provisioning } = writable;
    const jurisdictions = await jurisdictionIdsOf(provisioning);
    if (jurisdictions === null) {
      return UNAVAILABLE;
    }
    if (recordId === null) {
      const chosen = insuranceJurisdictionsOf(formData, jurisdictions);
      if ("status" in chosen) {
        return chosen;
      }
      // The policy's own fields, read once (with the first jurisdiction).
      const fields = new FormData();
      for (const [name, value] of formData.entries()) {
        if (name !== "jurisdiction_id") {
          fields.append(name, value);
        }
      }
      fields.set("jurisdiction_id", chosen[0]);
      const claim = insuranceClaimOf(fields, jurisdictions);
      if ("status" in claim) {
        return claim;
      }
      const saved: string[] = [];
      for (const jurisdiction of chosen) {
        const state = stateOf(
          await writeOnce(() =>
            writable.writes.saveInsurance(
              null,
              null,
              Object.freeze({ ...claim, jurisdiction_id: jurisdiction }),
            ),
          ),
        );
        if (state.status !== "saved") {
          return saved.length === 0
            ? state
            : invalid({
                submit: [
                  `Saved for ${saved.length} of ${chosen.length} jurisdictions. The rest weren't saved: refresh the page to see what's on file, then add the policy again for the others.`,
                ],
              });
        }
        saved.push(jurisdiction);
      }
      return SAVED;
    }
    const claim = insuranceClaimOf(formData, jurisdictions);
    if ("status" in claim) {
      return claim;
    }
    const attorneyId = context.profile.id;
    let before: InsuranceRecord | null = null;
    if (recordId !== null) {
      const own = ownedRows(
        await attempt(() => reads.insuranceOf(attorneyId)),
        readInsurance,
        attorneyId,
      );
      if (own === null) {
        return UNAVAILABLE;
      }
      before = own.find((record) => record.id === recordId) ?? null;
      if (before === null) {
        return DENIED;
      }
      const unreviewed = await stillUnreviewed(
        provisioning,
        "insurance",
        recordId,
      )();
      if (unreviewed === null) {
        return UNAVAILABLE;
      }
      if (!unreviewed) {
        return LOCKED;
      }
    }
    const expectedUpdatedAt = before?.updatedAt ?? null;
    return stateOf(
      await writeOnce(() =>
        writable.writes.saveInsurance(recordId, expectedUpdatedAt, claim),
      ),
    );
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// DEV-001 release 5: correcting a flagged claim
// ---------------------------------------------------------------------------

export const CLAIM_CORRECTION_INTENTS = Object.freeze([
  "withdraw",
  "replace",
] as const);

// Withdraws one of the applicant's own flagged licence or insurance claims
// (its latest evidence records a discrepancy), or replaces it with a
// corrected claim under the claim form's own rules. The flagged claim, its
// evidence and its withdrawal stay on the record; the database decides
// again on locked rows (applicant stage, the caller's own claim, flagged,
// not yet withdrawn, at the version read).
export async function correctFlaggedClaim(
  sources: AttorneyProfessionalSources,
  formData: unknown,
): Promise<ProfessionalActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const kind = single(formData, "kind");
    const intent = single(formData, "intent");
    const recordId = recordIdOf(formData);
    if (
      (kind !== "license" && kind !== "insurance") ||
      !isOneOf(CLAIM_CORRECTION_INTENTS, intent) ||
      recordId === null
    ) {
      return UNAVAILABLE;
    }
    const writable = await writableOf(sources);
    if (!("context" in writable)) {
      return writable;
    }
    const { context, reads, provisioning, writes } = writable;
    const attorneyId = context.profile.id;
    const own =
      kind === "license"
        ? ownedRows(
            await attempt(() => reads.licensesOf(attorneyId)),
            readLicense,
            attorneyId,
          )
        : ownedRows(
            await attempt(() => reads.insuranceOf(attorneyId)),
            readInsurance,
            attorneyId,
          );
    if (own === null) {
      return UNAVAILABLE;
    }
    const before = own.find((record) => record.id === recordId) ?? null;
    if (before === null) {
      return DENIED;
    }
    const flags = await evidenceStatusOf(provisioning, kind, [recordId]);
    const withdrawn =
      reads.claimWithdrawalsOf === undefined
        ? []
        : ownedRows(
            await attempt(() => reads.claimWithdrawalsOf!(attorneyId)),
            readClaimWithdrawal,
            attorneyId,
          );
    if (flags === null || withdrawn === null) {
      return UNAVAILABLE;
    }
    if (
      flags.get(recordId) !== "needs_attention" ||
      withdrawn.some((entry) => entry.recordId === recordId)
    ) {
      return LOCKED;
    }
    if (intent === "withdraw") {
      const withdraw = writes.withdrawFlaggedClaim;
      return withdraw === undefined
        ? UNAVAILABLE
        : stateOf(
            await writeOnce(() => withdraw(kind, recordId, before.updatedAt)),
          );
    }
    const jurisdictions = await jurisdictionIdsOf(provisioning);
    if (jurisdictions === null) {
      return UNAVAILABLE;
    }
    if (kind === "license") {
      const claim = licenseClaimOf(formData, jurisdictions);
      if ("status" in claim) {
        return claim;
      }
      // DEV-001 release 5, pass 16d (the owner's decision of 2026-12-01): a
      // correction may keep the jurisdiction and number. The database
      // withdraws the flagged claim first and records the corrected one as a
      // new claim for review staff to verify; a number held by anyone else,
      // or by another claim of the applicant still on file, stays a conflict.
      const replace = writes.replaceFlaggedLicense;
      return replace === undefined
        ? UNAVAILABLE
        : stateOf(
            await writeOnce(() => replace(recordId, before.updatedAt, claim)),
          );
    }
    const claim = insuranceClaimOf(formData, jurisdictions);
    if ("status" in claim) {
      return claim;
    }
    const replace = writes.replaceFlaggedInsurance;
    return replace === undefined
      ? UNAVAILABLE
      : stateOf(
          await writeOnce(() => replace(recordId, before.updatedAt, claim)),
        );
  } catch {
    return UNAVAILABLE;
  }
}

// Requests a practice-area authorisation in one jurisdiction. A request is
// never an authorisation and never panel membership.
export async function requestPracticeArea(
  sources: AttorneyProfessionalSources,
  formData: unknown,
): Promise<ProfessionalActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const writable = await writableOf(sources);
    if (!("context" in writable)) {
      return writable;
    }
    const { context, reads, provisioning } = writable;
    const [jurisdictions, areas] = await Promise.all([
      jurisdictionIdsOf(provisioning),
      activePracticeAreaIdsOf(reads),
    ]);
    if (jurisdictions === null || areas === null) {
      return UNAVAILABLE;
    }
    const collected: Collected = { errors: {} };
    const jurisdiction = choice(
      collected,
      formData,
      "jurisdiction_id",
      "Jurisdiction",
      jurisdictions,
    );
    const area = choice(
      collected,
      formData,
      "practice_area_id",
      "Practice area",
      areas,
    );
    if (jurisdiction === null || area === null) {
      return invalid(collected.errors);
    }
    const attorneyId = context.profile.id;
    const existing = ownedRows(
      await attempt(() => reads.authorisationsOf(attorneyId)),
      readPracticeAuthorisation,
      attorneyId,
    );
    if (existing === null) {
      return UNAVAILABLE;
    }
    if (
      existing.some(
        (entry) =>
          entry.jurisdictionId === jurisdiction &&
          entry.practiceAreaId === area,
      )
    ) {
      return invalid({
        practice_area_id: [
          "This practice area is already requested or decided for that jurisdiction.",
        ],
      });
    }
    return stateOf(
      await writeOnce(() =>
        writable.writes.requestPracticeArea(jurisdiction, area),
      ),
    );
  } catch {
    return UNAVAILABLE;
  }
}

export const PRACTICE_AREA_REQUEST_INTENTS = Object.freeze([
  "withdraw",
  "renew",
] as const);

// Withdraws one of the attorney's own pending requests, or renews one the
// attorney withdrew. A staff decision is never changed here.
export async function changePracticeAreaRequest(
  sources: AttorneyProfessionalSources,
  formData: unknown,
): Promise<ProfessionalActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const intent = single(formData, "intent");
    const recordId = recordIdOf(formData);
    if (!isOneOf(PRACTICE_AREA_REQUEST_INTENTS, intent) || recordId === null) {
      return UNAVAILABLE;
    }
    const writable = await writableOf(sources);
    if (!("context" in writable)) {
      return writable;
    }
    const { context, reads } = writable;
    const attorneyId = context.profile.id;
    const own = ownedRows(
      await attempt(() => reads.authorisationsOf(attorneyId)),
      readPracticeAuthorisation,
      attorneyId,
    );
    if (own === null) {
      return UNAVAILABLE;
    }
    const entry: PracticeAuthorisationRecord | null =
      own.find((record) => record.id === recordId) ?? null;
    if (entry === null) {
      return DENIED;
    }
    const expected = intent === "withdraw" ? "requested" : "withdrawn";
    if (entry.status !== expected) {
      return LOCKED;
    }
    return stateOf(
      await writeOnce(() =>
        writable.writes.changePracticeAreaRequest(
          recordId,
          intent,
          entry.updatedAt,
        ),
      ),
    );
  } catch {
    return UNAVAILABLE;
  }
}

export const SUBMIT_APPLICATION_INTENT = Object.freeze({
  field: "intent",
  value: "submit-application-for-review",
} as const);

// Submits the attorney's own application for review: applicant to
// under_review, and nothing else. It approves, verifies, or authorises
// nothing.
export async function submitApplicationForReview(
  sources: AttorneyProfessionalSources,
  formData: unknown,
): Promise<ProfessionalActionState> {
  try {
    if (
      !(formData instanceof FormData) ||
      single(formData, SUBMIT_APPLICATION_INTENT.field) !==
        SUBMIT_APPLICATION_INTENT.value
    ) {
      return UNAVAILABLE;
    }
    const writable = await writableOf(sources);
    if (!("context" in writable)) {
      return writable;
    }
    // No completeness rule is imposed here: an application without a license
    // claim can be submitted, and review staff can return it for more
    // information. Submission verifies, approves, and decides nothing.
    return stateOf(await writeOnce(() => writable.writes.submitApplication()));
  } catch {
    return UNAVAILABLE;
  }
}
