// The reference catalogs' staff management and the staff-assisted
// authenticator reset (DEV-001 release 6, pass 18c).
//
// The owner's direction of 2026-12-05 (DEC-20261205-REFERENCE-CATALOGS): a
// management page per jurisdiction (marketplace status, practice areas,
// attorney requirements, payment architecture and platform fees,
// cancellation and refund, verification requirements, readiness) and a
// practice-area library staff search, edit, retire or delete (only when
// nothing references it), with the dependencies shown first. Owner decision
// #40 (DEC-20261205-AUTHENTICATOR-RESET): a staff-assisted lost-authenticator
// reset, permissioned (reset_attorney_authenticator), at aal2, recording the
// identity verification, the policy reference and a reason, audited, and
// never an MFA bypass (the database keeps the enrolment marker).
//
// Provider-neutral and injectable: each request hands in its own ports. The
// caller's verified staff identity and capability are checked here first
// (the same checks as every staff surface, staff-configuration.ts), then the
// database's own functions (migrations 20261216020000 and 20261216030000)
// decide again for the caller's own session at aal2: no function takes an
// actor. Every read is strict: a row or document of any other shape is
// unreadable, never guessed. A command's answer is read against that
// function's own outcomes (stateOfAnswer); anything else is unknown.

import {
  attempt,
  DENIED,
  portFrom,
  rowsOf,
  UNAVAILABLE,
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
import {
  INITIAL_CONFIGURATION_STATE,
  LIFECYCLE_STATES,
  stateOfAnswer,
  verifiedStaffWith,
  verifiedStaffWithAny,
  type CallAnswer,
  type ConfigurationActionState,
  type ConfigurationSources,
  type LifecycleState,
  type RefusalReason,
  type StaffCapability,
} from "./staff-configuration.ts";

export { INITIAL_CONFIGURATION_STATE };

// ---------------------------------------------------------------------------
// Outcomes and bounds
// ---------------------------------------------------------------------------

export const RENAME_AREA_OUTCOMES = Object.freeze([
  "applied",
  "unchanged",
  "invalid",
  "denied",
  "not_found",
]);
export const RENAME_SUBCATEGORY_OUTCOMES = Object.freeze([
  ...RENAME_AREA_OUTCOMES,
  "conflict",
]);
export const DELETE_AREA_OUTCOMES = Object.freeze([
  "applied",
  "invalid",
  "denied",
  "not_found",
  "referenced",
]);
export const DELETE_JURISDICTION_OUTCOMES = Object.freeze([
  ...DELETE_AREA_OUTCOMES,
  "not_supported_state",
]);
// DEV-001 release 6 (pass 18d; owner decision #52,
// DEC-20261206-AUTHENTICATOR-RECOVERY-CHECKS): the reset names one succeeded
// check of each kind (staff_reset_attorney_authenticator_checked).
export const RESET_AUTHENTICATOR_OUTCOMES = Object.freeze([
  "created",
  "invalid",
  "denied",
  "not_found",
  "self_not_permitted",
  "staff_not_permitted",
  "account_not_active",
  "checks_required",
  "check_failed",
  "check_already_used",
  // DEV-001 release 6 (pass 18e): a chosen check is no longer fresh.
  "check_stale",
  "nothing_to_reset",
  "provider_unavailable",
]);
// staff_record_authenticator_recovery_check's answers.
export const RECORD_CHECK_OUTCOMES = Object.freeze([
  "created",
  "invalid",
  "denied",
  "alternative_policy_unavailable",
  // DEV-001 release 6 (pass 18e): performed more than 24 hours ago.
  "check_too_old",
  "not_found",
  "self_not_permitted",
  "staff_not_permitted",
  "account_not_active",
  // DEV-001 release 6 (pass 18g; owner decision #54): the function is closed;
  // the phone check and the automated email code replace it.
  "superseded",
]);
// DEV-001 release 6 (pass 18g; owner decision #54,
// DEC-20261206-RECOVERY-CHANNELS-AND-PUBLIC-READ-LIMITS): the phone
// call-back recorded with its source type
// (staff_record_authenticator_phone_check).
export const PHONE_CHECK_OUTCOMES = Object.freeze([
  "created",
  "invalid",
  "denied",
  "check_too_old",
  "not_found",
  "self_not_permitted",
  "staff_not_permitted",
  "account_not_active",
  "account_phone_unavailable",
]);
// The automated single-use email code: opening it
// (staff_begin_authenticator_email_check) and checking the code the
// attorney reads back (staff_verify_authenticator_email_code).
export const BEGIN_EMAIL_CHECK_OUTCOMES = Object.freeze([
  "created",
  "invalid",
  "denied",
  "not_found",
  "self_not_permitted",
  "staff_not_permitted",
  "account_not_active",
  "rate_limited",
  "account_email_unavailable",
]);
export const VERIFY_EMAIL_CODE_OUTCOMES = Object.freeze([
  "created",
  "invalid",
  "denied",
  "not_found",
  "self_not_permitted",
  "staff_not_permitted",
  "account_not_active",
  "code_already_used",
  "code_void",
  "code_not_sent",
  "code_expired",
  "wrong_code",
  "too_many_attempts",
  "contact_changed",
]);

// The two independently sourced identity checks (owner decision #52), as the
// database names them.
export const RECOVERY_CHECK_KINDS = Object.freeze([
  "bar_record_phone_callback",
  "bar_record_email_confirmation",
] as const);
export type RecoveryCheckKind = (typeof RECOVERY_CHECK_KINDS)[number];
// DEV-001 release 6 (pass 18g; owner decision #54): the kinds a recorded
// check may read back as: the two above and the automated email code.
export const RECORDED_CHECK_KINDS = Object.freeze([
  ...RECOVERY_CHECK_KINDS,
  "email_code",
] as const);
export type RecordedCheckKind = (typeof RECORDED_CHECK_KINDS)[number];
// Where a check's contact came from (null for the checks recorded before).
export const PHONE_SOURCE_TYPES = Object.freeze([
  "bar_record",
  "account_verified_phone",
] as const);
export type PhoneSourceType = (typeof PHONE_SOURCE_TYPES)[number];
export const EMAIL_DESTINATION_KINDS = Object.freeze([
  "account_email",
  "bar_record_email",
] as const);
export type EmailDestinationKind = (typeof EMAIL_DESTINATION_KINDS)[number];
export const CHECK_SOURCE_TYPES = Object.freeze([
  ...PHONE_SOURCE_TYPES,
  ...EMAIL_DESTINATION_KINDS,
] as const);
// The email code: 8 digits, 15 minutes, at most 5 tries (the database's own
// engineering defaults; it decides again).
export const EMAIL_CODE_LENGTH = 8;
export const EMAIL_CODE_ATTEMPTS = 5;
export const EMAIL_ADDRESS_MAX = 320;
export const PHONE_MAX = 32;
export const CHECK_SOURCE_MAX = 500;
export const CHECK_CONTACT_MAX = 320;
export const CHECK_NOTES_MAX = 2000;
// DEV-001 release 6 (pass 18e; migration 20261218010000): an identity check
// supports a reset only while fresh: performed and recorded within the last
// 24 hours (an engineering default, AUTHENTICATOR_RECOVERY_CHECK_FRESHNESS in
// the migration) and recorded after the attorney's latest reset. The
// database decides again.
export const CHECK_FRESHNESS_MS = 24 * 60 * 60 * 1000;
// The alternative path's reason while no approved alternative-recovery
// security policy exists (owner decision #52).
export const ALTERNATIVE_RECOVERY_UNAVAILABLE =
  "Requires an approved alternative-recovery security policy";

// The database's own bounds (staff_jurisdiction_overview: 200;
// staff_practice_area_library: 500; staff_practice_area_jurisdictions: 200).
export const OVERVIEW_BOUND = 200;
export const LIBRARY_BOUND = 500;
export const AREA_JURISDICTIONS_BOUND = 200;
export const NAME_MAX = 120;
export const RESET_POLICY_MAX = 300;
export const RESET_REASON_MAX = 2000;

// The six core marketplace policies the overview counts.
export const CORE_POLICY_COUNT = 6;

export const RESET_CAPABILITY: StaffCapability = "reset_attorney_authenticator";
const CATALOG_CAPABILITY: StaffCapability = "manage_jurisdiction_configuration";

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

// A jsonb function's answer: its value (null for "nothing for you"), or
// unreadable.
export type DocumentResult =
  | { readonly kind: "document"; readonly value: unknown }
  | { readonly kind: "unreadable" };

export type CatalogReads = {
  // staff_jurisdiction_overview()
  readonly overview: () => Promise<RowsResult>;
  // staff_jurisdiction_management(p_jurisdiction_id)
  readonly management: (jurisdictionId: string) => Promise<DocumentResult>;
  // staff_platform_defaults_overview()
  readonly platformDefaults: () => Promise<DocumentResult>;
  // staff_practice_area_library()
  readonly library: () => Promise<RowsResult>;
  // staff_practice_area_jurisdictions(p_practice_area_id)
  readonly areaJurisdictions: (areaId: string) => Promise<RowsResult>;
  // staff_catalog_references(p_kind, p_id)
  readonly references: (kind: ReferenceKind, id: string) => Promise<RowsResult>;
  // staff_attorney_authenticator(p_attorney_id)
  readonly attorneyAuthenticator: (
    attorneyId: string,
  ) => Promise<DocumentResult>;
};

export type CatalogWrites = {
  readonly renamePracticeArea: (
    areaId: string,
    name: string,
  ) => Promise<CallAnswer>;
  readonly renameSubcategory: (
    subcategoryId: string,
    expectedUpdatedAt: string,
    name: string,
  ) => Promise<CallAnswer>;
  readonly deletePracticeArea: (areaId: string) => Promise<CallAnswer>;
  readonly deleteJurisdiction: (jurisdictionId: string) => Promise<CallAnswer>;
  // staff_record_authenticator_recovery_check (pass 18d)
  readonly recordRecoveryCheck: (
    attorneyId: string,
    kind: RecoveryCheckKind,
    contactSource: string,
    contactUsed: string,
    performedAt: string,
    outcome: "succeeded" | "failed",
    notes: string,
  ) => Promise<CallAnswer>;
  // DEV-001 release 6 (pass 18g): staff_record_authenticator_phone_check
  readonly recordPhoneCheck: (
    attorneyId: string,
    sourceType: PhoneSourceType,
    barRecordReference: string | null,
    phone: string | null,
    performedAt: string,
    outcome: "succeeded" | "failed",
    notes: string,
  ) => Promise<CallAnswer>;
  // staff_begin_authenticator_email_check (pass 18g)
  readonly beginEmailCheck: (
    attorneyId: string,
    destinationKind: EmailDestinationKind,
    barEmail: string | null,
    barRecordReference: string | null,
  ) => Promise<CallAnswer>;
  // staff_verify_authenticator_email_code (pass 18g)
  readonly verifyEmailCode: (
    challengeId: string,
    code: string,
  ) => Promise<CallAnswer>;
  // staff_reset_attorney_authenticator_checked (pass 18d)
  readonly resetAuthenticator: (
    attorneyId: string,
    phoneCheckId: string,
    emailCheckId: string,
    policyReference: string,
    reason: string,
  ) => Promise<CallAnswer>;
};

// DEV-001 release 6 (pass 18g; owner decisions #54 and #55): the server's
// delivery of the email code and the replacement link. Each generates its
// secret on the server, has the database store only its hash (a privileged
// call the staff session cannot make) and emails it at once to the address
// the database answers; the secret is never stored, logged or returned.
export const DELIVERY_OUTCOMES = Object.freeze([
  "sent",
  "not_armable",
  "contact_changed",
  "not_delivered",
] as const);
export type DeliveryOutcome = (typeof DELIVERY_OUTCOMES)[number];

export type RecoveryDelivery = {
  readonly sendEmailCode: (challengeId: string) => Promise<DeliveryOutcome>;
  readonly sendReplacementLink: (resetId: string) => Promise<DeliveryOutcome>;
};

export type CatalogSources = {
  readonly staff: ConfigurationSources;
  readonly reads: () => Promise<CatalogReads | null>;
  readonly writes: () => Promise<CatalogWrites | null>;
  // Null when email delivery is not configured.
  readonly delivery?: () => Promise<RecoveryDelivery | null>;
};

export const REFERENCE_KINDS = Object.freeze([
  "practice_area",
  "jurisdiction",
] as const);
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];

// ---------------------------------------------------------------------------
// Readers
// ---------------------------------------------------------------------------

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const isText = (value: unknown, max = 200): value is string =>
  typeof value === "string" && value.trim() !== "" && value.length <= max;

export const OVERVIEW_COLUMNS = Object.freeze([
  "jurisdiction_id",
  "code",
  "name",
  "region_type",
  "lifecycle_state",
  "updated_at",
  "licensed_attorneys",
  "approved_attorneys",
  "listed",
  "required_gates",
  "passed_gates",
  "authorization_active",
  "core_policies_selected",
  "regulatory_modes",
]);

export type JurisdictionOverview = {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly regionType: string;
  readonly state: LifecycleState;
  readonly updatedAt: string;
  readonly licensedAttorneys: number;
  readonly approvedAttorneys: number;
  readonly listed: boolean;
  readonly requiredGates: number;
  readonly passedGates: number;
  readonly authorizationActive: boolean;
  readonly corePolicies: number;
  readonly regulatoryModes: number;
};

export function readOverview(row: unknown): JurisdictionOverview | null {
  const f = readExact(row, OVERVIEW_COLUMNS);
  if (f === null) {
    return null;
  }
  const value = {
    id: f.get("jurisdiction_id"),
    code: f.get("code"),
    name: f.get("name"),
    regionType: f.get("region_type"),
    state: f.get("lifecycle_state"),
    updatedAt: f.get("updated_at"),
    licensedAttorneys: f.get("licensed_attorneys"),
    approvedAttorneys: f.get("approved_attorneys"),
    listed: f.get("listed"),
    requiredGates: f.get("required_gates"),
    passedGates: f.get("passed_gates"),
    authorizationActive: f.get("authorization_active"),
    corePolicies: f.get("core_policies_selected"),
    regulatoryModes: f.get("regulatory_modes"),
  };
  if (
    !isUuid(value.id) ||
    !isText(value.code, 32) ||
    !isText(value.name, 120) ||
    !isText(value.regionType, 40) ||
    !isOneOf(LIFECYCLE_STATES, value.state) ||
    !isTimestamp(value.updatedAt) ||
    !isCount(value.licensedAttorneys) ||
    !isCount(value.approvedAttorneys) ||
    value.approvedAttorneys > value.licensedAttorneys ||
    typeof value.listed !== "boolean" ||
    !isCount(value.requiredGates) ||
    !isCount(value.passedGates) ||
    value.passedGates > value.requiredGates ||
    typeof value.authorizationActive !== "boolean" ||
    !isCount(value.corePolicies) ||
    value.corePolicies > CORE_POLICY_COUNT ||
    !isCount(value.regulatoryModes)
  ) {
    return null;
  }
  return Object.freeze(value) as JurisdictionOverview;
}

// The readiness of a jurisdiction in words staff filter by, from the
// database's own facts only (never a requirement of its own): live; ready
// for launch (every required gate defined has passed and every core policy
// is selected; the launch authorization and lifecycle change remain);
// in progress (some configuration exists); not started.
export const READINESS = Object.freeze([
  "live",
  "ready",
  "in_progress",
  "not_started",
] as const);
export type Readiness = (typeof READINESS)[number];

export function readinessOf(row: JurisdictionOverview): Readiness {
  if (row.state === "live") {
    return "live";
  }
  if (
    row.requiredGates > 0 &&
    row.passedGates === row.requiredGates &&
    row.corePolicies === CORE_POLICY_COUNT
  ) {
    return "ready";
  }
  if (
    row.corePolicies > 0 ||
    row.requiredGates > 0 ||
    row.regulatoryModes > 0 ||
    row.authorizationActive
  ) {
    return "in_progress";
  }
  return "not_started";
}

export const LIBRARY_COLUMNS = Object.freeze([
  "practice_area_id",
  "code",
  "name",
  "active",
  "subcategories",
  "active_subcategories",
  "attorneys_authorised",
  "jurisdictions_authorised",
  "open_requests",
  "has_presentation",
  "referenced",
]);

export type LibraryArea = {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly active: boolean;
  readonly subcategories: number;
  readonly activeSubcategories: number;
  readonly attorneys: number;
  readonly jurisdictions: number;
  readonly openRequests: number;
  readonly hasPresentation: boolean;
  readonly referenced: boolean;
};

export function readLibraryArea(row: unknown): LibraryArea | null {
  const f = readExact(row, LIBRARY_COLUMNS);
  if (f === null) {
    return null;
  }
  const value = {
    id: f.get("practice_area_id"),
    code: f.get("code"),
    name: f.get("name"),
    active: f.get("active"),
    subcategories: f.get("subcategories"),
    activeSubcategories: f.get("active_subcategories"),
    attorneys: f.get("attorneys_authorised"),
    jurisdictions: f.get("jurisdictions_authorised"),
    openRequests: f.get("open_requests"),
    hasPresentation: f.get("has_presentation"),
    referenced: f.get("referenced"),
  };
  if (
    !isUuid(value.id) ||
    !isText(value.code, 64) ||
    !isText(value.name, NAME_MAX) ||
    typeof value.active !== "boolean" ||
    !isCount(value.subcategories) ||
    !isCount(value.activeSubcategories) ||
    value.activeSubcategories > value.subcategories ||
    !isCount(value.attorneys) ||
    !isCount(value.jurisdictions) ||
    !isCount(value.openRequests) ||
    typeof value.hasPresentation !== "boolean" ||
    typeof value.referenced !== "boolean" ||
    (value.subcategories > 0 && !value.referenced) ||
    (value.hasPresentation && !value.referenced)
  ) {
    return null;
  }
  return Object.freeze(value) as LibraryArea;
}

export const AREA_JURISDICTION_COLUMNS = Object.freeze([
  "jurisdiction_id",
  "name",
  "lifecycle_state",
  "authorised",
  "open_requests",
  "denied",
]);

export type AreaJurisdiction = {
  readonly id: string;
  readonly name: string;
  readonly state: LifecycleState;
  readonly authorised: number;
  readonly openRequests: number;
  readonly denied: number;
};

export function readAreaJurisdiction(row: unknown): AreaJurisdiction | null {
  const f = readExact(row, AREA_JURISDICTION_COLUMNS);
  if (f === null) {
    return null;
  }
  const value = {
    id: f.get("jurisdiction_id"),
    name: f.get("name"),
    state: f.get("lifecycle_state"),
    authorised: f.get("authorised"),
    openRequests: f.get("open_requests"),
    denied: f.get("denied"),
  };
  if (
    !isUuid(value.id) ||
    !isText(value.name, 120) ||
    !isOneOf(LIFECYCLE_STATES, value.state) ||
    !isCount(value.authorised) ||
    !isCount(value.openRequests) ||
    !isCount(value.denied)
  ) {
    return null;
  }
  return Object.freeze(value) as AreaJurisdiction;
}

export const REFERENCE_COLUMNS = Object.freeze([
  "relation_name",
  "via",
  "reference_count",
]);

export type CatalogReference = {
  readonly relation: string;
  readonly via: "subcategory" | "parameters" | null;
  readonly count: number;
};

export function readReference(row: unknown): CatalogReference | null {
  const f = readExact(row, REFERENCE_COLUMNS);
  if (f === null) {
    return null;
  }
  const relation = f.get("relation_name");
  const via = f.get("via");
  const count = f.get("reference_count");
  if (
    typeof relation !== "string" ||
    !/^[a-z][a-z0-9_]{0,62}$/.test(relation) ||
    !(via === null || via === "subcategory" || via === "parameters") ||
    !isCount(count) ||
    count === 0
  ) {
    return null;
  }
  return Object.freeze({ relation, via, count });
}

// --- The management document ----------------------------------------------

export const MANAGED_POLICY_TYPES = Object.freeze([
  "eligibility",
  "fee",
  "payment_flow",
  // DEV-001 release 6 staging fixes: the payment policy every booking's
  // payment selects for the active Regulatory Mode.
  "payment",
  "scheduling",
  "bookability",
  "referral",
  "cancellation",
  "refund",
  "practice_area_request",
  "profile_photo",
  "complaint",
  "engagement",
] as const);
export type ManagedPolicyType = (typeof MANAGED_POLICY_TYPES)[number];

export type ManagedPolicy = {
  readonly typeCode: ManagedPolicyType;
  readonly scope: "jurisdiction" | "platform";
  // The selector's outcome: selected, no_applicable_policy, policy_conflict,
  // an environment outcome, or unavailable.
  readonly outcome: string;
  // Whether the caller may read the selected version's values.
  readonly readable: boolean;
  readonly versionId: string | null;
  readonly versionLabel: string | null;
  readonly status: string | null;
  readonly developmentOnly: boolean | null;
  readonly effectiveFrom: string | null;
  readonly parameters: unknown;
  // True when the selected version is the platform default (the version for all jurisdictions) and not the
  // jurisdiction's own override.
  readonly inherited: boolean;
};

export type ManagedArea = {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
  readonly authorised: number;
  readonly openRequests: number;
  readonly denied: number;
};

export type ManagedMode = {
  readonly name: string;
  readonly code: string;
  readonly approvalStatus: string;
};

export type JurisdictionManagement = {
  readonly jurisdiction: {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly regionType: string;
    readonly state: LifecycleState;
    readonly updatedAt: string;
  };
  readonly overview: JurisdictionOverview | null;
  readonly capabilities: {
    readonly configure: boolean;
    readonly policies: boolean;
    readonly launch: boolean;
  };
  readonly modes: readonly ManagedMode[];
  readonly policies: readonly ManagedPolicy[];
  readonly areas: readonly ManagedArea[];
  // Whether consultations are offered here now (the timing gate's answer);
  // null when an older database does not report it.
  readonly timingReady: boolean | null;
};

const isPlain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function readPolicy(raw: unknown): ManagedPolicy | null {
  // DEV-001 platform defaults: `inherited` (the selected version is the one for all jurisdictions) is optional, so a
  // document without it reads as not inherited.
  let value: unknown = raw;
  let inherited: unknown = false;
  if (isPlain(raw) && "inherited" in raw) {
    const { inherited: flag, ...rest } = raw;
    inherited = flag;
    value = rest;
  }
  if (typeof inherited !== "boolean") {
    return null;
  }
  const f = readExact(value, [
    "type_code",
    "scope",
    "outcome",
    "readable",
    "version_id",
    "version_label",
    "status",
    "development_only",
    "effective_from",
    "parameters",
  ]);
  if (f === null) {
    return null;
  }
  const policy = {
    typeCode: f.get("type_code"),
    scope: f.get("scope"),
    outcome: f.get("outcome"),
    readable: f.get("readable"),
    versionId: f.get("version_id"),
    versionLabel: f.get("version_label"),
    status: f.get("status"),
    developmentOnly: f.get("development_only"),
    effectiveFrom: f.get("effective_from"),
    parameters: f.get("parameters"),
    inherited,
  };
  if (
    !isOneOf(MANAGED_POLICY_TYPES, policy.typeCode) ||
    (policy.scope !== "jurisdiction" && policy.scope !== "platform") ||
    typeof policy.outcome !== "string" ||
    !/^[a-z][a-z_]{1,63}$/.test(policy.outcome) ||
    typeof policy.readable !== "boolean" ||
    !(policy.versionId === null || isUuid(policy.versionId)) ||
    // Values only with a readable, selected version.
    ((!policy.readable || policy.versionId === null) &&
      (policy.versionLabel !== null ||
        policy.status !== null ||
        policy.developmentOnly !== null ||
        policy.effectiveFrom !== null ||
        policy.parameters !== null)) ||
    (policy.versionId !== null &&
      (!isText(policy.versionLabel, 200) ||
        !isText(policy.status, 40) ||
        typeof policy.developmentOnly !== "boolean" ||
        !(policy.effectiveFrom === null || isTimestamp(policy.effectiveFrom))))
  ) {
    return null;
  }
  return Object.freeze(policy) as ManagedPolicy;
}

function readManagedArea(value: unknown): ManagedArea | null {
  const f = readExact(value, [
    "id",
    "name",
    "active",
    "authorised",
    "open_requests",
    "denied",
  ]);
  if (f === null) {
    return null;
  }
  const area = {
    id: f.get("id"),
    name: f.get("name"),
    active: f.get("active"),
    authorised: f.get("authorised"),
    openRequests: f.get("open_requests"),
    denied: f.get("denied"),
  };
  if (
    !isUuid(area.id) ||
    !isText(area.name, NAME_MAX) ||
    typeof area.active !== "boolean" ||
    !isCount(area.authorised) ||
    !isCount(area.openRequests) ||
    !isCount(area.denied)
  ) {
    return null;
  }
  return Object.freeze(area) as ManagedArea;
}

function readMode(value: unknown): ManagedMode | null {
  const f = readExact(value, [
    "name",
    "code",
    "approval_status",
    "active_from",
  ]);
  const name = f?.get("name");
  const code = f?.get("code");
  const approval = f?.get("approval_status");
  if (
    f === null ||
    !isText(name, 200) ||
    !isText(code, 64) ||
    !isText(approval, 40) ||
    !isTimestamp(f.get("active_from"))
  ) {
    return null;
  }
  return Object.freeze({ name, code, approvalStatus: approval });
}

// The management document of one jurisdiction, or null for any other shape.
export function readManagement(
  value: unknown,
  jurisdictionId: string,
): JurisdictionManagement | null {
  // timing_ready is optional (a database before the platform defaults
  // migration does not report it); it is read first and stripped, so the
  // exact-keys check still guards every other key.
  let timingReady: boolean | null = null;
  let exact: unknown = value;
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const { timing_ready: raw, ...rest } = value as Record<string, unknown>;
    if (raw !== undefined) {
      if (typeof raw !== "boolean") {
        return null;
      }
      timingReady = raw;
    }
    exact = rest;
  }
  const f = readExact(exact, [
    "jurisdiction",
    "overview",
    "capabilities",
    "regulatory_modes",
    "policies",
    "practice_areas",
  ]);
  if (f === null) {
    return null;
  }
  const j = readExact(f.get("jurisdiction"), [
    "id",
    "code",
    "name",
    "region_type",
    "lifecycle_state",
    "updated_at",
  ]);
  const caps = readExact(f.get("capabilities"), [
    "manage_jurisdiction_configuration",
    "manage_policy_configuration",
    "authorize_jurisdiction_launch",
  ]);
  const overviewValue = f.get("overview");
  const overview = overviewValue === null ? null : readOverview(overviewValue);
  const modes = f.get("regulatory_modes");
  const policies = f.get("policies");
  const areas = f.get("practice_areas");
  if (
    j === null ||
    caps === null ||
    j.get("id") !== jurisdictionId ||
    !isText(j.get("code"), 32) ||
    !isText(j.get("name"), 120) ||
    !isText(j.get("region_type"), 40) ||
    !isOneOf(LIFECYCLE_STATES, j.get("lifecycle_state")) ||
    !isTimestamp(j.get("updated_at")) ||
    ![...caps.values()].every((v) => typeof v === "boolean") ||
    (overviewValue !== null &&
      (overview === null || overview.id !== jurisdictionId)) ||
    !Array.isArray(modes) ||
    !Array.isArray(policies) ||
    policies.length > 20 ||
    !Array.isArray(areas) ||
    areas.length > 200
  ) {
    return null;
  }
  const readModes = readRows(modes, readMode);
  const readPolicies = readRows(policies, readPolicy);
  const readAreas = readRows(areas, readManagedArea);
  if (readModes === null || readPolicies === null || readAreas === null) {
    return null;
  }
  return Object.freeze({
    jurisdiction: Object.freeze({
      id: jurisdictionId,
      code: j.get("code") as string,
      name: j.get("name") as string,
      regionType: j.get("region_type") as string,
      state: j.get("lifecycle_state") as LifecycleState,
      updatedAt: j.get("updated_at") as string,
    }),
    overview,
    capabilities: Object.freeze({
      configure: caps.get("manage_jurisdiction_configuration") as boolean,
      policies: caps.get("manage_policy_configuration") as boolean,
      launch: caps.get("authorize_jurisdiction_launch") as boolean,
    }),
    modes: readModes,
    policies: readPolicies,
    areas: readAreas,
    timingReady,
  });
}

// --- The authenticator reset page's facts ----------------------------------

export type ResetRecord = {
  readonly id: string;
  readonly at: string;
  readonly method: string;
  readonly byYou: boolean;
  readonly factorsRemoved: number;
};

// A recorded identity check (owner decision #52); the staff member's notes
// are never read back. DEV-001 release 6 (pass 18g): with its source type.
export type RecoveryCheck = {
  readonly id: string;
  readonly kind: RecordedCheckKind;
  readonly outcome: "succeeded" | "failed";
  readonly performedAt: string;
  readonly recordedAt: string;
  readonly source: string;
  readonly contact: string;
  readonly byYou: boolean;
  readonly used: boolean;
  readonly sourceType: (typeof CHECK_SOURCE_TYPES)[number] | null;
};

// DEV-001 release 6 (pass 18g): the open email code (never the code).
export type EmailChallenge = {
  readonly id: string;
  readonly destinationKind: EmailDestinationKind;
  readonly destination: string;
  readonly sent: boolean;
  readonly expiresAt: string | null;
  readonly attempts: number;
  readonly byYou: boolean;
};

export const REPLACEMENT_STATES = Object.freeze([
  "completed",
  "superseded",
  "not_sent",
  "expired",
  "sent",
] as const);

// DEV-001 release 6 (pass 18g; owner decision #55): the latest replacement
// enrolment.
export type ReplacementGrant = {
  readonly resetId: string;
  readonly state: (typeof REPLACEMENT_STATES)[number];
  readonly expiresAt: string;
  readonly completedAt: string | null;
};

export type AttorneyAuthenticator = {
  readonly attorneyId: string;
  readonly displayName: string | null;
  readonly profileState: string;
  readonly accountState: string;
  // Null when the sign-in service's factors could not be read.
  readonly hasVerifiedFactor: boolean | null;
  readonly factorCount: number | null;
  readonly enrolmentRecorded: boolean;
  readonly isSelf: boolean;
  readonly isStaff: boolean;
  readonly resets: readonly ResetRecord[];
  readonly checks: readonly RecoveryCheck[];
  // Always false until an approved alternative-recovery security policy
  // exists.
  readonly alternativeAvailable: boolean;
  // DEV-001 release 6 (pass 18g): the account's settled email and phone
  // (null when not verified, recently changed, or unreadable), the open
  // email code, and the latest replacement enrolment.
  readonly accountEmail: string | null;
  readonly accountPhone: string | null;
  readonly emailChallenge: EmailChallenge | null;
  readonly replacement: ReplacementGrant | null;
  // DEV-001 release 6 staging fixes (D5, 20261220140000): the account's
  // current email at the identity provider, for naming an attorney without
  // a profile name only; never a recovery contact (accountEmail is the
  // settled one, the only address an email code may go to).
  readonly accountCurrentEmail: string | null;
};

function readResetRecord(value: unknown): ResetRecord | null {
  const f = readExact(value, [
    "reset_id",
    "at",
    "method",
    "by_you",
    "factors_removed",
  ]);
  if (f === null) {
    return null;
  }
  const record = {
    id: f.get("reset_id"),
    at: f.get("at"),
    method: f.get("method"),
    byYou: f.get("by_you"),
    factorsRemoved: f.get("factors_removed"),
  };
  if (
    !isUuid(record.id) ||
    !isTimestamp(record.at) ||
    !isText(record.method, 80) ||
    typeof record.byYou !== "boolean" ||
    // DEV-001 release 6 (pass 18g; owner decision #55): a reset that
    // re-issues an unredeemed replacement may remove none.
    !isCount(record.factorsRemoved)
  ) {
    return null;
  }
  return Object.freeze(record) as ResetRecord;
}

function readRecoveryCheck(value: unknown): RecoveryCheck | null {
  const f = readExact(value, [
    "check_id",
    "kind",
    "outcome",
    "performed_at",
    "recorded_at",
    "source",
    "contact",
    "by_you",
    "used",
    "source_type",
  ]);
  if (f === null) {
    return null;
  }
  const check = {
    id: f.get("check_id"),
    kind: f.get("kind"),
    outcome: f.get("outcome"),
    performedAt: f.get("performed_at"),
    recordedAt: f.get("recorded_at"),
    source: f.get("source"),
    contact: f.get("contact"),
    byYou: f.get("by_you"),
    used: f.get("used"),
    sourceType: f.get("source_type"),
  };
  if (
    !isUuid(check.id) ||
    !(RECORDED_CHECK_KINDS as readonly unknown[]).includes(check.kind) ||
    !(
      check.sourceType === null ||
      (check.kind === "bar_record_phone_callback" &&
        isOneOf(PHONE_SOURCE_TYPES, check.sourceType)) ||
      (check.kind === "email_code" &&
        isOneOf(EMAIL_DESTINATION_KINDS, check.sourceType))
    ) ||
    (check.kind === "email_code" && check.sourceType === null) ||
    !(check.outcome === "succeeded" || check.outcome === "failed") ||
    !isTimestamp(check.performedAt) ||
    !isTimestamp(check.recordedAt) ||
    !isText(check.source, CHECK_SOURCE_MAX) ||
    !isText(check.contact, CHECK_CONTACT_MAX) ||
    typeof check.byYou !== "boolean" ||
    typeof check.used !== "boolean"
  ) {
    return null;
  }
  return Object.freeze(check) as RecoveryCheck;
}

function readEmailChallenge(value: unknown): EmailChallenge | null {
  const f = readExact(value, [
    "challenge_id",
    "destination_kind",
    "destination",
    "sent",
    "expires_at",
    "attempts",
    "by_you",
  ]);
  if (f === null) {
    return null;
  }
  const challenge = {
    id: f.get("challenge_id"),
    destinationKind: f.get("destination_kind"),
    destination: f.get("destination"),
    sent: f.get("sent"),
    expiresAt: f.get("expires_at"),
    attempts: f.get("attempts"),
    byYou: f.get("by_you"),
  };
  if (
    !isUuid(challenge.id) ||
    !isOneOf(EMAIL_DESTINATION_KINDS, challenge.destinationKind) ||
    !isText(challenge.destination, EMAIL_ADDRESS_MAX) ||
    typeof challenge.sent !== "boolean" ||
    !(challenge.sent
      ? isTimestamp(challenge.expiresAt)
      : challenge.expiresAt === null) ||
    !isCount(challenge.attempts) ||
    challenge.attempts >= EMAIL_CODE_ATTEMPTS ||
    typeof challenge.byYou !== "boolean"
  ) {
    return null;
  }
  return Object.freeze(challenge) as EmailChallenge;
}

function readReplacement(value: unknown): ReplacementGrant | null {
  const f = readExact(value, [
    "reset_id",
    "state",
    "expires_at",
    "completed_at",
  ]);
  if (f === null) {
    return null;
  }
  const grant = {
    resetId: f.get("reset_id"),
    state: f.get("state"),
    expiresAt: f.get("expires_at"),
    completedAt: f.get("completed_at"),
  };
  if (
    !isUuid(grant.resetId) ||
    !isOneOf(REPLACEMENT_STATES, grant.state) ||
    !isTimestamp(grant.expiresAt) ||
    !(grant.state === "completed"
      ? isTimestamp(grant.completedAt)
      : grant.completedAt === null)
  ) {
    return null;
  }
  return Object.freeze(grant) as ReplacementGrant;
}

export function readAttorneyAuthenticator(
  value: unknown,
  attorneyId: string,
): AttorneyAuthenticator | null {
  const f = readExact(value, [
    "attorney_id",
    "display_name",
    "profile_state",
    "account_state",
    "has_verified_factor",
    "factor_count",
    "enrolment_recorded",
    "is_self",
    "is_staff",
    "resets",
    "checks",
    "alternative_available",
    "account_email",
    "account_phone",
    "email_challenge",
    "replacement",
    "account_current_email",
  ]);
  if (f === null) {
    return null;
  }
  const accountEmail = f.get("account_email");
  const accountCurrentEmail = f.get("account_current_email");
  const accountPhone = f.get("account_phone");
  const challengeValue = f.get("email_challenge");
  const replacementValue = f.get("replacement");
  const emailChallenge =
    challengeValue === null ? null : readEmailChallenge(challengeValue);
  const replacement =
    replacementValue === null ? null : readReplacement(replacementValue);
  if (
    !(accountEmail === null || isText(accountEmail, EMAIL_ADDRESS_MAX)) ||
    !(
      accountCurrentEmail === null ||
      isText(accountCurrentEmail, EMAIL_ADDRESS_MAX)
    ) ||
    !(accountPhone === null || isText(accountPhone, PHONE_MAX)) ||
    (challengeValue !== null && emailChallenge === null) ||
    (replacementValue !== null && replacement === null)
  ) {
    return null;
  }
  const displayName = f.get("display_name");
  const hasVerified = f.get("has_verified_factor");
  const factorCount = f.get("factor_count");
  const resets = f.get("resets");
  const checks = f.get("checks");
  if (
    f.get("attorney_id") !== attorneyId ||
    !(displayName === null || isText(displayName, 200)) ||
    !isText(f.get("profile_state"), 40) ||
    !isText(f.get("account_state"), 40) ||
    !(hasVerified === null || typeof hasVerified === "boolean") ||
    !(factorCount === null || isCount(factorCount)) ||
    typeof f.get("enrolment_recorded") !== "boolean" ||
    typeof f.get("is_self") !== "boolean" ||
    typeof f.get("is_staff") !== "boolean" ||
    !Array.isArray(resets) ||
    resets.length > 20 ||
    !Array.isArray(checks) ||
    checks.length > 20 ||
    f.get("alternative_available") !== false
  ) {
    return null;
  }
  const readResets = readRows(resets, readResetRecord);
  const readChecks = readRows(checks, readRecoveryCheck);
  if (readResets === null || readChecks === null) {
    return null;
  }
  return Object.freeze({
    attorneyId,
    displayName: displayName as string | null,
    profileState: f.get("profile_state") as string,
    accountState: f.get("account_state") as string,
    hasVerifiedFactor: hasVerified as boolean | null,
    factorCount: factorCount as number | null,
    enrolmentRecorded: f.get("enrolment_recorded") as boolean,
    isSelf: f.get("is_self") as boolean,
    isStaff: f.get("is_staff") as boolean,
    resets: readResets,
    checks: readChecks,
    alternativeAvailable: false,
    accountEmail: accountEmail as string | null,
    accountPhone: accountPhone as string | null,
    emailChallenge,
    replacement,
    accountCurrentEmail: accountCurrentEmail as string | null,
  });
}

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

async function readsFor(
  sources: CatalogSources,
  staff: { readonly userId: string } | Refusal,
): Promise<CatalogReads | Refusal> {
  if (!("userId" in staff)) {
    return staff;
  }
  const reads = await portFrom(sources.reads);
  return reads === null ? UNAVAILABLE : reads;
}

function documentOf(result: unknown): { readonly value: unknown } | null {
  const f = readExact(result, ["kind", "value"]);
  return f?.get("kind") === "document" ? { value: f.get("value") } : null;
}

const isReads = (value: CatalogReads | Refusal): value is CatalogReads =>
  !("status" in value);

// ---------------------------------------------------------------------------
// Jurisdictions
// ---------------------------------------------------------------------------

export type JurisdictionDirectoryView =
  | Refusal
  | {
      readonly status: "ready";
      readonly rows: readonly JurisdictionOverview[];
      readonly complete: boolean;
    };

// Every jurisdiction the caller configures (any of the three jurisdiction
// capabilities, global or for that jurisdiction).
export async function resolveJurisdictionDirectory(
  sources: CatalogSources,
): Promise<JurisdictionDirectoryView> {
  try {
    let staff: { readonly userId: string } | Refusal = DENIED;
    for (const capability of [
      "manage_jurisdiction_configuration",
      "manage_policy_configuration",
      "authorize_jurisdiction_launch",
    ] as const) {
      const held = await verifiedStaffWithAny(sources.staff, capability);
      if ("userId" in held) {
        staff = held;
        break;
      }
      if (held.status !== "denied") {
        return held;
      }
    }
    const reads = await readsFor(sources, staff);
    if (!isReads(reads)) {
      return reads;
    }
    const rows = rowsOf(await attempt(() => reads.overview()));
    if (rows === null || rows.length > OVERVIEW_BOUND) {
      return UNAVAILABLE;
    }
    const read = readRows(rows, readOverview);
    if (read === null || new Set(read.map((r) => r.id)).size !== read.length) {
      return UNAVAILABLE;
    }
    return Object.freeze({
      status: "ready",
      rows: read,
      complete: read.length < OVERVIEW_BOUND,
    });
  } catch {
    return UNAVAILABLE;
  }
}

// --- The platform defaults overview -----------------------------------------

export type PlatformDefaultVersion = {
  readonly id: string;
  readonly label: string;
  readonly status: string;
  readonly developmentOnly: boolean;
  readonly effectiveFrom: string;
  readonly effectiveUntil: string | null;
  readonly inEffect: boolean;
};
export type PlatformDefaultsJurisdiction = {
  readonly id: string;
  readonly name: string;
  readonly code: string;
  readonly lifecycleState: string;
  readonly inherited: boolean;
  readonly hasSelection: boolean;
  readonly timingReady: boolean;
};
export type PlatformDefaultsView =
  | Refusal
  | {
      readonly status: "ready";
      readonly defaults: readonly PlatformDefaultVersion[];
      readonly jurisdictions: readonly PlatformDefaultsJurisdiction[];
    };

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readPlatformDefaults(value: unknown): {
  defaults: PlatformDefaultVersion[];
  jurisdictions: PlatformDefaultsJurisdiction[];
} | null {
  const root = record(value);
  if (
    root === null ||
    !Array.isArray(root.defaults) ||
    !Array.isArray(root.jurisdictions)
  ) {
    return null;
  }
  const defaults: PlatformDefaultVersion[] = [];
  for (const item of root.defaults) {
    const r = record(item);
    if (
      r === null ||
      !isUuid(r.id) ||
      typeof r.label !== "string" ||
      typeof r.status !== "string" ||
      typeof r.development_only !== "boolean" ||
      typeof r.in_effect !== "boolean" ||
      typeof r.effective_from !== "string" ||
      !(r.effective_until === null || typeof r.effective_until === "string")
    ) {
      return null;
    }
    defaults.push({
      id: r.id,
      label: r.label,
      status: r.status,
      developmentOnly: r.development_only,
      effectiveFrom: r.effective_from,
      effectiveUntil: r.effective_until,
      inEffect: r.in_effect,
    });
  }
  const jurisdictions: PlatformDefaultsJurisdiction[] = [];
  for (const item of root.jurisdictions) {
    const r = record(item);
    if (
      r === null ||
      !isUuid(r.id) ||
      typeof r.name !== "string" ||
      typeof r.code !== "string" ||
      typeof r.lifecycle_state !== "string" ||
      typeof r.inherited !== "boolean" ||
      typeof r.has_selection !== "boolean" ||
      typeof r.timing_ready !== "boolean"
    ) {
      return null;
    }
    jurisdictions.push({
      id: r.id,
      name: r.name,
      code: r.code,
      lifecycleState: r.lifecycle_state,
      inherited: r.inherited,
      hasSelection: r.has_selection,
      timingReady: r.timing_ready,
    });
  }
  return { defaults, jurisdictions };
}

// For a global policy-configuration holder only: any other caller, or a read
// that does not add up, gets no panel (never an error page).
export async function resolvePlatformDefaults(
  sources: CatalogSources,
): Promise<PlatformDefaultsView> {
  try {
    const staff = await verifiedStaffWithAny(
      sources.staff,
      "manage_policy_configuration",
    );
    const reads = await readsFor(sources, staff);
    if (!isReads(reads)) {
      return reads;
    }
    const document = documentOf(await attempt(() => reads.platformDefaults()));
    if (document === null) {
      return UNAVAILABLE;
    }
    if (document.value === null) {
      return DENIED;
    }
    const read = readPlatformDefaults(document.value);
    return read === null
      ? UNAVAILABLE
      : Object.freeze({ status: "ready", ...read });
  } catch {
    return UNAVAILABLE;
  }
}

export type JurisdictionManagementView =
  | Refusal
  | {
      readonly status: "ready";
      readonly management: JurisdictionManagement;
      // The dependency summary (global configuration grant or one for this
      // jurisdiction); null when it could not be read.
      readonly references: readonly CatalogReference[] | null;
    };

export async function resolveJurisdictionManagement(
  sources: CatalogSources,
  jurisdictionIdParam: unknown,
): Promise<JurisdictionManagementView> {
  try {
    if (!isUuid(jurisdictionIdParam)) {
      return DENIED;
    }
    const staff = await verifiedStaffWithAny(
      sources.staff,
      "manage_jurisdiction_configuration",
    );
    let admitted: { readonly userId: string } | Refusal = staff;
    if (!("userId" in staff) && staff.status === "denied") {
      for (const capability of [
        "manage_policy_configuration",
        "authorize_jurisdiction_launch",
      ] as const) {
        admitted = await verifiedStaffWithAny(sources.staff, capability);
        if ("userId" in admitted || admitted.status !== "denied") {
          break;
        }
      }
    }
    const reads = await readsFor(sources, admitted);
    if (!isReads(reads)) {
      return reads;
    }
    const document = documentOf(
      await attempt(() => reads.management(jurisdictionIdParam)),
    );
    if (document === null) {
      return UNAVAILABLE;
    }
    if (document.value === null) {
      return DENIED;
    }
    const management = readManagement(document.value, jurisdictionIdParam);
    if (management === null) {
      return UNAVAILABLE;
    }
    const references = management.capabilities.configure
      ? await referencesOf(reads, "jurisdiction", jurisdictionIdParam)
      : Object.freeze([]);
    return Object.freeze({ status: "ready", management, references });
  } catch {
    return UNAVAILABLE;
  }
}

async function referencesOf(
  reads: CatalogReads,
  kind: ReferenceKind,
  id: string,
): Promise<readonly CatalogReference[] | null> {
  const rows = rowsOf(await attempt(() => reads.references(kind, id)));
  if (rows === null || rows.length > 100) {
    return null;
  }
  return readRows(rows, readReference);
}

// ---------------------------------------------------------------------------
// The practice-area library
// ---------------------------------------------------------------------------

export type LibraryView =
  | Refusal
  | {
      readonly status: "ready";
      readonly areas: readonly LibraryArea[];
      readonly complete: boolean;
    };

async function libraryOf(
  reads: CatalogReads,
): Promise<readonly LibraryArea[] | null> {
  const rows = rowsOf(await attempt(() => reads.library()));
  if (rows === null || rows.length > LIBRARY_BOUND) {
    return null;
  }
  const read = readRows(rows, readLibraryArea);
  return read === null || new Set(read.map((a) => a.id)).size !== read.length
    ? null
    : read;
}

export async function resolvePracticeAreaLibrary(
  sources: CatalogSources,
): Promise<LibraryView> {
  try {
    const reads = await readsFor(
      sources,
      await verifiedStaffWith(sources.staff, CATALOG_CAPABILITY),
    );
    if (!isReads(reads)) {
      return reads;
    }
    const areas = await libraryOf(reads);
    if (areas === null) {
      return UNAVAILABLE;
    }
    return Object.freeze({
      status: "ready",
      areas,
      complete: areas.length < LIBRARY_BOUND,
    });
  } catch {
    return UNAVAILABLE;
  }
}

export type PracticeAreaView =
  | Refusal
  | {
      readonly status: "ready";
      readonly area: LibraryArea;
      // Null when the part could not be read (the page still renders).
      readonly jurisdictions: readonly AreaJurisdiction[] | null;
      readonly references: readonly CatalogReference[] | null;
    };

export async function resolvePracticeArea(
  sources: CatalogSources,
  areaIdParam: unknown,
): Promise<PracticeAreaView> {
  try {
    if (!isUuid(areaIdParam)) {
      return DENIED;
    }
    const reads = await readsFor(
      sources,
      await verifiedStaffWith(sources.staff, CATALOG_CAPABILITY),
    );
    if (!isReads(reads)) {
      return reads;
    }
    const areas = await libraryOf(reads);
    if (areas === null) {
      return UNAVAILABLE;
    }
    const area = areas.find((candidate) => candidate.id === areaIdParam);
    if (area === undefined) {
      return DENIED;
    }
    const rows = rowsOf(
      await attempt(() => reads.areaJurisdictions(areaIdParam)),
    );
    const jurisdictions =
      rows === null || rows.length > AREA_JURISDICTIONS_BOUND
        ? null
        : readRows(rows, readAreaJurisdiction);
    const references = await referencesOf(reads, "practice_area", areaIdParam);
    return Object.freeze({ status: "ready", area, jurisdictions, references });
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

function single(formData: FormData, name: string): string | null {
  const values = formData.getAll(name);
  return values.length === 1 && typeof values[0] === "string"
    ? values[0]
    : null;
}

// The database's own text rule (professional_text_within): 1 to max
// characters, no outer whitespace, no control character.
export function textWithin(value: string, max: number): boolean {
  return (
    value.length >= 1 &&
    value.length <= max &&
    value === value.trim() &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
  );
}

function invalidField(
  field: string,
  message: string,
): ConfigurationActionState {
  return Object.freeze({
    status: "invalid",
    fieldErrors: Object.freeze({ [field]: Object.freeze([message]) }),
  });
}

function invalidFields(
  errors: Readonly<Record<string, string>>,
): ConfigurationActionState {
  const copy: Record<string, readonly string[]> = {};
  for (const [field, message] of Object.entries(errors)) {
    copy[field] = Object.freeze([message]);
  }
  return Object.freeze({ status: "invalid", fieldErrors: Object.freeze(copy) });
}

// One command: the form, then the caller's verified staff identity holding
// the capability, then the one write. It never throws.
async function command(
  sources: CatalogSources,
  capability: StaffCapability,
  formData: unknown,
  run: (
    form: FormData,
  ) =>
    | ConfigurationActionState
    | ((writes: CatalogWrites) => Promise<ConfigurationActionState>),
): Promise<ConfigurationActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const prepared = run(formData);
    if (typeof prepared !== "function") {
      return prepared;
    }
    const staff = await verifiedStaffWith(sources.staff, capability);
    if (!("userId" in staff)) {
      return staff;
    }
    const writes = await portFrom(sources.writes);
    if (writes === null) {
      return UNAVAILABLE;
    }
    return await prepared(writes);
  } catch {
    return UNAVAILABLE;
  }
}

const answered = async (
  call: () => Promise<CallAnswer>,
  outcomes: readonly string[],
): Promise<ConfigurationActionState> =>
  stateOfAnswer(await attempt(call), outcomes);

function nameOf(form: FormData): string | null {
  const raw = single(form, "name");
  return raw === null ? null : raw.trim();
}

export async function renamePracticeArea(
  sources: CatalogSources,
  formData: unknown,
): Promise<ConfigurationActionState> {
  return command(sources, CATALOG_CAPABILITY, formData, (form) => {
    const areaId = single(form, "practice_area");
    if (!isUuid(areaId)) {
      return UNAVAILABLE;
    }
    const name = nameOf(form);
    if (name === null || !textWithin(name, NAME_MAX)) {
      return invalidField("name", `Name: 1 to ${NAME_MAX} characters.`);
    }
    return (writes) =>
      answered(
        () => writes.renamePracticeArea(areaId, name),
        RENAME_AREA_OUTCOMES,
      );
  });
}

export async function renameSubcategory(
  sources: CatalogSources,
  formData: unknown,
): Promise<ConfigurationActionState> {
  return command(sources, CATALOG_CAPABILITY, formData, (form) => {
    const subcategoryId = single(form, "subcategory");
    const expected = single(form, "expected_updated_at");
    if (!isUuid(subcategoryId) || !isTimestamp(expected)) {
      return UNAVAILABLE;
    }
    const name = nameOf(form);
    if (name === null || !textWithin(name, NAME_MAX)) {
      return invalidField("name", `Name: 1 to ${NAME_MAX} characters.`);
    }
    return (writes) =>
      answered(
        () => writes.renameSubcategory(subcategoryId, expected, name),
        RENAME_SUBCATEGORY_OUTCOMES,
      );
  });
}

// A delete names its record and carries an explicit confirmation.
function confirmed(form: FormData): boolean {
  return single(form, "confirm") === "delete";
}

export async function deletePracticeArea(
  sources: CatalogSources,
  formData: unknown,
): Promise<ConfigurationActionState> {
  return command(sources, CATALOG_CAPABILITY, formData, (form) => {
    const areaId = single(form, "practice_area");
    if (!isUuid(areaId)) {
      return UNAVAILABLE;
    }
    if (!confirmed(form)) {
      return invalidField("confirm", "Confirm the deletion.");
    }
    return (writes) =>
      answered(() => writes.deletePracticeArea(areaId), DELETE_AREA_OUTCOMES);
  });
}

export async function deleteJurisdiction(
  sources: CatalogSources,
  formData: unknown,
): Promise<ConfigurationActionState> {
  return command(sources, CATALOG_CAPABILITY, formData, (form) => {
    const jurisdictionId = single(form, "jurisdiction");
    if (!isUuid(jurisdictionId)) {
      return UNAVAILABLE;
    }
    if (!confirmed(form)) {
      return invalidField("confirm", "Confirm the deletion.");
    }
    return (writes) =>
      answered(
        () => writes.deleteJurisdiction(jurisdictionId),
        DELETE_JURISDICTION_OUTCOMES,
      );
  });
}

// A UTC minute the local date-and-time field posts ("YYYY-MM-DDTHH:MM"), as
// an instant, or null when malformed.
const UTC_MINUTE = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)$/;

function utcInstantOf(value: string | null): string | null {
  const match = value === null ? null : UTC_MINUTE.exec(value);
  if (match === null) {
    return null;
  }
  const at = new Date(`${value}:00.000Z`);
  return Number.isNaN(at.getTime()) ||
    at.getUTCDate() !== Number(match[3]) ||
    at.getUTCMonth() + 1 !== Number(match[2])
    ? null
    : at.toISOString();
}

// DEV-001 release 6 (pass 18d; owner decision #52): one identity check as
// performed outside the platform: its kind (one of the two independently
// sourced checks; the alternative path is unavailable without an approved
// alternative-recovery security policy), the official record consulted,
// the contact used, when it was performed (not in the future), its outcome
// and the staff member's notes, each required.
export async function recordAuthenticatorRecoveryCheck(
  sources: CatalogSources,
  formData: unknown,
): Promise<ConfigurationActionState> {
  return command(sources, RESET_CAPABILITY, formData, (form) => {
    const attorneyId = single(form, "attorney");
    if (!isUuid(attorneyId)) {
      return UNAVAILABLE;
    }
    const kind = single(form, "check_kind");
    const source = (single(form, "contact_source") ?? "").trim();
    const contact = (single(form, "contact_used") ?? "").trim();
    const performedAt = utcInstantOf(single(form, "performed_at"));
    const outcome = single(form, "outcome");
    const notes = (single(form, "notes") ?? "").trim();
    const errors: Record<string, string> = {};
    const knownKind = (RECOVERY_CHECK_KINDS as readonly unknown[]).includes(
      kind,
    );
    if (!knownKind) {
      errors.check_kind = "Choose which identity check you performed.";
    }
    if (!textWithin(source, CHECK_SOURCE_MAX)) {
      errors.contact_source = `Official record consulted: 1 to ${CHECK_SOURCE_MAX} characters.`;
    }
    if (!textWithin(contact, CHECK_CONTACT_MAX)) {
      errors.contact_used = `Contact used: 1 to ${CHECK_CONTACT_MAX} characters.`;
    }
    if (performedAt === null || Date.parse(performedAt) > Date.now()) {
      errors.performed_at = "When it was performed: a time that has passed.";
    } else if (Date.parse(performedAt) < Date.now() - CHECK_FRESHNESS_MS) {
      // DEV-001 release 6 (pass 18e): only a check performed within the last
      // 24 hours is recorded (the database refuses an older one).
      errors.performed_at =
        "When it was performed: within the last 24 hours. Perform the check again.";
    }
    if (!(outcome === "succeeded" || outcome === "failed")) {
      errors.outcome = "Choose whether the check succeeded.";
    }
    if (!textWithin(notes, CHECK_NOTES_MAX)) {
      errors.notes = `Notes: 1 to ${CHECK_NOTES_MAX} characters.`;
    }
    if (
      Object.keys(errors).length > 0 ||
      !knownKind ||
      performedAt === null ||
      !(outcome === "succeeded" || outcome === "failed")
    ) {
      return invalidFields(errors);
    }
    return (writes) =>
      answered(
        () =>
          writes.recordRecoveryCheck(
            attorneyId,
            kind as RecoveryCheckKind,
            source,
            contact,
            performedAt,
            outcome,
            notes,
          ),
        RECORD_CHECK_OUTCOMES,
      );
  });
}

// DEV-001 release 6 (pass 18g; owner decision #54,
// DEC-20261206-RECOVERY-CHANNELS-AND-PUBLIC-READ-LIMITS): the phone
// call-back, recorded with where the number came from: the official bar
// record (the reference consulted and the number called, each required) or
// the phone number verified on the Rosuno account (nothing typed: the
// database reads it, settled for 30 days); when it was performed (within the
// last 24 hours), its outcome and notes. The SMS provider is deferred, so
// the call-back stays with staff.
export async function recordAuthenticatorPhoneCheck(
  sources: CatalogSources,
  formData: unknown,
): Promise<ConfigurationActionState> {
  return command(sources, RESET_CAPABILITY, formData, (form) => {
    const attorneyId = single(form, "attorney");
    if (!isUuid(attorneyId)) {
      return UNAVAILABLE;
    }
    const sourceType = single(form, "source_type");
    const reference = (single(form, "bar_record_reference") ?? "").trim();
    const phone = (single(form, "phone") ?? "").trim();
    const performedAt = utcInstantOf(single(form, "performed_at"));
    const outcome = single(form, "outcome");
    const notes = (single(form, "notes") ?? "").trim();
    const errors: Record<string, string> = {};
    const known = isOneOf(PHONE_SOURCE_TYPES, sourceType);
    if (!known) {
      errors.source_type = "Choose where the phone number came from.";
    }
    if (sourceType === "bar_record") {
      if (!textWithin(reference, CHECK_SOURCE_MAX)) {
        errors.bar_record_reference = `Bar record reference: 1 to ${CHECK_SOURCE_MAX} characters.`;
      }
      if (
        !/^\+?[0-9][0-9 ().-]{5,30}[0-9]$/.test(phone) ||
        phone.replace(/[^0-9]/g, "").length < 7 ||
        phone.replace(/[^0-9]/g, "").length > 15
      ) {
        errors.phone = "Phone number called: as listed in the bar record.";
      }
    }
    if (performedAt === null || Date.parse(performedAt) > Date.now()) {
      errors.performed_at = "When you called: a time that has passed.";
    } else if (Date.parse(performedAt) < Date.now() - CHECK_FRESHNESS_MS) {
      errors.performed_at =
        "When you called: within the last 24 hours. Perform the check again.";
    }
    if (!(outcome === "succeeded" || outcome === "failed")) {
      errors.outcome = "Choose whether the call-back succeeded.";
    }
    if (!textWithin(notes, CHECK_NOTES_MAX)) {
      errors.notes = `Notes: 1 to ${CHECK_NOTES_MAX} characters.`;
    }
    if (
      Object.keys(errors).length > 0 ||
      !known ||
      performedAt === null ||
      !(outcome === "succeeded" || outcome === "failed")
    ) {
      return invalidFields(errors);
    }
    const barRecord = sourceType === "bar_record";
    return (writes) =>
      answered(
        () =>
          writes.recordPhoneCheck(
            attorneyId,
            sourceType,
            barRecord ? reference : null,
            barRecord ? phone : null,
            performedAt,
            outcome,
            notes,
          ),
        PHONE_CHECK_OUTCOMES,
      );
  });
}

// The email address rule the database applies to a bar-listed address.
const EMAIL_ADDRESS =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

const refusedWith = (reason: RefusalReason): ConfigurationActionState =>
  Object.freeze({ status: "refused", reason });

// The delivery port, or null when email is not configured.
async function deliveryOf(
  sources: CatalogSources,
): Promise<RecoveryDelivery | null> {
  return typeof sources.delivery === "function"
    ? portFrom(sources.delivery)
    : null;
}

function createdIdOf(answer: unknown): string | null {
  const fields = readExact(answer, ["kind", "outcome", "value"]);
  return fields?.get("kind") === "answer" &&
    fields.get("outcome") === "created" &&
    isUuid(fields.get("value"))
    ? (fields.get("value") as string)
    : null;
}

// The automated single-use email code (owner decision #54): to the
// attorney's Rosuno account email (confirmed and unchanged for 30 days; the
// database reads it) or to the email listed in the official bar record (the
// address and the record reference, each required). The database opens the
// challenge for the caller's own session; the server then generates the
// code, has the database store only its hash and emails it at once. Staff
// never see the code: the attorney reads it back to them.
export async function beginAuthenticatorEmailCheck(
  sources: CatalogSources,
  formData: unknown,
): Promise<ConfigurationActionState> {
  return command(sources, RESET_CAPABILITY, formData, (form) => {
    const attorneyId = single(form, "attorney");
    if (!isUuid(attorneyId)) {
      return UNAVAILABLE;
    }
    const kind = single(form, "destination_kind");
    const email = (single(form, "bar_email") ?? "").trim();
    const reference = (single(form, "bar_record_reference") ?? "").trim();
    const errors: Record<string, string> = {};
    const known = isOneOf(EMAIL_DESTINATION_KINDS, kind);
    if (!known) {
      errors.destination_kind = "Choose where to send the code.";
    }
    if (kind === "bar_record_email") {
      if (
        email.length < 3 ||
        email.length > EMAIL_ADDRESS_MAX ||
        !EMAIL_ADDRESS.test(email)
      ) {
        errors.bar_email = "Email address: as listed in the bar record.";
      }
      if (!textWithin(reference, CHECK_SOURCE_MAX)) {
        errors.bar_record_reference = `Bar record reference: 1 to ${CHECK_SOURCE_MAX} characters.`;
      }
    }
    if (Object.keys(errors).length > 0 || !known) {
      return invalidFields(errors);
    }
    const barRecord = kind === "bar_record_email";
    return async (writes) => {
      const delivery = await deliveryOf(sources);
      if (delivery === null) {
        return refusedWith("email_not_configured");
      }
      const answer = await attempt(() =>
        writes.beginEmailCheck(
          attorneyId,
          kind,
          barRecord ? email : null,
          barRecord ? reference : null,
        ),
      );
      const challengeId = createdIdOf(answer);
      if (challengeId === null) {
        return stateOfAnswer(answer, BEGIN_EMAIL_CHECK_OUTCOMES);
      }
      const sent = await attempt(() => delivery.sendEmailCode(challengeId));
      switch (sent) {
        case "sent":
          return stateOfAnswer(answer, BEGIN_EMAIL_CHECK_OUTCOMES);
        case "contact_changed":
          return refusedWith("contact_changed");
        default:
          return refusedWith("code_not_delivered");
      }
    };
  });
}

// The code the attorney reads back: 8 digits for the open challenge.
export async function verifyAuthenticatorEmailCode(
  sources: CatalogSources,
  formData: unknown,
): Promise<ConfigurationActionState> {
  return command(sources, RESET_CAPABILITY, formData, (form) => {
    const challengeId = single(form, "challenge");
    if (!isUuid(challengeId)) {
      return UNAVAILABLE;
    }
    const code = (single(form, "code") ?? "").replace(/[\s-]/g, "");
    if (!new RegExp(`^[0-9]{${EMAIL_CODE_LENGTH}}$`).test(code)) {
      return invalidField(
        "code",
        `Code: the ${EMAIL_CODE_LENGTH} digits the attorney reads from the email.`,
      );
    }
    return (writes) =>
      answered(
        () => writes.verifyEmailCode(challengeId, code),
        VERIFY_EMAIL_CODE_OUTCOMES,
      );
  });
}

// The reset (owner decisions #52, #54 and #55): the attorney, the succeeded
// phone call-back and the succeeded email code it rests on, the policy
// reference followed and the reason, each required, and an explicit
// confirmation. The database refuses one check, a failed check or a used
// check. Once it answers the new reset, the server generates the
// replacement link's token, has the database store only its hash and emails
// the link to the address the email check proved (72 hours, single use).
// Email must be configured first, so a reset is never made that cannot send
// its link.
export async function resetAttorneyAuthenticator(
  sources: CatalogSources,
  formData: unknown,
): Promise<ConfigurationActionState> {
  return command(sources, RESET_CAPABILITY, formData, (form) => {
    const attorneyId = single(form, "attorney");
    if (!isUuid(attorneyId)) {
      return UNAVAILABLE;
    }
    const phone = single(form, "phone_check");
    const email = single(form, "email_check");
    const policy = (single(form, "policy_reference") ?? "").trim();
    const reason = (single(form, "reason") ?? "").trim();
    const errors: Record<string, string> = {};
    if (!isUuid(phone)) {
      errors.phone_check = "Choose the succeeded phone call-back.";
    }
    if (!isUuid(email)) {
      errors.email_check = "Choose the succeeded email code check.";
    }
    if (!textWithin(policy, RESET_POLICY_MAX)) {
      errors.policy_reference = `Policy reference: 1 to ${RESET_POLICY_MAX} characters.`;
    }
    if (!textWithin(reason, RESET_REASON_MAX)) {
      errors.reason = `Reason: 1 to ${RESET_REASON_MAX} characters.`;
    }
    if (single(form, "confirm") !== "reset") {
      errors.confirm =
        "Confirm that the attorney must set up a new authenticator.";
    }
    if (Object.keys(errors).length > 0 || !isUuid(phone) || !isUuid(email)) {
      return invalidFields(errors);
    }
    return async (writes) => {
      const delivery = await deliveryOf(sources);
      if (delivery === null) {
        return refusedWith("email_not_configured");
      }
      const answer = await attempt(() =>
        writes.resetAuthenticator(attorneyId, phone, email, policy, reason),
      );
      const resetId = createdIdOf(answer);
      if (resetId === null) {
        return stateOfAnswer(answer, RESET_AUTHENTICATOR_OUTCOMES);
      }
      const sent = await attempt(() => delivery.sendReplacementLink(resetId));
      return sent === "sent"
        ? stateOfAnswer(answer, RESET_AUTHENTICATOR_OUTCOMES)
        : refusedWith("replacement_not_delivered");
    };
  });
}

// ---------------------------------------------------------------------------
// The reset page
// ---------------------------------------------------------------------------

export type AuthenticatorResetView =
  Refusal | { readonly status: "ready"; readonly facts: AttorneyAuthenticator };

export async function resolveAttorneyAuthenticator(
  sources: CatalogSources,
  attorneyIdParam: unknown,
): Promise<AuthenticatorResetView> {
  try {
    if (!isUuid(attorneyIdParam)) {
      return DENIED;
    }
    const reads = await readsFor(
      sources,
      await verifiedStaffWith(sources.staff, RESET_CAPABILITY),
    );
    if (!isReads(reads)) {
      return reads;
    }
    const document = documentOf(
      await attempt(() => reads.attorneyAuthenticator(attorneyIdParam)),
    );
    if (document === null) {
      return UNAVAILABLE;
    }
    if (document.value === null) {
      return DENIED;
    }
    const facts = readAttorneyAuthenticator(document.value, attorneyIdParam);
    return facts === null
      ? UNAVAILABLE
      : Object.freeze({ status: "ready", facts });
  } catch {
    return UNAVAILABLE;
  }
}

// Whether the caller may reset authenticators (the global grant at aal2), so
// the attorney page offers the link only to holders; the database decides
// again.
export async function authenticatorResetHeld(
  sources: Pick<CatalogSources, "staff">,
): Promise<boolean> {
  try {
    return (
      "userId" in (await verifiedStaffWith(sources.staff, RESET_CAPABILITY))
    );
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// The lists' filters
// ---------------------------------------------------------------------------

// A list's query values, read strictly: one value each, a search of at most
// 80 characters, and a status or readiness of the known values; anything
// else filters nothing ("").
type QueryValue = string | readonly string[] | undefined;

const SEARCH_MAX = 80;

function oneValue(value: QueryValue): string {
  return typeof value === "string" ? value : "";
}

function searchOf(value: QueryValue): string {
  const text = oneValue(value).trim();
  return text.length <= SEARCH_MAX ? text : "";
}

const matches = (text: string, search: string): boolean =>
  search === "" || text.toLowerCase().includes(search.toLowerCase());

export type DirectoryFilter = {
  readonly q: string;
  readonly status: LifecycleState | "";
  readonly readiness: Readiness | "";
};

export function directoryFilterOf(query: {
  readonly q?: QueryValue;
  readonly status?: QueryValue;
  readonly readiness?: QueryValue;
}): DirectoryFilter {
  const status = oneValue(query.status);
  const readiness = oneValue(query.readiness);
  return Object.freeze({
    q: searchOf(query.q),
    status: isOneOf(LIFECYCLE_STATES, status) ? status : "",
    readiness: isOneOf(READINESS, readiness) ? readiness : "",
  });
}

export function filterDirectory(
  rows: readonly JurisdictionOverview[],
  filter: DirectoryFilter,
): readonly JurisdictionOverview[] {
  return Object.freeze(
    rows.filter(
      (row) =>
        (matches(row.name, filter.q) || matches(row.code, filter.q)) &&
        (filter.status === "" || row.state === filter.status) &&
        (filter.readiness === "" || readinessOf(row) === filter.readiness),
    ),
  );
}

export const LIBRARY_STATUSES = Object.freeze(["active", "inactive"] as const);
export type LibraryStatus = (typeof LIBRARY_STATUSES)[number];

export type LibraryFilter = {
  readonly q: string;
  readonly status: LibraryStatus | "";
};

export function libraryFilterOf(query: {
  readonly q?: QueryValue;
  readonly status?: QueryValue;
}): LibraryFilter {
  const status = oneValue(query.status);
  return Object.freeze({
    q: searchOf(query.q),
    status: isOneOf(LIBRARY_STATUSES, status) ? status : "",
  });
}

export function filterLibrary(
  areas: readonly LibraryArea[],
  filter: LibraryFilter,
): readonly LibraryArea[] {
  return Object.freeze(
    areas.filter(
      (area) =>
        (matches(area.name, filter.q) || matches(area.code, filter.q)) &&
        (filter.status === "" || (filter.status === "active") === area.active),
    ),
  );
}
