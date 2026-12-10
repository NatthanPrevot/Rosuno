// Staff side of the application identity step (DEV-001).
//
// Staff set, per jurisdiction, whether the identity check is on, which
// document types it accepts (and whether a back side is needed) and whether
// a date of birth is asked. Nothing is seeded: a jurisdiction asks for
// nothing until staff configure it. Reviewers with the verification scope of
// a jurisdiction see an applicant's items there, open the private files and
// accept an item or ask for a correction. The database decides every scope,
// outcome and audit entry from the request's own session; this layer only
// reads the answers strictly and shapes the forms' input.

import {
  confirmedAccountOf,
  DENIED,
  portFrom,
  UNAVAILABLE,
  type AccountSource,
  type Refusal,
} from "./professional-identity.ts";
import { isUuid } from "./professional-records.ts";
import {
  resourceOutcomeOf,
  signedAccess,
  type ProtectedStorage,
  type ResourceCalls,
} from "./protected-resources.ts";
import {
  IDENTITY_ITEM_STATES,
  IDENTITY_SIDES,
  type IdentityDocument,
  type IdentityItemState,
  type IdentitySide,
} from "./attorney-identity.ts";
import type { StepUpRequired } from "./session-assurance.ts";
import type { ServerSessionSource } from "./session.ts";

export type IdentityConfig = {
  readonly required: boolean;
  readonly dateOfBirthRequired: boolean;
  readonly idTypes: readonly {
    readonly code: string;
    readonly label: string;
    readonly backRequired: boolean;
  }[];
};

export type StaffIdentityItem = {
  readonly id: string;
  readonly jurisdictionName: string;
  readonly idTypeLabel: string;
  readonly dateOfBirth: string | null;
  readonly state: IdentityItemState;
  readonly staffNote: string | null;
  readonly documents: readonly IdentityDocument[];
};

export const SET_IDENTITY_OUTCOMES = Object.freeze([
  "applied",
  "unchanged",
  "invalid",
  "denied",
] as const);
export const DECIDE_IDENTITY_OUTCOMES = Object.freeze([
  "applied",
  "invalid",
  "denied",
  "locked",
] as const);

export type StaffIdentityPort = {
  readonly config: (jurisdictionId: string) => Promise<unknown>;
  readonly setConfig: (
    jurisdictionId: string,
    required: boolean,
    dateOfBirthRequired: boolean,
    idTypes: readonly {
      code: string;
      label: string;
      back_required: boolean;
    }[],
  ) => Promise<unknown>;
  readonly itemsOf: (attorneyId: string) => Promise<unknown>;
  readonly decide: (
    itemId: string,
    decision: "accepted" | "information_requested",
    note: string | null,
  ) => Promise<unknown>;
};

export type StaffIdentitySources = {
  readonly session: ServerSessionSource;
  readonly account: AccountSource;
  readonly port: () => Promise<StaffIdentityPort | null>;
  readonly resources?: () => Promise<ResourceCalls | null>;
  readonly storage?: () => Promise<ProtectedStorage | null>;
};

export type StaffIdentityState =
  | { readonly status: "idle" }
  | {
      readonly status: "done";
      readonly result: "saved" | "unchanged" | "decided" | "locked";
    }
  | {
      readonly status: "invalid";
      readonly errors: Readonly<Record<string, readonly string[]>>;
    }
  | { readonly status: "download"; readonly url: string }
  | Refusal
  | StepUpRequired;

export const INITIAL_STAFF_IDENTITY_STATE: StaffIdentityState = Object.freeze({
  status: "idle",
});

const MAX_TYPES = 12;
const TYPE_LABEL_MAX = 60;
const BACK_MARK = /\s*\(front and back\)\s*$/i;

function field(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") {
    return undefined;
  }
  const d = Object.getOwnPropertyDescriptor(value, key);
  return d !== undefined && "value" in d ? d.value : undefined;
}

async function attempt<T>(call: () => Promise<T>): Promise<T | null> {
  try {
    return await call();
  } catch {
    return null;
  }
}

function invalid(field: string, message: string): StaffIdentityState {
  return Object.freeze({
    status: "invalid",
    errors: Object.freeze({ [field]: Object.freeze([message]) }),
  });
}

function single(formData: FormData, name: string): string | null {
  const values = formData.getAll(name);
  return values.length === 1 && typeof values[0] === "string"
    ? values[0]
    : null;
}

// One type per line; "(front and back)" at the end of a line asks for both
// sides. The stored code is a lowercase slug of the label.
export function parseIdentityTypes(text: string):
  | {
      code: string;
      label: string;
      back_required: boolean;
    }[]
  | "invalid" {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (lines.length > MAX_TYPES) {
    return "invalid";
  }
  const seen = new Set<string>();
  const types: { code: string; label: string; back_required: boolean }[] = [];
  for (const line of lines) {
    const back = BACK_MARK.test(line);
    const label = line.replace(BACK_MARK, "").trim();
    const code = label
      .toLowerCase()
      .replace(/[^a-z]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40);
    if (
      label === "" ||
      label.length > TYPE_LABEL_MAX ||
      code.length < 2 ||
      seen.has(code)
    ) {
      return "invalid";
    }
    seen.add(code);
    types.push({ code, label, back_required: back });
  }
  return types;
}

export function identityTypesText(config: IdentityConfig): string {
  return config.idTypes
    .map((t) => (t.backRequired ? `${t.label} (front and back)` : t.label))
    .join("\n");
}

export function readIdentityConfig(raw: unknown): IdentityConfig | null {
  if (!Array.isArray(raw) || raw.length > 1) {
    return null;
  }
  if (raw.length === 0) {
    return Object.freeze({
      required: false,
      dateOfBirthRequired: false,
      idTypes: Object.freeze([]),
    });
  }
  const row = raw[0];
  const types = field(row, "id_types");
  if (!Array.isArray(types)) {
    return null;
  }
  const idTypes = [];
  for (const t of types) {
    const code = field(t, "code");
    const label = field(t, "label");
    if (typeof code !== "string" || typeof label !== "string") {
      return null;
    }
    idTypes.push(
      Object.freeze({
        code,
        label,
        backRequired: field(t, "back_required") === true,
      }),
    );
  }
  return Object.freeze({
    required: field(row, "required") === true,
    dateOfBirthRequired: field(row, "date_of_birth_required") === true,
    idTypes: Object.freeze(idTypes),
  });
}

export function readStaffIdentityItems(
  raw: unknown,
): readonly StaffIdentityItem[] | null {
  if (!Array.isArray(raw) || raw.length > 50) {
    return null;
  }
  const items: StaffIdentityItem[] = [];
  for (const row of raw) {
    const id = field(row, "id");
    const name = field(row, "jurisdiction_name");
    const label = field(row, "id_type_label");
    const state = field(row, "state");
    const docs = field(row, "documents");
    if (
      !isUuid(id) ||
      typeof name !== "string" ||
      typeof label !== "string" ||
      !(IDENTITY_ITEM_STATES as readonly unknown[]).includes(state) ||
      !Array.isArray(docs)
    ) {
      return null;
    }
    const documents: IdentityDocument[] = [];
    for (const d of docs) {
      const resourceId = field(d, "resource_id");
      const side = field(d, "side");
      if (
        !isUuid(resourceId) ||
        !(IDENTITY_SIDES as readonly unknown[]).includes(side)
      ) {
        return null;
      }
      documents.push(Object.freeze({ resourceId, side: side as IdentitySide }));
    }
    const dob = field(row, "date_of_birth");
    const note = field(row, "staff_note");
    items.push(
      Object.freeze({
        id,
        jurisdictionName: name,
        idTypeLabel: label,
        dateOfBirth: typeof dob === "string" ? dob : null,
        state: state as IdentityItemState,
        staffNote: typeof note === "string" ? note : null,
        // The front first, then the back.
        documents: Object.freeze(
          documents.sort((a, b) =>
            a.side === b.side ? 0 : a.side === "front" ? -1 : 1,
          ),
        ),
      }),
    );
  }
  return Object.freeze(items);
}

async function readyOf(
  sources: StaffIdentitySources,
): Promise<{ port: StaffIdentityPort } | Refusal> {
  const account = await confirmedAccountOf(sources.session, sources.account);
  if (!("accountId" in account)) {
    return account;
  }
  const port = await portFrom(sources.port);
  return port === null ? UNAVAILABLE : { port };
}

export type IdentityConfigView =
  { readonly status: "ready"; readonly config: IdentityConfig } | Refusal;

// The jurisdiction's identity setting, or a refusal when the caller's
// configuration capability there does not open it (the page then leaves the
// part out).
export async function resolveIdentityConfig(
  sources: StaffIdentitySources,
  jurisdictionId: string,
): Promise<IdentityConfigView> {
  try {
    if (!isUuid(jurisdictionId)) {
      return DENIED;
    }
    const ready = await readyOf(sources);
    if (!("port" in ready)) {
      return ready;
    }
    const raw = await attempt(() => ready.port.config(jurisdictionId));
    const config = raw === null ? null : readIdentityConfig(raw);
    return config === null
      ? UNAVAILABLE
      : Object.freeze({ status: "ready", config });
  } catch {
    return UNAVAILABLE;
  }
}

export async function saveIdentityConfig(
  sources: StaffIdentitySources,
  formData: unknown,
): Promise<StaffIdentityState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const jurisdiction = single(formData, "jurisdiction");
    if (!isUuid(jurisdiction)) {
      return UNAVAILABLE;
    }
    const required = single(formData, "required") === "on";
    const dob = single(formData, "date_of_birth_required") === "on";
    const types = parseIdentityTypes(single(formData, "types") ?? "");
    if (types === "invalid") {
      return invalid(
        "types",
        `Use one document type per line (up to ${MAX_TYPES}, each up to ${TYPE_LABEL_MAX} characters, letters only, no repeats).`,
      );
    }
    if (required && types.length === 0) {
      return invalid(
        "types",
        "Add at least one document type to turn this on.",
      );
    }
    const ready = await readyOf(sources);
    if (!("port" in ready)) {
      return ready;
    }
    const answer = resourceOutcomeOf(
      await attempt(() =>
        ready.port.setConfig(jurisdiction, required, dob, types),
      ),
      SET_IDENTITY_OUTCOMES,
    );
    if (answer === "rejected" || answer === "unknown") {
      return UNAVAILABLE;
    }
    switch (answer.outcome) {
      case "applied":
        return Object.freeze({ status: "done", result: "saved" });
      case "unchanged":
        return Object.freeze({ status: "done", result: "unchanged" });
      case "denied":
        return DENIED;
      default:
        return invalid("types", "Check the document types and try again.");
    }
  } catch {
    return UNAVAILABLE;
  }
}

export type IdentityPackageView =
  | { readonly status: "ready"; readonly items: readonly StaffIdentityItem[] }
  | Refusal;

// The applicant's submitted items in the jurisdictions the reviewer's
// verification scope covers (the database filters; never the reviewer's own).
export async function resolveIdentityPackage(
  sources: StaffIdentitySources,
  attorneyId: string,
): Promise<IdentityPackageView> {
  try {
    if (!isUuid(attorneyId)) {
      return DENIED;
    }
    const ready = await readyOf(sources);
    if (!("port" in ready)) {
      return ready;
    }
    const raw = await attempt(() => ready.port.itemsOf(attorneyId));
    const items = raw === null ? null : readStaffIdentityItems(raw);
    return items === null
      ? UNAVAILABLE
      : Object.freeze({ status: "ready", items });
  } catch {
    return UNAVAILABLE;
  }
}

export async function decideIdentityItem(
  sources: StaffIdentitySources,
  formData: unknown,
): Promise<StaffIdentityState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const item = single(formData, "item");
    const decision = single(formData, "decision");
    if (
      !isUuid(item) ||
      (decision !== "accepted" && decision !== "information_requested")
    ) {
      return UNAVAILABLE;
    }
    const noteRaw = (single(formData, "note") ?? "").trim();
    if (
      decision === "information_requested" &&
      (noteRaw === "" || noteRaw.length > 500)
    ) {
      return invalid(
        "note",
        "Say what the applicant should correct (up to 500 characters).",
      );
    }
    const ready = await readyOf(sources);
    if (!("port" in ready)) {
      return ready;
    }
    const answer = resourceOutcomeOf(
      await attempt(() =>
        ready.port.decide(
          item,
          decision,
          decision === "accepted" ? null : noteRaw,
        ),
      ),
      DECIDE_IDENTITY_OUTCOMES,
    );
    if (answer === "rejected" || answer === "unknown") {
      return UNAVAILABLE;
    }
    switch (answer.outcome) {
      case "applied":
        return Object.freeze({ status: "done", result: "decided" });
      case "locked":
        return Object.freeze({ status: "done", result: "locked" });
      case "denied":
        return DENIED;
      default:
        return invalid("note", "Check the note and try again.");
    }
  } catch {
    return UNAVAILABLE;
  }
}

export async function openStaffIdentityDocument(
  sources: StaffIdentitySources,
  formData: unknown,
): Promise<StaffIdentityState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const resourceId = single(formData, "resource");
    if (!isUuid(resourceId)) {
      return UNAVAILABLE;
    }
    const ready = await readyOf(sources);
    if (!("port" in ready)) {
      return ready;
    }
    const calls =
      sources.resources === undefined
        ? null
        : await portFrom(sources.resources);
    if (calls === null || sources.storage === undefined) {
      return UNAVAILABLE;
    }
    const access = await signedAccess(
      calls,
      sources.storage,
      resourceId,
      "identity_document",
      "attachment",
    );
    switch (access.kind) {
      case "url":
        return Object.freeze({ status: "download", url: access.url });
      case "refused":
        return DENIED;
      default:
        return UNAVAILABLE;
    }
  } catch {
    return UNAVAILABLE;
  }
}
